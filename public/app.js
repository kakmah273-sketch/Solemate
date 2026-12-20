'use strict';
/* Soulmate client — two options, no sign-up:
   1) Direct Live Chat: auto-connect one-to-one with someone online now.
   2) Search UID: anyone with the SAME UID joins that group chat
      (up to 20 people); history is saved and always there.
   Identity is a random device token in localStorage.
   English UI; chat text in Bangla/Hindi/Arabic renders via font stack. */

/* Hidden owner entry (no visible admin link for visitors):
   - type "admin" anywhere on the public site (not inside a field)
   - tap the Soulmate logo 5 times quickly
   - open a link ending in #owner
   All three go to the admin login page; login still required. */
(function hiddenOwnerEntry() {
  try {
  const goAdmin = () => { window.location.href = '/admin.html'; };
  if (window.location && window.location.hash === '#owner') { goAdmin(); return; }
  window.addEventListener('hashchange', () => {
    if (window.location && window.location.hash === '#owner') goAdmin();
  });

  let typed = '';
  let typedTimer = null;
  document.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    if (!e.key || e.key.length !== 1 || !/[a-z]/i.test(e.key)) { typed = ''; return; }
    typed = (typed + e.key.toLowerCase()).slice(-5);
    clearTimeout(typedTimer);
    typedTimer = setTimeout(() => { typed = ''; }, 1500);
    if (typed === 'admin') { typed = ''; goAdmin(); }
  });

  let taps = 0;
  let tapTimer = null;
  const onLogoTap = (e) => {
    e.preventDefault();
    taps += 1;
    clearTimeout(tapTimer);
    tapTimer = setTimeout(() => { taps = 0; }, 2000);
    if (taps >= 5) { taps = 0; goAdmin(); }
  };
  if (document.querySelectorAll) document.querySelectorAll('.brand, .hero-logo').forEach((el) => {
    el.addEventListener('click', onLogoTap);
  });
  } catch { /* hidden entry must never break the site */ }
})();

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
  featureOff: 'That feature is turned off by the admin right now.',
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
let lastMsgDay = '';
let unreadDividerBeforeId = null;
let renderingHistory = false;
let jumpUnreadCount = 0; // peer msgs arrived while scrolled up (v31)
let pinnedMsg = null;
let starredIds = new Set();
let recorders = new Map(); // slot/nickname -> {nickname,kind,timer}
let selectMode = false;
let selectedIds = new Set();
let editTargetId = null;
let forwardIds = [];
let reportMessageId = null;
let reportSlotOverride = null;
let recentSummary = new Map(); // uid -> recent_summary chat
let archivedOpen = false;
let expandedRecentUid = null;
let unlockedChats = new Set();
let pendingLockedUid = null;
let pendingVoice = null; // {blob,url,duration,audio}
let voiceRecordingActive = false;
let videoRecordingActive = false;
let audioCtx = null;
let ringToneInt = null;
let recentSummaryInFlight = false;

/* ---- per-chat device-local preferences + drafts ---- */
const PREF_DEFAULTS = {
  wallpaper: 'cream', wallpaperData: '', theme: 'ocean', bubble: 'rounded',
  fontSize: 'm', tone: 'chime', notif: true, ringtone: 'classic',
  hideMedia: false, muted: false, archived: false, pinnedChat: false,
  lockHash: '', localName: '', disappearingSec: 0,
  fingerprintLock: false, fingerprintCredentialId: '',
};
/* Device-wide privacy controls (read receipts / online / last seen).
   Stored on this device and on the server device record; the server
   enforces them. Defaults are all on. */
const PRIVACY_DEFAULTS = { readReceipts: true, onlineStatus: true, lastSeen: true };
let privacySettings = null;
function normalizePrivacyClient(input) {
  const out = { ...PRIVACY_DEFAULTS };
  if (input && typeof input === 'object') {
    for (const k of Object.keys(PRIVACY_DEFAULTS)) {
      if (typeof input[k] === 'boolean') out[k] = input[k];
    }
  }
  return out;
}
function getPrivacy() {
  if (!privacySettings) {
    const stored = store.get('privacySettings', null);
    privacySettings = normalizePrivacyClient(stored);
  }
  return privacySettings;
}
function storedPrivacy() {
  const stored = store.get('privacySettings', null);
  return stored ? normalizePrivacyClient(stored) : null;
}
function setPrivacy(patch, sendToServer = true) {
  privacySettings = normalizePrivacyClient({ ...getPrivacy(), ...patch });
  store.set('privacySettings', privacySettings);
  if (sendToServer && socket && socket.connected) {
    socket.emit('privacy_settings', { privacy: privacySettings }, (res) => {
      if (res && res.ok && res.privacy) {
        privacySettings = normalizePrivacyClient(res.privacy);
        store.set('privacySettings', privacySettings);
      }
    });
  }
  return privacySettings;
}
/* v25 admin-controlled features + content (defaults = all on /
   original wording until the server settings arrive). */
const FEATURE_DEFAULTS = {
  imagesEnabled: true, voiceMessagesEnabled: true,
  videoMessagesEnabled: true, stickersEnabled: true, gifsEnabled: true,
  reactionsEnabled: true, messageEditEnabled: true,
  disappearingEnabled: true, viewOnceEnabled: true,
  chatLockEnabled: true, fingerprintEnabled: true,
  privacyControlsEnabled: true, typingEnabled: true, ageGateEnabled: true,
};
const CONTENT_DEFAULTS = {
  siteName: 'Soulmate',
  heroTagline: 'Meet someone new. Every next.',
  liveTitle: 'Direct Live Chat',
  liveLine: 'Connect with someone online now.',
  uidTitle: 'Search UID',
  uidLine: 'One UID, your group \u2014 up to 20 people.',
  privateChatLabel: 'Private chat',
};
function featureOn(key) {
  const f = (typeof siteSettings !== 'undefined' && siteSettings.features) || {};
  return f[key] !== false;
}
function featureOffToast(res) {
  if (res && res.error === 'feature_disabled') {
    toast(res.message || STR.featureOff);
    return true;
  }
  return false;
}
function disappearingPayload() {
  if (!featureOn('disappearingEnabled')) return {};
  const sec = Number(getPrefs().disappearingSec) || 0;
  return sec > 0 ? { expiresInSec: sec } : {};
}
let imageViewOnce = false;
let videoViewOnce = false;
function setViewOnceToggle(kind, on) {
  if (kind === 'image') imageViewOnce = Boolean(on);
  else videoViewOnce = Boolean(on);
  const btn = $(kind === 'image' ? 'imageViewOnceToggle' : 'videoViewOnceToggle');
  if (btn) {
    btn.setAttribute('aria-pressed', String(Boolean(on)));
    btn.classList.toggle('on', Boolean(on));
  }
}
function chatKey() {
  return currentConv ? (currentConv.uid || 'live') : 'live';
}
function allChatPrefs() { return store.get('chatPrefs', {}) || {}; }
/* v28: 10 soft chat backgrounds. Old wallpaper names map to the
   closest new background so saved choices keep working. */
const WALLPAPER_LEGACY = { scene: 'cream', aurora: 'sky', hearts: 'blush',
  stars: 'mist', rose: 'blush', teal: 'mint', plain: 'pearl' };
const WALLPAPERS = ['cream', 'mint', 'sky', 'blush', 'lavender', 'sand',
  'sage', 'peach', 'mist', 'pearl', 'custom'];
function normalizeWallpaper(value) {
  if (WALLPAPERS.includes(value)) return value;
  return WALLPAPER_LEGACY[value] || 'cream';
}
function getPrefs(key) {
  const all = allChatPrefs();
  const prefs = { ...PREF_DEFAULTS, ...(all[key || chatKey()] || {}) };
  prefs.wallpaper = normalizeWallpaper(prefs.wallpaper);
  return prefs;
}
function setPref(key, patch) {
  const all = allChatPrefs();
  all[key] = { ...PREF_DEFAULTS, ...(all[key] || {}), ...patch };
  store.set('chatPrefs', all);
  return all[key];
}
function applyChatPrefs() {
  const shell = $('chatShell');
  if (!shell || !shell.dataset) return;
  const prefs = getPrefs();
  shell.dataset.theme = prefs.theme;
  shell.dataset.bubble = prefs.bubble;
  shell.dataset.fontsize = prefs.fontSize;
  shell.dataset.wallpaper = prefs.wallpaper;
  shell.classList.toggle('hide-media', Boolean(prefs.hideMedia));
  const scene = shell.querySelector ? shell.querySelector('.chat-scene') : null;
  if (scene) scene.classList.add('hidden'); // v28 soft backgrounds replace scene
  if (prefs.wallpaper === 'custom' && prefs.wallpaperData) {
    shell.style.backgroundImage = 'url(' + prefs.wallpaperData + ')';
    shell.style.backgroundSize = 'cover';
    shell.style.backgroundPosition = 'center';
  } else {
    shell.style.backgroundImage = '';
  }
}
function getDrafts() { return store.get('drafts', {}) || {}; }
function saveDraft(key, text) {
  const drafts = getDrafts();
  if (text && text.trim()) drafts[key] = text; else delete drafts[key];
  store.set('drafts', drafts);
}
function draftFor(key) { return getDrafts()[key] || ''; }
function localUnreadMap() { return store.get('unread', {}) || {}; }
function setLocalUnread(uid, n) {
  const map = localUnreadMap();
  if (n > 0) map[uid] = n; else delete map[uid];
  store.set('unread', map);
}
function fmtClock(ts) {
  if (!ts) return '';
  return new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}
function fmtDayLabel(ts) {
  const d = new Date(ts);
  const today = new Date();
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return d.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
}
function fmtDateTime(ts) {
  if (!ts) return '—';
  return fmtDayLabel(ts) + ', ' + fmtClock(ts);
}
/* Synthesized tones (WebAudio oscillators, no audio files). */
const TONE_PATTERNS = {
  chime: [[880, 0, .14], [1318, .12, .2]],
  pop: [[520, 0, .07], [760, .06, .09]],
  bell: [[1568, 0, .35], [2093, .02, .25]],
  soft: [[659, 0, .18], [988, .14, .22]],
  none: [],
};
const RING_PATTERNS = {
  classic: [[1046, 0, .18], [1046, .24, .18], [1318, .48, .3]],
  soft: [[784, 0, .3], [988, .34, .38]],
  bell: [[1568, 0, .4], [1568, .5, .4]],
  none: [],
};
function playPattern(pattern, volume) {
  if (!pattern || !pattern.length) return;
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!audioCtx) audioCtx = new AC();
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    const t0 = audioCtx.currentTime + 0.02;
    for (const [freq, delay, dur] of pattern) {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t0 + delay);
      gain.gain.exponentialRampToValueAtTime(volume || 0.12, t0 + delay + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + delay + dur);
      osc.connect(gain).connect(audioCtx.destination);
      osc.start(t0 + delay);
      osc.stop(t0 + delay + dur + 0.05);
    }
  } catch { /* audio not allowed yet */ }
}
function playMessageTone(key) {
  const prefs = getPrefs(key);
  if (!prefs.notif || prefs.muted) return;
  playPattern(TONE_PATTERNS[prefs.tone] || TONE_PATTERNS.chime, 0.1);
}
async function hashPin(pin) {
  try {
    if (crypto && crypto.subtle && window.isSecureContext) {
      const buf = await crypto.subtle.digest('SHA-256',
        new TextEncoder().encode('soulmate-lock:' + pin));
      return 'sha256:' + [...new Uint8Array(buf)]
        .map((b) => b.toString(16).padStart(2, '0')).join('');
    }
  } catch { /* fall through */ }
  let h = 2166136261;
  const str = 'soulmate-lock:' + pin;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return 'fnv:' + (h >>> 0).toString(16);
}

/* Fingerprint lock: optional WebAuthn platform-authenticator gate
   for a PIN-locked chat, on this device only. There is no server
   verification; the PIN always remains as fallback. */
function fingerprintSupported() {
  return Boolean(window.isSecureContext && window.PublicKeyCredential &&
    navigator.credentials && navigator.credentials.create &&
    navigator.credentials.get);
}
async function fingerprintAvailable() {
  if (!fingerprintSupported()) return false;
  try {
    if (PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable) {
      return await PublicKeyCredential
        .isUserVerifyingPlatformAuthenticatorAvailable();
    }
  } catch { return false; }
  return true;
}
function bufferToBase64Url(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function base64UrlToBuffer(str) {
  const pad = '='.repeat((4 - (str.length % 4)) % 4);
  const bin = atob((str + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}
async function registerFingerprint(key) {
  if (!(await fingerprintAvailable())) return false;
  const challenge = new Uint8Array(32);
  crypto.getRandomValues(challenge);
  const userId = new Uint8Array(16);
  crypto.getRandomValues(userId);
  const cred = await navigator.credentials.create({
    publicKey: {
      challenge,
      rp: { name: 'Soulmate', id: window.location.hostname },
      user: { id: userId, name: 'soulmate-chat-lock',
        displayName: 'Soulmate chat lock' },
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 },
        { type: 'public-key', alg: -257 },
      ],
      authenticatorSelection: {
        authenticatorAttachment: 'platform',
        userVerification: 'required',
        residentKey: 'preferred',
      },
      timeout: 60000,
      attestation: 'none',
    },
  });
  if (!cred || !cred.rawId) return false;
  setPref(key, { fingerprintLock: true,
    fingerprintCredentialId: bufferToBase64Url(cred.rawId) });
  return true;
}
async function verifyFingerprint(key) {
  const prefs = getPrefs(key);
  if (!prefs.fingerprintLock || !prefs.fingerprintCredentialId) return false;
  if (!(await fingerprintAvailable())) return false;
  const challenge = new Uint8Array(32);
  crypto.getRandomValues(challenge);
  const assertion = await navigator.credentials.get({
    publicKey: {
      challenge,
      allowCredentials: [{
        id: base64UrlToBuffer(prefs.fingerprintCredentialId),
        type: 'public-key', transports: ['internal'],
      }],
      userVerification: 'required',
      timeout: 60000,
    },
  });
  return Boolean(assertion);
}
function refreshFingerprintUI() {
  const prefs = getPrefs();
  setToggleBtn('fingerprintToggleBtn', prefs.fingerprintLock);
  const note = $('fingerprintNote');
  if (!note) return;
  if (!fingerprintSupported()) {
    note.textContent = 'Fingerprint unlock is not available in this ' +
      'browser. Your PIN still works.';
    return;
  }
  note.textContent = prefs.fingerprintLock
    ? 'Fingerprint unlock is on for this chat, on this device only. Your PIN still works.'
    : 'Optional fingerprint unlock on this device only. Your PIN still works.';
  fingerprintAvailable().then((ok) => {
    if (!ok && note) {
      note.textContent = 'No fingerprint sensor is available here. ' +
        'Your PIN still works.';
    }
  }).catch(() => {});
}

function emitRecording(kind, isRecording) {
  if (!socket || !currentConv) return;
  socket.emit('recording',
    { channelId: currentConv.channelId, kind, isRecording });
}
/* v31 WhatsApp-style scroll: auto-scroll only when already near
   the bottom (or own message); if reading history, don't yank —
   show jump-to-bottom with unread badge instead. */
function isNearBottom(box) {
  if (!box) return true;
  return box.scrollHeight - box.scrollTop - box.clientHeight < 140;
}
function updateJumpBottomBtn() {
  const btn = $('jumpBottomBtn');
  if (!btn) return;
  const box = $('messages');
  const show = inChat && box && !isNearBottom(box);
  btn.classList.toggle('hidden', !show);
  const badge = $('jumpUnreadBadge');
  if (badge) {
    badge.textContent = jumpUnreadCount > 99 ? '99+' : String(jumpUnreadCount);
    badge.classList.toggle('hidden', jumpUnreadCount === 0);
  }
  btn.setAttribute('aria-label', jumpUnreadCount
    ? 'Jump to latest messages, ' + jumpUnreadCount + ' new'
    : 'Jump to latest messages');
}
function scrollMessagesToBottom(smooth) {
  const box = $('messages');
  if (!box) return;
  jumpUnreadCount = 0;
  if (smooth && box.scrollTo) box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' });
  else box.scrollTop = box.scrollHeight;
  updateJumpBottomBtn();
}
function scrollToMessage(id) {
  const entry = msgRegistry.get(id);
  if (!entry) { toast('That message is not in the loaded history.'); return false; }
  entry.wrap.scrollIntoView({ behavior: 'smooth', block: 'center' });
  entry.wrap.classList.add('highlight-flash');
  setTimeout(() => entry.wrap.classList.remove('highlight-flash'), 1700);
  return true;
}

function showScreen(name) {
  currentScreen = name;
  for (const s of ['home', 'waiting', 'chat', 'restricted']) {
    $('screen-' + s).classList.toggle('hidden', s !== name);
  }
  // Chat view: one slim header only — the global topbar hides.
  if (document.body && document.body.classList) {
    document.body.classList.toggle('in-chat', name === 'chat');
  }
  window.scrollTo({ top: 0 });
  // Phone back from chat/waiting returns home instead of leaving.
  if (name !== 'home') ensureBackGuard();
  else if (!anyLayerOpen()) consumeBackGuard();
}
/* Phone back button (owner request): back from chat settings or any
   function returns to the chat underneath — it must never throw the
   user out of the site. A single history guard entry is pushed when
   entering chat/waiting or opening any layer; popstate closes the
   top layer first, then chat -> home, waiting -> home. On the home
   screen with nothing open, back behaves normally. */
const BACK_LAYERS = ['warningAlert', 'pinModal', 'settingsModal',
  'forwardModal', 'starredModal', 'infoModal', 'reportModal',
  'safetyModal', 'msgMenu', 'overflowMenu', 'attachSheet',
  'stickerPanel', 'emojiPanel', 'videoPanel', 'recordBar',
  'imagePreviewBar', 'selectBar', 'editBar', 'replyBar', 'helpPanel'];
let currentScreen = 'home';
let backGuardActive = false;
let suppressNextPop = false;
let backNavReady = false;
function ensureBackGuard() {
  if (backGuardActive || typeof history === 'undefined' || !history.pushState) return;
  try {
    history.pushState({ soulmateBackGuard: true }, '');
    backGuardActive = true;
  } catch { /* history unavailable: in-app back buttons still work */ }
}
function consumeBackGuard() {
  if (!backGuardActive || typeof history === 'undefined') return;
  backGuardActive = false;
  suppressNextPop = true;
  try { history.back(); } catch { suppressNextPop = false; }
}
function isLayerOpen(id) {
  const el = $(id);
  return Boolean(el && el.classList && !el.classList.contains('hidden'));
}
function anyLayerOpen() {
  return selectMode || BACK_LAYERS.some(isLayerOpen);
}
function closeTopLayer() {
  const hide = (id) => { const el = $(id); if (el) el.classList.add('hidden'); };
  if (isLayerOpen('warningAlert')) { hide('warningAlert'); return true; }
  if (isLayerOpen('pinModal')) { pendingLockedUid = null; hide('pinModal'); return true; }
  for (const id of ['settingsModal', 'forwardModal', 'starredModal',
                    'infoModal', 'reportModal', 'safetyModal']) {
    if (isLayerOpen(id)) { hide(id); return true; }
  }
  if (isLayerOpen('msgMenu')) { closeMsgMenu(); return true; }
  if (isLayerOpen('overflowMenu')) {
    hide('overflowMenu');
    const btn = $('overflowBtn');
    if (btn) btn.setAttribute('aria-expanded', 'false');
    return true;
  }
  for (const id of ['attachSheet', 'stickerPanel', 'emojiPanel']) {
    if (isLayerOpen(id)) { hide(id); return true; }
  }
  if (isLayerOpen('videoPanel')) { closeVideoRecorder(); return true; }
  if (isLayerOpen('recordBar')) { cancelRecording(); return true; }
  if (isLayerOpen('imagePreviewBar')) { clearPendingImage(); return true; }
  if (selectMode || isLayerOpen('selectBar')) { exitSelectMode(); return true; }
  if (isLayerOpen('editBar')) { cancelEditMessage(); return true; }
  if (isLayerOpen('replyBar')) { clearReplyTarget(); return true; }
  if (isLayerOpen('helpPanel')) { hide('helpPanel'); return true; }
  return false;
}
function handlePhoneBack() {
  backGuardActive = false;
  if (closeTopLayer()) {
    // Back landed on the chat (or home) underneath the layer.
    if (currentScreen !== 'home' || anyLayerOpen()) ensureBackGuard();
    return;
  }
  if (currentScreen === 'chat') { backHome(); return; }
  if (currentScreen === 'waiting') {
    if (socket) socket.emit('live_leave', {});
    showScreen('home');
    return;
  }
  if (currentScreen === 'restricted') { showScreen('home'); return; }
  // Home with nothing open: guard already consumed, next back leaves.
}
function initBackNavigation() {
  if (backNavReady || typeof window === 'undefined' ||
      !window.addEventListener) return;
  backNavReady = true;
  window.addEventListener('popstate', () => {
    if (suppressNextPop) { suppressNextPop = false; return; }
    handlePhoneBack();
  });
  if (typeof MutationObserver !== 'undefined') {
    const observer = new MutationObserver(() => {
      if (anyLayerOpen()) ensureBackGuard();
      else if (currentScreen === 'home') consumeBackGuard();
    });
    for (const id of BACK_LAYERS) {
      const el = $(id);
      if (el && el.classList) {
        observer.observe(el, { attributes: true, attributeFilter: ['class'] });
      }
    }
  }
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
function toast(msg, ms = 3400, kind) {
  const el = $('toast');
  el.textContent = msg;
  // Clear feedback kind: success (green edge) / error (red edge).
  const k = kind || (/could not|problem|failed|not allowed|too large|invalid|wrong|slow down|not available|denied|blocked/i.test(msg)
    ? 'error'
    : /copied|sent|saved|pinned|starred|forwarded|unbanned|can chat again|welcome/i.test(msg)
      ? 'success' : '');
  el.classList.toggle('toast-error', k === 'error');
  el.classList.toggle('toast-success', k === 'success');
  if (el.setAttribute) el.setAttribute('role', k === 'error' ? 'alert' : 'status');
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
  const input = $('uidInput');
  if (input && input.setAttribute) input.setAttribute('aria-invalid', 'true');
}
function hideUidError() {
  $('uidError').classList.add('hidden');
  const input = $('uidInput');
  if (input && input.removeAttribute) input.removeAttribute('aria-invalid');
}

function recentUids() { return store.get('recentUids', []); }
function rememberUid(uid) {
  const list = [uid, ...recentUids().filter((u) => u !== uid)].slice(0, 8);
  store.set('recentUids', list);
  renderRecentUids();
}
function recentRowEl(uid) {
  const prefs = getPrefs(uid);
  const summary = recentSummary.get(uid) || {};
  const draft = draftFor(uid);
  const unread = (summary.unreadCount || 0) + (localUnreadMap()[uid] || 0);
  const wrap = document.createElement('div');
  wrap.className = 'recent-row-wrap';
  const row = document.createElement('div');
  row.className = 'row recent-row';
  const main = document.createElement('button');
  main.type = 'button';
  main.className = 'row-main recent-main';
  main.dataset.action = 'open';
  main.dataset.uid = uid;
  const name = document.createElement('strong');
  name.textContent = (prefs.pinnedChat ? '📌 ' : '') +
    (summary.name || prefs.localName || uid) +
    (prefs.muted ? ' 🔕' : '') + (prefs.lockHash ? ' 🔒' : '');
  const sub = document.createElement('span');
  sub.className = 'row-sub' + (draft ? ' draft-preview' : '');
  sub.textContent = draft
    ? 'Draft: ' + draft
    : summary.lastSnippet
      ? ((summary.lastFromNickname ? summary.lastFromNickname + ': ' : '') + summary.lastSnippet)
      : 'Group chat · tap to reopen';
  main.append(name, sub);
  row.appendChild(main);
  const meta = document.createElement('span');
  meta.className = 'row-meta';
  if (summary.lastTs) {
    const time = document.createElement('span');
    time.className = 'row-time';
    time.textContent = fmtTime(summary.lastTs);
    meta.appendChild(time);
  }
  if (unread > 0) {
    const badge = document.createElement('span');
    badge.className = 'unread-badge';
    badge.textContent = unread > 99 ? '99+' : String(unread);
    meta.appendChild(badge);
  }
  row.appendChild(meta);
  const dots = document.createElement('button');
  dots.type = 'button';
  dots.className = 'recent-dots';
  dots.textContent = '⋯';
  dots.title = 'Chat options';
  dots.setAttribute('aria-label', 'Options for ' + uid);
  dots.dataset.action = 'menu';
  dots.dataset.uid = uid;
  row.appendChild(dots);
  wrap.appendChild(row);
  if (expandedRecentUid === uid) {
    const actions = document.createElement('div');
    actions.className = 'recent-actions';
    const mk = (action, label) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'plain-btn small';
      b.textContent = label;
      b.dataset.action = action;
      b.dataset.uid = uid;
      actions.appendChild(b);
    };
    mk('open', 'Open');
    mk('pin', prefs.pinnedChat ? 'Unpin' : 'Pin');
    mk('mute', prefs.muted ? 'Unmute' : 'Mute');
    mk('archive', prefs.archived ? 'Unarchive' : 'Archive');
    wrap.appendChild(actions);
  }
  return wrap;
}
function renderRecentUids() {
  const list = recentUids();
  const box = $('recentUidList');
  const archivedBox = $('archivedList');
  if (!box) return;
  $('recentUids').classList.toggle('hidden', list.length === 0);
  const sortKey = (uid) => {
    const prefs = getPrefs(uid);
    const summary = recentSummary.get(uid) || {};
    return (prefs.pinnedChat ? 1e15 : 0) + (summary.lastTs || 0);
  };
  const active = list.filter((u) => !getPrefs(u).archived)
    .sort((a, b) => sortKey(b) - sortKey(a));
  const archived = list.filter((u) => getPrefs(u).archived)
    .sort((a, b) => sortKey(b) - sortKey(a));
  box.innerHTML = '';
  for (const uid of active) box.appendChild(recentRowEl(uid));
  if (archivedBox) {
    archivedBox.innerHTML = '';
    for (const uid of archived) archivedBox.appendChild(recentRowEl(uid));
    archivedBox.classList.toggle('hidden', !archivedOpen || archived.length === 0);
  }
  const toggle = $('archivedToggle');
  if (toggle) {
    toggle.classList.toggle('hidden', archived.length === 0);
    toggle.textContent = (archivedOpen ? '▾ ' : '▸ ') + 'Archived (' + archived.length + ')';
    if (toggle.setAttribute) toggle.setAttribute('aria-expanded', String(archivedOpen));
  }
}
async function fetchRecentSummary() {
  const uids = recentUids();
  if (!uids.length || !socket || !socket.connected || recentSummaryInFlight) return;
  recentSummaryInFlight = true;
  try {
    const res = await emitAck('recent_summary', { uids });
    if (res && res.ok && Array.isArray(res.chats)) {
      for (const chat of res.chats) {
        if (!chat || !chat.uid) continue;
        recentSummary.set(chat.uid, chat);
        // Server count is authoritative at fetch time; local increments
        // after this point add on top (avoids double-counting).
        setLocalUnread(chat.uid, 0);
      }
      renderRecentUids();
    }
  } catch { /* older server: recent list still works without summary */ }
  recentSummaryInFlight = false;
}
function handleOtherRoomMessage(msg, snippet) {
  if (!msg || msg.mine || !msg.channelId || !msg.channelId.startsWith('room:')) return;
  const uid = msg.channelId.slice(5);
  setLocalUnread(uid, (localUnreadMap()[uid] || 0) + 1);
  const summary = recentSummary.get(uid) || { uid };
  summary.lastTs = msg.ts || Date.now();
  summary.lastSnippet = snippet || msg.text || '';
  summary.lastFromNickname = msg.fromNickname || '';
  recentSummary.set(uid, summary);
  if (!recentUids().includes(uid)) rememberUid(uid);
  renderRecentUids();
  playMessageTone(uid);
  toast('New message in ' + (summary.name || getPrefs(uid).localName || uid), 4500);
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
/* Admin-controlled site settings (announcement / maintenance / toggles) */
let siteSettings = { maintenance: false, liveChatEnabled: true, uidEnabled: true,
  callsEnabled: true, groupLimit: 20, announcement: null,
  features: { ...FEATURE_DEFAULTS }, content: { ...CONTENT_DEFAULTS } };
function applySiteSettings(next) {
  if (!next || typeof next !== 'object') return;
  siteSettings = { ...siteSettings, ...next,
    features: { ...FEATURE_DEFAULTS, ...(next.features || {}) },
    content: { ...CONTENT_DEFAULTS, ...(next.content || {}) } };
  // v25 editable content (textContent only — never innerHTML).
  const c = siteSettings.content;
  const setText = (id, value) => {
    const el = $(id);
    if (el && value) el.textContent = value;
  };
  setText('brandText', c.siteName);
  setText('heroTitle', c.siteName);
  setText('heroSub', c.heroTagline);
  setText('liveTitle', c.liveTitle);
  setText('liveLine', c.liveLine);
  setText('uidTitle', c.uidTitle);
  setText('uidLine', c.uidLine);
  const label = c.privateChatLabel || CONTENT_DEFAULTS.privateChatLabel;
  const priv = $('privateChatLabel');
  if (priv) {
    priv.textContent = '\uD83D\uDD12 ' + label;
    priv.title = label;
  }
  setText('privacyHeading', 'Privacy \u00B7 \uD83D\uDD12 ' + label);
  setText('privacyNote', label + ', protected in transit. ' +
    'Safety reports can be reviewed by the admin.');
  if (c.siteName && typeof document !== 'undefined') {
    document.title = c.siteName + ' \u2014 Live Chat & Private UID Chat';
  }
  // v25 feature visibility: hide controls the admin turned off.
  if (document.querySelectorAll) {
    document.querySelectorAll('[data-feature]').forEach((el) => {
      el.classList.toggle('hidden', !featureOn(el.dataset.feature));
    });
  }
  const attachBtn = $('attachBtn');
  if (attachBtn) {
    const anyAttach = ['imagesEnabled', 'videoMessagesEnabled',
      'gifsEnabled', 'stickersEnabled'].some((k) => featureOn(k));
    attachBtn.classList.toggle('hidden', !anyAttach);
  }
  const composerEl = $('composer');
  if (composerEl) {
    composerEl.classList.toggle('voice-off', !featureOn('voiceMessagesEnabled'));
  }
  if (!featureOn('viewOnceEnabled')) {
    setViewOnceToggle('image', false);
    setViewOnceToggle('video', false);
    const imgToggle = $('imageViewOnceToggle');
    if (imgToggle) imgToggle.classList.add('hidden');
    const vidToggle = $('videoViewOnceToggle');
    if (vidToggle) vidToggle.classList.add('hidden');
  } else {
    const imgToggle = $('imageViewOnceToggle');
    if (imgToggle) imgToggle.classList.remove('hidden');
  }
  for (const id of ['announcementBar', 'announcementBarChat']) {
    const bar = $(id);
    if (!bar) continue;
    if (siteSettings.announcement) {
      bar.textContent = '📣 ' + siteSettings.announcement;
      bar.classList.remove('hidden');
    } else bar.classList.add('hidden');
  }
  const overlay = $('maintenanceOverlay');
  if (overlay) overlay.classList.toggle('hidden', !siteSettings.maintenance);
  const liveBtn = $('liveChatBtn');
  if (liveBtn) {
    liveBtn.disabled = !siteSettings.liveChatEnabled || siteSettings.maintenance;
    liveBtn.textContent = siteSettings.liveChatEnabled ? 'Start Live Chat' : 'Live Chat is off';
  }
  for (const id of ['uidEnterBtn', 'uidGenerateBtn']) {
    const b = $(id);
    if (b) b.disabled = !siteSettings.uidEnabled || siteSettings.maintenance;
  }
  const uidInput = $('uidInput');
  if (uidInput) uidInput.disabled = !siteSettings.uidEnabled || siteSettings.maintenance;
  const consent = $('callConsentToggle');
  if (consent) consent.disabled = !siteSettings.callsEnabled || siteSettings.maintenance;
  const callBtn = $('callBtn');
  if (callBtn) callBtn.title = siteSettings.callsEnabled
    ? 'Audio call — both of you must allow it first'
    : 'Audio calls are turned off right now';
}
function fetchSiteSettings() {
  fetch('/api/site-settings').then((r) => r.json())
    .then((d) => { if (d && d.settings) applySiteSettings(d.settings); })
    .catch(() => {});
}
/* v32 18+ age gate: self-declaration stored on this device,
   confirmed to the server on hello / age_confirm (server-enforced
   on live_join, live_next and room_join when admin toggle is on). */
let pendingAgeAction = null;
function ageConfirmed() { return store.get('ageConfirmed18', false) === true; }
function requireAge(action) {
  if (!featureOn('ageGateEnabled') || ageConfirmed()) { action(); return; }
  pendingAgeAction = action;
  $('ageGateError').classList.add('hidden');
  $('ageGateModal').classList.remove('hidden');
}
function confirmAge() {
  store.set('ageConfirmed18', true);
  $('ageGateModal').classList.add('hidden');
  const action = pendingAgeAction; pendingAgeAction = null;
  const go = () => { if (action) action(); };
  if (socket && socket.connected && helloDone) {
    socket.emit('age_confirm', { confirmed: true }, () => go());
  } else go();
}
function startLiveChat() { requireAge(startLiveChatInner); }
function startLiveChatInner() {
  // React instantly, before any network round-trip.
  $('waitingTitle').textContent = 'Connecting…';
  $('waitingError').classList.add('hidden');
  $('waitingRetryBtn').classList.add('hidden');
  showScreen('waiting');
  const go = () => socket.emit('live_join', {}, (res) => {
    if (!res || !res.ok) {
      if (res && res.restricted) return;
      showWaitingError((res && res.message) || 'Connection problem — check your internet and try again.');
      return;
    }
    if (res.state === 'waiting') {
      $('waitingTitle').textContent = 'Searching for someone…';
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
function enterUidChat(rawUid) { requireAge(() => enterUidChatGated(rawUid)); }
function enterUidChatGated(rawUid) {
  const uid = normalizeUid(rawUid);
  const prefs = getPrefs(uid);
  if (featureOn('chatLockEnabled') &&
      /^[a-z0-9][a-z0-9_-]{2,39}$/.test(uid) && prefs.lockHash &&
      !unlockedChats.has(uid)) {
    // Device-local chat lock: verify the PIN before joining.
    $('uidInput').value = uid;
    hideUidError();
    pendingLockedUid = uid;
    $('pinInput').value = '';
    $('pinError').classList.add('hidden');
    const fpBtn = $('fingerprintUnlockBtn');
    const fpNote = $('fingerprintUnlockNote');
    const fpOn = Boolean(featureOn('fingerprintEnabled') &&
      prefs.fingerprintLock &&
      prefs.fingerprintCredentialId && fingerprintSupported());
    if (fpBtn) fpBtn.classList.toggle('hidden', !fpOn);
    if (fpNote) fpNote.classList.toggle('hidden', !fpOn);
    $('pinModal').classList.remove('hidden');
    setTimeout(() => $('pinInput').focus(), 60);
    return;
  }
  enterUidChatUnlocked(rawUid);
}
function enterUidChatUnlocked(rawUid) {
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
  if (replyTo.id) {
    quote.classList.add('msg-quote-tap');
    quote.title = 'Jump to original message';
    quote.addEventListener('click', (e) => {
      e.stopPropagation();
      scrollToMessage(replyTo.id);
    });
  }
  bubble.appendChild(quote);
}
function addMessage(text, kind, opts = {}) {
  const box = $('messages');
  if (kind === 'system' || !opts.id) {
    const div = document.createElement('div');
    div.className = 'msg ' + kind;
    div.textContent = text;
    const wasNearSys = isNearBottom(box);
    box.appendChild(div);
    if (wasNearSys) box.scrollTop = box.scrollHeight; else updateJumpBottomBtn();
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
function renderTicks(entry) {
  if (!entry || entry.side !== 'me' || !entry.ticksEl) return;
  if (entry.pending) {
    entry.ticksEl.textContent = '🕐';
    entry.ticksEl.className = 'msg-ticks pending';
    entry.ticksEl.title = 'Sending…';
    return;
  }
  const read = Math.max(entry.readBySet.size, entry.readCountBase || 0);
  const delivered = Math.max(entry.deliveredBySet.size, entry.deliveredCountBase || 0, read);
  if (read > 0) {
    entry.ticksEl.textContent = '✓✓' + (isGroupChat() ? read : '');
    entry.ticksEl.className = 'msg-ticks read';
    entry.ticksEl.title = 'Read by ' + read;
  } else if (delivered > 0) {
    entry.ticksEl.textContent = '✓✓';
    entry.ticksEl.className = 'msg-ticks delivered';
    entry.ticksEl.title = 'Delivered';
  } else {
    entry.ticksEl.textContent = '✓';
    entry.ticksEl.className = 'msg-ticks sent';
    entry.ticksEl.title = 'Sent';
  }
}
function renderMsgMeta(entry) {
  if (!entry || !entry.metaEl) return;
  const meta = entry.meta || {};
  entry.metaEl.innerHTML = '';
  if (entry.starred) {
    const star = document.createElement('span');
    star.className = 'msg-star';
    star.textContent = '⭐';
    entry.metaEl.appendChild(star);
  }
  if (meta.editedAt && !entry.deleted) {
    const ed = document.createElement('span');
    ed.className = 'msg-edited';
    ed.textContent = 'Edited';
    entry.metaEl.appendChild(ed);
  }
  if (meta.expiresAt && !entry.deleted) {
    const exp = document.createElement('span');
    exp.className = 'msg-expires';
    exp.textContent = '⏳';
    exp.title = 'Disappearing message';
    entry.metaEl.appendChild(exp);
  }
  const time = document.createElement('span');
  time.className = 'msg-time';
  time.textContent = fmtClock(entry.ts);
  entry.metaEl.appendChild(time);
  if (entry.side === 'me' && !entry.deleted) {
    entry.ticksEl = document.createElement('span');
    entry.metaEl.appendChild(entry.ticksEl);
    renderTicks(entry);
  } else {
    entry.ticksEl = null;
  }
}
function applyDeletedMessage(id) {
  const entry = msgRegistry.get(id);
  if (!entry || entry.deleted) return;
  entry.deleted = true;
  entry.meta = { ...(entry.meta || {}), deleted: true };
  entry.text = null;
  entry.snippet = 'This message was deleted';
  entry.bubble.classList.add('deleted-msg');
  entry.bubble.innerHTML = '';
  const ph = document.createElement('span');
  ph.className = 'deleted-placeholder';
  ph.textContent = '🚫 This message was deleted';
  entry.bubble.appendChild(ph);
  entry.bubble.appendChild(entry.metaEl);
  renderMsgMeta(entry);
  renderReactions(id);
}
function removeMessageWrap(id) {
  const entry = msgRegistry.get(id);
  if (!entry) return;
  entry.wrap.remove();
  msgRegistry.delete(id);
  selectedIds.delete(id);
  refreshGrouping();
  updateSelectBar();
}
function wrapMessage(bubble, opts) {
  const { id, side, snippet, reactions, ts, senderName, senderSlot, text, msgKind, meta } = opts;
  if (id && msgRegistry.has(id)) return msgRegistry.get(id).wrap;
  const box = $('messages');
  const wasNearBottom = isNearBottom(box);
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
  const dayKey = new Date(msgTs).toDateString();
  if (dayKey !== lastMsgDay) {
    lastMsgDay = dayKey;
    lastDividerTs = msgTs;
    const divider = document.createElement('div');
    divider.className = 'time-divider date-divider';
    divider.textContent = fmtDayLabel(msgTs);
    box.appendChild(divider);
  } else if (msgTs - lastDividerTs > 15 * 60 * 1000) {
    lastDividerTs = msgTs;
    const divider = document.createElement('div');
    divider.className = 'time-divider';
    divider.textContent = fmtClock(msgTs);
    box.appendChild(divider);
  }
  if (unreadDividerBeforeId && id === unreadDividerBeforeId) {
    unreadDividerBeforeId = null;
    const divider = document.createElement('div');
    divider.className = 'unread-divider';
    divider.textContent = 'Unread messages';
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
      bubble.insertBefore(label, bubble.firstChild);
    }
  }
  const swipeIcon = document.createElement('span');
  swipeIcon.className = 'swipe-reply-icon';
  swipeIcon.setAttribute('aria-hidden', 'true');
  swipeIcon.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M10 9V5L3 12l7 7v-4.1c5 0 8.5 1.6 11 5.1-1-5-4-10-11-11z"/></svg>';
  wrap.appendChild(swipeIcon);
  const check = document.createElement('span');
  check.className = 'select-check';
  check.setAttribute('aria-hidden', 'true');
  check.textContent = '✓';
  wrap.appendChild(check);
  const deleted = Boolean(meta && meta.deleted);
  if (meta && meta.forwarded && !deleted) {
    const fwd = document.createElement('div');
    fwd.className = 'msg-forwarded';
    fwd.textContent = '↪ Forwarded';
    bubble.insertBefore(fwd, bubble.firstChild);
  }
  if (meta && meta.caption && !deleted) {
    const cap = document.createElement('div');
    cap.className = 'msg-caption';
    cap.textContent = meta.caption;
    bubble.appendChild(cap);
  }
  const metaEl = document.createElement('div');
  metaEl.className = 'msg-meta';
  bubble.appendChild(metaEl);
  // No always-visible emoji/react button beside bubbles (owner request):
  // reactions/reply live in the tap / long-press message menu, and
  // swipe-right replies. Actual reactions show as a corner badge.
  wrap.append(bubble);
  box.appendChild(wrap);
  const deliveredBySet = new Set((opts.deliveredBy || []).map((d) => d.slot || d.nickname));
  const readBySet = new Set((opts.readBy || []).map((d) => d.slot || d.nickname));
  const entry = {
    wrap, bubble, side,
    snippet: deleted ? 'This message was deleted'
      : String((meta && meta.caption) || snippet || '').slice(0, 120),
    sender, senderSlot: wrap.dataset.senderSlot, ts: msgTs,
    text: deleted ? null : (text || null), msgKind: msgKind || 'text',
    meta: meta || null, metaEl, ticksEl: null, deleted,
    starred: Boolean(opts.starred || starredIds.has(id)),
    deliveredBySet, readBySet,
    deliveredCountBase: opts.deliveredCount || 0,
    readCountBase: opts.readCount || 0,
    reactions: normalizeReactions(reactions),
    pending: Boolean(opts.pending),
  };
  msgRegistry.set(id, entry);
  if (deleted) applyDeletedMessage(id); else renderMsgMeta(entry);
  // Media visibility: blurred until tapped when the chat pref hides media.
  if (['image', 'video', 'sticker', 'gif'].includes(entry.msgKind) && !deleted) {
    bubble.classList.add('media-bubble');
    bubble.addEventListener('click', (e) => {
      const shell = $('chatShell');
      if (shell && shell.classList.contains('hide-media') &&
          !bubble.classList.contains('media-revealed')) {
        e.preventDefault();
        e.stopPropagation();
        bubble.classList.add('media-revealed');
      }
    }, true);
  }
  attachMsgGestures(wrap, bubble, id);
  refreshGrouping();
  renderReactions(id);
  if (side === 'me') {
    myLatestMsgId = id;
    clearSeenLabel();
  } else {
    lastPeerMsgId = id;
    if (socket && currentConv) {
      socket.emit('delivered', { channelId: currentConv.channelId, messageId: id });
    }
    maybeSendSeen(id);
  }
  if (meta && meta.expiresAt) {
    const delay = Number(meta.expiresAt) - Date.now();
    if (delay <= 0) {
      setTimeout(() => removeMessageWrap(id), 0);
    } else if (delay < 2147483647) {
      setTimeout(() => removeMessageWrap(id), delay);
    }
  }
  if (!renderingHistory) {
    wrap.classList.add('msg-in');
    if (side === 'me' || wasNearBottom) scrollMessagesToBottom(false);
    else { jumpUnreadCount += 1; updateJumpBottomBtn(); }
  }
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
    pressTimer = setTimeout(() => { longPressed = true; if (selectMode) toggleSelectMessage(id); else openMsgMenu(id, bubble); }, 450);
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
      if (shouldReply && !selectMode) {
        const e2 = msgRegistry.get(id);
        if (e2 && !e2.deleted) {
          if (navigator.vibrate) navigator.vibrate(15);
          setReplyTarget(id);
        }
      }
    }
  }
  bubble.addEventListener('pointerup', (e) => finishPointer(e, false));
  bubble.addEventListener('pointercancel', (e) => finishPointer(e, true));
  bubble.addEventListener('pointerleave', () => clearTimeout(pressTimer));
  bubble.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (selectMode) toggleSelectMessage(id); else openMsgMenu(id, bubble);
  });
  bubble.addEventListener('click', (e) => {
    if (suppressClick) { suppressClick = false; return; }
    if (longPressed) { longPressed = false; return; }
    if (selectMode) { toggleSelectMessage(id); return; }
    if (e.target.closest('img, video, .voice-play, .reaction-badge, button, a, .msg-quote')) return;
    openMsgMenu(id, bubble);
  });
}
function menuActionBtn(label, fn, danger) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'msg-menu-item' + (danger ? ' danger' : '');
  btn.setAttribute('role', 'menuitem');
  btn.textContent = label;
  btn.addEventListener('click', fn);
  return btn;
}
function positionMsgMenu(anchorEl) {
  const menu = $('msgMenu');
  menu.classList.remove('hidden');
  const rect = anchorEl.getBoundingClientRect();
  const menuRect = menu.getBoundingClientRect();
  let left = rect.left + rect.width / 2 - menuRect.width / 2;
  left = Math.max(8, Math.min(left, window.innerWidth - menuRect.width - 8));
  let top = rect.top - menuRect.height - 10;
  if (top < 8) top = Math.min(rect.bottom + 10, window.innerHeight - menuRect.height - 8);
  menu.style.left = left + 'px';
  menu.style.top = Math.max(8, top) + 'px';
}
function openMsgMenu(id, anchorEl) {
  if (!msgRegistry.has(id)) return;
  menuTargetId = id;
  const entry = msgRegistry.get(id);
  const row = $('msgMenuReactions');
  row.innerHTML = '';
  row.classList.toggle('hidden',
    entry.deleted || !featureOn('reactionsEnabled'));
  if (!entry.deleted && featureOn('reactionsEnabled')) {
    const mine = entry.reactions.me;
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
  }
  const actions = $('msgMenuActions');
  actions.innerHTML = '';
  const add = (label, fn, danger) => actions.appendChild(menuActionBtn(label, fn, danger));
  if (entry.deleted) {
    add('ℹ️ Message info', () => { closeMsgMenu(); openMessageInfo(id); });
    add('🗑️ Delete for me', () => confirmDeleteMessage(id, 'me', anchorEl), true);
  } else {
    add('↩️ Reply', () => { closeMsgMenu(); setReplyTarget(id); });
    add('↪️ Forward', () => { closeMsgMenu(); openForwardModal([id]); });
    add('📋 Copy', () => {
      closeMsgMenu();
      copyText(entry.text || (entry.meta && entry.meta.caption) || entry.snippet, 'Copied');
    });
    if (entry.text) {
      add('🔤 Select text', () => { closeMsgMenu(); selectMessageText(id); });
    }
    if (featureOn('messageEditEnabled') && entry.side === 'me' &&
        entry.msgKind === 'text' &&
        Date.now() - entry.ts < 15 * 60 * 1000) {
      add('✏️ Edit', () => { closeMsgMenu(); startEditMessage(id); });
    }
    add(entry.starred ? '⭐ Unstar' : '☆ Star', () => { closeMsgMenu(); toggleStarMessage(id); });
    add(pinnedMsg && pinnedMsg.id === id ? '📌 Unpin' : '📌 Pin',
      () => { closeMsgMenu(); togglePinMessage(id); });
    add('☑️ Select', () => { closeMsgMenu(); enterSelectMode(id); });
    add('ℹ️ Message info', () => { closeMsgMenu(); openMessageInfo(id); });
    if (entry.side === 'peer') {
      add('🚩 Report', () => { closeMsgMenu(); openReportForMessage(id); }, true);
    }
    if (entry.side === 'me') {
      add('🗑️ Delete for everyone', () => confirmDeleteMessage(id, 'everyone', anchorEl), true);
    }
    add('🗑️ Delete for me', () => confirmDeleteMessage(id, 'me', anchorEl), true);
  }
  positionMsgMenu(anchorEl);
}
function selectMessageText(id) {
  const entry = msgRegistry.get(id);
  if (!entry) return;
  const body = entry.bubble.querySelector('.msg-body') || entry.bubble;
  try {
    const range = document.createRange();
    range.selectNodeContents(body);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    toast('Text selected — long-press or right-click to copy.', 2600);
  } catch {
    copyText(entry.text || entry.snippet, 'Copied');
  }
}
function startEditMessage(id) {
  const entry = msgRegistry.get(id);
  if (!entry || !entry.text) return;
  editTargetId = id;
  $('editInput').value = entry.text;
  $('editBar').classList.remove('hidden');
  $('editInput').focus();
  $('editInput').select();
}
function cancelEditMessage() {
  editTargetId = null;
  const bar = $('editBar');
  if (bar) bar.classList.add('hidden');
}
async function saveEditMessage() {
  const id = editTargetId;
  const text = $('editInput').value.trim();
  if (!id || !text || !socket || !currentConv) return;
  const res = await emitAck('edit_message',
    { channelId: currentConv.channelId, messageId: id, text });
  if (res && res.ok) {
    applyEditedMessage(id, res.text || text, res.editedAt || Date.now());
    cancelEditMessage();
  } else {
    if (!featureOffToast(res)) toast(res && res.error === 'edit_expired'
      ? 'This message can no longer be edited (15 minute limit).'
      : 'Could not edit this message.');
    if (res && res.error === 'edit_expired') cancelEditMessage();
  }
}
function applyEditedMessage(id, text, editedAt) {
  const entry = msgRegistry.get(id);
  if (!entry || entry.deleted) return;
  entry.text = text;
  entry.snippet = String(text || '').slice(0, 120);
  entry.meta = { ...(entry.meta || {}), editedAt: editedAt || Date.now() };
  const body = entry.bubble.querySelector('.msg-body');
  if (body) body.innerHTML = formatMessageHtml(text);
  renderMsgMeta(entry);
}
function confirmDeleteMessage(id, scope, anchorEl) {
  const actions = $('msgMenuActions');
  actions.innerHTML = '';
  $('msgMenuReactions').classList.add('hidden');
  const label = document.createElement('p');
  label.className = 'msg-menu-confirm-label';
  label.textContent = scope === 'everyone'
    ? 'Delete for everyone?' : 'Delete for me?';
  actions.appendChild(label);
  actions.appendChild(menuActionBtn('Delete', () => {
    closeMsgMenu();
    deleteMessage(id, scope);
  }, true));
  actions.appendChild(menuActionBtn('Cancel', () => openMsgMenu(id, anchorEl)));
  positionMsgMenu(anchorEl);
}
function deleteMessage(id, scope) {
  if (!socket || !currentConv) return;
  socket.emit('delete_message',
    { channelId: currentConv.channelId, messageId: id, scope }, (res) => {
      if (res && res.ok === false) toast('Could not delete this message.');
    });
  if (scope === 'everyone') applyDeletedMessage(id);
  else removeMessageWrap(id);
  if (pinnedMsg && pinnedMsg.id === id && scope === 'everyone') {
    pinnedMsg = { ...pinnedMsg, snippet: 'This message was deleted' };
    renderPinnedBanner();
  }
}
async function toggleStarMessage(id) {
  if (!socket || !currentConv) return;
  const res = await emitAck('star_message',
    { channelId: currentConv.channelId, messageId: id });
  const entry = msgRegistry.get(id);
  if (res && res.ok) {
    if (entry) { entry.starred = Boolean(res.starred); renderMsgMeta(entry); }
    if (res.starred) starredIds.add(id); else starredIds.delete(id);
    toast(res.starred ? '⭐ Starred' : 'Removed from starred', 2000);
  } else toast('Could not update starred message.');
}
async function togglePinMessage(id) {
  if (!socket || !currentConv) return;
  const unpin = pinnedMsg && pinnedMsg.id === id;
  const res = await emitAck('pin_message',
    { channelId: currentConv.channelId, messageId: unpin ? null : id });
  if (res && res.ok) {
    pinnedMsg = res.pinned || null;
    renderPinnedBanner();
    toast(pinnedMsg ? '📌 Message pinned' : 'Message unpinned', 2000);
  } else toast('Could not pin this message.');
}
function renderPinnedBanner() {
  const banner = $('pinnedBanner');
  if (!banner) return;
  banner.classList.toggle('hidden', !pinnedMsg);
  if (pinnedMsg) {
    $('pinnedText').textContent =
      (pinnedMsg.senderName ? pinnedMsg.senderName + ': ' : '') +
      (pinnedMsg.snippet || '');
  }
}
async function unpinMessage() {
  if (!socket || !currentConv || !pinnedMsg) return;
  const res = await emitAck('pin_message',
    { channelId: currentConv.channelId, messageId: null });
  if (res && res.ok) { pinnedMsg = null; renderPinnedBanner(); }
  else toast('Could not unpin.');
}
/* ---- select multiple ---- */
function enterSelectMode(initialId) {
  selectMode = true;
  selectedIds = new Set(initialId ? [initialId] : []);
  const shell = $('chatShell');
  if (shell) shell.classList.add('select-mode');
  refreshSelectChecks();
  updateSelectBar();
}
function exitSelectMode() {
  selectMode = false;
  selectedIds = new Set();
  const shell = $('chatShell');
  if (shell) shell.classList.remove('select-mode');
  refreshSelectChecks();
  updateSelectBar();
}
function refreshSelectChecks() {
  for (const [id, entry] of msgRegistry) {
    entry.wrap.classList.toggle('selected', selectedIds.has(id));
  }
}
function toggleSelectMessage(id) {
  if (selectedIds.has(id)) selectedIds.delete(id); else selectedIds.add(id);
  refreshSelectChecks();
  updateSelectBar();
}
function updateSelectBar() {
  const bar = $('selectBar');
  if (!bar) return;
  bar.classList.toggle('hidden', !selectMode);
  const count = $('selectCount');
  if (count) count.textContent = selectedIds.size + ' selected';
}
/* ---- forward ---- */
function openForwardModal(ids) {
  forwardIds = [...ids];
  const list = $('forwardList');
  list.innerHTML = '';
  for (const uid of recentUids()) {
    const prefs = getPrefs(uid);
    const summary = recentSummary.get(uid) || {};
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'row forward-row';
    const main = document.createElement('span');
    main.className = 'row-main';
    const name = document.createElement('strong');
    name.textContent = summary.name || prefs.localName || uid;
    const sub = document.createElement('span');
    sub.className = 'row-sub';
    sub.textContent = uid === (currentConv && currentConv.uid)
      ? uid + ' · this chat' : uid;
    main.append(name, sub);
    row.appendChild(main);
    row.addEventListener('click', () => { $('forwardUidInput').value = uid; });
    list.appendChild(row);
  }
  if (!recentUids().length) {
    const note = document.createElement('p');
    note.className = 'empty-state';
    note.textContent = 'No recent groups yet — enter a UID below.';
    list.appendChild(note);
  }
  $('forwardUidInput').value = '';
  $('forwardModal').classList.remove('hidden');
}
async function sendForward() {
  const targetUid = normalizeUid($('forwardUidInput').value);
  if (!/^[a-z0-9][a-z0-9_-]{2,39}$/.test(targetUid)) {
    toast('Enter a valid UID to forward to.');
    return;
  }
  if (!socket || !currentConv || !forwardIds.length) return;
  const res = await emitAck('forward_message', {
    channelId: currentConv.channelId,
    messageIds: forwardIds,
    targetUid,
  });
  if (res && res.ok) {
    $('forwardModal').classList.add('hidden');
    if (targetUid === currentConv.uid && Array.isArray(res.messages)) {
      for (const m of res.messages) {
        if (!msgRegistry.has(m.id)) renderHistoryMessage(m);
      }
      const box = $('messages');
      box.scrollTop = box.scrollHeight;
    }
    toast('↪ Forwarded ' + (res.forwarded || forwardIds.length) +
      ' message(s) to ' + targetUid, 3000);
    forwardIds = [];
    exitSelectMode();
  } else toast('Could not forward. Check the UID and try again.');
}
/* ---- starred view + message info ---- */
async function openStarredModal() {
  $('starredModal').classList.remove('hidden');
  const list = $('starredList');
  list.innerHTML = '';
  const loading = document.createElement('p');
  loading.className = 'loading-row';
  loading.innerHTML = '<span class="spinner small" aria-hidden="true"></span>Loading starred messages…';
  list.appendChild(loading);
  if (!socket || !currentConv) return;
  const res = await emitAck('starred_list', { channelId: currentConv.channelId });
  list.innerHTML = '';
  const messages = (res && res.ok && res.messages) || [];
  if (!messages.length) {
    const note = document.createElement('p');
    note.className = 'empty-state';
    note.textContent = 'No starred messages yet. Tap a message and choose Star.';
    list.appendChild(note);
    return;
  }
  for (const m of messages) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'row starred-row';
    const main = document.createElement('span');
    main.className = 'row-main';
    const name = document.createElement('strong');
    name.textContent = '⭐ ' + (m.fromNickname || (m.mine ? 'You' : 'Partner'));
    const sub = document.createElement('span');
    sub.className = 'row-sub';
    sub.textContent = (m.text || (m.meta && m.meta.caption) || '[' + (m.kind || 'message') + ']') +
      ' · ' + fmtDateTime(m.ts);
    main.append(name, sub);
    row.appendChild(main);
    row.addEventListener('click', () => {
      $('starredModal').classList.add('hidden');
      scrollToMessage(m.id);
    });
    list.appendChild(row);
  }
}
async function openMessageInfo(id) {
  const entry = msgRegistry.get(id);
  $('infoModal').classList.remove('hidden');
  const body = $('infoBody');
  body.innerHTML = '';
  const addRow = (label, value) => {
    const row = document.createElement('div');
    row.className = 'info-row';
    const k = document.createElement('span');
    k.className = 'info-key';
    k.textContent = label;
    const v = document.createElement('span');
    v.className = 'info-value';
    v.textContent = value;
    row.append(k, v);
    body.appendChild(row);
  };
  addRow('Sent', fmtDateTime(entry ? entry.ts : null));
  if (!socket || !currentConv) return;
  const res = await emitAck('message_info',
    { channelId: currentConv.channelId, messageId: id });
  const info = res && res.ok ? res.info : null;
  if (!info) {
    if (entry && entry.side === 'me') {
      addRow('Delivered', entry.deliveredBySet.size ? 'Yes' : 'Not yet');
      addRow('Read', entry.readBySet.size ? 'Yes' : 'Not yet');
    }
    return;
  }
  body.innerHTML = '';
  addRow('Sent', fmtDateTime(info.sentAt || (entry && entry.ts)));
  const delivered = info.delivered || [];
  const read = info.read || [];
  addRow('Delivered', delivered.length
    ? delivered.map((d) => d.nickname + ' · ' + fmtDateTime(d.ts)).join(String.fromCharCode(10))
    : 'Not yet');
  addRow('Read', read.length
    ? read.map((d) => d.nickname + ' · ' + fmtDateTime(d.ts)).join(String.fromCharCode(10))
    : 'Not yet');
  if (info.editedAt) addRow('Edited', fmtDateTime(info.editedAt));
  if (info.forwarded) addRow('Forwarded', 'Yes');
}
function openReportForMessage(id) {
  const entry = msgRegistry.get(id);
  reportMessageId = id;
  reportSlotOverride = entry && entry.side === 'peer' ? entry.senderSlot : null;
  openReportModalGlobal();
}
function openReportModalGlobal() {
  const wrap = $('reportTargetWrap');
  const select = $('reportTarget');
  if (wrap && select && isGroupChat() && currentConv) {
    select.innerHTML = '';
    for (const m of currentConv.members.filter((x) => !x.me)) {
      const opt = document.createElement('option');
      opt.value = m.slot;
      opt.textContent = m.nickname + (m.online ? ' · online' : '');
      select.appendChild(opt);
    }
    if (reportSlotOverride) select.value = reportSlotOverride;
    wrap.classList.remove('hidden');
  } else if (wrap) {
    wrap.classList.add('hidden');
  }
  $('reportModal').classList.remove('hidden');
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
      if (!res || !res.ok) { featureOffToast(res); return; }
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
  const target = msgRegistry.get(messageId);
  const key = slot || nickname || 'peer';
  for (const entry of msgRegistry.values()) {
    if (entry.side !== 'me') continue;
    if (!target || entry.ts <= target.ts) {
      entry.readBySet.add(key);
      entry.deliveredBySet.add(key);
      renderTicks(entry);
    }
  }
  showSeen(messageId);
}
function recordDelivered(messageId, slot, nickname) {
  const entry = msgRegistry.get(messageId);
  if (!entry || entry.side !== 'me') return;
  entry.deliveredBySet.add(slot || nickname || 'peer');
  renderTicks(entry);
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
  if (!getPrivacy().readReceipts) return;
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
  lastMsgDay = '';
  unreadDividerBeforeId = null;
  pinnedMsg = null;
  starredIds = new Set();
  seenBy = new Map();
  for (const r of recorders.values()) clearTimeout(r.timer);
  recorders = new Map();
  exitSelectMode();
  cancelEditMessage();
  renderPinnedBanner();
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
  const typingNames = [...typers.values()].map((t) => t.nickname);
  const recordingList = [...recorders.values()];
  row.hidden = typingNames.length === 0 && recordingList.length === 0;
  if (typeof updateChatHeader === 'function' && currentConv) updateChatHeader();
  if (row.hidden) return;
  const parts = [];
  for (const r of recordingList) {
    parts.push(r.nickname + ' is recording a ' +
      (r.kind === 'video' ? 'video' : 'voice') + ' message…');
  }
  if (typingNames.length === 1) parts.push(typingNames[0] + ' is typing…');
  else if (typingNames.length === 2) parts.push(typingNames[0] + ' and ' + typingNames[1] + ' are typing…');
  else if (typingNames.length > 2) parts.push(typingNames[0] + ' and ' + (typingNames.length - 1) + ' others are typing…');
  const label = parts.join(' ');
  const labelEl = $('typingLabel');
  if (labelEl) labelEl.textContent = label;
  row.setAttribute('aria-label', label);
  const firstName = recordingList.length ? recordingList[0].nickname : typingNames[0];
  $('typingAvatar').textContent = initialOf(firstName);
  const icon = $('recordingIcon');
  if (icon) {
    icon.classList.toggle('hidden', recordingList.length === 0);
    if (recordingList.length) {
      icon.textContent = recordingList[0].kind === 'video' ? '🎥' : '🎙️';
    }
  }
}
function renderHistoryMessage(m) {
  const side = m.mine ? 'me' : 'peer';
  const opts = {
    id: m.id, replyTo: m.replyTo, reactions: m.reactions, ts: m.ts,
    senderName: m.fromNickname, senderSlot: m.fromSlot, meta: m.meta,
    deliveredBy: m.deliveredBy, readBy: m.readBy,
    deliveredCount: m.deliveredCount, readCount: m.readCount,
    starred: m.starred,
  };
  if (m.meta && m.meta.expiresAt && m.meta.expiresAt <= Date.now()) {
    return;
  } else if (m.meta && m.meta.deleted) {
    addMessage('', side, { ...opts, msgKind: m.kind || 'text' });
  } else if (m.meta && m.meta.viewOnce &&
      (m.kind === 'image' || m.kind === 'video')) {
    addViewOnceMessage(m.kind, side, opts);
  } else if ((m.kind === 'sticker' || m.kind === 'gif') && m.meta) {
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
    addMessage(m.text || '', side, { ...opts, msgKind: 'text' });
  }
}

function fmtLastSeen(ts) {
  if (!ts) return 'Offline — messages are saved';
  return 'Last seen ' + fmtDayLabel(ts).toLowerCase() + ' ' + fmtClock(ts);
}
function updateChatHeader() {
  if (!currentConv) return;
  const nameEl = $('peerName');
  const statusEl = $('peerStatus');
  const avatarEl = $('peerAvatar');
  const dotEl = $('peerOnlineDot');
  const displayName = currentConv.chatName || getPrefs().localName || '';
  // v31: WhatsApp-style header activity replaces status line.
  const typingNamesH = [...typers.values()].map((t) => t.nickname);
  const recordingH = [...recorders.values()];
  const activity = recordingH.length
    ? (isGroupChat() ? recordingH[0].nickname + ' is recording…' : 'recording audio…')
    : typingNamesH.length
      ? (isGroupChat()
        ? typingNamesH[0] + (typingNamesH.length > 1
          ? ' and ' + (typingNamesH.length - 1) + ' others are typing…'
          : ' is typing…')
        : 'typing…')
      : null;
  if (currentConv.mode === 'live') {
    nameEl.textContent = displayName || currentConv.peerName;
    statusEl.textContent = currentConv.peerOnline === false
      ? fmtLastSeen(currentConv.peerLastSeenAt) : 'Active now';
    avatarEl.textContent = initialOf(currentConv.peerName);
    dotEl.classList.toggle('hidden', currentConv.peerOnline === false);
  } else if (currentConv.memberCount > 2) {
    nameEl.textContent = displayName || 'Group chat';
    statusEl.textContent = currentConv.memberCount + ' members · ' +
      currentConv.onlineCount + ' online';
    avatarEl.textContent = String(currentConv.memberCount);
    avatarEl.title = currentConv.members
      .map((m) => m.nickname + (m.me ? ' (you)' : '')).join(', ');
    dotEl.classList.toggle('hidden', currentConv.onlineCount < 2);
  } else if (currentConv.memberCount === 2) {
    nameEl.textContent = displayName || currentConv.peerName;
    statusEl.textContent = currentConv.peerOnline
      ? 'Active now' : fmtLastSeen(currentConv.peerLastSeenAt);
    avatarEl.textContent = initialOf(currentConv.peerName);
    dotEl.classList.toggle('hidden', !currentConv.peerOnline);
  } else {
    nameEl.textContent = displayName || 'Group chat';
    statusEl.textContent = '1 member · share the UID';
    avatarEl.textContent = '1';
    dotEl.classList.add('hidden');
  }
  if (activity) {
    statusEl.textContent = activity;
    statusEl.classList.add('typing-status');
  } else statusEl.classList.remove('typing-status');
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
    currentConv.peerLastSeenAt = solePeer[0].lastSeenAt || null;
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
    peerOnline: res.peerOnline === undefined ? true : Boolean(res.peerOnline),
    peerLastSeenAt: res.peerLastSeenAt || null,
    members: res.members || [],
    memberCount: typeof res.memberCount === 'number'
      ? res.memberCount : (res.mode === 'live' ? 2 : 1),
    onlineCount: typeof res.onlineCount === 'number' ? res.onlineCount : 1,
    maxMembers: res.maxMembers || 20,
    isGroup: Boolean(res.isGroup),
    chatName: res.chatName || '',
  };
  inChat = true;
  resetInteractions();
  if (!opts.preserveIncomingCall) teardownCall(false);
  clearPendingImage();
  cancelRecording();
  closeVideoRecorder();
  $('messages').innerHTML = '';
  jumpUnreadCount = 0;
  $('typingRow').hidden = true;
  $('nextBtn').classList.toggle('hidden', res.mode !== 'live');
  $('liveActionBar').classList.toggle('hidden', res.mode !== 'live');
  $('uidBar').classList.toggle('hidden', res.mode !== 'room');
  if (res.mode === 'room') $('uidBarText').textContent = res.uid;
  myConsent = Boolean(res.consent && res.consent.you);
  peerConsent = Boolean(res.consent && res.consent.peer);
  applyChatPrefs();
  updateChatHeader();
  updateBlockedBar();
  showScreen('chat');
  pinnedMsg = res.pinned || null;
  starredIds = new Set(res.starredIds || []);
  renderPinnedBanner();
  if (res.uid) {
    setLocalUnread(res.uid, 0);
    const summary = recentSummary.get(res.uid);
    if (summary) summary.unreadCount = 0;
    if (res.chatName) {
      const sum = recentSummary.get(res.uid) || { uid: res.uid };
      sum.name = res.chatName;
      recentSummary.set(res.uid, sum);
    }
  }
  // Unread divider: before the first unread peer message, only when
  // some history was already seen (not when everything is unread).
  const history = res.messages || [];
  const unreadCount = res.unreadCount || 0;
  if (unreadCount > 0 && history.length) {
    const peerMsgs = history.filter((m) => !m.mine);
    let firstUnread = null;
    if (res.mySeenMessageId) {
      const seenIdx = history.findIndex((m) => m.id === res.mySeenMessageId);
      if (seenIdx >= 0) {
        firstUnread = history.slice(seenIdx + 1).find((m) => !m.mine) || null;
      }
    }
    if (!firstUnread && unreadCount < peerMsgs.length) {
      firstUnread = peerMsgs[peerMsgs.length - unreadCount] || null;
    }
    if (firstUnread && history[0].id !== firstUnread.id) {
      unreadDividerBeforeId = firstUnread.id;
    }
  }
  renderingHistory = true;
  for (const m of history) renderHistoryMessage(m);
  renderingHistory = false;
  // Restore this chat's draft.
  const input = $('messageInput');
  input.value = draftFor(chatKey());
  input.style.height = 'auto';
  input.style.height = Math.min(input.scrollHeight || 40, 132) + 'px';
  $('sendBtn').classList.toggle('has-text', input.value.trim().length > 0);
  $('composer').classList.toggle('has-text', input.value.trim().length > 0);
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
  if (currentConv) saveDraft(chatKey(), $('messageInput').value);
  if (currentConv && currentConv.uid) unlockedChats.delete(currentConv.uid);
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
  const lab = $('liveActionBar'); if (lab) lab.classList.add('hidden');
  resetInteractions();
  renderRecentUids();
  showScreen('home');
  fetchRecentSummary();
}


/* ---- view once photo/video ----
   The media bytes are never in the message payload. The recipient
   taps the placeholder; the server returns the media once and
   deletes its stored copy. A web page cannot truly block phone
   screenshots, so viewing only hides/blurs when leaving the screen
   and offers no download/context-menu affordance. */
function viewOnceLabel(kind, side, opened) {
  const what = kind === 'video' ? 'video' : 'photo';
  if (opened) return '👁 View once ' + what + ' · Opened';
  if (side === 'me') return '👁 View once ' + what + ' · Waiting to be opened';
  return '👁 View once ' + what + ' · Tap to view once';
}
function renderViewOncePlaceholder(entry) {
  const meta = entry.meta || {};
  const opened = Boolean(meta.viewOnceOpened);
  entry.bubble.classList.add('view-once-msg');
  entry.bubble.innerHTML = '';
  if (entry.side === 'peer' && !opened && !entry.deleted) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'view-once-open';
    btn.textContent = viewOnceLabel(entry.msgKind, entry.side, false) +
      (isGroupChat() ? ' (first to open uses it)' : '');
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      openViewOnce(entry.id);
    });
    entry.bubble.appendChild(btn);
  } else {
    const span = document.createElement('span');
    span.className = 'view-once-placeholder';
    span.textContent = viewOnceLabel(entry.msgKind, entry.side, opened);
    entry.bubble.appendChild(span);
  }
  entry.bubble.appendChild(entry.metaEl);
  renderMsgMeta(entry);
}
function addViewOnceMessage(kind, side, opts = {}) {
  const div = document.createElement('div');
  div.className = 'msg view-once-msg ' + side;
  appendQuote(div, opts.replyTo);
  const wrap = wrapMessage(div, { ...opts, side, msgKind: kind,
    snippet: kind === 'video' ? '[view once video]' : '[view once photo]' });
  const entry = msgRegistry.get(opts.id);
  if (entry && !entry.deleted) renderViewOncePlaceholder(entry);
  return wrap;
}
function applyViewOnceOpened(id, openedByNickname) {
  const entry = msgRegistry.get(id);
  if (!entry) return;
  entry.meta = { ...(entry.meta || {}), viewOnce: true,
    viewOnceOpened: true, viewOnceOpenedByNickname: openedByNickname || null };
  delete entry.meta.caption;
  if (!entry.viewOnceViewing) renderViewOncePlaceholder(entry);
}
function closeViewOnceViewer(entry) {
  if (!entry) return;
  entry.viewOnceViewing = false;
  if (entry.viewOnceUrl) URL.revokeObjectURL(entry.viewOnceUrl);
  entry.viewOnceUrl = null;
  renderViewOncePlaceholder(entry);
}
function openViewOnce(id) {
  const entry = msgRegistry.get(id);
  if (!entry || !socket || !currentConv || entry.viewOnceOpening) return;
  entry.viewOnceOpening = true;
  socket.emit('view_once_open',
    { channelId: currentConv.channelId, messageId: id }, (res) => {
      entry.viewOnceOpening = false;
      if (!res || !res.ok) {
        if (res && res.error === 'already_opened') {
          applyViewOnceOpened(id, null);
          toast('This view-once ' +
            (entry.msgKind === 'video' ? 'video' : 'photo') +
            ' was already opened.');
        } else if (!featureOffToast(res)) toast('Could not open it. Try again.');
        return;
      }
      entry.meta = { ...(entry.meta || {}), viewOnce: true,
        viewOnceOpened: true };
      entry.viewOnceViewing = true;
      const url = URL.createObjectURL(new Blob([res.data],
        { type: res.mime || (res.kind === 'video' ? 'video/webm' : 'image/jpeg') }));
      entry.viewOnceUrl = url;
      entry.bubble.innerHTML = '';
      let mediaEl;
      if (res.kind === 'video') {
        mediaEl = document.createElement('video');
        mediaEl.src = url;
        mediaEl.controls = true;
        mediaEl.playsInline = true;
        mediaEl.setAttribute('controlsList', 'nodownload');
        mediaEl.disablePictureInPicture = true;
      } else {
        mediaEl = document.createElement('img');
        mediaEl.src = url;
        mediaEl.alt = 'View once photo';
        mediaEl.draggable = false;
      }
      mediaEl.className = 'view-once-media';
      mediaEl.addEventListener('contextmenu', (e) => e.preventDefault());
      entry.bubble.appendChild(mediaEl);
      if (res.caption) {
        const cap = document.createElement('div');
        cap.className = 'msg-caption';
        cap.textContent = res.caption;
        entry.bubble.appendChild(cap);
      }
      const note = document.createElement('div');
      note.className = 'view-once-note';
      note.textContent = 'Hides when you leave this screen. ' +
        'Screenshots cannot be fully blocked on the web.';
      entry.bubble.appendChild(note);
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'plain-btn small view-once-close';
      closeBtn.textContent = 'Close';
      closeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        closeViewOnceViewer(entry);
      });
      entry.bubble.appendChild(closeBtn);
      entry.bubble.appendChild(entry.metaEl);
      renderMsgMeta(entry);
      const box = $('messages');
      if (box) box.scrollTop = box.scrollHeight;
    });
}

/* ---------------- image / voice messages ---------------- */
function addImageMessage(url, kind, opts = {}) {
  if (opts.meta && opts.meta.viewOnce) return addViewOnceMessage('image', kind, opts);
  const div = document.createElement('div');
  div.className = 'msg image-msg ' + kind;
  appendQuote(div, opts.replyTo);
  const img = document.createElement('img');
  img.src = url;
  img.alt = kind === 'me' ? 'Image you sent' : 'Image you received';
  img.loading = 'lazy';
  img.addEventListener('click', () => window.open(url, '_blank'));
  div.appendChild(img);
  return wrapMessage(div, { ...opts, side: kind, msgKind: 'image', snippet: '[image]' });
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
  setViewOnceToggle('image', false);
  const bar = $('imagePreviewBar');
  if (bar) bar.classList.add('hidden');
  const cap = $('imageCaptionInput');
  if (cap) cap.value = '';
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
  const caption = $('imageCaptionInput').value.trim().slice(0, 200);
  const viewOnce = imageViewOnce;
  setViewOnceToggle('image', false);
  pendingImage = null;
  $('imagePreviewBar').classList.add('hidden');
  $('imageCaptionInput').value = '';
  const data = await blob.arrayBuffer();
  socket.emit('image',
    { channelId: currentConv.channelId, data, ...(caption ? { caption } : {}),
      ...(viewOnce ? { viewOnce: true } : {}), ...disappearingPayload(),
      ...replyPayload() }, (res) => {
      if (res && res.ok) {
        if (viewOnce) URL.revokeObjectURL(url);
        addImageMessage(url, 'me', { id: res.id, replyTo: res.replyTo, ts: res.ts,
          meta: res.meta || (caption ? { caption } : null) });
        clearReplyTarget();
      } else {
        URL.revokeObjectURL(url);
        if (!featureOffToast(res)) toast(res && res.error === 'too_large' ? STR.mediaTooLarge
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
    { channelId: currentConv.channelId, kind, stickerId,
      ...disappearingPayload(), ...replyPayload() },
    (res) => {
      if (res && res.ok) {
        addStickerMessage(kind, stickerId, 'me', { id: res.id, replyTo: res.replyTo, ts: res.ts, meta: res.meta });
        clearReplyTarget();
      } else if (!featureOffToast(res)) toast(res && res.error === 'rate_limited' ? STR.slowDown : STR.mediaFailed);
    });
}

/* ---- video message (record with camera, max 60s / 8 MB) ---- */
function addVideoMessage(url, duration, kind, opts = {}) {
  if (opts.meta && opts.meta.viewOnce) return addViewOnceMessage('video', kind, opts);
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
  const voToggle = $('videoViewOnceToggle');
  if (voToggle) voToggle.classList.toggle('hidden',
    state !== 'preview' || !featureOn('viewOnceEnabled'));
  $('videoRecDot').classList.toggle('hidden', state !== 'recording');
  const capInput = $('videoCaptionInput');
  if (capInput) capInput.classList.toggle('hidden', state !== 'preview');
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
  if (videoRecordingActive) { videoRecordingActive = false; emitRecording('video', false); }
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
  const cap = $('videoCaptionInput');
  if (cap) cap.value = '';
  setViewOnceToggle('video', false);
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
  videoRecordingActive = true;
  emitRecording('video', true);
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
  if (videoRecordingActive) { videoRecordingActive = false; emitRecording('video', false); }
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
  const caption = $('videoCaptionInput').value.trim().slice(0, 200);
  const viewOnce = videoViewOnce;
  setViewOnceToggle('video', false);
  pendingVideo = null;
  $('videoPanel').classList.add('hidden');
  $('videoCaptionInput').value = '';
  const preview = $('videoPreview');
  preview.pause(); preview.removeAttribute('src');
  const data = await blob.arrayBuffer();
  socket.emit('video',
    { channelId: currentConv.channelId, data, duration, ...(caption ? { caption } : {}),
      ...(viewOnce ? { viewOnce: true } : {}), ...disappearingPayload(),
      ...replyPayload() },
    (res) => {
      if (res && res.ok) {
        if (viewOnce) URL.revokeObjectURL(url);
        addVideoMessage(url, duration, 'me', { id: res.id, replyTo: res.replyTo, ts: res.ts,
          meta: res.meta || (caption ? { caption } : null) });
        clearReplyTarget();
      } else {
        URL.revokeObjectURL(url);
        if (!featureOffToast(res)) toast(res && res.error === 'too_large' ? STR.videoTooLarge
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
  audio.addEventListener('ended', () => { btn.textContent = '▶'; fill.style.width = '0'; time.textContent = fmtDur(duration); });
  row.append(btn, track, time);
  div.appendChild(row);
  return wrapMessage(div, { ...opts, side: kind, msgKind: 'voice', snippet: '[voice message]' });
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
  voiceRecordingActive = true;
  emitRecording('voice', true);
  recordStartedAt = Date.now();
  $('recordTimer').textContent = '0:00';
  setRecordBarState('recording');
  $('recordBar').classList.remove('hidden');
  clearInterval(recordTimerInt);
  recordTimerInt = setInterval(() => {
    const sec = (Date.now() - recordStartedAt) / 1000;
    $('recordTimer').textContent = fmtDur(sec);
    if (sec >= 120) finishRecording();
  }, 250);
}
function setRecordBarState(state) {
  // 'recording': dot + timer + Cancel + Stop
  // 'preview': play/pause + duration + Delete + Send voice
  const recording = state === 'recording';
  $('recordDot').classList.toggle('hidden', !recording);
  $('recordPlayBtn').classList.toggle('hidden', recording);
  $('recordCancelBtn').classList.toggle('hidden', !recording);
  $('recordStopBtn').classList.toggle('hidden', !recording);
  $('recordDeleteBtn').classList.toggle('hidden', recording);
  $('recordSendBtn').classList.toggle('hidden', recording);
  $('recordBarLabel').textContent = recording ? 'Recording' : 'Voice message';
  if (recording) $('recordPlayBtn').textContent = '▶';
}
function stopRecorderTracks() {
  if (recordStream) recordStream.getTracks().forEach((t) => t.stop());
  recordStream = null;
  clearInterval(recordTimerInt);
  recordTimerInt = null;
}
function hideRecordBar() {
  const bar = $('recordBar');
  if (bar) bar.classList.add('hidden');
}
function deletePendingVoice() {
  if (pendingVoice) {
    if (pendingVoice.audio) pendingVoice.audio.pause();
    URL.revokeObjectURL(pendingVoice.url);
  }
  pendingVoice = null;
  hideRecordBar();
}
function cancelRecording() {
  if (voiceRecordingActive) { voiceRecordingActive = false; emitRecording('voice', false); }
  if (recorder && recorder.state !== 'inactive') {
    recorder.onstop = null;
    try { recorder.stop(); } catch { /* already stopped */ }
  }
  recorder = null;
  recordChunks = [];
  stopRecorderTracks();
  deletePendingVoice();
}
/* Stop -> preview (play/pause, duration, Delete, Send). Nothing is
   sent until the user taps Send voice in the preview. */
function finishRecording() {
  if (!recorder) return;
  if (voiceRecordingActive) { voiceRecordingActive = false; emitRecording('voice', false); }
  const rec = recorder;
  const duration = Math.min(120, Math.max(1,
    Math.round((Date.now() - recordStartedAt) / 1000)));
  recorder = null;
  rec.onstop = () => {
    stopRecorderTracks();
    const blob = new Blob(recordChunks, { type: rec.mimeType || 'audio/webm' });
    recordChunks = [];
    if (blob.size === 0) { hideRecordBar(); return; }
    if (blob.size > 5 * 1024 * 1024) { hideRecordBar(); toast(STR.mediaTooLarge); return; }
    deletePendingVoice();
    pendingVoice = { blob, url: URL.createObjectURL(blob), duration, audio: null };
    $('recordTimer').textContent = fmtDur(duration);
    setRecordBarState('preview');
    $('recordBar').classList.remove('hidden');
  };
  try { rec.stop(); } catch { stopRecorderTracks(); hideRecordBar(); }
}
function toggleVoicePreview() {
  if (!pendingVoice) return;
  if (!pendingVoice.audio) {
    pendingVoice.audio = new Audio(pendingVoice.url);
    pendingVoice.audio.addEventListener('timeupdate', () => {
      const a = pendingVoice && pendingVoice.audio;
      if (!a) return;
      $('recordTimer').textContent =
        fmtDur(a.currentTime) + ' / ' + fmtDur(pendingVoice.duration);
    });
    pendingVoice.audio.addEventListener('ended', () => {
      $('recordPlayBtn').textContent = '▶';
      if (pendingVoice) $('recordTimer').textContent = fmtDur(pendingVoice.duration);
    });
  }
  const audio = pendingVoice.audio;
  if (audio.paused) {
    audio.play().catch(() => {});
    $('recordPlayBtn').textContent = '❚❚';
  } else {
    audio.pause();
    $('recordPlayBtn').textContent = '▶';
  }
}
async function sendPendingVoice() {
  if (!pendingVoice || !socket || !currentConv) return;
  const { blob, url, duration } = pendingVoice;
  if (pendingVoice.audio) pendingVoice.audio.pause();
  pendingVoice = null;
  hideRecordBar();
  const data = await blob.arrayBuffer();
  socket.emit('voice',
    { channelId: currentConv.channelId, data, duration,
      ...disappearingPayload(), ...replyPayload() },
    (res) => {
      if (res && res.ok) {
        addVoiceMessage(url, duration, 'me',
          { id: res.id, replyTo: res.replyTo, ts: res.ts, meta: res.meta });
        clearReplyTarget();
      } else {
        URL.revokeObjectURL(url);
        if (!featureOffToast(res)) toast(res && res.error === 'rate_limited' ? STR.slowDown : STR.mediaFailed);
      }
    });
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
  if (ringToneInt) { clearInterval(ringToneInt); ringToneInt = null; }
  if (navigator.vibrate) { try { navigator.vibrate(0); } catch { /* noop */ } }
}
function startRinging() {
  stopRinging();
  const buzz = () => { if (navigator.vibrate) { try { navigator.vibrate([350, 180, 350]); } catch { /* noop */ } } };
  buzz();
  ringInt = setInterval(buzz, 2400);
  // Synthesized ringtone for this chat, looped until accept/decline.
  const key = (pendingIncoming && pendingIncoming.uid) || chatKey();
  const pattern = RING_PATTERNS[getPrefs(key).ringtone] || RING_PATTERNS.classic;
  if (pattern.length) {
    playPattern(pattern, 0.14);
    ringToneInt = setInterval(() => playPattern(pattern, 0.14), 2600);
  }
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
  const lab = $('liveActionBar'); if (lab) lab.classList.add('hidden');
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

  // v32: real online counter (actual connected devices from server).
  socket.on('stats', (stats) => {
    if (!stats || typeof stats.online !== 'number') return;
    const label = stats.online + ' online';
    for (const id of ['onlineCount', 'onlineCountHome']) {
      const el = $(id); if (el) el.textContent = label;
    }
  });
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
  socket.on('site_settings', (settings) => applySiteSettings(settings));
  socket.on('room_history_cleared', ({ channelId } = {}) => {
    if (currentConv && currentConv.channelId === channelId) {
      const box = $('messages');
      if (box) box.innerHTML = '';
      addMessage('The admin cleared this chat history.', 'system');
    }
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
    if (!inThisChat(msg)) { handleOtherRoomMessage(msg, msg && msg.text); return; }
    clearTyper(msg.fromSlot || msg.fromNickname);
    const opts = { id: msg.id, replyTo: msg.replyTo, ts: msg.ts, senderName: msg.fromNickname, senderSlot: msg.fromSlot, meta: msg.meta, deliveredBy: msg.deliveredBy, readBy: msg.readBy, deliveredCount: msg.deliveredCount, readCount: msg.readCount, starred: msg.starred };
    if ((msg.kind === 'sticker' || msg.kind === 'gif') && msg.meta) {
      addStickerMessage(msg.kind, msg.meta.stickerId, 'peer', opts);
    } else {
      addMessage(msg.text, 'peer', { ...opts, msgKind: 'text' });
    }
    playMessageTone(chatKey());
  });
  socket.on('image', (msg) => {
    if (!inThisChat(msg)) { handleOtherRoomMessage(msg, '[image]'); return; }
    if (msg.meta && msg.meta.viewOnce) {
      clearTyper(msg.fromSlot || msg.fromNickname);
      addViewOnceMessage('image', 'peer', { id: msg.id, replyTo: msg.replyTo, ts: msg.ts, senderName: msg.fromNickname, senderSlot: msg.fromSlot, meta: msg.meta });
      playMessageTone(chatKey());
      return;
    }
    if (!msg.data) return;
    clearTyper(msg.fromSlot || msg.fromNickname);
    const url = URL.createObjectURL(new Blob([msg.data], { type: msg.mime || 'image/jpeg' }));
    addImageMessage(url, 'peer', { id: msg.id, replyTo: msg.replyTo, ts: msg.ts, senderName: msg.fromNickname, senderSlot: msg.fromSlot, meta: msg.meta });
    playMessageTone(chatKey());
  });
  socket.on('video', (msg) => {
    if (!inThisChat(msg)) { handleOtherRoomMessage(msg, '[video message]'); return; }
    if (msg.meta && msg.meta.viewOnce) {
      clearTyper(msg.fromSlot || msg.fromNickname);
      addViewOnceMessage('video', 'peer', { id: msg.id, replyTo: msg.replyTo, ts: msg.ts, senderName: msg.fromNickname, senderSlot: msg.fromSlot, meta: msg.meta });
      playMessageTone(chatKey());
      return;
    }
    if (!msg.data) return;
    clearTyper(msg.fromSlot || msg.fromNickname);
    const url = URL.createObjectURL(new Blob([msg.data], { type: msg.mime || 'video/webm' }));
    addVideoMessage(url, msg.duration || 0, 'peer', { id: msg.id, replyTo: msg.replyTo, ts: msg.ts, senderName: msg.fromNickname, senderSlot: msg.fromSlot, meta: msg.meta });
    playMessageTone(chatKey());
  });
  socket.on('voice', (msg) => {
    if (!inThisChat(msg)) { handleOtherRoomMessage(msg, '[voice message]'); return; }
    if (!msg.data) return;
    clearTyper(msg.fromSlot || msg.fromNickname);
    const url = URL.createObjectURL(new Blob([msg.data], { type: msg.mime || 'audio/webm' }));
    addVoiceMessage(url, msg.duration || 0, 'peer', { id: msg.id, replyTo: msg.replyTo, ts: msg.ts, senderName: msg.fromNickname, senderSlot: msg.fromSlot, meta: msg.meta });
    playMessageTone(chatKey());
  });
  socket.on('recording', (event) => {
    if (!inThisChat(event)) return;
    const key = event.slot || event.nickname || 'peer';
    if (event.isRecording) {
      clearTimeout((recorders.get(key) || {}).timer);
      recorders.set(key, {
        nickname: event.nickname || currentConv.peerName,
        kind: event.kind === 'video' ? 'video' : 'voice',
        timer: setTimeout(() => { recorders.delete(key); renderTyping(); }, 15000),
      });
    } else {
      const r = recorders.get(key);
      if (r) clearTimeout(r.timer);
      recorders.delete(key);
    }
    renderTyping();
  });
  socket.on('delivered', (event) => {
    if (inThisChat(event)) recordDelivered(event.messageId, event.slot, event.nickname);
  });
  socket.on('message_edited', (event) => {
    if (inThisChat(event)) applyEditedMessage(event.messageId, event.text, event.editedAt);
  });
  socket.on('message_deleted', (event) => {
    if (!inThisChat(event)) return;
    if (event.scope === 'me') removeMessageWrap(event.messageId);
    else applyDeletedMessage(event.messageId);
  });
  socket.on('pinned_message', (event) => {
    if (!inThisChat(event)) return;
    pinnedMsg = event.pinned || null;
    renderPinnedBanner();
  });
  socket.on('chat_renamed', (event) => {
    if (!event) return;
    const uid = event.channelId && event.channelId.startsWith('room:')
      ? event.channelId.slice(5) : null;
    if (uid) {
      const sum = recentSummary.get(uid) || { uid };
      sum.name = event.name || '';
      recentSummary.set(uid, sum);
      renderRecentUids();
    }
    if (inThisChat(event)) {
      currentConv.chatName = event.name || '';
      updateChatHeader();
      if (event.byNickname) {
        addMessage(event.byNickname + ' renamed this chat to "' + event.name + '".', 'system');
      }
    }
  });
  socket.on('reaction', (event) => {
    if (!inThisChat(event)) return;
    applyReaction(event.messageId, event.emoji || null,
      event.slot, event.nickname, false);
  });
  socket.on('seen', (event) => {
    if (inThisChat(event)) recordSeen(event.messageId, event.slot, event.nickname);
  });
  socket.on('view_once_opened', (event) => {
    if (inThisChat(event)) {
      applyViewOnceOpened(event.messageId, event.openedByNickname);
    }
  });
  socket.on('peer_presence', (event) => {
    if (!inThisChat(event) || !currentConv) return;
    currentConv.peerOnline = Boolean(event.peerOnline);
    currentConv.peerLastSeenAt = event.peerLastSeenAt || null;
    updateChatHeader();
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
      const stored = storedPrivacy();
      const send = () => socket.emit('hello',
        { deviceId: deviceId(), ageConfirmed: ageConfirmed(), ...(stored ? { privacy: stored } : {}) }, (res) => {
        clearTimeout(timer);
        if (!res || !res.ok) { finish(res || { ok: false }); return; }
        helloDone = true;
        myNickname = res.nickname;
        if (res.privacy) {
          privacySettings = normalizePrivacyClient(res.privacy);
          store.set('privacySettings', privacySettings);
        }
        if (res.settings) applySiteSettings(res.settings);
        if (res.unbannedNotice) toast(STR.unbanned, 5000);
        if (res.restricted) showRestricted(res.helpMessages);
        else restricted = false;
        renderRecentUids();
        fetchRecentSummary();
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


/* ---------------- chat settings (per chat, device-local) ---------------- */
function setToggleBtn(id, on) {
  const btn = $(id);
  if (!btn) return;
  btn.textContent = on ? 'On' : 'Off';
  btn.setAttribute('aria-pressed', String(Boolean(on)));
  btn.classList.toggle('on', Boolean(on));
}
function markChips(containerId, attr, value) {
  const box = $(containerId);
  if (!box || !box.querySelectorAll) return;
  for (const chip of box.querySelectorAll('.chip')) {
    chip.classList.toggle('active', chip.dataset[attr] === value);
  }
}
function refreshSettingsUI() {
  const prefs = getPrefs();
  markChips('wallpaperChips', 'wallpaper', prefs.wallpaper);
  markChips('themeChips', 'theme', prefs.theme);
  markChips('bubbleChips', 'bubble', prefs.bubble);
  markChips('fontSizeChips', 'fontsize', prefs.fontSize);
  markChips('toneChips', 'tone', prefs.tone);
  markChips('ringtoneChips', 'ringtone', prefs.ringtone);
  setToggleBtn('notifToggleBtn', prefs.notif);
  setToggleBtn('mediaHideToggleBtn', prefs.hideMedia);
  setToggleBtn('muteToggleBtn', prefs.muted);
  setToggleBtn('pinChatToggleBtn', prefs.pinnedChat);
  setToggleBtn('archiveToggleBtn', prefs.archived);
  const privacy = getPrivacy();
  setToggleBtn('readReceiptsToggleBtn', privacy.readReceipts);
  setToggleBtn('onlineStatusToggleBtn', privacy.onlineStatus);
  setToggleBtn('lastSeenToggleBtn', privacy.lastSeen);
  markChips('disappearingChips', 'disappearing',
    String(prefs.disappearingSec || 0));
  refreshFingerprintUI();
  if (document.activeElement !== $('chatNameInput')) {
    $('chatNameInput').value =
      (currentConv && currentConv.chatName) || prefs.localName || '';
  }
  $('chatNameNote').textContent = currentConv && currentConv.mode === 'room'
    ? 'In a UID group the name is shared with everyone in the group.'
    : 'For live chat the name is saved on this device only.';
  $('lockStatus').textContent = prefs.lockHash
    ? '🔒 A PIN is set for this chat on this device.'
    : 'No PIN set for this chat.';
  $('lockRemoveBtn').classList.toggle('hidden', !prefs.lockHash);
  $('lockSetBtn').textContent = prefs.lockHash ? 'Change PIN' : 'Set PIN';
}
function openChatSettings() {
  refreshSettingsUI();
  $('settingsModal').classList.remove('hidden');
}
async function compressWallpaper(file) {
  const bitmap = await createImageBitmap(file);
  let maxDim = 900;
  let quality = 0.72;
  let dataUrl = '';
  for (let attempt = 0; attempt < 6; attempt++) {
    const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    dataUrl = canvas.toDataURL('image/jpeg', quality);
    if (dataUrl.length <= 300 * 1024) break;
    maxDim = Math.round(maxDim * 0.75);
    quality = Math.max(0.4, quality - 0.12);
  }
  if (bitmap.close) bitmap.close();
  return dataUrl;
}

/* ---------------- events ---------------- */

/* v26 clarity: keyboard (Esc closes top layer, Tab stays in open
   modal), drag & drop image into chat, chat empty state, chip
   selected state for screen readers, validation clearing. */
function initClarity() {
  if (!document.querySelectorAll) return; // minimal DOM stubs in tests
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (closeTopLayer()) { e.preventDefault(); return; }
      const t = e.target;
      if (t && t.blur && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) t.blur();
      return;
    }
    if (e.key === 'Tab') {
      const open = [...document.querySelectorAll('.modal-backdrop:not(.hidden), .warning-alert:not(.hidden)')].pop();
      if (!open) return;
      const focusables = [...open.querySelectorAll(
        'button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]')]
        .filter((el) => el.offsetParent !== null || el === document.activeElement);
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault(); last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault(); first.focus();
      }
    }
  });
  // Chips: mirror visual .active as aria-pressed.
  const syncChips = () => document.querySelectorAll('.chip').forEach((c) =>
    c.setAttribute('aria-pressed', String(c.classList.contains('active'))));
  document.addEventListener('click', (e) => {
    if (e.target.closest && e.target.closest('.chip')) setTimeout(syncChips, 0);
  });
  syncChips();
  // Validation: typing clears the UID error state.
  const uid = $('uidInput');
  if (uid) uid.addEventListener('input', hideUidError);
  // Chat empty state.
  const messages = $('messages');
  const empty = $('chatEmpty');
  if (messages && empty && typeof MutationObserver !== 'undefined') {
    const update = () => empty.classList.toggle('hidden',
      messages.children.length > 0 || currentScreen !== 'chat');
    new MutationObserver(update).observe(messages, { childList: true });
    update();
  }
  // Drag & drop an image into the chat (desktop/tablet).
  const shell = $('chatShell');
  const overlay = $('dropOverlay');
  if (shell && overlay) {
    let depth = 0;
    shell.addEventListener('dragenter', (e) => {
      if (!inChat || !featureOn('imagesEnabled')) return;
      e.preventDefault(); depth += 1; overlay.classList.remove('hidden');
    });
    shell.addEventListener('dragover', (e) => { if (inChat) e.preventDefault(); });
    shell.addEventListener('dragleave', () => {
      depth = Math.max(0, depth - 1);
      if (!depth) overlay.classList.add('hidden');
    });
    shell.addEventListener('drop', (e) => {
      e.preventDefault(); depth = 0; overlay.classList.add('hidden');
      if (!inChat) return;
      if (!featureOn('imagesEnabled')) { toast(STR.featureOff); return; }
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (file) onImagePicked(file);
    });
  }
}
function init() {
  initBackNavigation();
  initClarity();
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
  $('nextBigBtn').addEventListener('click', () => nextLiveChat());
  $('disconnectBtn').addEventListener('click', () => backHome());
  $('ageConfirmBtn').addEventListener('click', confirmAge);
  $('ageExitBtn').addEventListener('click', () => {
    pendingAgeAction = null;
    const err = $('ageGateError');
    err.textContent = 'Sorry — SOULMATE is only for people 18 or older.';
    err.classList.remove('hidden');
  });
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
  // v31: jump-to-bottom button + unread badge (WhatsApp style).
  const messagesBox = $('messages');
  if (messagesBox) messagesBox.addEventListener('scroll', () => {
    if (isNearBottom(messagesBox)) jumpUnreadCount = 0;
    updateJumpBottomBtn();
  }, { passive: true });
  const jumpBtn = $('jumpBottomBtn');
  if (jumpBtn) jumpBtn.addEventListener('click', () => {
    scrollMessagesToBottom(true);
    refocusComposer();
  });

  // Send via explicit click / Enter, not only form submission
  // (some embedded browsers intercept form submits). Input clears
  // synchronously, so click+submit can never double-send.
  /* v29: keep the mobile keyboard open after sending. The send
     button swapping back to the mic used to hide the focused
     element, blurring the textarea and closing the keyboard. */
  function refocusComposer() {
    const input = $('messageInput');
    if (!input || input.disabled) return;
    try { input.focus({ preventScroll: true }); }
    catch { input.focus(); }
  }
  function sendChatMessage() {
    const input = $('messageInput');
    const text = input.value.trim();
    if (!text || !socket || !currentConv) return;
    const reply = replyPayload();
    const replyQuote = replyTarget ? { ...replyTarget } : null;
    const disappearing = disappearingPayload();
    input.value = '';
    refocusComposer();
    saveDraft(chatKey(), '');
    input.style.height = 'auto';
    $('sendBtn').classList.remove('has-text');
    $('composer').classList.remove('has-text');
    if (featureOn('typingEnabled')) socket.emit('typing', { channelId: currentConv.channelId, isTyping: false });
    /* v31 WhatsApp-style: bubble appears instantly (clock), then
       ack swaps in the real id/time and tick. Input already clear,
       keyboard stays open for the next message. */
    const tempId = 'tmp-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
    const optMeta = disappearing.expiresInSec
      ? { expiresAt: Date.now() + disappearing.expiresInSec * 1000 } : null;
    addMessage(text, 'me', { id: tempId, replyTo: replyQuote,
      ts: Date.now(), meta: optMeta, msgKind: 'text', pending: true });
    clearReplyTarget();
    socket.emit('message',
      { channelId: currentConv.channelId, text, ...disappearing, ...reply }, (res) => {
        const entry = msgRegistry.get(tempId);
        if (!res || !res.ok) {
          if (entry) removeMessageWrap(tempId);
          if (res && res.error === 'abuse_blocked') showAbuseWarning(res.abuse);
          else if (res && res.error === 'blocked') toast(STR.blockedBar);
          else if (res && res.error === 'rate_limited') { toast(STR.slowDown); input.value = text; saveDraft(chatKey(), text); syncComposer(); }
          else if (!featureOffToast(res)) toast(STR.connError);
          refocusComposer();
          return;
        }
        if (entry) {
          msgRegistry.delete(tempId);
          entry.pending = false;
          entry.ts = res.ts || entry.ts;
          entry.meta = res.meta || entry.meta;
          entry.text = res.text;
          entry.snippet = String(res.text || '').slice(0, 120);
          entry.wrap.dataset.messageId = res.id;
          entry.wrap.dataset.ts = entry.ts;
          const bodyEl = entry.bubble.querySelector('.msg-body');
          if (bodyEl) bodyEl.innerHTML = formatMessageHtml(res.text);
          msgRegistry.set(res.id, entry);
          myLatestMsgId = res.id;
          renderMsgMeta(entry);
          refreshGrouping();
        } else {
          addMessage(res.text, 'me', { id: res.id, replyTo: res.replyTo, ts: res.ts, meta: res.meta, msgKind: 'text' });
        }
        if (res.abuse && res.abuse.message) toast(res.abuse.message, 4200);
        else if (res.maskedContact) toast(STR.contactMasked);
        else if (res.maskedProfanity) toast(STR.profanityMasked);
      });
  }
  /* v30: send MUST fire on tap AND keyboard must stay open.
     v29 preventDefault()ed touchstart too, which suppresses the
     click on mobile browsers — message never sent. Now:
     pointerdown preventDefault only stops focus stealing (no
     touchstart handler), and the send itself fires on pointerup
     inside the button. Click remains as fallback (keyboard/mouse/
     no-pointer-events); double-send is impossible because
     sendChatMessage clears the input synchronously. */
  $('sendBtn').addEventListener('pointerdown', (e) => e.preventDefault());
  $('sendBtn').addEventListener('pointerup', (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right ||
        e.clientY < r.top || e.clientY > r.bottom) return;
    e.preventDefault();
    sendChatMessage();
  });
  $('sendBtn').addEventListener('click', sendChatMessage);
  $('messageInput').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey) return;
    // v31 WhatsApp: mobile Enter = new line (send via button);
    // desktop Enter sends, Shift+Enter = new line.
    const coarse = window.matchMedia &&
      window.matchMedia('(pointer: coarse)').matches;
    if (coarse) return;
    e.preventDefault(); sendChatMessage();
  });
  function syncComposer() {
    const input = $('messageInput');
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 132) + 'px';
    $('sendBtn').classList.toggle('has-text', input.value.trim().length > 0);
    $('composer').classList.toggle('has-text', input.value.trim().length > 0);
  }
  $('messageInput').addEventListener('input', syncComposer);
  $('composer').addEventListener('submit', (e) => { e.preventDefault(); sendChatMessage(); });
  $('messageInput').addEventListener('paste', (e) => {
    const items = (e.clipboardData && e.clipboardData.items) || [];
    for (const item of items) {
      if (item.type && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) { e.preventDefault(); onImagePicked(file); return; }
      }
    }
    // Text paste stays normal.
  });
  $('messageInput').addEventListener('input', () => {
    if (currentConv) saveDraft(chatKey(), $('messageInput').value);
    if (!socket || !currentConv) return;
    if (featureOn('typingEnabled')) socket.emit('typing', { channelId: currentConv.channelId, isTyping: true });
    clearTimeout(typingTimer);
    typingTimer = setTimeout(() => {
      if (currentConv) {
        if (featureOn('typingEnabled')) socket.emit('typing', { channelId: currentConv.channelId, isTyping: false });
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
      btn.addEventListener('click', () => { closePanels(); sendSticker(kind, item[0]); refocusComposer(); });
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
  $('videoSendBtn').addEventListener('click', () => { sendPendingVideo(); refocusComposer(); });
  $('videoViewOnceToggle').addEventListener('click', () =>
    setViewOnceToggle('video', !videoViewOnce));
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
          refocusComposer();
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
  $('imageSendBtn').addEventListener('click', () => { sendPendingImage(); refocusComposer(); });
  $('imageViewOnceToggle').addEventListener('click', () =>
    setViewOnceToggle('image', !imageViewOnce));
  $('voiceBtn').addEventListener('click', startRecording);
  $('recordCancelBtn').addEventListener('click', cancelRecording);
  $('recordStopBtn').addEventListener('click', finishRecording);
  $('recordSendBtn').addEventListener('click', () => { sendPendingVoice(); refocusComposer(); });
  $('recordDeleteBtn').addEventListener('click', deletePendingVoice);
  $('recordPlayBtn').addEventListener('click', toggleVoicePreview);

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
    // View-once deterrent: hide the media when leaving the screen.
    document.body.classList.toggle('view-once-hidden',
      document.visibilityState !== 'visible');
    if (document.visibilityState === 'visible') maybeSendSeen(lastPeerMsgId);
  });
  window.addEventListener('blur', () =>
    document.body.classList.add('view-once-hidden'));
  window.addEventListener('focus', () => {
    document.body.classList.remove('view-once-hidden');
    maybeSendSeen(lastPeerMsgId);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'PrintScreen') {
      document.body.classList.add('view-once-hidden');
      setTimeout(() => document.body.classList.remove('view-once-hidden'), 1200);
    }
  });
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
    if (reportSlotOverride) return { targetSlot: reportSlotOverride };
    if (!isGroupChat()) return {};
    const select = $('reportTarget');
    return select && select.value ? { targetSlot: select.value } : {};
  }
  function openReportModal() {
    $('overflowMenu').classList.add('hidden');
    reportMessageId = null;
    reportSlotOverride = null;
    openReportModalGlobal();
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
      { channelId: currentConv.channelId, reason: btn.dataset.reason,
        ...(reportMessageId ? { messageId: reportMessageId } : {}),
        ...reportTargetSlot() }, (res) => {
        reportMessageId = null;
        reportSlotOverride = null;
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
    if (!window.confirm('Block this person? You will no longer see each other. You can unblock later.')) return;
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


  /* ---- overflow additions ---- */
  $('chatSettingsBtn').addEventListener('click', () => {
    closeOverflowMenu(); openChatSettings();
  });
  $('starredBtn').addEventListener('click', () => {
    closeOverflowMenu(); openStarredModal();
  });
  $('selectBtn').addEventListener('click', () => {
    closeOverflowMenu(); enterSelectMode(null);
  });

  /* ---- pinned banner / edit bar ---- */
  $('pinnedMainBtn').addEventListener('click', () => {
    if (pinnedMsg) scrollToMessage(pinnedMsg.id);
  });
  $('pinnedUnpinBtn').addEventListener('click', unpinMessage);
  $('editSaveBtn').addEventListener('click', saveEditMessage);
  $('editCancelBtn').addEventListener('click', cancelEditMessage);
  $('editInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); saveEditMessage(); }
    if (e.key === 'Escape') cancelEditMessage();
  });

  /* ---- select multiple ---- */
  $('selectCancelBtn').addEventListener('click', exitSelectMode);
  $('selectCopyBtn').addEventListener('click', () => {
    const texts = [...selectedIds]
      .map((id) => msgRegistry.get(id))
      .filter(Boolean)
      .sort((a, b) => a.ts - b.ts)
      .map((e) => e.text || (e.meta && e.meta.caption) || e.snippet);
    if (texts.length) copyText(texts.join(String.fromCharCode(10)), 'Copied ' + texts.length + ' message(s)');
  });
  $('selectForwardBtn').addEventListener('click', () => {
    if (!selectedIds.size) { toast('Select at least one message.'); return; }
    openForwardModal([...selectedIds]);
  });
  $('selectStarBtn').addEventListener('click', async () => {
    if (!selectedIds.size) { toast('Select at least one message.'); return; }
    for (const id of [...selectedIds]) {
      const entry = msgRegistry.get(id);
      if (entry && !entry.starred) await toggleStarMessage(id);
    }
    exitSelectMode();
  });
  $('selectDeleteBtn').addEventListener('click', () => {
    if (!selectedIds.size) { toast('Select at least one message.'); return; }
    for (const id of [...selectedIds]) deleteMessage(id, 'me');
    exitSelectMode();
    toast('Deleted for you.', 2200);
  });

  /* ---- forward / starred / info modals ---- */
  $('forwardSendBtn').addEventListener('click', sendForward);
  $('forwardCloseBtn').addEventListener('click', () => $('forwardModal').classList.add('hidden'));
  $('forwardModal').addEventListener('click', (e) => {
    if (e.target === e.currentTarget) e.currentTarget.classList.add('hidden');
  });
  $('forwardUidInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); sendForward(); }
  });
  $('starredCloseBtn').addEventListener('click', () => $('starredModal').classList.add('hidden'));
  $('starredModal').addEventListener('click', (e) => {
    if (e.target === e.currentTarget) e.currentTarget.classList.add('hidden');
  });
  $('infoCloseBtn').addEventListener('click', () => $('infoModal').classList.add('hidden'));
  $('infoModal').addEventListener('click', (e) => {
    if (e.target === e.currentTarget) e.currentTarget.classList.add('hidden');
  });

  /* ---- camera ---- */
  $('attachCameraBtn').addEventListener('click', () => {
    closePanels(); $('cameraInput').click();
  });
  $('cameraBtn').addEventListener('click', () => $('cameraInput').click());
  $('cameraInput').addEventListener('change', (e) => {
    onImagePicked(e.target.files[0]);
    e.target.value = '';
  });

  /* ---- recent list actions (pin / mute / archive / open) ---- */
  function onRecentClick(e) {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const uid = btn.dataset.uid;
    const action = btn.dataset.action;
    if (action === 'open') { expandedRecentUid = null; enterUidChat(uid); return; }
    if (action === 'menu') {
      expandedRecentUid = expandedRecentUid === uid ? null : uid;
      renderRecentUids();
      return;
    }
    const prefs = getPrefs(uid);
    if (action === 'pin') setPref(uid, { pinnedChat: !prefs.pinnedChat });
    if (action === 'mute') setPref(uid, { muted: !prefs.muted });
    if (action === 'archive') setPref(uid, { archived: !prefs.archived });
    expandedRecentUid = null;
    renderRecentUids();
  }
  $('recentUidList').addEventListener('click', onRecentClick);
  $('archivedList').addEventListener('click', onRecentClick);
  $('archivedToggle').addEventListener('click', () => {
    archivedOpen = !archivedOpen;
    renderRecentUids();
  });

  /* ---- chat lock PIN prompt ---- */
  async function submitPin() {
    const uid = pendingLockedUid;
    if (!uid) { $('pinModal').classList.add('hidden'); return; }
    const pin = $('pinInput').value.trim();
    const hash = await hashPin(pin);
    if (hash === getPrefs(uid).lockHash) {
      unlockedChats.add(uid);
      pendingLockedUid = null;
      $('pinModal').classList.add('hidden');
      enterUidChatUnlocked(uid);
    } else {
      $('pinError').classList.remove('hidden');
      const card = $('pinCard');
      card.classList.remove('shake');
      void card.offsetWidth;
      card.classList.add('shake');
      $('pinInput').value = '';
      $('pinInput').focus();
    }
  }
  $('pinSubmitBtn').addEventListener('click', submitPin);
  $('pinInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); submitPin(); }
  });
  $('pinCancelBtn').addEventListener('click', () => {
    pendingLockedUid = null;
    $('pinModal').classList.add('hidden');
  });
  $('fingerprintUnlockBtn').addEventListener('click', async () => {
    const uid = pendingLockedUid;
    if (!uid) return;
    try {
      if (await verifyFingerprint(uid)) {
        unlockedChats.add(uid);
        pendingLockedUid = null;
        $('pinModal').classList.add('hidden');
        enterUidChatUnlocked(uid);
      } else toast('Fingerprint did not unlock it. Use your PIN.');
    } catch {
      toast('Fingerprint did not unlock it. Use your PIN.');
    }
  });

  /* ---- chat settings ---- */
  $('settingsCloseBtn').addEventListener('click', () => $('settingsModal').classList.add('hidden'));
  $('settingsBackBtn').addEventListener('click', () => $('settingsModal').classList.add('hidden'));
  $('settingsModal').addEventListener('click', (e) => {
    if (e.target === e.currentTarget) e.currentTarget.classList.add('hidden');
  });
  $('settingsModal').addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    const key = chatKey();
    const d = chip.dataset;
    if (d.wallpaper) {
      if (d.wallpaper === 'custom' && !getPrefs(key).wallpaperData) {
        toast('Upload a photo first, then choose My photo.');
        return;
      }
      setPref(key, { wallpaper: d.wallpaper });
    } else if (d.theme) setPref(key, { theme: d.theme });
    else if (d.bubble) setPref(key, { bubble: d.bubble });
    else if (d.fontsize) setPref(key, { fontSize: d.fontsize });
    else if (d.tone) {
      setPref(key, { tone: d.tone });
      playPattern(TONE_PATTERNS[d.tone], 0.1);
    } else if (d.disappearing !== undefined) {
      setPref(key, { disappearingSec: Number(d.disappearing) || 0 });
    } else if (d.ringtone) {
      setPref(key, { ringtone: d.ringtone });
      playPattern(RING_PATTERNS[d.ringtone], 0.12);
    } else return;
    applyChatPrefs();
    refreshSettingsUI();
  });
  $('wallpaperUpload').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const dataUrl = await compressWallpaper(file);
      setPref(chatKey(), { wallpaper: 'custom', wallpaperData: dataUrl });
      applyChatPrefs();
      refreshSettingsUI();
      toast('Wallpaper saved on this device.');
    } catch {
      toast('Could not use that photo as wallpaper.');
    }
  });
  function settingsToggle(id, prefName, after) {
    $(id).addEventListener('click', () => {
      const key = chatKey();
      setPref(key, { [prefName]: !getPrefs(key)[prefName] });
      applyChatPrefs();
      refreshSettingsUI();
      renderRecentUids();
      if (after) after();
    });
  }
  settingsToggle('notifToggleBtn', 'notif');
  settingsToggle('mediaHideToggleBtn', 'hideMedia');
  settingsToggle('muteToggleBtn', 'muted');
  settingsToggle('pinChatToggleBtn', 'pinnedChat');
  settingsToggle('archiveToggleBtn', 'archived');
  function privacyToggle(id, name) {
    $(id).addEventListener('click', () => {
      setPrivacy({ [name]: !getPrivacy()[name] });
      refreshSettingsUI();
    });
  }
  privacyToggle('readReceiptsToggleBtn', 'readReceipts');
  privacyToggle('onlineStatusToggleBtn', 'onlineStatus');
  privacyToggle('lastSeenToggleBtn', 'lastSeen');
  $('privacyReportBtn').addEventListener('click', () => {
    $('settingsModal').classList.add('hidden');
    openReportModal();
  });
  $('privacyBlockBtn').addEventListener('click', () => {
    $('settingsModal').classList.add('hidden');
    if (isGroupChat()) {
      toast('Choose who you want to block.');
      openReportModal();
      return;
    }
    if (!socket || !currentConv) return;
    if (!window.confirm('Block this contact? You will no longer see each other. You can unblock later.')) return;
    socket.emit('block', { channelId: currentConv.channelId }, (res) => {
      if (res && res.ok) {
        toast(STR.blockedMsg);
        if (res.disconnected) backHome();
        else {
          currentConv.blocked = true;
          updateBlockedBar();
          $('unblockBtn').classList.remove('hidden');
        }
      } else {
        toast('Choose who you want to block.');
        openReportModal();
      }
    });
  });
  $('fingerprintToggleBtn').addEventListener('click', async () => {
    const key = chatKey();
    const prefs = getPrefs(key);
    if (prefs.fingerprintLock) {
      setPref(key, { fingerprintLock: false, fingerprintCredentialId: '' });
      refreshSettingsUI();
      toast('Fingerprint lock off. Your PIN still works.');
      return;
    }
    if (!prefs.lockHash) {
      toast('Set a chat PIN first, then turn on fingerprint lock.');
      return;
    }
    if (!(await fingerprintAvailable())) {
      toast('Fingerprint unlock is not available in this browser. Your PIN still works.');
      refreshSettingsUI();
      return;
    }
    try {
      if (await registerFingerprint(key)) {
        toast('Fingerprint lock on for this chat, on this device only.');
      } else toast('Fingerprint setup was cancelled. Your PIN still works.');
    } catch {
      toast('Fingerprint setup was cancelled. Your PIN still works.');
    }
    refreshSettingsUI();
  });
  $('chatNameSaveBtn').addEventListener('click', async () => {
    const name = $('chatNameInput').value.trim().slice(0, 60);
    if (currentConv && currentConv.mode === 'room' && socket) {
      const res = await emitAck('rename_chat',
        { channelId: currentConv.channelId, name });
      if (res && res.ok) {
        currentConv.chatName = res.name || name;
        setPref(chatKey(), { localName: currentConv.chatName });
        const sum = recentSummary.get(currentConv.uid) || { uid: currentConv.uid };
        sum.name = currentConv.chatName;
        recentSummary.set(currentConv.uid, sum);
        updateChatHeader();
        renderRecentUids();
        toast('Chat name saved for everyone in this group.');
      } else toast('Could not save the chat name.');
    } else {
      setPref(chatKey(), { localName: name });
      updateChatHeader();
      toast('Chat name saved on this device.');
    }
    refreshSettingsUI();
  });
  $('lockSetBtn').addEventListener('click', async () => {
    const pin = $('lockPinInput').value.trim();
    if (!/^[0-9]{4}$/.test(pin)) {
      toast('Enter exactly 4 digits for the PIN.');
      return;
    }
    setPref(chatKey(), { lockHash: await hashPin(pin) });
    $('lockPinInput').value = '';
    refreshSettingsUI();
    renderRecentUids();
    toast('🔒 PIN set. It locks this chat on this device only.');
  });
  $('lockRemoveBtn').addEventListener('click', () => {
    setPref(chatKey(), { lockHash: '', fingerprintLock: false,
      fingerprintCredentialId: '' });
    refreshSettingsUI();
    renderRecentUids();
    toast('PIN removed for this chat.');
  });

  // Device identity handshake (also re-runs on reconnect).
  fetchSiteSettings();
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
