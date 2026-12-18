'use strict';
/* Soulmate client — ID-based private chat.
   Create your ID, share it, search a friend's ID, accept the request,
   and you are friends forever: the conversation is always there.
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
  consentYou: 'You allowed audio calls. Waiting for your friend to allow too.',
  consentPeer: 'Your friend allowed audio calls. Switch yours on to enable calling.',
  consentBoth: 'Audio calls are allowed. Either of you can call now.',
  callIncoming: (name) => `${name} is calling you…`,
  callOutgoing: 'Calling…',
  callActive: (t) => `On call · ${t}`,
  callDeclined: 'Call declined.',
  callEnded: 'Call ended.',
  callRevoked: 'Audio call permission was switched off. Call ended.',
  micDenied: 'Microphone access was blocked. Allow it in your browser to use voice.',
  mediaTooLarge: 'That file is too large (max 5 MB).',
  mediaInvalid: 'That file type is not supported.',
  mediaFailed: 'Could not send. Please try again.',
  copied: 'Your ID is copied. Share it with your friend.',
  requestSent: (id) => `Request sent to ${id}. When they accept, you become friends.`,
  requestReceived: (id) => `${id} wants to connect with you.`,
  nowFriends: (id) => `You and ${id} are now friends.`,
  blockedMsg: 'Blocked. They cannot message you now.',
  reported: 'Report sent. They are blocked now.',
  unfriended: 'Friend removed. The conversation was deleted.',
  blockedBar: 'This conversation is blocked. Messages cannot be sent.',
};

const $ = (id) => document.getElementById(id);
const store = {
  get(k, fallback) { try { const v = localStorage.getItem('soulmate:' + k); return v === null ? fallback : JSON.parse(v); } catch { return fallback; } },
  set(k, v) { try { localStorage.setItem('soulmate:' + k, JSON.stringify(v)); } catch { /* private mode */ } },
  del(k) { try { localStorage.removeItem('soulmate:' + k); } catch { /* noop */ } },
};

let socket = null;
let myId = null;
let restricted = false;
let authMode = 'register';
let friends = [];
let requests = { incoming: [], outgoing: [] };
let currentConv = null;      // {conversationId, friendId, blocked}
let inChat = false;
let typingTimer = null;
let peerTypingTimer = null;
let pendingImage = null;
let recorder = null, recordChunks = [], recordStartedAt = 0, recordTimerInt = null, recordStream = null;
let myConsent = false, peerConsent = false;
let callState = 'idle';
let pc = null, localStream = null, remoteAudio = null, pendingIce = [], incomingOffer = null;
let callStartedAt = 0, callTimerInt = null, callMuted = false;
const REACTION_EMOJIS = ['❤️', '😂', '😮', '😢', '😡', '👍'];
let msgRegistry = new Map();
let replyTarget = null;
let menuTargetId = null;
let myLatestMsgId = null;
let lastPeerMsgId = null;
let lastSeenSentId = null;

function showScreen(name) {
  for (const s of ['home', 'inbox', 'chat', 'restricted']) {
    $('screen-' + s).classList.toggle('hidden', s !== name);
  }
  window.scrollTo({ top: 0 });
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

/* ---------------- auth ---------------- */
function setAuthMode(mode) {
  authMode = mode;
  $('tabRegister').classList.toggle('active', mode === 'register');
  $('tabLogin').classList.toggle('active', mode === 'login');
  $('tabRegister').setAttribute('aria-selected', mode === 'register');
  $('tabLogin').setAttribute('aria-selected', mode === 'login');
  $('authSubmit').textContent = mode === 'register' ? 'Create my ID' : 'Log in';
  $('authPassword').autocomplete = mode === 'register' ? 'new-password' : 'current-password';
  $('authPassword').placeholder = mode === 'register' ? 'At least 6 characters' : 'Your password';
  $('authNote').textContent = mode === 'register'
    ? 'No email, no phone number. Your ID is how people find you — choose one you can share.'
    : 'Welcome back. Log in with your ID and password.';
  hideAuthError();
}
function hideAuthError() { $('authError').classList.add('hidden'); }
function showAuthError(msg) {
  const el = $('authError');
  el.textContent = msg;
  el.classList.remove('hidden');
}
async function submitAuth() {
  const id = $('authId').value.trim();
  const password = $('authPassword').value;
  if (!/^[A-Za-z0-9_]{3,24}$/.test(id)) {
    return showAuthError('ID must be 3–24 letters, numbers or underscores.');
  }
  if (authMode === 'register' && password.length < 6) {
    return showAuthError('Password must be at least 6 characters.');
  }
  if (!password) return showAuthError('Please enter your password.');
  const btn = $('authSubmit');
  btn.disabled = true;
  try {
    const res = await fetch('/api/auth/' + authMode, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, password }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      return showAuthError(data.message || STR.connError);
    }
    store.set('token', data.token);
    store.set('userId', data.userId);
    $('authPassword').value = '';
    hideAuthError();
    await connectAndAuth();
  } catch {
    showAuthError(STR.connError);
  } finally {
    btn.disabled = false;
  }
}
async function logout() {
  const token = store.get('token', null);
  if (token) {
    fetch('/api/auth/logout', {
      method: 'POST', headers: { Authorization: 'Bearer ' + token },
    }).catch(() => {});
  }
  store.del('token');
  store.del('userId');
  myId = null;
  friends = [];
  requests = { incoming: [], outgoing: [] };
  currentConv = null;
  inChat = false;
  restricted = false;
  teardownCall(false);
  if (socket) { socket.disconnect(); socket = null; }
  showScreen('home');
}

/* ---------------- inbox: friends + requests ---------------- */
function avatarFor(id) {
  const span = document.createElement('span');
  span.className = 'avatar';
  span.setAttribute('aria-hidden', 'true');
  span.textContent = ([...String(id || 'S')][0] || 'S').toUpperCase();
  return span;
}
function renderFriends() {
  const list = $('friendsList');
  list.innerHTML = '';
  $('friendsEmpty').classList.toggle('hidden', friends.length > 0);
  for (const f of friends) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'row';
    row.appendChild(avatarFor(f.friendId));
    const main = document.createElement('span');
    main.className = 'row-main';
    const name = document.createElement('strong');
    name.textContent = f.friendId;
    const sub = document.createElement('span');
    sub.className = 'row-sub';
    sub.textContent = f.blocked ? 'Blocked'
      : f.lastMessage
        ? (f.lastMessage.fromId === myId ? 'You: ' : '') + f.lastMessage.text
        : 'Say hi to your new friend';
    main.append(name, sub);
    const meta = document.createElement('span');
    meta.className = 'row-meta';
    const time = document.createElement('span');
    time.className = 'row-time';
    time.textContent = fmtTime(f.lastTs);
    meta.appendChild(time);
    if (f.unread > 0) {
      const badge = document.createElement('span');
      badge.className = 'unread-badge';
      badge.textContent = f.unread > 99 ? '99+' : String(f.unread);
      meta.appendChild(badge);
    }
    const presence = document.createElement('span');
    presence.className = 'presence' + (f.online ? ' on' : '');
    presence.title = f.online ? 'Online' : 'Offline';
    row.append(main, meta, presence);
    row.addEventListener('click', () => openConversation(f.conversationId, f.friendId));
    list.appendChild(row);
  }
}
function renderRequests() {
  const panel = $('requestsPanel');
  const list = $('requestsList');
  list.innerHTML = '';
  const total = requests.incoming.length + requests.outgoing.length;
  panel.classList.toggle('hidden', total === 0);
  for (const r of requests.incoming) {
    const row = document.createElement('div');
    row.className = 'row';
    row.appendChild(avatarFor(r.fromId));
    const main = document.createElement('span');
    main.className = 'row-main';
    const name = document.createElement('strong');
    name.textContent = r.fromId;
    const sub = document.createElement('span');
    sub.className = 'row-sub';
    sub.textContent = 'Wants to connect with you';
    main.append(name, sub);
    const actions = document.createElement('span');
    actions.className = 'row-actions';
    const accept = document.createElement('button');
    accept.type = 'button';
    accept.className = 'accept-btn';
    accept.textContent = 'Accept';
    accept.addEventListener('click', () => respondRequest(r.id, true));
    const decline = document.createElement('button');
    decline.type = 'button';
    decline.className = 'plain-btn small';
    decline.textContent = 'Decline';
    decline.addEventListener('click', () => respondRequest(r.id, false));
    actions.append(accept, decline);
    row.append(main, actions);
    list.appendChild(row);
  }
  for (const r of requests.outgoing) {
    const row = document.createElement('div');
    row.className = 'row';
    row.appendChild(avatarFor(r.toId));
    const main = document.createElement('span');
    main.className = 'row-main';
    const name = document.createElement('strong');
    name.textContent = r.toId;
    const sub = document.createElement('span');
    sub.className = 'row-sub';
    sub.textContent = 'Request sent — waiting for them to accept';
    main.append(name, sub);
    const actions = document.createElement('span');
    actions.className = 'row-actions';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'plain-btn small';
    cancel.textContent = 'Cancel';
    cancel.addEventListener('click', () => {
      socket.emit('cancel_request', { requestId: r.id }, () => sync());
    });
    actions.appendChild(cancel);
    row.append(main, actions);
    list.appendChild(row);
  }
}
function respondRequest(requestId, accept) {
  socket.emit('respond_request', { requestId, accept }, (res) => {
    if (res && res.ok && accept && res.conversationId) {
      toast(STR.nowFriends(res.friendId));
      openConversation(res.conversationId, res.friendId);
    } else if (res && res.ok) {
      sync();
    } else {
      toast(STR.connError);
      sync();
    }
  });
}
function sync() {
  if (!socket) return;
  socket.emit('sync', {}, (res) => {
    if (!res || !res.ok) return;
    friends = res.friends || [];
    requests = res.requests || { incoming: [], outgoing: [] };
    renderFriends();
    renderRequests();
  });
}

/* ---- search by ID ---- */
function doSearch() {
  const id = $('searchInput').value.trim();
  const box = $('searchResult');
  if (!id) return;
  box.classList.remove('hidden');
  box.textContent = 'Searching…';
  socket.emit('search_id', { id }, (res) => {
    box.innerHTML = '';
    if (!res || !res.ok) {
      box.textContent = res && res.error === 'invalid_id'
        ? 'ID must be 3–24 letters, numbers or underscores.'
        : STR.connError;
      return;
    }
    if (!res.found) {
      box.textContent = `No one has the ID "${id}". Check the spelling and try again.`;
      return;
    }
    const row = document.createElement('div');
    row.className = 'row';
    row.appendChild(avatarFor(res.userId));
    const main = document.createElement('span');
    main.className = 'row-main';
    const name = document.createElement('strong');
    name.textContent = res.userId;
    const sub = document.createElement('span');
    sub.className = 'row-sub';
    const actions = document.createElement('span');
    actions.className = 'row-actions';
    if (res.relation === 'self') {
      sub.textContent = 'That is your own ID.';
    } else if (res.relation === 'friend') {
      sub.textContent = 'Already your friend.';
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'accept-btn';
      open.textContent = 'Open chat';
      open.addEventListener('click', () => openConversation(res.conversationId, res.userId));
      actions.appendChild(open);
    } else if (res.relation === 'pending_outgoing') {
      sub.textContent = 'Request already sent — waiting for them to accept.';
    } else if (res.relation === 'pending_incoming') {
      sub.textContent = 'They already sent you a request.';
      const accept = document.createElement('button');
      accept.type = 'button';
      accept.className = 'accept-btn';
      accept.textContent = 'Accept';
      accept.addEventListener('click', () => respondRequest(res.requestId, true));
      actions.appendChild(accept);
    } else if (res.relation === 'blocked') {
      sub.textContent = 'This person is blocked.';
    } else {
      sub.textContent = res.online ? 'Online now' : 'Offline — they will see your request when they return';
      const send = document.createElement('button');
      send.type = 'button';
      send.className = 'accept-btn';
      send.textContent = 'Send request';
      send.addEventListener('click', () => {
        send.disabled = true;
        socket.emit('send_request', { id: res.userId }, (r) => {
          if (r && r.ok && r.alreadyFriends) {
            openConversation(r.conversationId, res.userId);
          } else if (r && r.ok) {
            toast(STR.requestSent(res.userId));
            box.classList.add('hidden');
            $('searchInput').value = '';
            sync();
          } else {
            send.disabled = false;
            toast(r && r.error === 'blocked' ? 'This person is blocked.' : STR.connError);
          }
        });
      });
      actions.appendChild(send);
    }
    main.append(name, sub);
    row.append(main, actions);
    box.appendChild(row);
  });
}

/* ---------------- chat rendering ---------------- */
function quoteSenderLabel(replyTo) {
  if (!replyTo) return '';
  return replyTo.from === myId ? 'You' : (replyTo.nickname || replyTo.from);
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
  body.textContent = text;
  bubble.appendChild(body);
  return wrapMessage(bubble, { ...opts, side: kind, snippet: text });
}
function wrapMessage(bubble, { id, side, snippet, reactions }) {
  const box = $('messages');
  const wrap = document.createElement('div');
  wrap.className = 'msg-wrap ' + side;
  wrap.dataset.messageId = id;
  const actionBtn = document.createElement('button');
  actionBtn.type = 'button';
  actionBtn.className = 'msg-action-btn';
  actionBtn.textContent = '😊';
  actionBtn.title = 'React or reply';
  actionBtn.setAttribute('aria-label', 'React or reply to this message');
  actionBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    openMsgMenu(id, bubble);
  });
  wrap.append(bubble, actionBtn);
  box.appendChild(wrap);
  msgRegistry.set(id, {
    wrap, bubble, side,
    snippet: String(snippet || '').slice(0, 120),
    sender: side === 'me' ? 'You' : (currentConv ? currentConv.friendId : 'Friend'),
    reactions: reactions || { me: null, peer: null },
  });
  attachMsgGestures(wrap, bubble, id);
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
function attachMsgGestures(wrap, bubble, id) {
  let pressTimer = null;
  let longPressed = false;
  let startX = 0; let startY = 0;
  bubble.addEventListener('pointerdown', (e) => {
    longPressed = false;
    startX = e.clientX; startY = e.clientY;
    clearTimeout(pressTimer);
    pressTimer = setTimeout(() => { longPressed = true; openMsgMenu(id, bubble); }, 450);
  });
  bubble.addEventListener('pointermove', (e) => {
    if (Math.abs(e.clientX - startX) > 10 || Math.abs(e.clientY - startY) > 10) {
      clearTimeout(pressTimer);
    }
  });
  for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) {
    bubble.addEventListener(ev, () => clearTimeout(pressTimer));
  }
  bubble.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    openMsgMenu(id, bubble);
  });
  bubble.addEventListener('click', (e) => {
    if (longPressed) { longPressed = false; return; }
    if (e.target.closest('img, .voice-play, .reaction-badge')) return;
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
  const { me, peer } = entry.reactions;
  const list = [me, peer].filter(Boolean);
  entry.wrap.classList.toggle('has-reaction', list.length > 0);
  if (!list.length) return;
  const badge = document.createElement('button');
  badge.type = 'button';
  badge.className = 'reaction-badge';
  badge.title = 'Reactions';
  badge.setAttribute('aria-label', 'Message reactions');
  if (me && peer && me === peer) {
    badge.textContent = me;
    const count = document.createElement('span');
    count.className = 'reaction-count';
    count.textContent = '2';
    badge.appendChild(count);
  } else {
    badge.textContent = list.join('');
  }
  badge.addEventListener('click', (e) => {
    e.stopPropagation();
    openMsgMenu(id, entry.bubble);
  });
  entry.wrap.appendChild(badge);
}
function sendReaction(id, emoji) {
  closeMsgMenu();
  if (!socket || !currentConv) return;
  socket.emit('reaction',
    { conversationId: currentConv.conversationId, messageId: id, emoji }, (res) => {
      if (!res || !res.ok) return;
      const entry = msgRegistry.get(id);
      if (!entry) return;
      entry.reactions.me = res.emoji;
      renderReactions(id);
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
function showSeen(messageId) {
  if (messageId !== myLatestMsgId) return;
  const entry = msgRegistry.get(messageId);
  if (!entry) return;
  clearSeenLabel();
  const label = document.createElement('div');
  label.className = 'seen-label';
  label.textContent = 'Seen';
  entry.wrap.appendChild(label);
  const box = $('messages');
  box.scrollTop = box.scrollHeight;
}
function maybeSendSeen(messageId) {
  if (!socket || !currentConv || !messageId) return;
  if (document.visibilityState !== 'visible') return;
  if (lastSeenSentId === messageId) return;
  lastSeenSentId = messageId;
  socket.emit('seen', { conversationId: currentConv.conversationId, messageId });
}
function resetInteractions() {
  msgRegistry = new Map();
  replyTarget = null;
  menuTargetId = null;
  myLatestMsgId = null;
  lastPeerMsgId = null;
  lastSeenSentId = null;
  clearReplyTarget();
  closeMsgMenu();
}

function renderHistoryMessage(m) {
  const side = m.fromId === myId ? 'me' : 'peer';
  const opts = { id: m.id, replyTo: m.replyTo, reactions: m.reactions };
  if (m.kind === 'image' && m.data) {
    const url = URL.createObjectURL(new Blob([m.data], { type: m.mime || 'image/jpeg' }));
    addImageMessage(url, side, opts);
  } else if (m.kind === 'voice' && m.data) {
    const url = URL.createObjectURL(new Blob([m.data], { type: m.mime || 'audio/webm' }));
    addVoiceMessage(url, m.duration || 0, side, opts);
  } else {
    addMessage(m.text || '', side, opts);
  }
}

function openConversation(conversationId, friendId) {
  if (!socket) return;
  socket.emit('open_conversation', { conversationId }, (res) => {
    if (!res || !res.ok) { toast(STR.connError); sync(); return; }
    currentConv = {
      conversationId: res.conversationId,
      friendId: res.friendId || friendId,
      blocked: res.blocked,
    };
    inChat = true;
    resetInteractions();
    teardownCall(false);
    clearPendingImage();
    cancelRecording();
    $('messages').innerHTML = '';
    $('typingRow').hidden = true;
    $('peerName').textContent = currentConv.friendId;
    $('peerAvatar').textContent =
      ([...currentConv.friendId][0] || 'S').toUpperCase();
    $('peerStatus').textContent = res.online ? 'Online' : 'Offline';
    myConsent = Boolean(res.consent && res.consent.you);
    peerConsent = Boolean(res.consent && res.consent.peer);
    updateConsentUI();
    updateBlockedBar();
    showScreen('chat');
    for (const m of res.messages || []) renderHistoryMessage(m);
    if (res.peerSeenMessageId) showSeen(res.peerSeenMessageId);
    if (lastPeerMsgId) maybeSendSeen(lastPeerMsgId);
    const box = $('messages');
    box.scrollTop = box.scrollHeight;
    if (pendingIncomingCall &&
        pendingIncomingCall.conversationId === currentConv.conversationId) {
      const data = pendingIncomingCall;
      pendingIncomingCall = null;
      showIncomingCall(data);
    }
    sync(); // unread clears
  });
}
function updateBlockedBar() {
  const blocked = Boolean(currentConv && currentConv.blocked);
  $('blockedBar').classList.toggle('hidden', !blocked);
  $('messageInput').disabled = blocked;
  $('sendBtn').disabled = blocked;
  updateConsentUI();
}
function backToInbox() {
  teardownCall(true);
  cancelRecording();
  inChat = false;
  currentConv = null;
  resetInteractions();
  showScreen('inbox');
  sync();
}

/* ---------------- image / voice messages ---------------- */
function addImageMessage(url, kind, opts = {}) {
  const div = document.createElement('div');
  div.className = 'msg image-msg ' + kind;
  appendQuote(div, opts.replyTo);
  const img = document.createElement('img');
  img.src = url;
  img.alt = kind === 'me' ? 'Image you sent' : 'Image from your friend';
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
    { conversationId: currentConv.conversationId, data, ...replyPayload() }, (res) => {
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
      { conversationId: currentConv.conversationId, data, duration, ...replyPayload() },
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
const RTC_CONFIG = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };
function updateConsentUI() {
  const toggle = $('callConsentToggle');
  if (toggle) toggle.checked = myConsent;
  const both = myConsent && peerConsent;
  $('callBtn').disabled = !both || callState !== 'idle' || !inChat ||
    Boolean(currentConv && currentConv.blocked);
  $('callConsentStatus').textContent = both ? STR.consentBoth
    : myConsent ? STR.consentYou
    : peerConsent ? STR.consentPeer
    : STR.consentNone;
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
    if (e.candidate && socket && currentConv) {
      socket.emit('call_ice',
        { conversationId: currentConv.conversationId, candidate: e.candidate.toJSON() });
    }
  };
  pc.onconnectionstatechange = () => {
    if (pc && (pc.connectionState === 'failed' || pc.connectionState === 'closed')) {
      if (callState === 'active' || callState === 'outgoing') endCallLocal(STR.callEnded, true);
    }
  };
  return pc;
}
function teardownCall(notifyServer) {
  if (notifyServer && socket && currentConv && callState !== 'idle') {
    socket.emit('call_end', { conversationId: currentConv.conversationId });
  }
  if (pc) { try { pc.close(); } catch { /* noop */ } pc = null; }
  if (localStream) { localStream.getTracks().forEach((t) => t.stop()); localStream = null; }
  if (remoteAudio) remoteAudio.srcObject = null;
  pendingIce = [];
  incomingOffer = null;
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
  if (!(myConsent && peerConsent)) { toast(STR.consentNone); return; }
  if (!navigator.mediaDevices || !window.RTCPeerConnection) { toast(STR.micDenied); return; }
  callState = 'outgoing';
  showCallBar(STR.callOutgoing, ['end']);
  updateConsentUI();
  try {
    await openPeerConnection();
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    socket.emit('call_offer',
      { conversationId: currentConv.conversationId, sdp: pc.localDescription }, (res) => {
        if (!res || !res.ok) {
          endCallLocal(res && res.error === 'busy' ? 'Your friend is busy.'
            : res && res.error === 'peer_offline' ? 'Your friend is offline.'
            : STR.consentNone);
        }
      });
  } catch {
    endCallLocal(STR.micDenied);
  }
}
async function acceptCall() {
  if (callState !== 'incoming' || !incomingOffer || !currentConv) return;
  try {
    await openPeerConnection();
    await pc.setRemoteDescription(incomingOffer);
    flushPendingIce();
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    incomingOffer = null;
    socket.emit('call_answer',
      { conversationId: currentConv.conversationId, sdp: pc.localDescription }, (res) => {
        if (res && res.ok) setCallActive();
        else endCallLocal(STR.callEnded);
      });
  } catch {
    if (socket && currentConv) {
      socket.emit('call_decline', { conversationId: currentConv.conversationId });
    }
    endCallLocal(STR.micDenied);
  }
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
  if (Array.isArray(helpMessages)) renderHelpMessages(helpMessages);
  if (helpMessages && helpMessages.length) $('helpPanel').classList.remove('hidden');
  showScreen('restricted');
}

/* ---------------- socket ---------------- */
function ensureSocket() {
  if (socket) return socket;
  socket = io({ transports: ['websocket', 'polling'], reconnectionAttempts: Infinity });

  socket.on('stats', (s) => { if (s) $('onlineCount').textContent = s.online; });
  socket.on('restricted', (data) => {
    showRestricted(data && data.helpMessages);
    toast(STR.restricted, 6000);
  });
  socket.on('unbanned', () => {
    restricted = false;
    toast(STR.unbanned, 5000);
    showScreen('inbox');
    sync();
  });
  socket.on('help_message', (msg) => {
    if (!msg) return;
    addHelpMessage(msg);
    if (restricted) {
      $('helpPanel').classList.remove('hidden');
      toast(STR.helpReplied, 4000);
    }
  });
  socket.on('friends', (data) => {
    friends = (data && data.friends) || [];
    renderFriends();
    if (currentConv) {
      const f = friends.find((x) => x.conversationId === currentConv.conversationId);
      if (f) {
        $('peerStatus').textContent = f.online ? 'Online' : 'Offline';
        if (f.blocked !== currentConv.blocked) {
          currentConv.blocked = f.blocked;
          updateBlockedBar();
        }
      }
    }
  });
  socket.on('requests', (data) => {
    requests = data || { incoming: [], outgoing: [] };
    renderRequests();
  });
  socket.on('request_received', ({ request } = {}) => {
    if (request) toast(STR.requestReceived(request.fromId), 5000);
    sync();
  });
  socket.on('request_accepted', ({ friendId } = {}) => {
    if (friendId) toast(STR.nowFriends(friendId), 5000);
    sync();
  });
  socket.on('request_declined', () => sync());
  socket.on('unfriended', ({ conversationId } = {}) => {
    if (currentConv && currentConv.conversationId === conversationId) {
      toast('This friend removed the conversation.', 4000);
      backToInbox();
    } else sync();
  });
  socket.on('blocked_state', ({ conversationId, blocked } = {}) => {
    if (currentConv && currentConv.conversationId === conversationId) {
      currentConv.blocked = blocked;
      updateBlockedBar();
    }
    sync();
  });
  socket.on('block_removed', () => sync());

  const inThisChat = (msg) =>
    inChat && currentConv && msg && msg.conversationId === currentConv.conversationId;

  socket.on('message', (msg) => {
    if (!inThisChat(msg)) { sync(); return; }
    $('typingRow').hidden = true;
    addMessage(msg.text, 'peer', { id: msg.id, replyTo: msg.replyTo });
    sync();
  });
  socket.on('image', (msg) => {
    if (!inThisChat(msg) || !msg.data) { sync(); return; }
    $('typingRow').hidden = true;
    const url = URL.createObjectURL(new Blob([msg.data], { type: msg.mime || 'image/jpeg' }));
    addImageMessage(url, 'peer', { id: msg.id, replyTo: msg.replyTo });
    sync();
  });
  socket.on('voice', (msg) => {
    if (!inThisChat(msg) || !msg.data) { sync(); return; }
    $('typingRow').hidden = true;
    const url = URL.createObjectURL(new Blob([msg.data], { type: msg.mime || 'audio/webm' }));
    addVoiceMessage(url, msg.duration || 0, 'peer', { id: msg.id, replyTo: msg.replyTo });
    sync();
  });
  socket.on('reaction', (event) => {
    if (!inThisChat(event)) return;
    const entry = msgRegistry.get(event.messageId);
    if (!entry) return;
    entry.reactions.peer = event.emoji || null;
    renderReactions(event.messageId);
  });
  socket.on('seen', (event) => {
    if (inThisChat(event)) showSeen(event.messageId);
  });
  socket.on('abuse_warning', (abuse) => showAbuseWarning(abuse));
  socket.on('typing', (event) => {
    if (!inThisChat(event)) return;
    $('typingRow').hidden = !event.isTyping;
    $('typingRow').textContent = `${currentConv.friendId} is typing…`;
    clearTimeout(peerTypingTimer);
    if (event.isTyping) {
      peerTypingTimer = setTimeout(() => { $('typingRow').hidden = true; }, 3500);
    }
  });

  socket.on('call_consent_state', (state) => {
    if (!inThisChat(state)) return;
    myConsent = Boolean(state.you);
    peerConsent = Boolean(state.peer);
    updateConsentUI();
  });
  socket.on('call_incoming', (data) => {
    if (!data) return;
    if (!inChat || !currentConv || currentConv.conversationId !== data.conversationId) {
      // Open the friend's chat so they can accept/decline there.
      pendingIncomingCall = data;
      openConversation(data.conversationId, data.from);
      return;
    }
    showIncomingCall(data);
  });
  socket.on('call_answered', async ({ sdp } = {}) => {
    if (callState !== 'outgoing' || !pc) return;
    try {
      await pc.setRemoteDescription(sdp);
      flushPendingIce();
      setCallActive();
    } catch { endCallLocal(STR.callEnded); }
  });
  socket.on('call_ice', async ({ candidate } = {}) => {
    if (!candidate) return;
    if (pc && pc.remoteDescription) {
      try { await pc.addIceCandidate(candidate); } catch { /* stale */ }
    } else pendingIce.push(candidate);
  });
  socket.on('call_declined', () => {
    if (callState === 'outgoing') endCallLocal(STR.callDeclined);
  });
  socket.on('call_ended', ({ reason } = {}) => {
    if (callState !== 'idle') {
      endCallLocal(reason === 'consent_revoked' ? STR.callRevoked : STR.callEnded);
    }
  });
  socket.on('disconnect', () => {
    if (callState !== 'idle') endCallLocal(STR.callEnded);
  });
  socket.on('connect', () => {
    if (store.get('token', null) && myId) authenticate();
  });
  return socket;
}
let pendingIncomingCall = null;
function showIncomingCall(data) {
  if (callState !== 'idle') return;
  callState = 'incoming';
  incomingOffer = data.sdp;
  showCallBar(STR.callIncoming(data.from || 'Your friend'), ['accept', 'decline']);
}

function authenticate() {
  return new Promise((resolve) => {
    ensureSocket();
    const token = store.get('token', null);
    if (!token) { showScreen('home'); return resolve({ ok: false }); }
    const send = () => socket.emit('auth', { token }, (res) => {
      if (!res || !res.ok) {
        store.del('token');
        store.del('userId');
        myId = null;
        showScreen('home');
        return resolve(res || { ok: false });
      }
      myId = res.userId;
      store.set('userId', myId);
      $('myIdText').textContent = myId;
      friends = res.friends || [];
      requests = res.requests || { incoming: [], outgoing: [] };
      renderFriends();
      renderRequests();
      if (res.unbannedNotice) toast(STR.unbanned, 5000);
      if (res.restricted) showRestricted(res.helpMessages);
      else {
        restricted = false;
        if (!inChat) showScreen('inbox');
      }
      resolve(res);
    });
    if (socket.connected) send();
    else socket.once('connect', send);
  });
}
function connectAndAuth() {
  ensureSocket();
  if (!socket.connected) socket.connect();
  return authenticate();
}

/* ---------------- events ---------------- */
function init() {
  ensureSocket();
  fetch('/api/stats').then((r) => r.json())
    .then((s) => { $('onlineCount').textContent = s.online; }).catch(() => {});

  $('tabRegister').addEventListener('click', () => setAuthMode('register'));
  $('tabLogin').addEventListener('click', () => setAuthMode('login'));
  $('authSubmit').addEventListener('click', submitAuth);
  for (const id of ['authId', 'authPassword']) {
    $(id).addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); submitAuth(); }
    });
  }
  setAuthMode('register');

  $('copyIdBtn').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(myId || '');
      toast(STR.copied);
    } catch {
      toast('Your ID is ' + myId);
    }
  });
  $('logoutBtn').addEventListener('click', logout);
  $('restrictedLogoutBtn').addEventListener('click', logout);

  $('searchBtn').addEventListener('click', doSearch);
  $('searchInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); doSearch(); }
  });

  $('backBtn').addEventListener('click', backToInbox);

  // Send via explicit click / Enter, not only form submission
  // (some embedded browsers intercept form submits). Input clears
  // synchronously, so click+submit can never double-send.
  function sendChatMessage() {
    const input = $('messageInput');
    const text = input.value.trim();
    if (!text || !socket || !currentConv) return;
    input.value = '';
    socket.emit('typing', { conversationId: currentConv.conversationId, isTyping: false });
    socket.emit('message',
      { conversationId: currentConv.conversationId, text, ...replyPayload() }, (res) => {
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
    if (e.key === 'Enter') { e.preventDefault(); sendChatMessage(); }
  });
  $('composer').addEventListener('submit', (e) => { e.preventDefault(); sendChatMessage(); });
  $('messageInput').addEventListener('input', () => {
    if (!socket || !currentConv) return;
    socket.emit('typing', { conversationId: currentConv.conversationId, isTyping: true });
    clearTimeout(typingTimer);
    typingTimer = setTimeout(() => {
      if (currentConv) {
        socket.emit('typing', { conversationId: currentConv.conversationId, isTyping: false });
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

  $('attachBtn').addEventListener('click', () => $('imageInput').click());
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
    if (!socket || !currentConv) { e.target.checked = false; return; }
    const allow = e.target.checked;
    socket.emit('call_consent',
      { conversationId: currentConv.conversationId, allow }, (res) => {
        if (res && res.ok) {
          myConsent = Boolean(res.you);
          peerConsent = Boolean(res.peer);
          updateConsentUI();
        }
      });
    if (!allow && callState !== 'idle') endCallLocal(STR.callRevoked);
  });
  $('callBtn').addEventListener('click', startCall);
  $('callAcceptBtn').addEventListener('click', acceptCall);
  $('callDeclineBtn').addEventListener('click', () => {
    if (socket && currentConv) {
      socket.emit('call_decline', { conversationId: currentConv.conversationId });
    }
    endCallLocal(null);
  });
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
  $('reportBtn').addEventListener('click', () => $('reportModal').classList.remove('hidden'));
  $('closeReport').addEventListener('click', () => $('reportModal').classList.add('hidden'));
  $('reportModal').addEventListener('click', (e) => {
    if (e.target === e.currentTarget) e.currentTarget.classList.add('hidden');
  });
  $('reportReasons').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-reason]');
    if (!btn || !socket || !currentConv) return;
    $('reportModal').classList.add('hidden');
    socket.emit('report',
      { conversationId: currentConv.conversationId, reason: btn.dataset.reason }, (res) => {
        if (res && res.ok) {
          currentConv.blocked = true;
          updateBlockedBar();
          toast(STR.reported);
          sync();
        }
      });
  });
  $('blockOnlyBtn').addEventListener('click', () => {
    if (!socket || !currentConv) return;
    $('reportModal').classList.add('hidden');
    socket.emit('block', { conversationId: currentConv.conversationId }, (res) => {
      if (res && res.ok) {
        currentConv.blocked = true;
        updateBlockedBar();
        $('unblockBtn').classList.remove('hidden');
        toast(STR.blockedMsg);
        sync();
      }
    });
  });
  $('unblockBtn').addEventListener('click', () => {
    if (!socket || !currentConv) return;
    socket.emit('unblock', { conversationId: currentConv.conversationId }, (res) => {
      if (res && res.ok) {
        currentConv.blocked = false;
        updateBlockedBar();
        sync();
      } else toast('Only the person who blocked, or the admin, can remove this block.');
    });
  });
  $('unfriendBtn').addEventListener('click', () => {
    if (!socket || !currentConv) return;
    if (!window.confirm(`Remove ${currentConv.friendId} from your friends? The conversation will be deleted for both of you.`)) return;
    socket.emit('unfriend', { conversationId: currentConv.conversationId }, (res) => {
      if (res && res.ok) {
        toast(STR.unfriended);
        backToInbox();
      }
    });
  });

  // Returning user with a saved session goes straight to their friends.
  if (store.get('token', null)) connectAndAuth();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
}

document.addEventListener('DOMContentLoaded', init);
