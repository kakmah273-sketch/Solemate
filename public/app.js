'use strict';
/* Soulmate client — two options, no sign-up:
   1) Direct Live Chat: auto-connect one-to-one with someone online now.
   2) Search UID: anyone with the SAME UID joins that group chat
      (up to 20 people); history is saved and always there.
   Identity is a random device token in localStorage.
   English UI; chat text in Bangla/Hindi/Arabic renders via font stack. */

const STR = {
  connError: 'Connection problem — please try again.',
  restricted: 'Your access is restricted. Talk to the Help Center to get it back.',
  unbanned: 'You can chat again.',
  helpReplied: 'The Help Center replied to you.',
  contactMasked: 'Number or email hidden for your safety.',
  profanityMasked: 'Offensive words were hidden.',
  abuseWarning: '⚠️ This kind of language is not allowed on Soulmate. Continuing may get you banned.',
  abuseBlocked: 'Your message was not sent.',
  slowDown: 'Please slow down a little.',
  consentNone: 'Both of you must allow audio calls before either can call.',
  consentYou: 'You allowed audio calls. Waiting for the other person to allow too.',
  consentPeer: 'The other person allowed audio calls. Switch yours on to enable calling.',
  consentBoth: 'Audio calls are allowed. Either of you can call now.',
  callIncoming: (name) => `${name} is calling you…`,
  callOutgoing: 'Calling…',
  callRinging: 'Ringing… waiting for them to accept',
  callActive: (t) => `On call · ${t}`,
  callDeclined: 'Call declined.',
  callEnded: 'Call ended.',
  callRevoked: 'Audio call permission was switched off. Call ended.',
  callConnecting: 'Connecting call…',
  callNoAnswer: 'No answer. They may be away — try again in a moment.',
  callFailed: 'Could not connect the call — check your network and try again.',
  callBusy: 'They are busy on another call.',
  callOffline: 'They are offline right now. The call works when both of you are in this chat.',
  callConsentFail: 'Could not save the call permission — check your connection and try again.',
  micNotFound: 'No microphone was found on this device.',
  micInsecure: 'Calls need a secure (https) connection in this browser.',
  micDenied: 'Microphone access was blocked. Allow it in your browser to use voice.',
  mediaTooLarge: 'That file is too large (max 5 MB).',
  videoTooLarge: 'That video is too large (max 8 MB). Record a shorter one.',
  cameraDenied: 'Camera access was blocked. Allow it in your browser to record a video message.',
  cameraNotFound: 'No camera was found on this device.',
  mediaInvalid: 'That file type is not supported.',
  mediaFailed: 'Could not send. Please try again.',
  copied: 'UID copied. Share it with your people — they enter the same UID.',
  blockedMsg: 'Blocked. You will not be matched with them again.',
  reported: 'Report sent. They are blocked now.',
  partnerLeft: 'The other person left.',
  roomFull: 'This group is full (20 people).',
  groupCall: 'Audio calls work in 2-person chats.',
  waitingPartner: 'Share the UID to invite your people',
  partnerJoined: 'joined the group',
  blockedBar: 'This chat is blocked. Messages cannot be sent.',
};

const $ = (id) => document.getElementById(id);
const store = {
  get(k, fallback) { try { const v = localStorage.getItem('soulmate:' + k); return v === null ? fallback : JSON.parse(v); } catch { return fallback; } },
  set(k, v) { try { localStorage.setItem('soulmate:' + k, JSON.stringify(v)); } catch { /* private mode */ } },
  del(k) { try { localStorage.removeItem('soulmate:' + k); } catch { /* noop */ } },
};

let socket = null;
let myNickname = null;
let restricted = false;
let currentConv = null;      // {channelId, peerName, mode, uid, blocked, members, memberCount, onlineCount, isGroup}
let inChat = false;
let helloDone = false;
let typingTimer = null;
let peerTypingTimer = null;
let typers = new Map();      // slot/nickname -> {nickname, timer}
let seenBy = new Map();      // messageId -> Map(slot -> nickname)
let pendingImage = null;
let recorder = null, recordChunks = [], recordStartedAt = 0, recordTimerInt = null, recordStream = null;
let videoStream = null, videoRecorder = null, videoChunks = [], videoStartedAt = 0;
let videoTimerInt = null, pendingVideo = null; // {blob,url,duration}
const MAX_VIDEO_BYTES = 8 * 1024 * 1024;
const MAX_VIDEO_SECONDS = 60;
let myConsent = false, peerConsent = false;
let callState = 'idle';
let pc = null, localStream = null, remoteAudio = null, pendingIce = [], incomingOffer = null;
let pendingIncoming = null; // {channelId, from, sdp, mode, uid} — independent of currentConv,
                            // so a call rings on ANY screen (home/waiting/other chat)
let activeCallChannelId = null;
let callStartedAt = 0, callTimerInt = null, callMuted = false;
let callTimeoutInt = null, ringInt = null, callConnected = false;
const REACTION_EMOJIS = ['❤️', '😂', '😮', '😢', '😡', '👍'];
/* Built-in sticker set (large, no bubble) + animated GIF-style set
   (CSS-animated expressions; no external GIF API/key). IDs are
   whitelisted server-side too. */
const STICKERS = [
  ['heart','❤️'],['love','😍'],['hug','🤗'],['kiss','😘'],['rose','🌹'],
  ['smile','😊'],['laugh','😂'],['wink','😉'],['cry','😢'],['wow','😮'],
  ['cool','😎'],['party','🥳'],['cat','🐱'],['bear','🧸'],['moon','🌙'],
  ['rain','☔'],['coffee','☕'],['thumbs','👍'],['fire','🔥'],['star','⭐'],
];
const GIFS = [
  ['hearts','💕','Hearts'],['laughing','🤣','Laughing'],['in-love','🥰','In love'],
  ['rain-love','☔','Rain love'],['dancing','💃','Dancing'],['waving','👋','Hello'],
  ['crying','😭','Crying'],['celebrate','🎉','Celebrate'],['sleepy','😴','Sleepy'],
  ['angry','😡','Angry'],
];
const EMOJI_PICKER = ['😊','😂','🤣','😍','🥰','😘','😉','😎','🤗','🥳','😢','😭','😮','😡','👍','👏','🙏','❤️','💕','💔','🔥','⭐','🌹','🌙','☔','☕','🎉','🐱','🧸','💯','✅','❌','🤔','😴','👋','🫶'];
function escapeHtml(t) {
  return String(t).replace(/&/g,'&amp;').replace(/</g,'&lt;')
    .replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
/* WhatsApp-style formatting, injection-safe: HTML is escaped FIRST,
   then *bold* _italic_ ~strike~ `code` markers are applied. */
function formatMessageHtml(text) {
  let html = escapeHtml(text);
  const codes = [];
  html = html.replace(/`([^`\n]+)`/g, (m, c) => {
    codes.push(c); return '\u0001' + (codes.length - 1) + '\u0001';
  });
  html = html
    .replace(/\*([^\*\n]+)\*/g, '<strong>$1</strong>')
    .replace(/_([^_\n]+)_/g, '<em>$1</em>')
    .replace(/~([^~\n]+)~/g, '<s>$1</s>');
  html = html.replace(/\u0001(\d+)\u0001/g,
    (m, i) => '<code>' + codes[Number(i)] + '</code>');
  return html;
}
let msgRegistry = new Map();
let replyTarget = null;
let menuTargetId = null;
let myLatestMsgId = null;
let lastPeerMsgId = null;
let lastSeenSentId = null;
let lastDividerTs = 0;

function showScreen(name) {
  for (const s of ['home', 'waiting', 'chat', 'restricted']) {
    $('screen-' + s).classList.toggle('hidden', s !== name);
  }
  // Chat view: one slim header only — the global topbar hides.
  if (document.body && document.body.classList) {
    document.body.classList.toggle('in-chat', name === 'chat');
  }
  window.scrollTo({ top: 0 });
}
function initialOf(name) {
  return ([...(name || 'S')][0] || 'S').toUpperCase();
}
function isGroupChat() {
  return Boolean(currentConv && currentConv.mode === 'room' &&
    currentConv.memberCount > 2);
}
/* Pure swipe decision (unit-tested): horizontal intent only, so
   vertical scrolling is never hijacked. */
function swipeReplyDecision(dx, dy) {
  const ax = Math.abs(dx); const ay = Math.abs(dy);
  if (dx > 10 && ax > ay * 1.2) return dx >= 48 ? 'reply' : 'drag';
  if (ay > 10 && ay >= ax) return 'scroll';
  return 'none';
}
let toastTimer = null;
function toast(msg, ms = 3400) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), ms);
}
let lastWarningAt = 0;
function showAbuseWarning(abuse) {
  const now = Date.now();
  if (now - lastWarningAt < 1200) return;
  lastWarningAt = now;
  $('warningText').textContent =
    ((abuse && abuse.message) || STR.abuseWarning) + ' ' + STR.abuseBlocked;
  $('warningAlert').classList.remove('hidden');
  $('warningOkBtn').focus();
}
function fmtTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  return sameDay
    ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : d.toLocaleDateString([], { day: 'numeric', month: 'short' });
}
function fmtDur(sec) {
  sec = Math.max(0, Math.round(sec || 0));
  return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0');
}

/* ---------------- device identity + home options ---------------- */
function deviceId() {
  let id = store.get('deviceId', null);
  if (!id) {
    const bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    id = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
    store.set('deviceId', id);
  }
  return id;
}
function showUidError(msg) {
  const el = $('uidError');
  el.textContent = msg;
  el.classList.remove('hidden');
}
function hideUidError() { $('uidError').classList.add('hidden'); }

function recentUids() { return store.get('recentUids', []); }
function rememberUid(uid) {
  const list = [uid, ...recentUids().filter((u) => u !== uid)].slice(0, 8);
  store.set('recentUids', list);
  renderRecentUids();
}
function renderRecentUids() {
  const list = recentUids();
  $('recentUids').classList.toggle('hidden', list.length === 0);
  const box = $('recentUidList');
  box.innerHTML = '';
  for (const uid of list) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'row';
    const main = document.createElement('span');
    main.className = 'row-main';
    const name = document.createElement('strong');
    name.textContent = uid;
    const sub = document.createElement('span');
    sub.className = 'row-sub';
    sub.textContent = 'Group chat · tap to reopen';
    main.append(name, sub);
    row.appendChild(main);
    row.addEventListener('click', () => enterUidChat(uid));
    box.appendChild(row);
  }
}

async function copyText(text, doneMsg) {
  try {
    await navigator.clipboard.writeText(text);
    toast(doneMsg || STR.copied);
  } catch {
    toast(text, 6000);
  }
}

function normalizeUid(raw) {
  return String(raw || '').trim().toLowerCase()
    .replace(/[\s]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');
}
const UID_WORDS_A = ['blue','quiet','golden','silver','happy','brave','gentle','bright','calm','lucky','royal','swift','warm','kind','proud','sunny'];
const UID_WORDS_B = ['tiger','river','moon','star','ocean','falcon','garden','comet','willow','harbor','meadow','phoenix','breeze','crystal','voyage','lantern'];
function makeUidLocally() {
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const num = Math.floor(1000 + Math.random() * 9000);
  return `${pick(UID_WORDS_A)}-${pick(UID_WORDS_B)}-${num}`;
}

/* Option 1: Direct Live Chat */
function showWaitingError(msg) {
  $('waitingTitle').textContent = 'Could not connect';
  const err = $('waitingError');
  err.textContent = msg;
  err.classList.remove('hidden');
  $('waitingRetryBtn').classList.remove('hidden');
}
function startLiveChat() {
  // React instantly, before any network round-trip.
  $('waitingTitle').textContent = 'Connecting…';
  $('waitingError').classList.add('hidden');
  $('waitingRetryBtn').classList.add('hidden');
  showScreen('waiting');
  const go = () => socket.emit('live_join', {}, (res) => {
    if (!res || !res.ok) {
      if (res && res.restricted) return;
      showWaitingError('Connection problem — check your internet and try again.');
      return;
    }
    if (res.state === 'waiting') {
      $('waitingTitle').textContent = 'Looking for someone…';
      showScreen('waiting');
    } else enterChat(res);
  });
  if (helloDone && socket && socket.connected) { go(); return; }
  hello().then((res) => {
    if (res && res.ok && !restricted) go();
    else if (!restricted) showWaitingError('Connection problem — the server may be waking up. Wait a few seconds and try again.');
  });
}
function nextLiveChat() {
  teardownCall(false);
  cancelRecording();
  closeVideoRecorder();
  clearPendingImage();
  resetInteractions();
  currentConv = null;
  inChat = false;
  showScreen('waiting');
  socket.emit('live_next', {}, (res) => {
    if (!res || !res.ok) { toast(STR.connError); showScreen('home'); return; }
    if (res.state === 'waiting') showScreen('waiting');
    else enterChat(res);
  });
}

/* Option 2: Search UID — both people enter the SAME UID */
function enterUidChat(rawUid) {
  const uid = normalizeUid(rawUid);
  $('uidInput').value = uid;
  hideUidError();
  if (!/^[a-z0-9][a-z0-9_-]{2,39}$/.test(uid)) {
    showUidError('Please enter a UID of 3–40 letters, numbers, dashes or underscores — or tap Generate UID.');
    showScreen('home');
    $('uidInput').focus();
    return;
  }
  const btn = $('uidEnterBtn');
  btn.disabled = true;
  btn.textContent = 'Connecting…';
  const done = () => { btn.disabled = false; btn.textContent = 'Enter chat'; };
  const go = () => socket.emit('room_join', { uid }, (res) => {
    done();
    if (!res || !res.ok) {
      if (res && res.restricted) return;
      showUidError((res && res.message) ||
        (res && res.error === 'room_full' ? STR.roomFull : STR.connError));
      showScreen('home');
      return;
    }
    rememberUid(uid);
    enterChat(res);
  });
  if (helloDone && socket && socket.connected) { go(); return; }
  hello().then((res) => {
    if (res && res.ok && !restricted) go();
    else {
      done();
      if (!restricted) {
        showUidError('Connection problem — the server may be waking up. Wait a few seconds and press Enter chat again.');
        showScreen('home');
      }
    }
  });
}
function generateUid() {
  // Instant and offline-safe: no server round-trip needed to make a UID.
  const uid = makeUidLocally();
  $('uidInput').value = uid;
  $('uidGeneratedValue').textContent = uid;
  $('uidGenerated').classList.remove('hidden');
  $('uidCopyBtn').classList.remove('hidden');
  hideUidError();
  toast(`Your UID is ${uid}. Copy it and share it with your people.`, 6000);
}

/* ---------------- chat rendering ---------------- */
function quoteSenderLabel(replyTo) {
  if (!replyTo) return '';
  return replyTo.from === 'me' ? 'You' : (replyTo.nickname || 'Partner');
}
function appendQuote(bubble, replyTo) {
  if (!replyTo) return;
  const quote = document.createElement('div');
  quote.className = 'msg-quote';
  const who = document.createElement('strong');
  who.textContent = quoteSenderLabel(replyTo);
  const snippet = document.createElement('span');
  snippet.textContent = replyTo.snippet || '';
  quote.append(who, snippet);
  bubble.appendChild(quote);
}
function addMessage(text, kind, opts = {}) {
  const box = $('messages');
  if (kind === 'system' || !opts.id) {
    const div = document.createElement('div');
    div.className = 'msg ' + kind;
    div.textContent = text;
    box.appendChild(div);
    box.scrollTop = box.scrollHeight;
    return div;
  }
  const bubble = document.createElement('div');
  bubble.className = 'msg ' + kind;
  appendQuote(bubble, opts.replyTo);
  const body = document.createElement('span');
  body.className = 'msg-body';
  body.innerHTML = formatMessageHtml(text);
  bubble.appendChild(body);
  return wrapMessage(bubble, { ...opts, side: kind, snippet: text, text });
}
function normalizeReactions(reactions) {
  if (reactions && Array.isArray(reactions.list)) {
    return { list: reactions.list.map((r) => ({ ...r })),
             me: reactions.me || null, peer: reactions.peer || null };
  }
  const list = [];
  if (reactions && reactions.me) list.push({ emoji: reactions.me, mine: true, nickname: 'You', slot: 'me' });
  if (reactions && reactions.peer) list.push({ emoji: reactions.peer, mine: false, nickname: 'Partner', slot: 'peer' });
  return { list, me: (reactions && reactions.me) || null,
           peer: (reactions && reactions.peer) || null };
}
function wrapMessage(bubble, { id, side, snippet, reactions, ts, senderName, senderSlot, text, msgKind, meta }) {
  const box = $('messages');
  const wrap = document.createElement('div');
  wrap.className = 'msg-wrap ' + side;
  wrap.dataset.messageId = id;
  wrap.dataset.side = side;
  const sender = side === 'me' ? 'You'
    : (senderName || (currentConv ? currentConv.peerName : 'Partner'));
  wrap.dataset.senderSlot = senderSlot || (side === 'me' ? 'me' : 'peer');
  wrap.dataset.senderName = sender;
  const msgTs = ts || Date.now();
  wrap.dataset.ts = msgTs;
  if (msgTs - lastDividerTs > 15 * 60 * 1000) {
    lastDividerTs = msgTs;
    const divider = document.createElement('div');
    divider.className = 'time-divider';
    divider.textContent = fmtTime(msgTs);
    box.appendChild(divider);
  }
  if (side === 'peer') {
    const mini = document.createElement('span');
    mini.className = 'msg-avatar';
    mini.setAttribute('aria-hidden', 'true');
    mini.textContent = initialOf(sender);
    mini.title = sender;
    wrap.appendChild(mini);
    if (isGroupChat()) {
      const label = document.createElement('span');
      label.className = 'msg-sender';
      label.textContent = sender;
      wrap.appendChild(label);
    }
  }
  const swipeIcon = document.createElement('span');
  swipeIcon.className = 'swipe-reply-icon';
  swipeIcon.setAttribute('aria-hidden', 'true');
  swipeIcon.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M10 9V5L3 12l7 7v-4.1c5 0 8.5 1.6 11 5.1-1-5-4-10-11-11z"/></svg>';
  wrap.appendChild(swipeIcon);
  // No always-visible emoji/react button beside bubbles (owner request):
  // reactions/reply live in the tap / long-press message menu, and
  // swipe-right replies. Actual reactions show as a corner badge.
  wrap.append(bubble);
  box.appendChild(wrap);
  msgRegistry.set(id, {
    wrap, bubble, side,
    snippet: String(snippet || '').slice(0, 120),
    sender, senderSlot: wrap.dataset.senderSlot, ts: msgTs,
    text: text || null, msgKind: msgKind || 'text', meta: meta || null,
    reactions: normalizeReactions(reactions),
  });
  attachMsgGestures(wrap, bubble, id);
  refreshGrouping();
  renderReactions(id);
  if (side === 'me') {
    myLatestMsgId = id;
    clearSeenLabel();
  } else {
    lastPeerMsgId = id;
    maybeSendSeen(id);
  }
  box.scrollTop = box.scrollHeight;
  return wrap;
}
/* Messenger-style grouping: consecutive messages from the same
   person sit tight together with squared inner corners; the peer
   mini-avatar shows beside the last bubble of a group. */
function refreshGrouping() {
  const wraps = [...document.querySelectorAll('#messages .msg-wrap')];
  wraps.forEach((w, i) => {
    const prev = wraps[i - 1];
    const next = wraps[i + 1];
    const near = (a, b) => a && b && a.dataset.side === b.dataset.side &&
      a.dataset.senderSlot === b.dataset.senderSlot &&
      Math.abs(Number(a.dataset.ts) - Number(b.dataset.ts)) < 5 * 60 * 1000;
    w.classList.toggle('group-prev', near(prev, w));
    w.classList.toggle('group-next', near(w, next));
    w.classList.toggle('group-end', !near(w, next));
  });
}
function attachMsgGestures(wrap, bubble, id) {
  let pressTimer = null;
  let longPressed = false;
  let startX = 0; let startY = 0;
  let pointerId = null;
  let swiping = false;
  let swipeDx = 0;
  let suppressClick = false;
  const swipeIcon = wrap.querySelector('.swipe-reply-icon');
  function resetSwipe(animate) {
    bubble.style.transition = animate ? 'transform .18s ease' : '';
    bubble.style.transform = '';
    if (swipeIcon) {
      swipeIcon.style.opacity = '0';
      swipeIcon.style.transform = 'translateY(-50%) scale(.7)';
    }
    swiping = false; swipeDx = 0;
  }
  bubble.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    longPressed = false; suppressClick = false;
    pointerId = e.pointerId;
    startX = e.clientX; startY = e.clientY;
    swiping = false; swipeDx = 0;
    bubble.style.transition = '';
    clearTimeout(pressTimer);
    pressTimer = setTimeout(() => { longPressed = true; openMsgMenu(id, bubble); }, 450);
  });
  bubble.addEventListener('pointermove', (e) => {
    if (pointerId !== null && e.pointerId !== pointerId) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    const decision = swipeReplyDecision(dx, dy);
    if (decision === 'scroll') { clearTimeout(pressTimer); return; }
    if (decision === 'drag' || decision === 'reply') {
      // Horizontal intent: bubble follows the finger, reply icon
      // reveals. touch-action:pan-y keeps vertical scroll native.
      swiping = true; swipeDx = dx;
      clearTimeout(pressTimer);
      const shift = Math.min(dx, 84);
      bubble.style.transform = 'translateX(' + shift + 'px)';
      if (swipeIcon) {
        const progress = Math.min(1, dx / 48);
        swipeIcon.style.opacity = String(progress);
        swipeIcon.style.transform =
          'translateY(-50%) scale(' + (0.7 + 0.3 * progress) + ')';
      }
    } else if (Math.abs(dx) > 10 || Math.abs(dy) > 10) {
      clearTimeout(pressTimer);
    }
  });
  function finishPointer(e, cancelled) {
    clearTimeout(pressTimer);
    if (pointerId !== null && e.pointerId !== undefined && e.pointerId !== pointerId) return;
    pointerId = null;
    if (swiping) {
      const shouldReply = !cancelled && swipeDx >= 48;
      resetSwipe(true);
      suppressClick = true;
      if (shouldReply) {
        if (navigator.vibrate) navigator.vibrate(15);
        setReplyTarget(id);
      }
    }
  }
  bubble.addEventListener('pointerup', (e) => finishPointer(e, false));
  bubble.addEventListener('pointercancel', (e) => finishPointer(e, true));
  bubble.addEventListener('pointerleave', () => clearTimeout(pressTimer));
  bubble.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    openMsgMenu(id, bubble);
  });
  bubble.addEventListener('click', (e) => {
    if (suppressClick) { suppressClick = false; return; }
    if (longPressed) { longPressed = false; return; }
    if (e.target.closest('img, video, .voice-play, .reaction-badge, button, a')) return;
    openMsgMenu(id, bubble);
  });
}
function openMsgMenu(id, anchorEl) {
  if (!msgRegistry.has(id)) return;
  menuTargetId = id;
  const menu = $('msgMenu');
  const row = $('msgMenuReactions');
  row.innerHTML = '';
  const mine = msgRegistry.get(id).reactions.me;
  for (const emoji of REACTION_EMOJIS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = emoji;
    btn.title = 'React ' + emoji;
    btn.setAttribute('aria-label', 'React ' + emoji);
    if (emoji === mine) btn.classList.add('active');
    btn.addEventListener('click', () => sendReaction(id, emoji));
    row.appendChild(btn);
  }
  const entry = msgRegistry.get(id);
  menu.classList.remove('hidden');
  const rect = anchorEl.getBoundingClientRect();
  const menuRect = menu.getBoundingClientRect();
  let left = rect.left + rect.width / 2 - menuRect.width / 2;
  left = Math.max(8, Math.min(left, window.innerWidth - menuRect.width - 8));
  let top = rect.top - menuRect.height - 10;
  if (top < 8) top = Math.min(rect.bottom + 10, window.innerHeight - menuRect.height - 8);
  menu.style.left = left + 'px';
  menu.style.top = top + 'px';
}
function closeMsgMenu() {
  menuTargetId = null;
  const menu = $('msgMenu');
  if (menu) menu.classList.add('hidden');
}
function renderReactions(id) {
  const entry = msgRegistry.get(id);
  if (!entry) return;
  const old = entry.wrap.querySelector('.reaction-badge');
  if (old) old.remove();
  const list = (entry.reactions && entry.reactions.list) || [];
  entry.wrap.classList.toggle('has-reaction', list.length > 0);
  if (!list.length) return;
  const counts = new Map();
  for (const r of list) counts.set(r.emoji, (counts.get(r.emoji) || 0) + 1);
  const badge = document.createElement('button');
  badge.type = 'button';
  badge.className = 'reaction-badge';
  badge.title = list.map((r) => (r.mine ? 'You' : r.nickname || 'Partner') + ' ' + r.emoji).join(', ');
  badge.setAttribute('aria-label', 'Message reactions: ' + badge.title);
  badge.textContent = [...counts.entries()]
    .map(([emoji, n]) => emoji + (n > 1 ? n : '')).join(' ');
  badge.addEventListener('click', (e) => {
    e.stopPropagation();
    openMsgMenu(id, entry.bubble);
  });
  entry.wrap.appendChild(badge);
}
function applyReaction(id, emoji, slot, nickname, mine) {
  const entry = msgRegistry.get(id);
  if (!entry) return;
  entry.reactions = normalizeReactions(entry.reactions);
  const key = slot || (mine ? 'me' : 'peer');
  entry.reactions.list = entry.reactions.list.filter(
    (r) => (r.slot || (r.mine ? 'me' : 'peer')) !== key);
  if (emoji) {
    entry.reactions.list.push({ emoji, slot: key, nickname: nickname || 'Partner', mine: Boolean(mine) });
  }
  if (mine) entry.reactions.me = emoji || null;
  renderReactions(id);
}
function sendReaction(id, emoji) {
  closeMsgMenu();
  if (!socket || !currentConv) return;
  socket.emit('reaction',
    { channelId: currentConv.channelId, messageId: id, emoji }, (res) => {
      if (!res || !res.ok) return;
      applyReaction(id, res.emoji, res.slot, 'You', true);
    });
}
function setReplyTarget(id) {
  const entry = msgRegistry.get(id);
  if (!entry) return;
  replyTarget = { id, sender: entry.sender, snippet: entry.snippet };
  $('replyBarTitle').textContent = 'Replying to ' + entry.sender;
  $('replyBarSnippet').textContent = entry.snippet;
  $('replyBar').classList.remove('hidden');
  $('messageInput').focus();
}
function clearReplyTarget() {
  replyTarget = null;
  const bar = $('replyBar');
  if (bar) bar.classList.add('hidden');
}
function replyPayload() {
  return replyTarget ? { replyTo: { id: replyTarget.id } } : {};
}
function clearSeenLabel() {
  const old = document.querySelector('#messages .seen-label');
  if (old) old.remove();
}
function recordSeen(messageId, slot, nickname) {
  if (!messageId) return;
  if (!seenBy.has(messageId)) seenBy.set(messageId, new Map());
  seenBy.get(messageId).set(slot || nickname || 'peer', nickname || 'Partner');
  showSeen(messageId);
}
function showSeen(messageId) {
  if (!myLatestMsgId) return;
  const entry = msgRegistry.get(myLatestMsgId);
  if (!entry) return;
  // Anyone whose seen pointer is at/after my latest message counts.
  const names = new Map();
  for (const [mid, people] of seenBy) {
    const seenEntry = msgRegistry.get(mid);
    const seenTs = seenEntry ? seenEntry.ts : null;
    if (mid === myLatestMsgId || (seenTs !== null && seenTs >= entry.ts)) {
      for (const [slot, name] of people) names.set(slot, name);
    }
  }
  if (!names.size) return;
  clearSeenLabel();
  const label = document.createElement('div');
  label.className = 'seen-label';
  const nameList = [...names.values()];
  label.title = 'Seen by ' + nameList.join(', ');
  const seenAvatar = document.createElement('span');
  seenAvatar.className = 'seen-avatar';
  seenAvatar.textContent = initialOf(nameList[0]);
  const text = isGroupChat()
    ? 'Seen by ' + nameList.length
    : 'Seen';
  label.append(seenAvatar, document.createTextNode(text));
  entry.wrap.appendChild(label);
  const box = $('messages');
  box.scrollTop = box.scrollHeight;
}
function maybeSendSeen(messageId) {
  if (!socket || !currentConv || !messageId) return;
  if (document.visibilityState !== 'visible') return;
  if (lastSeenSentId === messageId) return;
  lastSeenSentId = messageId;
  socket.emit('seen', { channelId: currentConv.channelId, messageId });
}
function resetInteractions() {
  msgRegistry = new Map();
  replyTarget = null;
  menuTargetId = null;
  myLatestMsgId = null;
  lastPeerMsgId = null;
  lastSeenSentId = null;
  lastDividerTs = 0;
  seenBy = new Map();
  for (const t of typers.values()) clearTimeout(t.timer);
  typers = new Map();
  clearReplyTarget();
  closeMsgMenu();
}

function clearTyper(key) {
  if (!key) return;
  const t = typers.get(key);
  if (t) { clearTimeout(t.timer); typers.delete(key); }
  renderTyping();
}
function renderTyping() {
  const row = $('typingRow');
  if (!row) return;
  const names = [...typers.values()].map((t) => t.nickname);
  row.hidden = names.length === 0;
  if (!names.length) return;
  const label = names.length === 1
    ? names[0] + ' is typing…'
    : names.length === 2
      ? names[0] + ' and ' + names[1] + ' are typing…'
      : names[0] + ' and ' + (names.length - 1) + ' others are typing…';
  const labelEl = $('typingLabel');
  if (labelEl) labelEl.textContent = label;
  row.setAttribute('aria-label', label);
  $('typingAvatar').textContent = initialOf(names[0]);
}
function renderHistoryMessage(m) {
  const side = m.mine ? 'me' : 'peer';
  const opts = { id: m.id, replyTo: m.replyTo, reactions: m.reactions, ts: m.ts, senderName: m.fromNickname, senderSlot: m.fromSlot, meta: m.meta };
  if ((m.kind === 'sticker' || m.kind === 'gif') && m.meta) {
    addStickerMessage(m.kind, m.meta.stickerId, side, opts);
  } else if (m.kind === 'video' && m.data) {
    const url = URL.createObjectURL(new Blob([m.data], { type: m.mime || 'video/webm' }));
    addVideoMessage(url, m.duration || 0, side, opts);
  } else if (m.kind === 'image' && m.data) {
    const url = URL.createObjectURL(new Blob([m.data], { type: m.mime || 'image/jpeg' }));
    addImageMessage(url, side, opts);
  } else if (m.kind === 'voice' && m.data) {
    const url = URL.createObjectURL(new Blob([m.data], { type: m.mime || 'audio/webm' }));
    addVoiceMessage(url, m.duration || 0, side, opts);
  } else {
    addMessage(m.text || '', side, opts);
  }
}

function updateChatHeader() {
  if (!currentConv) return;
  const nameEl = $('peerName');
  const statusEl = $('peerStatus');
  const avatarEl = $('peerAvatar');
  const dotEl = $('peerOnlineDot');
  if (currentConv.mode === 'live') {
    nameEl.textContent = currentConv.peerName;
    statusEl.textContent = 'Active now';
    avatarEl.textContent = initialOf(currentConv.peerName);
    dotEl.classList.remove('hidden');
  } else if (currentConv.memberCount > 2) {
    nameEl.textContent = 'Group chat';
    statusEl.textContent = currentConv.memberCount + ' members · ' +
      currentConv.onlineCount + ' online';
    avatarEl.textContent = String(currentConv.memberCount);
    avatarEl.title = currentConv.members
      .map((m) => m.nickname + (m.me ? ' (you)' : '')).join(', ');
    dotEl.classList.toggle('hidden', currentConv.onlineCount < 2);
  } else if (currentConv.memberCount === 2) {
    nameEl.textContent = currentConv.peerName;
    statusEl.textContent = currentConv.peerOnline
      ? 'Active now' : 'Offline — messages are saved';
    avatarEl.textContent = initialOf(currentConv.peerName);
    dotEl.classList.toggle('hidden', !currentConv.peerOnline);
  } else {
    nameEl.textContent = 'Group chat';
    statusEl.textContent = '1 member · share the UID';
    avatarEl.textContent = '1';
    dotEl.classList.add('hidden');
  }
  $('typingAvatar').textContent = avatarEl.textContent;
  updateConsentUI();
}
function applyMembers(data) {
  if (!currentConv || !data) return;
  if (Array.isArray(data.members)) currentConv.members = data.members;
  if (typeof data.memberCount === 'number') currentConv.memberCount = data.memberCount;
  if (typeof data.onlineCount === 'number') currentConv.onlineCount = data.onlineCount;
  currentConv.isGroup = currentConv.memberCount > 2;
  currentConv.peerJoined = currentConv.memberCount > 1;
  const solePeer = currentConv.members.filter((m) => !m.me);
  if (currentConv.memberCount === 2 && solePeer.length === 1) {
    currentConv.peerName = solePeer[0].nickname;
    currentConv.peerOnline = Boolean(solePeer[0].online);
  }
  updateChatHeader();
}
function enterChat(res, opts = {}) {
  currentConv = {
    channelId: res.channelId,
    peerName: res.peerNickname || (res.mode === 'room' ? 'Group chat' : 'Stranger'),
    mode: res.mode,
    uid: res.uid || null,
    blocked: Boolean(res.blocked),
    blockedSlots: new Set(res.blockedSlots || []),
    peerJoined: res.mode === 'live' ? true : Boolean(res.peerJoined),
    peerOnline: Boolean(res.peerOnline),
    members: res.members || [],
    memberCount: typeof res.memberCount === 'number'
      ? res.memberCount : (res.mode === 'live' ? 2 : 1),
    onlineCount: typeof res.onlineCount === 'number' ? res.onlineCount : 1,
    maxMembers: res.maxMembers || 20,
    isGroup: Boolean(res.isGroup),
  };
  inChat = true;
  resetInteractions();
  if (!opts.preserveIncomingCall) teardownCall(false);
  clearPendingImage();
  cancelRecording();
  closeVideoRecorder();
  $('messages').innerHTML = '';
  $('typingRow').hidden = true;
  $('nextBtn').classList.toggle('hidden', res.mode !== 'live');
  $('uidBar').classList.toggle('hidden', res.mode !== 'room');
  if (res.mode === 'room') $('uidBarText').textContent = res.uid;
  myConsent = Boolean(res.consent && res.consent.you);
  peerConsent = Boolean(res.consent && res.consent.peer);
  updateChatHeader();
  updateBlockedBar();
  showScreen('chat');
  for (const m of res.messages || []) renderHistoryMessage(m);
  for (const seen of res.seenState || []) {
    if (!seen.me) recordSeen(seen.messageId, seen.slot, seen.nickname);
  }
  if (res.peerSeenMessageId && !(res.seenState || []).length) {
    recordSeen(res.peerSeenMessageId, 'peer', currentConv.peerName);
  }
  if (lastPeerMsgId) maybeSendSeen(lastPeerMsgId);
  const box = $('messages');
  box.scrollTop = box.scrollHeight;
  if (res.mode === 'room' && currentConv.memberCount === 1) {
    addMessage('Share this UID with your people — anyone who enters it joins this group (up to 20).', 'system');
  }
}
function updateBlockedBar() {
  const blocked = Boolean(currentConv && currentConv.blocked && !isGroupChat());
  $('blockedBar').classList.toggle('hidden', !blocked);
  $('messageInput').disabled = blocked;
  $('sendBtn').disabled = blocked;
  $('unblockBtn').classList.toggle('hidden',
    !(blocked && currentConv && currentConv.mode === 'room'));
  updateConsentUI();
}
function backHome() {
  teardownCall(true);
  cancelRecording();
  closeVideoRecorder();
  clearPendingImage();
  if (socket && currentConv) {
    socket.emit(currentConv.mode === 'live' ? 'live_leave' : 'room_leave', {});
  } else if (socket) {
    socket.emit('live_leave', {});
  }
  inChat = false;
  currentConv = null;
  resetInteractions();
  renderRecentUids();
  showScreen('home');
}

/* ---------------- image / voice messages ---------------- */
function addImageMessage(url, kind, opts = {}) {
  const div = document.createElement('div');
  div.className = 'msg image-msg ' + kind;
  appendQuote(div, opts.replyTo);
  const img = document.createElement('img');
  img.src = url;
  img.alt = kind === 'me' ? 'Image you sent' : 'Image you received';
  img.loading = 'lazy';
  img.addEventListener('click', () => window.open(url, '_blank'));
  div.appendChild(img);
  return wrapMessage(div, { ...opts, side: kind, snippet: '[image]' });
}
async function prepareImage(file) {
  if (file.type === 'image/gif' && file.size <= 5 * 1024 * 1024) return file;
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const w = Math.round(bitmap.width * scale);
  const h = Math.round(bitmap.height * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  canvas.getContext('2d').drawImage(bitmap, 0, 0, w, h);
  if (bitmap.close) bitmap.close();
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
}
function clearPendingImage() {
  if (pendingImage) URL.revokeObjectURL(pendingImage.url);
  pendingImage = null;
  const bar = $('imagePreviewBar');
  if (bar) bar.classList.add('hidden');
}
async function onImagePicked(file) {
  if (!file || !inChat) return;
  if (!/^image\/(jpeg|png|webp|gif)$/.test(file.type)) { toast(STR.mediaInvalid); return; }
  try {
    const blob = await prepareImage(file);
    if (!blob) { toast(STR.mediaFailed); return; }
    if (blob.size > 5 * 1024 * 1024) { toast(STR.mediaTooLarge); return; }
    clearPendingImage();
    pendingImage = { blob, url: URL.createObjectURL(blob) };
    $('imagePreviewImg').src = pendingImage.url;
    $('imagePreviewBar').classList.remove('hidden');
  } catch { toast(STR.mediaFailed); }
}
async function sendPendingImage() {
  if (!pendingImage || !socket || !currentConv) return;
  const { blob, url } = pendingImage;
  pendingImage = null;
  $('imagePreviewBar').classList.add('hidden');
  const data = await blob.arrayBuffer();
  socket.emit('image',
    { channelId: currentConv.channelId, data, ...replyPayload() }, (res) => {
      if (res && res.ok) {
        addImageMessage(url, 'me', { id: res.id, replyTo: res.replyTo });
        clearReplyTarget();
      } else {
        URL.revokeObjectURL(url);
        toast(res && res.error === 'too_large' ? STR.mediaTooLarge
          : res && res.error === 'rate_limited' ? STR.slowDown : STR.mediaFailed);
      }
    });
}
/* ---- sticker / GIF (built-in animated set) ---- */
function stickerEmoji(kind, stickerId) {
  const list = kind === 'gif' ? GIFS : STICKERS;
  const found = list.find((x) => x[0] === stickerId);
  return found ? found[1] : '❤️';
}
function addStickerMessage(kind, stickerId, side, opts = {}) {
  const div = document.createElement('div');
  div.className = 'msg sticker-msg ' + side + (kind === 'gif' ? ' gif-msg' : '');
  appendQuote(div, opts.replyTo);
  const art = document.createElement('span');
  art.className = 'sticker-art' + (kind === 'gif' ? ' gif-anim gif-' + stickerId : '');
  art.textContent = stickerEmoji(kind, stickerId);
  div.appendChild(art);
  if (kind === 'gif') {
    const tag = document.createElement('span');
    tag.className = 'gif-tag'; tag.textContent = 'GIF';
    div.appendChild(tag);
  }
  return wrapMessage(div, { ...opts, side, msgKind: kind,
    snippet: kind === 'gif' ? '[GIF]' : '[sticker]' });
}
function sendSticker(kind, stickerId) {
  if (!socket || !currentConv) return;
  socket.emit('sticker',
    { channelId: currentConv.channelId, kind, stickerId, ...replyPayload() },
    (res) => {
      if (res && res.ok) {
        addStickerMessage(kind, stickerId, 'me', { id: res.id, replyTo: res.replyTo });
        clearReplyTarget();
      } else toast(res && res.error === 'rate_limited' ? STR.slowDown : STR.mediaFailed);
    });
}

/* ---- video message (record with camera, max 60s / 8 MB) ---- */
function addVideoMessage(url, duration, kind, opts = {}) {
  const div = document.createElement('div');
  div.className = 'msg video-msg ' + kind;
  appendQuote(div, opts.replyTo);
  const video = document.createElement('video');
  video.src = url;
  video.controls = true;
  video.playsInline = true;
  video.preload = 'metadata';
  video.setAttribute('aria-label',
    kind === 'me' ? 'Video message you sent' : 'Video message you received');
  div.appendChild(video);
  if (duration) {
    const badge = document.createElement('span');
    badge.className = 'video-duration';
    badge.textContent = '🎥 ' + fmtDur(duration);
    div.appendChild(badge);
  }
  return wrapMessage(div, { ...opts, side: kind, msgKind: 'video',
    snippet: '[video message]' });
}
function setVideoPanelState(state) {
  // state: 'live' (camera preview) | 'recording' | 'preview' (recorded)
  $('videoRecordBtn').classList.toggle('hidden', state !== 'live');
  $('videoStopBtn').classList.toggle('hidden', state !== 'recording');
  $('videoRetakeBtn').classList.toggle('hidden', state !== 'preview');
  $('videoSendBtn').classList.toggle('hidden', state !== 'preview');
  $('videoRecDot').classList.toggle('hidden', state !== 'recording');
  $('videoPanelHint').textContent = state === 'recording'
    ? 'Recording… tap Stop when you are done.'
    : state === 'preview'
      ? 'Preview your video message, then send or retake.'
      : 'Video message — up to 60 seconds, max 8 MB.';
}
function stopVideoStream() {
  if (videoStream) videoStream.getTracks().forEach((t) => t.stop());
  videoStream = null;
  clearInterval(videoTimerInt);
  videoTimerInt = null;
}
function closeVideoRecorder() {
  if (videoRecorder && videoRecorder.state !== 'inactive') {
    videoRecorder.onstop = null;
    try { videoRecorder.stop(); } catch { /* already stopped */ }
  }
  videoRecorder = null;
  videoChunks = [];
  stopVideoStream();
  if (pendingVideo) URL.revokeObjectURL(pendingVideo.url);
  pendingVideo = null;
  const panel = $('videoPanel');
  if (panel) panel.classList.add('hidden');
  const preview = $('videoPreview');
  if (preview) { preview.pause(); preview.removeAttribute('src'); preview.srcObject = null; }
}
async function openVideoRecorder() {
  if (!inChat || videoStream || pendingVideo) return;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia ||
      !window.MediaRecorder) { toast(STR.cameraDenied); return; }
  try {
    videoStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: true,
    });
  } catch (err) {
    // Some devices/browsers refuse audio+video together: try video only.
    try {
      videoStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } },
      });
    } catch {
      toast(err && err.name === 'NotFoundError' ? STR.cameraNotFound : STR.cameraDenied, 5000);
      return;
    }
  }
  const preview = $('videoPreview');
  preview.removeAttribute('src');
  preview.srcObject = videoStream;
  preview.muted = true;
  preview.controls = false;
  preview.classList.add('mirrored');
  preview.play().catch(() => {});
  $('videoTimer').textContent = '0:00 / 1:00';
  $('videoPanel').classList.remove('hidden');
  setVideoPanelState('live');
}
function startVideoRecording() {
  if (!videoStream || videoRecorder) return;
  const mime = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus',
    'video/webm', 'video/mp4'].find((m) => MediaRecorder.isTypeSupported(m));
  try {
    videoRecorder = new MediaRecorder(videoStream, {
      ...(mime ? { mimeType: mime } : {}),
      videoBitsPerSecond: 800000, audioBitsPerSecond: 64000,
    });
  } catch { toast(STR.cameraDenied); return; }
  videoChunks = [];
  let bytes = 0;
  videoRecorder.ondataavailable = (e) => {
    if (!e.data.size) return;
    videoChunks.push(e.data);
    bytes += e.data.size;
    if (bytes > MAX_VIDEO_BYTES) stopVideoRecording();
  };
  videoRecorder.start(250);
  videoStartedAt = Date.now();
  setVideoPanelState('recording');
  clearInterval(videoTimerInt);
  videoTimerInt = setInterval(() => {
    const sec = (Date.now() - videoStartedAt) / 1000;
    $('videoTimer').textContent = fmtDur(sec) + ' / 1:00';
    if (sec >= MAX_VIDEO_SECONDS) stopVideoRecording();
  }, 200);
}
function stopVideoRecording() {
  if (!videoRecorder || videoRecorder.state === 'inactive') return;
  const rec = videoRecorder;
  const duration = Math.max(1, Math.min(MAX_VIDEO_SECONDS,
    Math.round((Date.now() - videoStartedAt) / 1000)));
  videoRecorder = null;
  rec.onstop = () => {
    stopVideoStream();
    const blob = new Blob(videoChunks, { type: rec.mimeType || 'video/webm' });
    videoChunks = [];
    if (!blob.size) { closeVideoRecorder(); toast(STR.mediaFailed); return; }
    if (blob.size > MAX_VIDEO_BYTES) {
      closeVideoRecorder(); toast(STR.videoTooLarge, 5000); return;
    }
    pendingVideo = { blob, url: URL.createObjectURL(blob), duration };
    const preview = $('videoPreview');
    preview.srcObject = null;
    preview.src = pendingVideo.url;
    preview.muted = false;
    preview.controls = true;
    preview.classList.remove('mirrored');
    $('videoTimer').textContent = fmtDur(duration);
    setVideoPanelState('preview');
  };
  try { rec.stop(); } catch { stopVideoStream(); }
}
async function retakeVideo() {
  if (pendingVideo) URL.revokeObjectURL(pendingVideo.url);
  pendingVideo = null;
  await openVideoRecorder();
}
async function sendPendingVideo() {
  if (!pendingVideo || !socket || !currentConv) return;
  const { blob, url, duration } = pendingVideo;
  pendingVideo = null;
  $('videoPanel').classList.add('hidden');
  const preview = $('videoPreview');
  preview.pause(); preview.removeAttribute('src');
  const data = await blob.arrayBuffer();
  socket.emit('video',
    { channelId: currentConv.channelId, data, duration, ...replyPayload() },
    (res) => {
      if (res && res.ok) {
        addVideoMessage(url, duration, 'me', { id: res.id, replyTo: res.replyTo });
        clearReplyTarget();
      } else {
        URL.revokeObjectURL(url);
        toast(res && res.error === 'too_large' ? STR.videoTooLarge
          : res && res.error === 'rate_limited' ? STR.slowDown : STR.mediaFailed, 5000);
      }
    });
}
function addVoiceMessage(url, duration, kind, opts = {}) {
  const div = document.createElement('div');
  div.className = 'msg voice-msg ' + kind;
  appendQuote(div, opts.replyTo);
  const row = document.createElement('div');
  row.className = 'voice-row';
  const audio = new Audio(url);
  audio.preload = 'metadata';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'voice-play';
  btn.textContent = '▶';
  btn.setAttribute('aria-label', 'Play voice message');
  const track = document.createElement('div');
  track.className = 'voice-track';
  const fill = document.createElement('div');
  fill.className = 'voice-fill';
  track.appendChild(fill);
  const time = document.createElement('span');
  time.className = 'voice-time';
  time.textContent = fmtDur(duration);
  btn.addEventListener('click', () => {
    if (audio.paused) { audio.play().catch(() => {}); btn.textContent = '❚❚'; }
    else { audio.pause(); btn.textContent = '▶'; }
  });
  audio.addEventListener('timeupdate', () => {
    const total = audio.duration && isFinite(audio.duration) ? audio.duration : duration;
    if (total > 0) fill.style.width = Math.min(100, (audio.currentTime / total) * 100) + '%';
    time.textContent = fmtDur(audio.currentTime) + ' / ' + fmtDur(total);
  });
  audio.addEventListener('ended', () => { btn.textContent = '▶'; fill.style.width = '0'; });
  row.append(btn, track, time);
  div.appendChild(row);
  return wrapMessage(div, { ...opts, side: kind, snippet: '[voice message]' });
}
async function startRecording() {
  if (!inChat || recorder) return;
  if (!navigator.mediaDevices || !window.MediaRecorder) { toast(STR.micDenied); return; }
  try {
    recordStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch { toast(STR.micDenied); return; }
  const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4']
    .find((m) => MediaRecorder.isTypeSupported(m));
  recorder = new MediaRecorder(recordStream, mime ? { mimeType: mime } : undefined);
  recordChunks = [];
  recorder.ondataavailable = (e) => { if (e.data.size) recordChunks.push(e.data); };
  recorder.start(250);
  recordStartedAt = Date.now();
  $('recordTimer').textContent = '0:00';
  $('recordBar').classList.remove('hidden');
  clearInterval(recordTimerInt);
  recordTimerInt = setInterval(() => {
    const sec = (Date.now() - recordStartedAt) / 1000;
    $('recordTimer').textContent = fmtDur(sec);
    if (sec >= 120) finishRecording(true);
  }, 250);
}
function stopRecorderTracks() {
  if (recordStream) recordStream.getTracks().forEach((t) => t.stop());
  recordStream = null;
  clearInterval(recordTimerInt);
  recordTimerInt = null;
  const bar = $('recordBar');
  if (bar) bar.classList.add('hidden');
}
function cancelRecording() {
  if (recorder && recorder.state !== 'inactive') {
    recorder.onstop = null;
    try { recorder.stop(); } catch { /* already stopped */ }
  }
  recorder = null;
  recordChunks = [];
  stopRecorderTracks();
}
function finishRecording(send) {
  if (!recorder) return;
  const rec = recorder;
  const duration = Math.min(120, Math.round((Date.now() - recordStartedAt) / 1000));
  recorder = null;
  rec.onstop = async () => {
    stopRecorderTracks();
    if (!send || !currentConv) { recordChunks = []; return; }
    const blob = new Blob(recordChunks, { type: rec.mimeType || 'audio/webm' });
    recordChunks = [];
    if (blob.size === 0 || duration < 1) return;
    if (blob.size > 5 * 1024 * 1024) { toast(STR.mediaTooLarge); return; }
    const url = URL.createObjectURL(blob);
    const data = await blob.arrayBuffer();
    socket.emit('voice',
      { channelId: currentConv.channelId, data, duration, ...replyPayload() },
      (res) => {
        if (res && res.ok) {
          addVoiceMessage(url, duration, 'me', { id: res.id, replyTo: res.replyTo });
          clearReplyTarget();
        } else {
          URL.revokeObjectURL(url);
          toast(res && res.error === 'rate_limited' ? STR.slowDown : STR.mediaFailed);
        }
      });
  };
  try { rec.stop(); } catch { stopRecorderTracks(); }
}

/* ---------------- audio call (mutual consent per conversation) ---------------- */
/* Multiple STUN + a TURN relay fallback: a single STUN server cannot
   connect calls across mobile-carrier NAT (CGNAT, common in BD), which
   made calls ring forever / never connect. Open Relay is a free public
   TURN service; at production scale Soulmate should run its own TURN. */
const RTC_CONFIG = {
  iceServers: [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302',
             'stun:stun2.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] },
    { urls: ['turn:openrelay.metered.ca:80', 'turn:openrelay.metered.ca:443',
             'turn:openrelay.metered.ca:443?transport=tcp'],
      username: 'openrelayproject', credential: 'openrelayproject' },
  ],
  iceCandidatePoolSize: 4,
};
function updateConsentUI() {
  const toggle = $('callConsentToggle');
  if (toggle) toggle.checked = myConsent;
  const group = isGroupChat();
  const both = myConsent && peerConsent && !group;
  const btn = $('callBtn');
  btn.disabled = false; // a disabled button swallows taps silently;
  // keep it tappable so startCall() can explain what is missing.
  btn.classList.toggle('not-ready',
    !both || callState !== 'idle' || !inChat ||
    Boolean(currentConv && currentConv.blocked));
  btn.setAttribute('aria-disabled', String(btn.classList.contains('not-ready')));
  const status = $('callConsentStatus');
  status.textContent = group ? '2-person only'
    : both ? 'Call ready'
    : myConsent ? 'Waiting…'
    : peerConsent ? 'Partner on'
    : 'Call off';
  const pill = $('consentPill');
  if (pill) {
    pill.dataset.state = both ? 'both' : myConsent ? 'you' : peerConsent ? 'peer' : 'off';
    pill.title = group ? STR.groupCall
      : both ? STR.consentBoth
      : myConsent ? STR.consentYou
      : peerConsent ? STR.consentPeer
      : STR.consentNone;
  }
}
function showCallBar(text, actions) {
  $('callBarText').textContent = text;
  $('callAcceptBtn').classList.toggle('hidden', !actions.includes('accept'));
  $('callDeclineBtn').classList.toggle('hidden', !actions.includes('decline'));
  $('callMuteBtn').classList.toggle('hidden', !actions.includes('mute'));
  $('callEndBtn').classList.toggle('hidden', !actions.includes('end'));
  $('callBar').classList.remove('hidden');
}
function hideCallBar() { const b = $('callBar'); if (b) b.classList.add('hidden'); }
function clearCallTimeout() {
  if (callTimeoutInt) { clearTimeout(callTimeoutInt); callTimeoutInt = null; }
}
function armCallTimeout(ms, message) {
  clearCallTimeout();
  callTimeoutInt = setTimeout(() => {
    if (callState !== 'idle' && !callConnected) endCallLocal(message, true);
  }, ms);
}
function stopRinging() {
  if (ringInt) { clearInterval(ringInt); ringInt = null; }
  if (navigator.vibrate) { try { navigator.vibrate(0); } catch { /* noop */ } }
}
function startRinging() {
  stopRinging();
  const buzz = () => { if (navigator.vibrate) { try { navigator.vibrate([350, 180, 350]); } catch { /* noop */ } } };
  buzz();
  ringInt = setInterval(buzz, 2400);
}
/* Incoming call: compact top banner shown from ANY screen. The pending
   call is stored independent of currentConv — previously call_incoming
   was dropped unless the callee was already inside that exact chat,
   so Accept/Reject never appeared and the call never connected. */
function showIncomingBanner(from) {
  const name = from || 'Partner';
  $('incomingCallName').textContent = name;
  $('incomingCallAvatar').textContent = ([...name][0] || 'S').toUpperCase();
  $('incomingCallBanner').classList.remove('hidden');
}
function hideIncomingBanner() {
  const b = $('incomingCallBanner');
  if (b) b.classList.add('hidden');
}
function showIncomingCall(data) {
  if (!data || !data.channelId || !data.sdp) return;
  if (callState !== 'idle') {
    // Busy (or already ringing): decline THIS channel, wherever we are.
    if (socket) socket.emit('call_decline', { channelId: data.channelId });
    return;
  }
  pendingIncoming = {
    channelId: data.channelId,
    from: data.from || 'Partner',
    sdp: data.sdp,
    mode: data.mode || (data.channelId.startsWith('room:') ? 'room' : 'live'),
    uid: data.uid || (data.channelId.startsWith('room:')
      ? data.channelId.slice(5) : null),
  };
  incomingOffer = data.sdp;
  activeCallChannelId = data.channelId;
  callState = 'incoming';
  showIncomingBanner(pendingIncoming.from);
  startRinging();
  armCallTimeout(45000, STR.callNoAnswer);
  updateConsentUI();
}
function dismissIncomingCall(message) {
  // Caller hung up / call taken elsewhere while ringing: banner goes away.
  if (!pendingIncoming && callState !== 'incoming') return false;
  pendingIncoming = null;
  incomingOffer = null;
  activeCallChannelId = null;
  hideIncomingBanner();
  teardownCall(false);
  if (message) toast(message, 2600);
  return true;
}
function emitAck(event, payload) {
  return new Promise((resolve) => {
    if (!socket) return resolve({ ok: false, error: 'no_socket' });
    const timer = setTimeout(() => resolve({ ok: false, error: 'timeout' }), 15000);
    socket.emit(event, payload, (res) => {
      clearTimeout(timer);
      resolve(res || { ok: false });
    });
  });
}
function micErrorMessage(err) {
  if (!window.isSecureContext) return STR.micInsecure;
  const name = err && err.name;
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return STR.micNotFound;
  return STR.micDenied;
}
function flushPendingIce() {
  const queued = pendingIce;
  pendingIce = [];
  for (const c of queued) pc.addIceCandidate(c).catch(() => {});
}
async function openPeerConnection() {
  localStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  pc = new RTCPeerConnection(RTC_CONFIG);
  for (const track of localStream.getTracks()) pc.addTrack(track, localStream);
  if (!remoteAudio) {
    remoteAudio = new Audio();
    remoteAudio.autoplay = true;
  }
  pc.ontrack = (e) => { remoteAudio.srcObject = e.streams[0]; remoteAudio.play().catch(() => {}); };
  pc.onicecandidate = (e) => {
    const channelId = activeCallChannelId ||
      (currentConv && currentConv.channelId);
    if (e.candidate && socket && channelId) {
      socket.emit('call_ice',
        { channelId, candidate: e.candidate.toJSON() });
    }
  };
  const onConnState = () => {
    if (!pc) return;
    const st = pc.connectionState || pc.iceConnectionState;
    if (st === 'connected' || st === 'completed') {
      if (!callConnected && callState !== 'idle') { callConnected = true; setCallActive(); }
    } else if (st === 'failed') {
      if (callState !== 'idle') endCallLocal(STR.callFailed, true);
    } else if (st === 'disconnected') {
      if (callState === 'active') showCallBar('Connection unstable…', ['mute', 'end']);
    } else if (st === 'closed') {
      if (callState === 'active' || callState === 'outgoing') endCallLocal(STR.callEnded, true);
    }
  };
  pc.onconnectionstatechange = onConnState;
  pc.oniceconnectionstatechange = onConnState;
  return pc;
}
function teardownCall(notifyServer) {
  const notifyChannelId = activeCallChannelId ||
    (pendingIncoming && pendingIncoming.channelId) ||
    (currentConv && currentConv.channelId);
  if (notifyServer && socket && notifyChannelId && callState !== 'idle') {
    socket.emit('call_end', { channelId: notifyChannelId });
  }
  if (pc) { try { pc.close(); } catch { /* noop */ } pc = null; }
  if (localStream) { localStream.getTracks().forEach((t) => t.stop()); localStream = null; }
  if (remoteAudio) remoteAudio.srcObject = null;
  pendingIce = [];
  incomingOffer = null;
  pendingIncoming = null;
  activeCallChannelId = null;
  hideIncomingBanner();
  callConnected = false;
  clearCallTimeout();
  stopRinging();
  const bar = $('callBar');
  if (bar) bar.classList.remove('incoming');
  callState = 'idle';
  callMuted = false;
  clearInterval(callTimerInt);
  callTimerInt = null;
  hideCallBar();
  if ($('callBtn')) updateConsentUI();
}
function endCallLocal(message, notifyServer = false) {
  const wasInCall = callState !== 'idle';
  teardownCall(notifyServer);
  if (wasInCall && message) toast(message, 2600);
}
function setCallActive() {
  clearCallTimeout();
  stopRinging();
  const bar = $('callBar');
  if (bar) bar.classList.remove('incoming');
  if (callState === 'active' && callTimerInt) return;
  callState = 'active';
  callStartedAt = Date.now();
  const tick = () => showCallBar(
    STR.callActive(fmtDur((Date.now() - callStartedAt) / 1000)), ['mute', 'end']);
  tick();
  clearInterval(callTimerInt);
  callTimerInt = setInterval(tick, 1000);
  $('callMuteBtn').textContent = callMuted ? 'Unmute' : 'Mute';
  updateConsentUI();
}
async function startCall() {
  if (!inChat || !currentConv || callState !== 'idle') return;
  if (isGroupChat()) { toast(STR.groupCall); return; }
  if (currentConv.blocked) { toast(STR.blockedBar); return; }
  if (!myConsent && !peerConsent) { toast(STR.consentNone); return; }
  if (!myConsent) { toast(STR.consentPeer); return; }
  if (!peerConsent) { toast(STR.consentYou); return; }
  if (!window.isSecureContext) { toast(STR.micInsecure); return; }
  if (!navigator.mediaDevices || !window.RTCPeerConnection) { toast(STR.micDenied); return; }
  callState = 'outgoing';
  activeCallChannelId = currentConv.channelId;
  showCallBar(STR.callOutgoing, ['end']);
  updateConsentUI();
  try {
    await openPeerConnection();
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    socket.emit('call_offer',
      { channelId: currentConv.channelId, sdp: pc.localDescription }, (res) => {
        if (!res || !res.ok) {
          endCallLocal(res && res.error === 'busy' ? STR.callBusy
            : res && res.error === 'peer_offline' || res && res.error === 'no_partner'
              ? STR.callOffline
            : res && res.error === 'group_call' ? STR.groupCall
            : res && res.error === 'consent_required' ? STR.consentNone
            : STR.callFailed);
        } else {
          showCallBar(STR.callRinging, ['end']);
          armCallTimeout(40000, STR.callNoAnswer);
        }
      });
  } catch (err) {
    endCallLocal(micErrorMessage(err));
  }
}
async function acceptCall() {
  if (callState !== 'incoming' || !pendingIncoming) return;
  const pending = pendingIncoming;
  hideIncomingBanner();
  stopRinging();
  try {
    // Accept from ANY screen: first join/open that exact channel
    // (UID room re-entry, or re-attach to the live pair), then answer.
    if (!currentConv || currentConv.channelId !== pending.channelId) {
      showCallBar(STR.callConnecting, ['end']);
      const res = await emitAck('call_rejoin', { channelId: pending.channelId });
      if (callState !== 'incoming' || pendingIncoming !== pending) return;
      if (!res || !res.ok) {
        if (socket) socket.emit('call_decline', { channelId: pending.channelId });
        endCallLocal(STR.callEnded);
        return;
      }
      if (!res.alreadyInChat) {
        enterChat(res, { preserveIncomingCall: true });
        pendingIncoming = pending;      // enterChat may reset call UI state
        incomingOffer = pending.sdp;
        activeCallChannelId = pending.channelId;
        callState = 'incoming';
      }
    }
    await openPeerConnection();
    if (callState !== 'incoming' || pendingIncoming !== pending) return;
    await pc.setRemoteDescription(pending.sdp);
    flushPendingIce();
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    pendingIncoming = null;
    incomingOffer = null;
    callState = 'connecting';
    showCallBar(STR.callConnecting, ['end']);
    socket.emit('call_answer',
      { channelId: pending.channelId, sdp: pc.localDescription }, (res) => {
        if (res && res.ok) armCallTimeout(30000, STR.callFailed);
        else endCallLocal(STR.callFailed);
      });
  } catch (err) {
    if (socket) socket.emit('call_decline', { channelId: pending.channelId });
    endCallLocal(micErrorMessage(err));
  }
}
function declineCall() {
  const channelId = (pendingIncoming && pendingIncoming.channelId) ||
    activeCallChannelId || (currentConv && currentConv.channelId);
  if (socket && channelId) socket.emit('call_decline', { channelId });
  endCallLocal(null);
}

/* ---------------- restricted + Help Center ---------------- */
function addHelpMessage(msg) {
  const box = $('helpMessages');
  const div = document.createElement('div');
  div.className = 'msg ' + (msg.from === 'admin' ? 'peer' : 'me');
  div.textContent = msg.text;
  box.appendChild(div);
  box.scrollTop = box.scrollHeight;
}
function renderHelpMessages(messages) {
  $('helpMessages').innerHTML = '';
  for (const m of messages || []) addHelpMessage(m);
}
function showRestricted(helpMessages) {
  restricted = true;
  inChat = false;
  currentConv = null;
  teardownCall(false);
  cancelRecording();
  closeVideoRecorder();
  if (Array.isArray(helpMessages)) renderHelpMessages(helpMessages);
  if (helpMessages && helpMessages.length) $('helpPanel').classList.remove('hidden');
  showScreen('restricted');
}

/* ---------------- socket ---------------- */
let socketScriptPromise = null;
function loadSocketScript() {
  if (typeof io !== 'undefined') return Promise.resolve(true);
  if (!socketScriptPromise) {
    socketScriptPromise = new Promise((resolve) => {
      const tag = document.createElement('script');
      tag.src = '/socket.io/socket.io.js';
      tag.onload = () => resolve(typeof io !== 'undefined');
      tag.onerror = () => { socketScriptPromise = null; resolve(false); };
      document.head.appendChild(tag);
    });
  }
  return socketScriptPromise;
}
function ensureSocket() {
  if (socket) return socket;
  if (typeof io === 'undefined') return null; // caller retries via hello()
  socket = io({ transports: ['websocket', 'polling'], reconnectionAttempts: Infinity });

  // No public online count anywhere: the topbar shows a plain
  // "Live" indicator. Real counts are admin-only.
  socket.on('stats', () => {});
  socket.on('restricted', (data) => {
    showRestricted(data && data.helpMessages);
    toast(STR.restricted, 6000);
  });
  socket.on('unbanned', () => {
    restricted = false;
    toast(STR.unbanned, 5000);
    showScreen('home');

  });
  socket.on('help_message', (msg) => {
    if (!msg) return;
    addHelpMessage(msg);
    if (restricted) {
      $('helpPanel').classList.remove('hidden');
      toast(STR.helpReplied, 4000);
    }
  });
  socket.on('live_matched', (res) => {
    if (res && res.ok) enterChat(res);
  });
  socket.on('partner_left', ({ channelId } = {}) => {
    if (!currentConv || currentConv.channelId !== channelId) return;
    teardownCall(false);
    addMessage(STR.partnerLeft + ' Tap Next to meet someone new, or go back.', 'system');
    $('peerStatus').textContent = 'Disconnected';
    $('peerOnlineDot').classList.add('hidden');
    currentConv.blocked = true; // composer off until Next / back
    updateBlockedBar();
    $('blockedBar').classList.add('hidden');
  });
  socket.on('room_member_joined', (data) => {
    if (!currentConv || !data || currentConv.channelId !== data.channelId) return;
    applyMembers(data);
    if (data.nickname) addMessage(data.nickname + ' ' + STR.partnerJoined, 'system');
  });
  socket.on('room_members', (data) => {
    if (!currentConv || !data || currentConv.channelId !== data.channelId) return;
    applyMembers(data);
  });
  // Legacy event name from older cached clients/servers.
  socket.on('room_peer_joined', (data) => {
    if (!currentConv || !data || currentConv.channelId !== data.channelId) return;
    applyMembers(data);
    addMessage((data.nickname || data.peerNickname || 'Someone') + ' ' + STR.partnerJoined, 'system');
  });
  socket.on('room_reset', ({ channelId } = {}) => {
    if (currentConv && currentConv.channelId === channelId) {
      toast('The admin reset this UID chat. Enter the UID again to rejoin.', 6000);
      backHome();
    }
  });
  socket.on('blocked_state', (data = {}) => {
    const { channelId, blocked } = data;
    if (!currentConv || currentConv.channelId !== channelId) return;
    if (data.group || isGroupChat()) {
      if (data.bySlot) {
        if (blocked) currentConv.blockedSlots.add(data.bySlot);
        else currentConv.blockedSlots.delete(data.bySlot);
      }
      toast(blocked
        ? (data.byNickname || 'Someone') + ' blocked you in this group.'
        : 'Block removed in this group.');
      return;
    }
    currentConv.blocked = blocked;
    updateBlockedBar();
  });
  socket.on('block_removed', () => {
    if (currentConv && currentConv.mode === 'room') {
      currentConv.blocked = false;
      currentConv.blockedSlots = new Set();
      updateBlockedBar();
    }
  });

  const inThisChat = (msg) =>
    inChat && currentConv && msg && msg.channelId === currentConv.channelId;

  socket.on('message', (msg) => {
    if (!inThisChat(msg)) {
      if (msg && msg.channelId && msg.channelId.startsWith('room:')) {
        toast('New message in your UID chat ' + msg.channelId.slice(5), 4500);
      }
      return;
    }
    clearTyper(msg.fromSlot || msg.fromNickname);
    const opts = { id: msg.id, replyTo: msg.replyTo, ts: msg.ts, senderName: msg.fromNickname, senderSlot: msg.fromSlot, meta: msg.meta };
    if ((msg.kind === 'sticker' || msg.kind === 'gif') && msg.meta) {
      addStickerMessage(msg.kind, msg.meta.stickerId, 'peer', opts);
    } else {
      addMessage(msg.text, 'peer', opts);
    }
  });
  socket.on('image', (msg) => {
    if (!inThisChat(msg) || !msg.data) return;
    clearTyper(msg.fromSlot || msg.fromNickname);
    const url = URL.createObjectURL(new Blob([msg.data], { type: msg.mime || 'image/jpeg' }));
    addImageMessage(url, 'peer', { id: msg.id, replyTo: msg.replyTo, ts: msg.ts, senderName: msg.fromNickname, senderSlot: msg.fromSlot });

  });
  socket.on('video', (msg) => {
    if (!inThisChat(msg) || !msg.data) return;
    clearTyper(msg.fromSlot || msg.fromNickname);
    const url = URL.createObjectURL(new Blob([msg.data], { type: msg.mime || 'video/webm' }));
    addVideoMessage(url, msg.duration || 0, 'peer', { id: msg.id, replyTo: msg.replyTo, ts: msg.ts, senderName: msg.fromNickname, senderSlot: msg.fromSlot });
  });
  socket.on('voice', (msg) => {
    if (!inThisChat(msg) || !msg.data) return;
    clearTyper(msg.fromSlot || msg.fromNickname);
    const url = URL.createObjectURL(new Blob([msg.data], { type: msg.mime || 'audio/webm' }));
    addVoiceMessage(url, msg.duration || 0, 'peer', { id: msg.id, replyTo: msg.replyTo, ts: msg.ts, senderName: msg.fromNickname, senderSlot: msg.fromSlot });

  });
  socket.on('reaction', (event) => {
    if (!inThisChat(event)) return;
    applyReaction(event.messageId, event.emoji || null,
      event.slot, event.nickname, false);
  });
  socket.on('seen', (event) => {
    if (inThisChat(event)) recordSeen(event.messageId, event.slot, event.nickname);
  });
  socket.on('abuse_warning', (abuse) => showAbuseWarning(abuse));
  socket.on('typing', (event) => {
    if (!inThisChat(event)) return;
    const key = event.slot || event.nickname || 'peer';
    if (event.isTyping) {
      clearTimeout((typers.get(key) || {}).timer);
      typers.set(key, {
        nickname: event.nickname || currentConv.peerName,
        timer: setTimeout(() => clearTyper(key), 3500),
      });
    } else {
      clearTyper(key);
      return;
    }
    renderTyping();
  });

  socket.on('call_consent_state', (state) => {
    if (!inThisChat(state)) return;
    myConsent = Boolean(state.you);
    peerConsent = Boolean(state.peer);
    updateConsentUI();
  });
  socket.on('call_incoming', (data) => {
    // Ring on ANY screen — home, waiting, another chat, UID room.
    showIncomingCall(data);
  });
  socket.on('call_answered', async ({ sdp } = {}) => {
    if (callState !== 'outgoing' || !pc) return;
    try {
      await pc.setRemoteDescription(sdp);
      flushPendingIce();
      callState = 'connecting';
      showCallBar(STR.callConnecting, ['end']);
      armCallTimeout(30000, STR.callFailed);
      updateConsentUI();
    } catch { endCallLocal(STR.callFailed, true); }
  });
  socket.on('call_ice', async ({ channelId, candidate } = {}) => {
    if (!candidate) return;
    const expected = activeCallChannelId ||
      (pendingIncoming && pendingIncoming.channelId) ||
      (currentConv && currentConv.channelId);
    if (channelId && expected && channelId !== expected) return;
    if (pc && pc.remoteDescription) {
      try { await pc.addIceCandidate(candidate); } catch { /* stale */ }
    } else pendingIce.push(candidate);
  });
  socket.on('call_declined', ({ channelId } = {}) => {
    if (callState === 'outgoing' &&
        (!channelId || channelId === activeCallChannelId)) {
      endCallLocal(STR.callDeclined);
    }
  });
  socket.on('call_ended', ({ channelId, reason } = {}) => {
    // Caller cancelled while ringing -> dismiss the banner wherever we are.
    if (pendingIncoming &&
        (!channelId || channelId === pendingIncoming.channelId)) {
      dismissIncomingCall(
        reason === 'answered_elsewhere' || reason === 'declined_elsewhere'
          ? null : STR.callEnded);
      return;
    }
    if (callState !== 'idle' &&
        (!channelId || channelId === activeCallChannelId ||
         (currentConv && channelId === currentConv.channelId))) {
      endCallLocal(reason === 'consent_revoked' ? STR.callRevoked : STR.callEnded);
    }
  });
  socket.on('disconnect', () => {
    if (callState !== 'idle') endCallLocal(STR.callEnded);
  });
  socket.on('connect', () => { hello(); });
  socket.on('disconnect', () => { helloDone = false; });
  return socket;
}
function hello() {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (res) => { if (!settled) { settled = true; resolve(res); } };
    const timer = setTimeout(() => finish({ ok: false, error: 'timeout' }), 20000);
    const attempt = () => {
      ensureSocket();
      if (!socket) { clearTimeout(timer); finish({ ok: false, error: 'no_socket_lib' }); return; }
      const send = () => socket.emit('hello', { deviceId: deviceId() }, (res) => {
        clearTimeout(timer);
        if (!res || !res.ok) { finish(res || { ok: false }); return; }
        helloDone = true;
        myNickname = res.nickname;
        if (res.unbannedNotice) toast(STR.unbanned, 5000);
        if (res.restricted) showRestricted(res.helpMessages);
        else restricted = false;
        finish(res);
      });
      if (socket.connected) send();
      else {
        socket.once('connect', send);
        socket.once('connect_error', () => { /* keep waiting: reconnection may still succeed; timer bounds it */ });
      }
    };
    if (typeof io === 'undefined') {
      loadSocketScript().then((ok) => {
        if (ok) attempt();
        else { clearTimeout(timer); finish({ ok: false, error: 'no_socket_lib' }); }
      });
    } else attempt();
  });
}

/* ---------------- events ---------------- */
function init() {
  // Bind homepage buttons FIRST: even if the socket library failed to
  // load (server waking up, stale cache), taps must visibly react.
  $('liveChatBtn').addEventListener('click', startLiveChat);
  $('waitingRetryBtn').addEventListener('click', startLiveChat);
  $('waitingCancelBtn').addEventListener('click', () => {
    if (socket) socket.emit('live_leave', {});
    showScreen('home');
  });
  $('uidEnterBtn').addEventListener('click', () => enterUidChat($('uidInput').value));
  $('uidInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); enterUidChat($('uidInput').value); }
  });
  $('uidGenerateBtn').addEventListener('click', generateUid);
  $('uidCopyBtn').addEventListener('click', () => copyText($('uidInput').value.trim()));
  $('uidBarCopyBtn').addEventListener('click', () => {
    if (currentConv && currentConv.uid) copyText(currentConv.uid);
  });
  $('nextBtn').addEventListener('click', () => { closeOverflowMenu(); nextLiveChat(); });
  function closeOverflowMenu() {
    $('overflowMenu').classList.add('hidden');
    $('overflowBtn').setAttribute('aria-expanded', 'false');
  }
  $('overflowBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    const menu = $('overflowMenu');
    const opening = menu.classList.contains('hidden');
    menu.classList.toggle('hidden', !opening);
    $('overflowBtn').setAttribute('aria-expanded', String(opening));
  });
  document.addEventListener('pointerdown', (e) => {
    if (!e.target.closest('.overflow-wrap')) closeOverflowMenu();
  });
  renderRecentUids();

  $('backBtn').addEventListener('click', backHome);

  // Send via explicit click / Enter, not only form submission
  // (some embedded browsers intercept form submits). Input clears
  // synchronously, so click+submit can never double-send.
  function sendChatMessage() {
    const input = $('messageInput');
    const text = input.value.trim();
    if (!text || !socket || !currentConv) return;
    input.value = '';
    input.style.height = 'auto';
    $('sendBtn').classList.remove('has-text');
    socket.emit('typing', { channelId: currentConv.channelId, isTyping: false });
    socket.emit('message',
      { channelId: currentConv.channelId, text, ...replyPayload() }, (res) => {
        if (!res || !res.ok) {
          if (res && res.error === 'abuse_blocked') showAbuseWarning(res.abuse);
          else if (res && res.error === 'blocked') toast(STR.blockedBar);
          else if (res && res.error === 'rate_limited') { toast(STR.slowDown); input.value = text; }
          else toast(STR.connError);
          return;
        }
        addMessage(res.text, 'me', { id: res.id, replyTo: res.replyTo });
        clearReplyTarget();
        if (res.abuse && res.abuse.message) toast(res.abuse.message, 4200);
        else if (res.maskedContact) toast(STR.contactMasked);
        else if (res.maskedProfanity) toast(STR.profanityMasked);
      });
  }
  $('sendBtn').addEventListener('click', sendChatMessage);
  $('messageInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendChatMessage(); }
  });
  function syncComposer() {
    const input = $('messageInput');
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 120) + 'px';
    $('sendBtn').classList.toggle('has-text', input.value.trim().length > 0);
  }
  $('messageInput').addEventListener('input', syncComposer);
  $('composer').addEventListener('submit', (e) => { e.preventDefault(); sendChatMessage(); });
  $('messageInput').addEventListener('input', () => {
    if (!socket || !currentConv) return;
    socket.emit('typing', { channelId: currentConv.channelId, isTyping: true });
    clearTimeout(typingTimer);
    typingTimer = setTimeout(() => {
      if (currentConv) {
        socket.emit('typing', { channelId: currentConv.channelId, isTyping: false });
      }
    }, 1600);
  });

  function sendHelpMessage() {
    const input = $('helpInput');
    const text = input.value.trim();
    if (!text || !socket) return;
    input.value = '';
    socket.emit('help_message', { text }, (res) => {
      if (res && res.ok) {
        addHelpMessage(res.message);
        if (res.abuse && res.abuse.message) toast(res.abuse.message, 4200);
      } else if (res && res.error === 'abuse_blocked') {
        showAbuseWarning(res.abuse);
      } else {
        input.value = text;
        toast(res && res.error === 'rate_limited' ? STR.slowDown : STR.connError);
      }
    });
  }
  $('helpSendBtn').addEventListener('click', sendHelpMessage);
  $('helpInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); sendHelpMessage(); }
  });
  $('helpComposer').addEventListener('submit', (e) => { e.preventDefault(); sendHelpMessage(); });
  $('helpOpenBtn').addEventListener('click', () => {
    $('helpPanel').classList.remove('hidden');
    if (socket) {
      socket.emit('help_history', {}, (res) => {
        if (res && res.ok) renderHelpMessages(res.messages);
      });
    }
    setTimeout(() => $('helpInput').focus(), 60);
  });

  /* Attachment sheet (+ button): Photo / GIF / Sticker. */
  const closePanels = () => {
    $('attachSheet').classList.add('hidden');
    $('stickerPanel').classList.add('hidden');
    $('emojiPanel').classList.add('hidden');
    $('attachBtn').setAttribute('aria-expanded', 'false');
    $('emojiBtn').setAttribute('aria-expanded', 'false');
  };
  $('attachBtn').addEventListener('click', () => {
    const opening = $('attachSheet').classList.contains('hidden');
    closePanels();
    if (opening) {
      $('attachSheet').classList.remove('hidden');
      $('attachBtn').setAttribute('aria-expanded', 'true');
    }
  });
  $('attachPhotoBtn').addEventListener('click', () => {
    closePanels(); $('imageInput').click();
  });
  function openStickerPanel(kind) {
    closePanels();
    const panel = $('stickerPanel');
    panel.innerHTML = '';
    const title = document.createElement('p');
    title.className = 'picker-title';
    title.textContent = kind === 'gif'
      ? 'GIF — built-in animated set' : 'Stickers';
    panel.appendChild(title);
    const grid = document.createElement('div');
    grid.className = 'picker-grid';
    for (const item of (kind === 'gif' ? GIFS : STICKERS)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'picker-item' + (kind === 'gif' ? ' gif-anim gif-' + item[0] : '');
      btn.textContent = item[1];
      btn.title = item[2] || item[0];
      btn.setAttribute('aria-label', 'Send ' + (item[2] || item[0]));
      btn.addEventListener('click', () => { closePanels(); sendSticker(kind, item[0]); });
      grid.appendChild(btn);
    }
    panel.appendChild(grid);
    panel.classList.remove('hidden');
  }
  $('attachVideoBtn').addEventListener('click', () => {
    closePanels(); openVideoRecorder();
  });
  $('videoRecordBtn').addEventListener('click', startVideoRecording);
  $('videoStopBtn').addEventListener('click', stopVideoRecording);
  $('videoRetakeBtn').addEventListener('click', retakeVideo);
  $('videoCancelBtn').addEventListener('click', closeVideoRecorder);
  $('videoSendBtn').addEventListener('click', sendPendingVideo);
  $('attachGifBtn').addEventListener('click', () => openStickerPanel('gif'));
  $('attachStickerBtn').addEventListener('click', () => openStickerPanel('sticker'));
  /* Emoji picker inserts into the composer. */
  $('emojiBtn').addEventListener('click', () => {
    const opening = $('emojiPanel').classList.contains('hidden');
    closePanels();
    if (!opening) return;
    const panel = $('emojiPanel');
    if (!panel.children.length) {
      const grid = document.createElement('div');
      grid.className = 'picker-grid emoji-grid';
      for (const emoji of EMOJI_PICKER) {
        const btn = document.createElement('button');
        btn.type = 'button'; btn.className = 'picker-item small';
        btn.textContent = emoji;
        btn.setAttribute('aria-label', 'Insert ' + emoji);
        btn.addEventListener('click', () => {
          const input = $('messageInput');
          const start = input.selectionStart ?? input.value.length;
          input.value = input.value.slice(0, start) + emoji +
            input.value.slice(input.selectionEnd ?? start);
          input.focus();
          input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        grid.appendChild(btn);
      }
      panel.appendChild(grid);
    }
    panel.classList.remove('hidden');
    $('emojiBtn').setAttribute('aria-expanded', 'true');
  });
  $('imageInput').addEventListener('change', (e) => {
    onImagePicked(e.target.files[0]);
    e.target.value = '';
  });
  $('imageCancelBtn').addEventListener('click', clearPendingImage);
  $('imageSendBtn').addEventListener('click', sendPendingImage);
  $('voiceBtn').addEventListener('click', startRecording);
  $('recordCancelBtn').addEventListener('click', cancelRecording);
  $('recordSendBtn').addEventListener('click', () => finishRecording(true));

  $('callConsentToggle').addEventListener('change', (e) => {
    if (!socket || !currentConv) { e.target.checked = false; toast(STR.connError); return; }
    if (isGroupChat()) {
      e.target.checked = myConsent;
      toast(STR.groupCall);
      updateConsentUI();
      return;
    }
    const allow = e.target.checked;
    socket.emit('call_consent',
      { channelId: currentConv.channelId, allow }, (res) => {
        if (res && res.ok) {
          myConsent = Boolean(res.you);
          peerConsent = Boolean(res.peer);
        } else {
          toast(res && res.error === 'group_call' ? STR.groupCall : STR.callConsentFail);
        }
        updateConsentUI();
      });
    if (!allow && callState !== 'idle') endCallLocal(STR.callRevoked);
  });
  $('callBtn').addEventListener('click', startCall);
  $('callAcceptBtn').addEventListener('click', acceptCall);
  $('incomingAcceptBtn').addEventListener('click', acceptCall);
  $('callDeclineBtn').addEventListener('click', declineCall);
  $('incomingDeclineBtn').addEventListener('click', declineCall);
  $('callEndBtn').addEventListener('click', () => endCallLocal(STR.callEnded, true));
  $('callMuteBtn').addEventListener('click', () => {
    callMuted = !callMuted;
    if (localStream) localStream.getAudioTracks().forEach((t) => { t.enabled = !callMuted; });
    $('callMuteBtn').textContent = callMuted ? 'Unmute' : 'Mute';
  });

  $('msgMenuReply').addEventListener('click', () => {
    const id = menuTargetId;
    closeMsgMenu();
    if (id) setReplyTarget(id);
  });
  $('replyCancelBtn').addEventListener('click', clearReplyTarget);
  document.addEventListener('pointerdown', (e) => {
    const menu = $('msgMenu');
    if (!menu.classList.contains('hidden') && !menu.contains(e.target) &&
        !e.target.closest('.msg-wrap')) {
      closeMsgMenu();
    }
  });
  $('messages').addEventListener('scroll', closeMsgMenu, { passive: true });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') maybeSendSeen(lastPeerMsgId);
  });
  window.addEventListener('focus', () => maybeSendSeen(lastPeerMsgId));
  $('warningOkBtn').addEventListener('click', () => {
    $('warningAlert').classList.add('hidden');
    if (inChat) $('messageInput').focus();
  });

  $('openSafety').addEventListener('click', () => $('safetyModal').classList.remove('hidden'));
  $('closeSafety').addEventListener('click', () => $('safetyModal').classList.add('hidden'));
  $('safetyModal').addEventListener('click', (e) => {
    if (e.target === e.currentTarget) e.currentTarget.classList.add('hidden');
  });
  function reportTargetSlot() {
    if (!isGroupChat()) return {};
    const select = $('reportTarget');
    return select && select.value ? { targetSlot: select.value } : {};
  }
  function openReportModal() {
    $('overflowMenu').classList.add('hidden');
    const wrap = $('reportTargetWrap');
    const select = $('reportTarget');
    if (wrap && select && isGroupChat()) {
      select.innerHTML = '';
      for (const m of currentConv.members.filter((x) => !x.me)) {
        const opt = document.createElement('option');
        opt.value = m.slot;
        opt.textContent = m.nickname + (m.online ? ' · online' : '');
        select.appendChild(opt);
      }
      wrap.classList.remove('hidden');
    } else if (wrap) {
      wrap.classList.add('hidden');
    }
    $('reportModal').classList.remove('hidden');
  }
  $('reportBtn').addEventListener('click', openReportModal);
  $('closeReport').addEventListener('click', () => $('reportModal').classList.add('hidden'));
  $('reportModal').addEventListener('click', (e) => {
    if (e.target === e.currentTarget) e.currentTarget.classList.add('hidden');
  });
  $('reportReasons').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-reason]');
    if (!btn || !socket || !currentConv) return;
    $('reportModal').classList.add('hidden');
    socket.emit('report',
      { channelId: currentConv.channelId, reason: btn.dataset.reason, ...reportTargetSlot() }, (res) => {
        if (res && res.ok) {
          toast(STR.reported);
          if (res.disconnected) backHome();
          else if (res.group) {
            if (res.targetSlot) currentConv.blockedSlots.add(res.targetSlot);
            toast('Report sent. ' + (res.targetNickname || 'They') + ' is hidden from you now.');
          } else { currentConv.blocked = true; updateBlockedBar(); }
        } else if (res && res.error === 'choose_person') {
          toast('Choose who you are reporting.');
          openReportModal();
        }
      });
  });
  $('blockOnlyBtn').addEventListener('click', () => {
    if (!socket || !currentConv) return;
    $('reportModal').classList.add('hidden');
    socket.emit('block', { channelId: currentConv.channelId, ...reportTargetSlot() }, (res) => {
      if (res && res.ok) {
        toast(STR.blockedMsg);
        if (res.disconnected) backHome();
        else if (res.group) {
          if (res.targetSlot) currentConv.blockedSlots.add(res.targetSlot);
          toast((res.targetNickname || 'They') + ' is hidden from you now.');
        } else {
          currentConv.blocked = true;
          updateBlockedBar();
          $('unblockBtn').classList.remove('hidden');
        }
      } else if (res && res.error === 'choose_person') {
        toast('Choose who you want to block.');
        openReportModal();
      }
    });
  });
  $('unblockBtn').addEventListener('click', () => {
    if (!socket || !currentConv) return;
    socket.emit('unblock', { channelId: currentConv.channelId }, (res) => {
      if (res && res.ok) {
        currentConv.blocked = false;
        updateBlockedBar();
      } else toast('Only the person who blocked, or the admin, can remove this block.');
    });
  });

  // Device identity handshake (also re-runs on reconnect).
  try { ensureSocket(); } catch { /* buttons already bound; hello retries */ }
  hello();

  if ('serviceWorker' in navigator) {
    // Force-update: when a new service worker takes control, reload once
    // so phones never stay stuck on a stale cached shell (guarded
    // against reload loops and the very first install).
    const hadController = Boolean(navigator.serviceWorker.controller);
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController) return;
      try {
        if (sessionStorage.getItem('soulmate:sw-reloaded')) return;
        sessionStorage.setItem('soulmate:sw-reloaded', '1');
      } catch { /* private mode: still reload once below */ }
      window.location.reload();
    });
    navigator.serviceWorker.register('/sw.js')
      .then((reg) => reg.update())
      .catch(() => {});
  }
}

document.addEventListener('DOMContentLoaded', init);
