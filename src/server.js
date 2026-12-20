'use strict';
/**
 * Soulmate — direct live chat + shared-UID group chat.
 *
 * Homepage has exactly two options, no account creation:
 *  1) Direct live chat: tap, wait, auto-connect one-to-one with whoever
 *     else enters at the same time. Ephemeral; Next / Leave anytime.
 *     Each side shows a random pseudonym user ID.
 *  2) Search UID: anyone who has the SAME UID (typed or generated,
 *     e.g. blue-tiger-4821) joins that UID group chat — up to 20
 *     members. Returning on the same device resumes its place with
 *     full history, which persists in the database and is never lost.
 *     The 21st distinct device is rejected. Audio calls work when a
 *     UID chat has exactly two members (mutual consent). Admin can
 *     reset a room's members (phone change) without deleting history.
 *
 * Identity is a random device token in localStorage; only its SHA-256
 * hash is stored server-side. Storage: PostgreSQL via DATABASE_URL
 * (Neon), SQLite fallback locally (src/db.js). Old ID-account tables
 * stay in the DB unused; nothing is dropped.
 */
const crypto = require('crypto');
const path = require('path');
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const { Db } = require('./db');
const { cleanMessage } = require('./filter');

const MAX_MESSAGE_LEN = 1000;
const MAX_SOCKETS_PER_IP = Number(process.env.MAX_SOCKETS_PER_IP || 30);
const MAX_MEDIA_BYTES = 5 * 1024 * 1024;
const MAX_VIDEO_BYTES = 8 * 1024 * 1024;
const MAX_VIDEO_SECONDS = 60;
const STICKER_IDS = new Set(['heart','love','hug','kiss','rose','smile','laugh','wink','cry','wow','cool','party','cat','bear','moon','rain','coffee','thumbs','fire','star']);
const GIF_IDS = new Set(['hearts','laughing','in-love','rain-love','dancing','waving','crying','celebrate','sleepy','angry']);
const MAX_VOICE_SECONDS = 120;
const MAX_SDP_LEN = 64 * 1024;
const REACTION_EMOJIS = ['❤️', '😂', '😮', '😢', '😡', '👍'];
const MAX_SNIPPET_LEN = 120;
const ABUSE_STRIKE_LIMIT = 3;
const MAX_GROUP_MEMBERS = 20;
const GROUP_SLOTS = 'abcdefghijklmnopqrst'.split(''); // 20 member slots
const ABUSE_WARNING_TEXT =
  '⚠️ This kind of language is not allowed on Soulmate. ' +
  'Continuing may get you banned.';
const UID_RE = /^[a-z0-9][a-z0-9_-]{2,39}$/;
const DEVICE_RE = /^[A-Za-z0-9_-]{16,128}$/;

const NAME_A = ['Blue', 'Night', 'Moon', 'Silent', 'Golden', 'Silver', 'Velvet',
  'Amber', 'Crimson', 'Emerald', 'Quiet', 'Gentle', 'Wild', 'Calm', 'Bright',
  'Hidden', 'Lonely', 'Dreamy', 'Misty', 'Solar'];
const NAME_B = ['Sky', 'Owl', 'River', 'Star', 'Fox', 'Wave', 'Cloud', 'Rose',
  'Tiger', 'Moon', 'Rain', 'Wind', 'Leaf', 'Ocean', 'Flame', 'Stone', 'Bird',
  'Lake', 'Pearl', 'Shadow'];
const UID_A = ['blue', 'night', 'moon', 'silent', 'golden', 'silver', 'velvet',
  'amber', 'crimson', 'emerald', 'quiet', 'gentle', 'wild', 'calm', 'bright',
  'hidden', 'dreamy', 'misty', 'solar', 'lucky'];
const UID_B = ['tiger', 'river', 'star', 'fox', 'wave', 'cloud', 'rose', 'owl',
  'rain', 'wind', 'leaf', 'ocean', 'flame', 'stone', 'bird', 'lake', 'pearl',
  'shadow', 'sky', 'moon'];

function randomNickname() {
  return NAME_A[crypto.randomInt(NAME_A.length)] + ' ' +
    NAME_B[crypto.randomInt(NAME_B.length)];
}
function randomUid() {
  return UID_A[crypto.randomInt(UID_A.length)] + '-' +
    UID_B[crypto.randomInt(UID_B.length)] + '-' +
    String(crypto.randomInt(1000, 10000));
}
function detectImageType(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf.toString('ascii', 0, 4) === 'GIF8') return 'image/gif';
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}
function detectVideoType(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  // WebM / Matroska (Chrome/Android MediaRecorder)
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return 'video/webm';
  // MP4 / MOV family (Safari MediaRecorder): ftyp box
  if (buf.toString('ascii', 4, 8) === 'ftyp') return 'video/mp4';
  return null;
}
function detectAudioType(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return 'audio/webm';
  if (buf.toString('ascii', 0, 4) === 'OggS') return 'audio/ogg';
  if (buf.toString('ascii', 4, 8) === 'ftyp') return 'audio/mp4';
  return null;
}
function toBuffer(data) {
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  return null;
}
function timingSafeEqualStr(a, b) {
  const ba = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  if (ba.length !== bb.length || ba.length === 0) return false;
  return crypto.timingSafeEqual(ba, bb);
}
function deviceHash(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}
function normalizeUid(raw) {
  return String(raw || '').trim().toLowerCase();
}

function createServer(options = {}) {
  const db = options.db || new Db(options);
  const adminToken = options.adminToken ?? process.env.ADMIN_TOKEN ?? '';
  const adminUsername = options.adminUsername ?? process.env.ADMIN_USERNAME ?? '';
  const adminPassword = options.adminPassword ?? process.env.ADMIN_PASSWORD ?? '';
  const app = express();
  app.disable('x-powered-by');
  if (process.env.TRUST_PROXY === '1') app.set('trust proxy', 1);
  app.use(express.json({ limit: '32kb' }));
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=(), payment=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    if (req.secure || req.get('x-forwarded-proto') === 'https') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
        "font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:; " +
        "media-src 'self' blob:; script-src 'self'; connect-src 'self' ws: wss:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'");
    next();
  });
  const publicDir = path.join(__dirname, '..', 'public');
  // v32: share image served from code (base64 module) so it survives
  // snapshot pushes that cannot carry PNG binaries — /og-image.png
  // previously 404'd on the live site.
  app.get('/og-image.png', (req, res) => {
    const { OG_IMAGE_PNG_BASE64 } = require('./og-image');
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(Buffer.from(OG_IMAGE_PNG_BASE64, 'base64'));
  });
  app.use(express.static(publicDir, {
    maxAge: '1h', index: 'index.html',
    setHeaders(res, filePath) {
      // App shell must never be stale on phones: a cached old app.js
      // is exactly how fixed call UI "does not appear" for the owner.
      if (/(index\.html|app\.js|styles\.css|sw\.js|admin\.html|admin\.js)$/.test(filePath)) {
        res.setHeader('Cache-Control', 'no-cache, must-revalidate');
      }
    },
  }));

  const online = new Map();      // deviceHash -> Set<socketId>
  const socketById = new Map();  // socketId -> socket
  const waiting = [];            // sockets waiting for a live partner
  const livePairs = new Map();   // channelId -> {sockets, consent, messages, recent}
  const calls = new Map();       // channelId -> {caller, callee, state}
  const viewOnceOpening = new Set(); // messageIds being consumed
  const buckets = new Map();

  function takeToken(key, burst, refillMs) {
    const now = Date.now();
    let b = buckets.get(key);
    if (!b) { b = { tokens: burst, at: now }; buckets.set(key, b); }
    const refill = Math.floor((now - b.at) / refillMs);
    if (refill > 0) { b.tokens = Math.min(burst, b.tokens + refill); b.at = now; }
    if (b.tokens <= 0) return false;
    b.tokens -= 1;
    return true;
  }
  function liveOnlineCount() {
    let n = waiting.length;
    for (const pair of livePairs.values()) n += pair.sockets.length;
    return n;
  }

  /* ---- site settings (admin-controlled, persisted in DB) ---- */
  /* v25: whole website under admin control. Feature toggles +
     editable site content, DB-persisted, pushed live to clients,
     enforced server-side. Defaults = behaviour before v25. */
  const FEATURE_KEYS = [
    'imagesEnabled', 'voiceMessagesEnabled', 'videoMessagesEnabled',
    'stickersEnabled', 'gifsEnabled', 'reactionsEnabled',
    'messageEditEnabled', 'disappearingEnabled', 'viewOnceEnabled',
    'chatLockEnabled', 'fingerprintEnabled', 'privacyControlsEnabled',
    'typingEnabled', 'ageGateEnabled',
  ];
  const CONTENT_DEFAULTS = {
    siteName: 'Soulmate',
    heroTagline: 'Meet someone new. Every next.',
    liveTitle: 'Direct Live Chat',
    liveLine: 'Connect with someone online now.',
    uidTitle: 'Search UID',
    uidLine: 'One UID, your group \u2014 up to 20 people.',
    privateChatLabel: 'Private chat',
  };
  const CONTENT_LIMITS = {
    siteName: 40, heroTagline: 120, liveTitle: 60, liveLine: 140,
    uidTitle: 60, uidLine: 140, privateChatLabel: 40,
  };
  const DEFAULT_SETTINGS = {
    maintenance: false, liveChatEnabled: true, uidEnabled: true,
    callsEnabled: true, groupLimit: MAX_GROUP_MEMBERS,
    announcementEnabled: false, announcementText: '',
    features: Object.fromEntries(FEATURE_KEYS.map((k) => [k, true])),
    content: { ...CONTENT_DEFAULTS },
  };
  let siteSettings = { ...DEFAULT_SETTINGS };
  let settingsLoaded = null;
  function ensureSettings() {
    if (!settingsLoaded) {
      settingsLoaded = db.ready
        .then(() => db.getSiteSettings())
        .then((saved) => {
        siteSettings = { ...DEFAULT_SETTINGS, ...saved,
          features: { ...DEFAULT_SETTINGS.features,
            ...(saved && saved.features) },
          content: { ...CONTENT_DEFAULTS, ...(saved && saved.content) } };
      })
        .catch(() => {});
    }
    return settingsLoaded;
  }
  ensureSettings();
  const groupLimit = () => Math.min(MAX_GROUP_MEMBERS,
    Math.max(2, Number(siteSettings.groupLimit) || MAX_GROUP_MEMBERS));
  const featureOn = (key) => !siteSettings.features ||
    siteSettings.features[key] !== false;
  const featuresView = () => Object.fromEntries(
    FEATURE_KEYS.map((k) => [k, featureOn(k)]));
  const contentView = () => Object.fromEntries(
    Object.keys(CONTENT_DEFAULTS).map((k) => {
      let v = String((siteSettings.content && siteSettings.content[k]) ||
        CONTENT_DEFAULTS[k]);
      // v32: owner tagline supersedes the old saved default wording.
      if (k === 'heroTagline' &&
          v === 'Chat live, or with your people by UID.') {
        v = CONTENT_DEFAULTS.heroTagline;
      }
      return [k, v];
    }));
  const publicSettings = () => ({
    maintenance: Boolean(siteSettings.maintenance),
    liveChatEnabled: Boolean(siteSettings.liveChatEnabled),
    uidEnabled: Boolean(siteSettings.uidEnabled),
    callsEnabled: Boolean(siteSettings.callsEnabled),
    groupLimit: groupLimit(),
    features: featuresView(),
    content: contentView(),
    announcement: siteSettings.announcementEnabled && siteSettings.announcementText
      ? String(siteSettings.announcementText) : null,
  });
  const adminSettingsView = () => ({
    ...publicSettings(),
    announcementEnabled: Boolean(siteSettings.announcementEnabled),
    announcementText: String(siteSettings.announcementText || ''),
  });
  const featureDisabled = (label) => ({ ok: false,
    error: 'feature_disabled',
    message: label + ' is turned off by the admin right now.' });
  async function adminLog(action, detail) {
    try { await db.addAdminLog(action, detail); } catch { /* log is best-effort */ }
  }
  function pushSettings() { try { io.emit('site_settings', publicSettings()); } catch { /* io not ready */ } }

  app.get('/api/health', async (req, res) => {
    res.json({
      ok: true, service: 'soulmate-chat', mode: 'live+uid',
      storage: db.kind,
      uptimeSec: Math.round(process.uptime()),
    });
  });
  // v32 spec: real online counter (actual connected devices, count
  // only — no identities). Never hardcoded or simulated.
  const publicStats = () => ({
    ok: true, live: true, online: online.size,
    waiting: waiting.length, liveChats: livePairs.size,
  });
  app.get('/api/stats', (req, res) => res.json(publicStats()));
  app.get('/api/site-settings', async (req, res) => {
    await ensureSettings();
    res.json({ ok: true, settings: publicSettings() });
  });

  /* ---------------- admin auth: username + password ----------------
     Credentials come from ADMIN_USERNAME / ADMIN_PASSWORD env vars.
     The password is only ever kept as a scrypt hash in memory (or a
     changed-password hash in DB settings); it is never logged or sent
     to the client. Login issues a signed httpOnly SameSite=Strict
     session cookie (12h). No token-header auth. */
  const ADMIN_COOKIE = 'soulmate_admin';
  const ADMIN_SESSION_MS = 12 * 60 * 60 * 1000;
  const scryptHash = (password, salt) =>
    crypto.scryptSync(String(password), salt, 64);
  let adminPw = null; // { salt: Buffer, hash: Buffer }
  if (adminPassword) {
    const salt = crypto.randomBytes(16);
    adminPw = { salt, hash: scryptHash(adminPassword, salt) };
  }
  let adminPwLoaded = null;
  function ensureAdminPassword() {
    if (!adminPwLoaded) {
      adminPwLoaded = ensureSettings().then(() => {
        const saved = siteSettings.adminPasswordHash;
        if (saved && saved.salt && saved.hash) {
          adminPw = {
            salt: Buffer.from(saved.salt, 'base64'),
            hash: Buffer.from(saved.hash, 'base64'),
          };
        }
      }).catch(() => {});
    }
    return adminPwLoaded;
  }
  ensureAdminPassword();
  const adminConfigured = () => Boolean(adminUsername && adminPw);
  const sessionSecret = () => adminToken ||
    (adminPw ? adminPw.hash.toString('hex') : 'unconfigured');
  const pwFingerprint = () => adminPw
    ? crypto.createHash('sha256').update(adminPw.hash).digest('hex').slice(0, 16)
    : 'none';
  function verifyAdminPassword(password) {
    if (!adminPw) return false;
    const candidate = scryptHash(password || '', adminPw.salt);
    return candidate.length === adminPw.hash.length &&
      crypto.timingSafeEqual(candidate, adminPw.hash);
  }
  function signSession(payloadB64) {
    return crypto.createHmac('sha256', sessionSecret())
      .update(payloadB64).digest('base64url');
  }
  function makeSessionCookie(req) {
    const payload = Buffer.from(JSON.stringify({
      u: adminUsername, exp: Date.now() + ADMIN_SESSION_MS, v: pwFingerprint(),
    })).toString('base64url');
    const value = payload + '.' + signSession(payload);
    const secure = req.secure || req.get('x-forwarded-proto') === 'https';
    return `${ADMIN_COOKIE}=${value}; HttpOnly; SameSite=Strict; Path=/; ` +
      `Max-Age=${ADMIN_SESSION_MS / 1000}${secure ? '; Secure' : ''}`;
  }
  function parseCookies(req) {
    const out = {};
    for (const part of String(req.get('cookie') || '').split(';')) {
      const i = part.indexOf('=');
      if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
    }
    return out;
  }
  function validAdminSession(req) {
    if (!adminConfigured()) return false;
    const raw = parseCookies(req)[ADMIN_COOKIE] || '';
    const dot = raw.lastIndexOf('.');
    if (dot < 1) return false;
    const payload = raw.slice(0, dot);
    const sig = raw.slice(dot + 1);
    if (!timingSafeEqualStr(sig, signSession(payload))) return false;
    try {
      const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      return data.u === adminUsername && data.v === pwFingerprint() &&
        Number(data.exp) > Date.now();
    } catch { return false; }
  }
  const loginAttempts = new Map(); // ip -> { fails, lockUntil }
  function requireAdmin(req, res, next) {
    if (!adminConfigured()) {
      return res.status(503).json({
        error: 'Admin login is not configured. Set ADMIN_USERNAME and ADMIN_PASSWORD on the server.',
      });
    }
    if (!validAdminSession(req)) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    // CSRF guard for state-changing calls (SameSite=Strict is the
    // first line; a custom header a cross-site form cannot set is
    // the second).
    if (req.method !== 'GET' && req.get('x-soulmate-admin') !== '1') {
      return res.status(403).json({ error: 'Forbidden' });
    }
    next();
  }
  app.post('/api/admin/login', async (req, res) => {
    await ensureAdminPassword();
    if (req.get('x-soulmate-admin') !== '1') {
      return res.status(403).json({ error: 'Forbidden' });
    }
    if (!adminConfigured()) {
      return res.status(503).json({
        error: 'Admin login is not configured. Set ADMIN_USERNAME and ADMIN_PASSWORD on the server.',
      });
    }
    const ip = req.ip || 'unknown';
    const now = Date.now();
    const rec = loginAttempts.get(ip) || { fails: 0, lockUntil: 0 };
    if (rec.lockUntil > now) {
      return res.status(429).json({
        error: 'Too many failed attempts. Try again in ' +
          Math.ceil((rec.lockUntil - now) / 60000) + ' minute(s).',
      });
    }
    const username = String((req.body || {}).username || '');
    const password = String((req.body || {}).password || '');
    // Verify both even on username mismatch (no user-enumeration timing).
    const userOk = timingSafeEqualStr(username, adminUsername);
    const passOk = verifyAdminPassword(password);
    if (!userOk || !passOk) {
      rec.fails += 1;
      if (rec.fails >= 5) {
        rec.lockUntil = now + 15 * 60 * 1000;
        rec.fails = 0;
        loginAttempts.set(ip, rec);
        await adminLog('admin_login_locked', ip);
        return res.status(429).json({
          error: 'Too many failed attempts. Try again in 15 minute(s).',
        });
      }
      loginAttempts.set(ip, rec);
      await adminLog('admin_login_failed', ip);
      return res.status(401).json({ error: 'Invalid username or password.' });
    }
    loginAttempts.delete(ip);
    res.setHeader('Set-Cookie', makeSessionCookie(req));
    await adminLog('admin_login', ip);
    res.json({ ok: true, username: adminUsername });
  });
  app.post('/api/admin/logout', async (req, res) => {
    res.setHeader('Set-Cookie',
      `${ADMIN_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
    await adminLog('admin_logout', req.ip || 'unknown');
    res.json({ ok: true });
  });
  app.get('/api/admin/session', async (req, res) => {
    await ensureAdminPassword();
    res.json({
      ok: true, configured: adminConfigured(),
      authenticated: validAdminSession(req),
      username: validAdminSession(req) ? adminUsername : null,
    });
  });
  app.post('/api/admin/change-password', requireAdmin, async (req, res) => {
    await ensureAdminPassword();
    const current = String((req.body || {}).currentPassword || '');
    const next = String((req.body || {}).newPassword || '');
    if (!verifyAdminPassword(current)) {
      await adminLog('admin_change_password_failed', req.ip || 'unknown');
      return res.status(401).json({ error: 'Current password is incorrect.' });
    }
    if (next.length < 10) {
      return res.status(400).json({ error: 'New password must be at least 10 characters.' });
    }
    const salt = crypto.randomBytes(16);
    const hash = scryptHash(next, salt);
    const saved = { salt: salt.toString('base64'), hash: hash.toString('base64') };
    await db.setSiteSettings({ adminPasswordHash: saved });
    siteSettings = { ...siteSettings, adminPasswordHash: saved };
    adminPw = { salt, hash };
    // Fresh cookie for this browser; all other sessions die because
    // the password fingerprint changed.
    res.setHeader('Set-Cookie', makeSessionCookie(req));
    await adminLog('admin_change_password', req.ip || 'unknown');
    res.json({ ok: true });
  });
  const adminUserId = (req) =>
    String((req.body || {}).userId || (req.body || {}).guestId || '');

  const adminStatsHandler = async (req, res) => {
    await ensureSettings();
    const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0);
    const [overview, reports, appeals] = await Promise.all([
      db.adminOverview(dayStart.getTime()), db.listReports(), db.listAppeals(),
    ]);
    const pendingReports = reports.filter((r) => !r.resolved).length;
    const pendingAppeals = appeals.reduce((n, a) => n + (a.unread || 0), 0);
    res.json({
      ...overview,
      users: overview.devices, conversations: overview.rooms,
      online: online.size, liveOnline: liveOnlineCount(),
      liveChats: livePairs.size, waiting: waiting.length,
      reports: reports.length, pendingReports,
      appeals: appeals.length, pendingAppeals,
      settings: adminSettingsView(),
    });
  };
  app.get('/api/admin/stats', requireAdmin, adminStatsHandler);
  app.get('/api/admin/overview', requireAdmin, adminStatsHandler);
  app.get('/api/admin/rooms', requireAdmin, async (req, res) => {
    await ensureSettings();
    let rooms = await db.listRooms(1000);
    const q = String(req.query.q || '').trim().toLowerCase();
    if (q) rooms = rooms.filter((r) =>
      r.uid.toLowerCase().includes(q) || (r.name || '').toLowerCase().includes(q));
    for (const r of rooms) r.maxMembers = groupLimit();
    res.json({ rooms, groupLimit: groupLimit() });
  });
  app.post('/api/admin/rooms/reset-members', requireAdmin, async (req, res) => {
    const uid = normalizeUid((req.body || {}).uid);
    if (!UID_RE.test(uid)) return res.status(400).json({ error: 'valid uid required' });
    const room = await db.getRoom(uid);
    if (!room) return res.status(404).json({ error: 'room not found' });
    const members = await db.roomMembers(uid);
    await db.resetRoomMembers(uid); // history in room_messages is kept
    calls.delete('room:' + uid);
    for (const m of members) {
      emitToDevice(m.deviceHash, 'room_reset', { channelId: 'room:' + uid, uid });
    }
    await adminLog('reset_members', uid);
    res.json({ ok: true, uid, resetMembers: members.length });
  });
  app.get('/api/admin/reports', requireAdmin, async (req, res) => {
    res.json({ reports: await db.listReports() });
  });
  app.get('/api/admin/blocks', requireAdmin, async (req, res) => {
    const blocks = await db.listBlocks();
    for (const b of blocks) {
      const [a, c] = await Promise.all([db.getDevice(b.blockerId), db.getDevice(b.blockedId)]);
      if (a) b.blockerNickname = a.nickname;
      if (c) b.blockedNickname = c.nickname;
    }
    res.json({ blocks });
  });
  app.post('/api/admin/blocks/remove', requireAdmin, async (req, res) => {
    const body = req.body || {};
    const id = String(body.id || '') ||
      ((body.blockerId || body.blockerGuestId) && (body.blockedId || body.blockedGuestId)
        ? db.pairKey(String(body.blockerId || body.blockerGuestId),
                     String(body.blockedId || body.blockedGuestId))
        : '');
    if (!id) return res.status(400).json({ error: 'block id required' });
    const removed = await db.removeBlock(id);
    if (removed) {
      const [a, b] = id.split('|');
      emitToDevice(a, 'block_removed', { withId: b });
      emitToDevice(b, 'block_removed', { withId: a });
    }
    if (removed) await adminLog('remove_block', id);
    res.json({ ok: true, removed, id });
  });
  app.get('/api/admin/banned', requireAdmin, async (req, res) => {
    res.json({ banned: await db.listRestrictedDevices() });
  });
  app.post('/api/admin/ban', requireAdmin, async (req, res) => {
    const userId = adminUserId(req);
    if (!userId) return res.status(400).json({ error: 'userId required' });
    await db.getOrCreateDevice(userId, 'Unknown');
    const latestReport = (await db.listReports())
      .find((r) => r.reportedId === userId || r.reportedGuestId === userId);
    await db.setDeviceRestricted(userId,
      String((req.body || {}).reason || '').slice(0, 200) ||
        (latestReport ? latestReport.reason : null),
      latestReport ? latestReport.id : null);
    await applyRestriction(userId);
    await adminLog('restrict_user', userId);
    res.json({ ok: true, banned: { userId } });
  });
  app.post('/api/admin/unban', requireAdmin, async (req, res) => {
    const userId = adminUserId(req);
    if (!userId) return res.status(400).json({ error: 'userId required' });
    const device = await db.getDevice(userId);
    const wasBanned = Boolean(device && device.restricted);
    await db.clearDeviceRestricted(userId); // also resets strike counter
    if (online.has(userId)) emitToDevice(userId, 'unbanned', {});
    else if (wasBanned) await db.setDeviceUnbanNotice(userId, true);
    await adminLog('unban_user', userId);
    res.json({ ok: true, unbanned: userId, wasBanned });
  });
  async function appealSummary(thread) {
    const device = await db.getDevice(thread.userId);
    const latestReport = (await db.listReports())
      .find((r) => r.reportedId === thread.userId || r.reportedGuestId === thread.userId);
    return {
      ...thread,
      guestId: thread.userId,
      nickname: device ? device.nickname : thread.nickname,
      banned: Boolean(device && device.restricted),
      ban: device && device.restricted
        ? { reason: device.ban_reason, ts: device.ban_ts } : null,
      report: latestReport
        ? { id: latestReport.id, reason: latestReport.reason, ts: latestReport.ts }
        : null,
    };
  }
  app.get('/api/admin/appeals', requireAdmin, async (req, res) => {
    const threads = await db.listAppeals();
    res.json({ appeals: await Promise.all(threads.map(appealSummary)) });
  });
  app.get('/api/admin/appeals/:userId', requireAdmin, async (req, res) => {
    const userId = String(req.params.userId);
    const messages = await db.appealMessages(userId);
    if (!messages.length) return res.status(404).json({ error: 'No Help Center thread for this user' });
    await db.markAppealRead(userId);
    const summary = await appealSummary({
      userId, nickname: userId, unread: 0,
      messageCount: messages.length,
      updatedAt: messages[messages.length - 1].ts,
      lastMessage: messages[messages.length - 1],
    });
    res.json({ appeal: { ...summary, messages } });
  });
  app.post('/api/admin/appeals/reply', requireAdmin, async (req, res) => {
    const userId = adminUserId(req);
    const text = String((req.body || {}).text || '').slice(0, MAX_MESSAGE_LEN).trim();
    if (!userId || !text) return res.status(400).json({ error: 'userId and text required' });
    const message = await db.addAppealMessage(crypto.randomUUID(), userId, 'admin', text);
    emitToDevice(userId, 'help_message', message);
    await adminLog('appeal_reply', userId);
    res.json({ ok: true, message });
  });

  /* ---- full-control admin ---- */
  const adminUid = (req) => normalizeUid((req.body || {}).uid || req.params.uid);
  async function roomOr404(req, res) {
    const uid = adminUid(req);
    if (!UID_RE.test(uid)) { res.status(400).json({ error: 'valid uid required' }); return null; }
    const room = await db.getRoom(uid);
    if (!room) { res.status(404).json({ error: 'room not found' }); return null; }
    return { uid, room };
  }
  app.get('/api/admin/rooms/:uid/messages', requireAdmin, async (req, res) => {
    const found = await roomOr404(req, res); if (!found) return;
    const { uid, room } = found;
    const stored = await db.listRoomMessages(uid, 500);
    const messages = [];
    // v25 markers/counts (content promises unchanged: expired is
    // gone, view-once is placeholder-only for admin).
    let viewOnceCount = 0, viewOnceOpenedCount = 0;
    let disappearingActiveCount = 0, disappearingExpiredCount = 0;
    for (const m of stored) {
      if (isViewOnce(m)) {
        viewOnceCount += 1;
        if (viewOnceOpened(m)) viewOnceOpenedCount += 1;
      }
      if (m.meta && m.meta.expiresAt) {
        if (isExpired(m)) disappearingExpiredCount += 1;
        else disappearingActiveCount += 1;
      }
    }
    for (const m of stored) {
      if (isExpired(m)) continue; // disappearing content is gone
      const sender = m.fromDevice === 'admin' ? null : await db.getDevice(m.fromDevice);
      const deleted = Boolean(m.meta && m.meta.deleted);
      const viewOnce = isViewOnce(m);
      messages.push({
        id: m.id, kind: m.kind, ts: m.ts, deleted,
        viewOnce, viewOnceOpened: viewOnceOpened(m),
        disappearing: Boolean(m.meta && m.meta.expiresAt),
        expiresAt: (m.meta && m.meta.expiresAt) || null,
        fromNickname: m.fromDevice === 'admin' ? 'Soulmate (announcement)'
          : (sender ? sender.nickname : 'Unknown'),
        fromDevice: m.fromDevice, fromSide: m.fromSide,
        // View-once: admin sees a placeholder only, opened or not.
        text: deleted || viewOnce ? null : m.text,
        caption: !viewOnce && m.meta && m.meta.caption ? m.meta.caption : null,
        mime: viewOnce ? null : m.mime,
        duration: viewOnce ? null : m.duration,
        mediaSize: !viewOnce && m.media ? m.media.length : 0,
        // Images viewable in admin; other media shown as type+size.
        ...(m.kind === 'image' && m.media && !deleted && !viewOnce
          ? { data: 'data:' + (m.mime || 'image/jpeg') + ';base64,' + m.media.toString('base64') }
          : {}),
      });
    }
    const members = [];
    for (const m of await db.roomMembers(uid)) {
      const d = await db.getDevice(m.deviceHash);
      members.push({
        side: m.side, deviceHash: m.deviceHash,
        nickname: d ? d.nickname : 'Unknown', joinedAt: m.joinedAt,
        online: online.has(m.deviceHash),
        restricted: Boolean(d && d.restricted),
        strikeCount: d ? d.strike_count : 0,
      });
    }
    res.json({
      room: { uid, name: room.name, createdAt: room.createdAt, lastTs: room.lastTs,
        memberCount: members.length, maxMembers: groupLimit(),
        messageCount: messages.length,
        viewOnceCount, viewOnceOpenedCount,
        disappearingActiveCount, disappearingExpiredCount },
      members, messages,
    });
  });
  app.post('/api/admin/rooms/delete-message', requireAdmin, async (req, res) => {
    const found = await roomOr404(req, res); if (!found) return;
    const messageId = String((req.body || {}).messageId || '');
    const msg = await db.getRoomMessageLight(messageId);
    if (!msg || msg.roomUid !== found.uid) {
      return res.status(404).json({ error: 'message not found in this room' });
    }
    await db.deleteRoomMessageContent(messageId,
      { ...(msg.meta || {}), deleted: true, deletedBy: 'admin', deletedAt: Date.now() });
    const room = await db.getRoom(found.uid);
    if (room && room.pinnedMessageId === messageId) await db.setRoomPinned(found.uid, null);
    for (const m of await db.roomMembers(found.uid)) {
      emitToDevice(m.deviceHash, 'message_deleted', {
        channelId: 'room:' + found.uid, messageId, scope: 'everyone', byAdmin: true,
      });
    }
    await adminLog('delete_message', found.uid + ' / ' + messageId);
    res.json({ ok: true, uid: found.uid, messageId });
  });
  app.post('/api/admin/rooms/rename', requireAdmin, async (req, res) => {
    const found = await roomOr404(req, res); if (!found) return;
    const name = String((req.body || {}).name || '').slice(0, 60).trim() || null;
    await db.setRoomName(found.uid, name);
    for (const m of await db.roomMembers(found.uid)) {
      emitToDevice(m.deviceHash, 'chat_renamed', {
        channelId: 'room:' + found.uid, uid: found.uid, name, byNickname: 'Admin',
      });
    }
    await adminLog('rename_room', found.uid + ' -> ' + (name || '(cleared)'));
    res.json({ ok: true, uid: found.uid, name });
  });
  app.post('/api/admin/rooms/kick', requireAdmin, async (req, res) => {
    const found = await roomOr404(req, res); if (!found) return;
    const deviceHash = String((req.body || {}).deviceHash || (req.body || {}).userId || '');
    if (!deviceHash) return res.status(400).json({ error: 'deviceHash required' });
    const removed = await db.removeRoomMember(found.uid, deviceHash);
    if (!removed) return res.status(404).json({ error: 'member not found' });
    calls.delete('room:' + found.uid);
    emitToDevice(deviceHash, 'room_reset', { channelId: 'room:' + found.uid, uid: found.uid, kicked: true });
    const presence = await roomPresence(found.uid, null);
    for (const m of presence.members) {
      const rel = await roomPresence(found.uid, m.deviceHash);
      emitToDevice(m.deviceHash, 'room_members', {
        channelId: 'room:' + found.uid, uid: found.uid,
        members: publicMembers(rel), memberCount: rel.memberCount,
        onlineCount: rel.onlineCount, maxMembers: groupLimit(),
      });
    }
    await adminLog('kick_member', found.uid + ' / ' + deviceHash);
    res.json({ ok: true, uid: found.uid, kicked: deviceHash });
  });
  app.post('/api/admin/rooms/clear-history', requireAdmin, async (req, res) => {
    const found = await roomOr404(req, res); if (!found) return;
    const removed = await db.clearRoomHistory(found.uid);
    for (const m of await db.roomMembers(found.uid)) {
      emitToDevice(m.deviceHash, 'room_history_cleared', {
        channelId: 'room:' + found.uid, uid: found.uid,
      });
    }
    await adminLog('clear_history', found.uid + ' (' + removed + ' messages)');
    res.json({ ok: true, uid: found.uid, removed });
  });
  app.post('/api/admin/rooms/delete', requireAdmin, async (req, res) => {
    const found = await roomOr404(req, res); if (!found) return;
    const members = await db.roomMembers(found.uid);
    const result = await db.deleteRoom(found.uid);
    calls.delete('room:' + found.uid);
    for (const m of members) {
      emitToDevice(m.deviceHash, 'room_reset', {
        channelId: 'room:' + found.uid, uid: found.uid, deleted: true,
      });
    }
    await adminLog('delete_room', found.uid + ' (' + result.messages + ' messages)');
    res.json({ ok: true, uid: found.uid, ...result });
  });
  app.get('/api/admin/users', requireAdmin, async (req, res) => {
    const users = await db.searchDevices(String(req.query.q || ''), 50);
    for (const u of users) u.online = online.has(u.id);
    res.json({ users });
  });
  app.post('/api/admin/reports/resolve', requireAdmin, async (req, res) => {
    const id = String((req.body || {}).id || '');
    const report = await db.getReport(id);
    if (!report) return res.status(404).json({ error: 'report not found' });
    report.resolved = true;
    report.resolvedAt = Date.now();
    await db.updateReport(report);
    await adminLog('resolve_report', id);
    res.json({ ok: true, id, resolved: true });
  });
  app.post('/api/admin/reports/dismiss', requireAdmin, async (req, res) => {
    const id = String((req.body || {}).id || '');
    const removed = await db.deleteReport(id);
    if (!removed) return res.status(404).json({ error: 'report not found' });
    await adminLog('dismiss_report', id);
    res.json({ ok: true, id, dismissed: true });
  });
  app.get('/api/admin/settings', requireAdmin, async (req, res) => {
    await ensureSettings();
    res.json({ settings: adminSettingsView() });
  });
  app.post('/api/admin/settings', requireAdmin, async (req, res) => {
    await ensureSettings();
    const body = req.body || {};
    const patch = {};
    for (const key of ['maintenance', 'liveChatEnabled', 'uidEnabled',
                       'callsEnabled', 'announcementEnabled']) {
      if (key in body) patch[key] = Boolean(body[key]);
    }
    if ('groupLimit' in body) {
      patch.groupLimit = Math.min(MAX_GROUP_MEMBERS,
        Math.max(2, Math.round(Number(body.groupLimit) || MAX_GROUP_MEMBERS)));
    }
    if ('announcementText' in body) {
      patch.announcementText = String(body.announcementText || '').slice(0, 300).trim();
    }
    // v25 feature toggles: nested {features:{...}} or flat keys.
    const featIn = (body.features && typeof body.features === 'object')
      ? body.features : body;
    const features = { ...featuresView() };
    let featuresChanged = false;
    for (const key of FEATURE_KEYS) {
      if (key in featIn) {
        features[key] = Boolean(featIn[key]);
        featuresChanged = true;
      }
    }
    if (featuresChanged) patch.features = features;
    // v25 editable content: nested {content:{...}} or flat keys.
    // Length-capped, empty falls back to the default, and false
    // encryption claims are rejected so admin content can never
    // reintroduce a fake security label.
    const contentIn = (body.content && typeof body.content === 'object')
      ? body.content : body;
    const content = { ...contentView() };
    let contentChanged = false;
    for (const key of Object.keys(CONTENT_DEFAULTS)) {
      if (!(key in contentIn)) continue;
      const value = String(contentIn[key] || '')
        .slice(0, CONTENT_LIMITS[key]).trim();
      if (/end[\s-]*to[\s-]*end|e2ee|encrypt/i.test(value)) {
        return res.status(400).json({ error:
          'That wording claims encryption this site does not provide. ' +
          'Use honest wording such as "Private chat".' });
      }
      content[key] = value || CONTENT_DEFAULTS[key];
      contentChanged = true;
    }
    if (contentChanged) patch.content = content;
    if (!Object.keys(patch).length) {
      return res.status(400).json({ error: 'no settings provided' });
    }
    await db.setSiteSettings(patch);
    siteSettings = { ...siteSettings, ...patch };
    pushSettings();
    await adminLog('site_settings', JSON.stringify(patch));
    res.json({ ok: true, settings: adminSettingsView(),
      public: publicSettings() });
  });
  app.post('/api/admin/announcement', requireAdmin, async (req, res) => {
    await ensureSettings();
    const body = req.body || {};
    const text = String(body.text || '').slice(0, 300).trim();
    const enabled = 'enabled' in body ? Boolean(body.enabled) : Boolean(text);
    const patch = { announcementEnabled: enabled, announcementText: text };
    await db.setSiteSettings(patch);
    siteSettings = { ...siteSettings, ...patch };
    pushSettings();
    let broadcastRooms = 0;
    if (body.broadcast && text) {
      const rooms = await db.listRooms(1000);
      for (const r of rooms) {
        const msg = {
          id: crypto.randomUUID(), roomUid: r.uid, fromSide: 'admin',
          fromDevice: 'admin', kind: 'text',
          text: '📣 ' + text, meta: { announcement: true }, ts: Date.now(),
        };
        await db.addRoomMessage(msg);
        broadcastRooms += 1;
        for (const m of await db.roomMembers(r.uid)) {
          emitToDevice(m.deviceHash, 'message', presentMessage(
            { ...msg, fromNickname: 'Soulmate' }, m.deviceHash, 'room:' + r.uid, null));
        }
      }
    }
    await adminLog('announcement', (enabled ? 'on: ' : 'off: ') + text +
      (broadcastRooms ? ' (broadcast to ' + broadcastRooms + ' rooms)' : ''));
    res.json({ ok: true, announcement: publicSettings().announcement, broadcastRooms });
  });
  app.get('/api/admin/log', requireAdmin, async (req, res) => {
    res.json({ log: await db.listAdminLog(100) });
  });

  app.get('/admin', (req, res) => res.sendFile(path.join(publicDir, 'admin.html')));

  const httpServer = http.createServer(app);
  const io = new Server(httpServer, {
    cors: { origin: false },
    maxHttpBufferSize: MAX_VIDEO_BYTES + 1024 * 1024,
    pingInterval: 20000,
    pingTimeout: 25000,
  });

  function emitToDevice(hash, event, data, exceptSocketId = null) {
    const set = online.get(hash);
    if (!set) return false;
    let delivered = false;
    for (const sid of [...set]) {
      const target = socketById.get(sid);
      if (!target || !target.connected) { set.delete(sid); continue; }
      if (sid === exceptSocketId) continue;
      target.emit(event, data);
      delivered = true;
    }
    if (!set.size) online.delete(hash);
    return delivered;
  }
  function emitStats() {
    io.emit('stats', publicStats()); // v32 real count only
  }
  /* Group-room presence: members with nickname + online flag.
     `me` is relative to the recipient device. */
  async function roomPresence(uid, recipientHash) {
    const rows = await db.roomMembers(uid);
    const members = [];
    for (const m of rows) {
      const d = await db.getDevice(m.deviceHash);
      const privacy = privacyOf(d);
      const actuallyOnline = online.has(m.deviceHash);
      members.push({
        slot: m.side, deviceHash: m.deviceHash,
        nickname: d ? d.nickname : 'Partner',
        // Online-status privacy: appear offline to other members.
        online: actuallyOnline && privacy.onlineStatus,
        actuallyOnline, privacy,
        lastSeenAt: privacy.lastSeen && !actuallyOnline
          ? (d ? d.lastSeenAt : null) : null,
        me: m.deviceHash === recipientHash,
        consent: m.consent, seenMessageId: m.seenMessageId,
      });
    }
    return {
      members,
      memberCount: members.length,
      onlineCount: members.filter((m) => m.online).length,
      maxMembers: groupLimit(),
    };
  }
  const publicMembers = (presence) => presence.members.map((m) => ({
    slot: m.slot, nickname: m.nickname, online: m.online, me: m.me,
    lastSeenAt: m.online ? null : (m.lastSeenAt || null),
  }));
  async function blockedHashesFor(deviceHash) {
    const blocks = await db.listBlocks();
    const out = new Set();
    for (const b of blocks) {
      if (b.blockerId === deviceHash) out.add(b.blockedId);
      else if (b.blockedId === deviceHash) out.add(b.blockerId);
    }
    return out;
  }

  function privacyOf(device) {
    const p = (device && device.privacy) || {};
    return {
      readReceipts: p.readReceipts !== false,
      onlineStatus: p.onlineStatus !== false,
      lastSeen: p.lastSeen !== false,
    };
  }
  function normalizePrivacy(input, fallback) {
    const base = privacyOf({ privacy: fallback || {} });
    if (!input || typeof input !== 'object') return base;
    return {
      readReceipts: typeof input.readReceipts === 'boolean'
        ? input.readReceipts : base.readReceipts,
      onlineStatus: typeof input.onlineStatus === 'boolean'
        ? input.onlineStatus : base.onlineStatus,
      lastSeen: typeof input.lastSeen === 'boolean'
        ? input.lastSeen : base.lastSeen,
    };
  }
  const isDeleted = (m) => Boolean(m && m.meta && m.meta.deleted);
  const isExpired = (m) => Boolean(m && m.meta && m.meta.expiresAt &&
    Number(m.meta.expiresAt) <= Date.now());
  const isViewOnce = (m) => Boolean(m && m.meta && m.meta.viewOnce);
  const viewOnceOpened = (m) => Boolean(m && m.meta && m.meta.viewOnceOpened);
  /* Disappearing timer from a send payload. UI offers 1h/24h/7d;
     the server accepts 1s..7d so expiry is testable and bounded. */
  const wantsDisappearing = (payload) => {
    const sec = Number(payload && (payload.expiresInSec ??
      payload.disappearingSec));
    return Number.isFinite(sec) && sec > 0;
  };
  function disappearingMeta(payload, ts) {
    const sec = Number(payload && (payload.expiresInSec ??
      payload.disappearingSec));
    if (!Number.isFinite(sec) || sec <= 0) return {};
    const bounded = Math.min(Math.max(Math.round(sec), 1), 7 * 24 * 3600);
    return { disappearingSec: bounded, expiresAt: ts + bounded * 1000 };
  }
  /* Present a message to one recipient (mine / peer relative).
     meta (editedAt / forwarded / deleted / caption / stickerId) is
     always included when present. Deleted = placeholder: text null,
     no media. Own messages carry receipt summary when m.receipts is
     provided ({deliveredBy, readBy}); starred when m.starred is set. */
  function presentMessage(m, recipientHash, channelId, reactions) {
    const deleted = isDeleted(m) || isExpired(m);
    const mine = m.fromDevice === recipientHash;
    let meta = m.meta ? { ...m.meta } : null;
    if (isExpired(m) && meta) meta = { ...meta, expired: true };
    if (isViewOnce(m) && meta && !mine) delete meta.caption;
    const receipts = mine && m.receipts ? m.receipts : null;
    const deliveredBy = receipts ? (receipts.deliveredBy || []) : null;
    const readBy = receipts ? (receipts.readBy || []) : null;
    return {
      id: m.id, channelId,
      mine,
      fromNickname: m.fromNickname || null,
      fromSlot: m.fromSlot || m.fromSide || null,
      kind: m.kind,
      text: deleted || isViewOnce(m) ? null : (m.text ?? null),
      ...(meta ? { meta } : {}),
      // View-once media is never in a message payload: it is returned
      // only by the one successful view_once_open, then deleted.
      ...(!deleted && !isViewOnce(m) && m.media
        ? { data: m.media, mime: m.mime } : {}),
      ...(!deleted && (m.kind === 'voice' || m.kind === 'video')
        ? { duration: m.duration } : {}),
      ...(m.replyTo ? {
        replyTo: {
          id: m.replyTo.id,
          from: m.replyTo.fromDevice === recipientHash ? 'me' : 'peer',
          nickname: m.replyTo.nickname || null,
          kind: m.replyTo.kind, snippet: m.replyTo.snippet,
        },
      } : {}),
      ...(reactions ? { reactions } : {}),
      ...(m.starred !== undefined ? { starred: Boolean(m.starred) } : {}),
      ...(receipts ? {
        deliveredCount: deliveredBy.length,
        readCount: readBy.length,
        deliveredBy, readBy,
        status: readBy.length ? 'read'
          : deliveredBy.length ? 'delivered' : 'sent',
      } : {}),
      ts: m.ts,
    };
  }
  function snippetOf(m) {
    if (isExpired(m)) return '[message expired]';
    if (isViewOnce(m)) {
      return m.kind === 'video' ? '[view once video]' : '[view once photo]';
    }
    if (isDeleted(m)) return '[deleted message]';
    if (m.meta && m.meta.caption) {
      return String(m.meta.caption).slice(0, MAX_SNIPPET_LEN);
    }
    return (m.kind === 'text' ? (m.text || '')
      : m.kind === 'image' ? '[image]'
      : m.kind === 'video' ? '[video message]'
      : m.kind === 'sticker' ? '[sticker]'
      : m.kind === 'gif' ? '[GIF]'
      : '[voice message]')
      .slice(0, MAX_SNIPPET_LEN);
  }
  function pinnedObject(m) {
    if (!m || isDeleted(m) || isExpired(m)) return null;
    return {
      id: m.id, snippet: snippetOf(m),
      senderName: m.fromNickname || null, ts: m.ts,
    };
  }
  /* Live-pair protocol state (receipts / stars / hidden / pin),
     initialised in tryMatch; lazy-init guards older pair objects. */
  function ensureLivePair(pair) {
    if (!pair) return pair;
    if (!pair.receipts) pair.receipts = new Map();
    if (!pair.stars) pair.stars = new Map();
    if (!pair.hidden) pair.hidden = new Set();
    if (pair.pinnedMessageId === undefined) pair.pinnedMessageId = null;
    return pair;
  }
  function liveReceiptSummary(pair, messageId) {
    const byDevice = pair && pair.receipts
      ? pair.receipts.get(messageId) : null;
    const deliveredBy = [];
    const readBy = [];
    if (byDevice) {
      const privacyByDevice = new Map((pair.sockets || [])
        .filter((s) => s.data.device)
        .map((s) => [s.data.device.id, privacyOf(s.data.device)]));
      for (const [deviceHash, r] of byDevice.entries()) {
        const readAllowed = !privacyByDevice.has(deviceHash) ||
          privacyByDevice.get(deviceHash).readReceipts;
        if (r.deliveredAt || r.readAt) {
          deliveredBy.push({
            slot: r.slot || null, nickname: r.nickname || null,
            ts: r.deliveredAt || r.readAt || null,
          });
        }
        if (r.readAt && readAllowed) {
          readBy.push({
            slot: r.slot || null, nickname: r.nickname || null, ts: r.readAt,
          });
        }
      }
    }
    return { deliveredBy, readBy };
  }
  function liveReactionsFor(pair, messageId, recipientHash) {
    const list = [];
    if (pair && pair.reactions) {
      for (const [key, emoji] of pair.reactions) {
        const sep = key.lastIndexOf('|');
        if (key.slice(0, sep) !== messageId) continue;
        const sender = pair.sockets.find((s) => s.id === key.slice(sep + 1));
        const senderHash = sender && sender.data.device
          ? sender.data.device.id : null;
        list.push({
          emoji, slot: null,
          nickname: sender && sender.data.device
            ? sender.data.device.nickname : 'Partner',
          mine: senderHash === recipientHash,
        });
      }
    }
    const mine = list.find((r) => r.mine);
    const peer = list.find((r) => !r.mine);
    return {
      list,
      me: mine ? mine.emoji : null,
      peer: peer ? peer.emoji : null,
    };
  }
  function presentLiveMessage(pair, m, recipientHash, channelId) {
    ensureLivePair(pair);
    const myStars = pair.stars.get(recipientHash);
    return presentMessage({
      ...m,
      starred: Boolean(myStars && myStars.has(m.id)),
      ...(m.fromDevice === recipientHash
        ? { receipts: liveReceiptSummary(pair, m.id) } : {}),
    }, recipientHash, channelId, liveReactionsFor(pair, m.id, recipientHash));
  }

  async function applyRestriction(hash) {
    for (const [channelId, call] of calls) {
      if (call.caller === hash || call.callee === hash) calls.delete(channelId);
    }
    const set = online.get(hash);
    if (set) {
      for (const sid of [...set]) {
        const s = socketById.get(sid);
        if (s) leaveChannel(s, 'restricted');
      }
    }
    emitToDevice(hash, 'restricted', {
      helpMessages: await db.appealMessages(hash),
    });
  }

  async function handleSeriousAbuse(device, rawText, abuse, source) {
    const count = await db.addDeviceStrike(
      crypto.randomUUID(), device.id, abuse.category,
      String(rawText).slice(0, 500), source);
    const reasonByCategory = {
      abuse: 'abuse', sexual: 'sexual', threat: 'abuse',
      hate: 'abuse', scam: 'scam',
    };
    const report = await db.addReport({
      id: crypto.randomUUID(), ts: Date.now(),
      reason: reasonByCategory[abuse.category] || 'other',
      category: abuse.category, auto: true, source: 'auto', strike: count,
      note: `Auto-report: ${abuse.category} detected in ${source} ` +
        `(strike ${count} of ${ABUSE_STRIKE_LIMIT}). Message was blocked.`,
      reporterId: 'system', reporterNickname: 'Auto-report',
      reportedId: device.id, reportedNickname: device.nickname,
      excerpt: [{ from: device.id, nickname: device.nickname, text: String(rawText).slice(0, 500), ts: Date.now() }],
      status: 'open',
    });
    const willRestrict = count >= ABUSE_STRIKE_LIMIT && !device.restricted;
    const warning = {
      severity: 'serious', category: abuse.category, strike: count,
      limit: ABUSE_STRIKE_LIMIT,
      restricted: willRestrict || device.restricted,
      message: ABUSE_WARNING_TEXT +
        ` (Warning ${Math.min(count, ABUSE_STRIKE_LIMIT)} of ${ABUSE_STRIKE_LIMIT})`,
      reportId: report.id,
    };
    emitToDevice(device.id, 'abuse_warning', warning);
    if (willRestrict) {
      await db.setDeviceRestricted(device.id, `auto: ${abuse.category} (strike ${count})`, report.id);
      const timer = setTimeout(() => applyRestriction(device.id), 60);
      timer.unref();
    }
    return warning;
  }

  /* ---------------- live pairing ---------------- */
  function removeFromWaiting(socket) {
    const i = waiting.indexOf(socket);
    if (i >= 0) waiting.splice(i, 1);
  }
  function partnerSocket(socket) {
    const ch = socket.data.channel;
    if (!ch || ch.type !== 'live') return null;
    const pair = livePairs.get(ch.id);
    if (!pair) return null;
    return pair.sockets.find((s) => s !== socket) || null;
  }
  function endLivePair(socket, reason, notifyPartner = true) {
    const ch = socket.data.channel;
    removeFromWaiting(socket);
    if (!ch || ch.type !== 'live') return;
    const pair = livePairs.get(ch.id);
    socket.data.channel = null;
    if (!pair) return;
    livePairs.delete(ch.id);
    calls.delete(ch.id);
    const partner = pair.sockets.find((s) => s !== socket);
    if (partner) {
      partner.data.channel = null;
      if (notifyPartner) {
        partner.emit('partner_left', { channelId: ch.id, reason: reason || 'left' });
      }
    }
  }
  function leaveChannel(socket, reason) {
    const ch = socket.data.channel;
    if (!ch) { removeFromWaiting(socket); return; }
    if (calls.has(ch.id)) {
      const call = calls.get(ch.id);
      calls.delete(ch.id);
      const other = call.caller === socket.data.device.id ? call.callee : call.caller;
      emitToDevice(other, 'call_ended', { channelId: ch.id, reason: 'left' });
    }
    if (ch.type === 'live') endLivePair(socket, reason);
    else socket.data.channel = null; // room membership persists in DB
  }
  /* v32 server-authoritative matching. The claim is atomic within
     this process: a candidate is removed from the queue and marked
     claimed SYNCHRONOUSLY before any await, so two concurrent joins
     can never claim the same stranger (duplicate match). One active
     live conversation per device is enforced across all its sockets.
     Multi-instance scale would move this queue to Redis atomic ops. */
  function deviceLiveState(deviceId, exceptSocket) {
    for (const pair of livePairs.values()) {
      if (pair.sockets.some((s) => s !== exceptSocket &&
          s.data.device && s.data.device.id === deviceId)) return 'paired';
    }
    if (waiting.some((s) => s !== exceptSocket &&
        s.data.device && s.data.device.id === deviceId)) return 'waiting';
    return null;
  }
  async function tryMatch(socket) {
    if (deviceLiveState(socket.data.device.id, socket)) {
      return { ok: false, error: 'already_in_live_chat',
        message: 'You are already in a live chat on this device.' };
    }
    // Find the longest-waiting compatible stranger: not same device,
    // not a blocked device pair. Claim synchronously, then verify.
    const tried = new Set();
    for (;;) {
      let claimed = null;
      for (let i = 0; i < waiting.length; i++) {
        const other = waiting[i];
        if (other === socket || !other.connected || other.data.matchClaimed || tried.has(other)) continue;
        if (!other.data.device || other.data.device.id === socket.data.device.id) continue;
        waiting.splice(i, 1);          // atomic claim (sync)
        other.data.matchClaimed = true;
        claimed = other;
        break;
      }
      if (!claimed) break;
      const blocked = await db.isBlockedPair(
        socket.data.device.id, claimed.data.device.id).catch(() => false);
      claimed.data.matchClaimed = false;
      tried.add(claimed);
      if (!claimed.connected || blocked ||
          deviceLiveState(claimed.data.device.id, claimed)) {
        if (claimed.connected && blocked) waiting.push(claimed);
        continue; // try next candidate; never match blocked/self/dup
      }
      removeFromWaiting(socket);
      const other = claimed;
      const channelId = 'live:' + crypto.randomUUID();
      const pair = {
        sockets: [socket, other],
        consent: new Map([[socket.id, false], [other.id, false]]),
        messages: new Map(), recent: [],
        reactions: new Map(),
        receipts: new Map(),
        stars: new Map(),
        hidden: new Set(),
        pinnedMessageId: null,
      };
      livePairs.set(channelId, pair);
      socket.data.channel = { type: 'live', id: channelId };
      other.data.channel = { type: 'live', id: channelId };
      const payloadFor = (s, peer) => ({
        ok: true, state: 'matched', channelId, mode: 'live',
        peerOnline: privacyOf(peer.data.device).onlineStatus,
        peerLastSeenAt: !privacyOf(peer.data.device).onlineStatus &&
            privacyOf(peer.data.device).lastSeen
          ? (peer.data.device.lastSeenAt || null) : null,
        peerNickname: peer.data.device.nickname,
        youNickname: s.data.device.nickname,
        consent: { you: false, peer: false, both: false },
        messages: [],
        chatName: null, pinned: null, starredIds: [],
        unreadCount: 0, mySeenMessageId: null,
      });
      other.emit('live_matched', payloadFor(other, socket));
      emitStats();
      return payloadFor(socket, other);
    }
    if (!waiting.includes(socket)) waiting.push(socket);
    emitStats();
    return { ok: true, state: 'waiting', mode: 'live' };
  }

  const socketsPerIp = new Map();
  io.use((socket, next) => {
    const fwd = process.env.TRUST_PROXY === '1'
      ? String(socket.handshake.headers['x-forwarded-for'] || '').split(',')[0].trim()
      : '';
    const ip = fwd || socket.handshake.address || 'unknown';
    const count = socketsPerIp.get(ip) || 0;
    if (count >= MAX_SOCKETS_PER_IP) return next(new Error('rate_limited'));
    socketsPerIp.set(ip, count + 1);
    socket.data.ip = ip;
    next();
  });

  io.on('connection', (socket) => {
    socketById.set(socket.id, socket);
    const ackOf = (ack) => (typeof ack === 'function' ? ack : () => {});
    const guard = (fn) => async (payload, ack) => {
      const done = ackOf(ack);
      try {
        await ensureSettings();
        if (socket.data.device) {
          socket.data.device =
            await db.getDevice(socket.data.device.id) || socket.data.device;
        }
        await fn(payload || {}, done);
      } catch (e) { done({ ok: false, error: 'server_error' }); }
    };
    const me = () => socket.data.device || null;
    const channel = () => socket.data.channel || null;

    socket.on('disconnect', async () => {
      const ip = socket.data.ip;
      if (ip) socketsPerIp.set(ip, Math.max(0, (socketsPerIp.get(ip) || 1) - 1));
      socketById.delete(socket.id);
      leaveChannel(socket, 'disconnected');
      const device = me();
      if (device) {
        const set = online.get(device.id);
        if (set) {
          set.delete(socket.id);
          if (!set.size) online.delete(device.id);
        }
        if (!online.has(device.id)) {
          await db.touchDeviceLastSeen(device.id).catch(() => {});
        }
        // Group headers show online counts — refresh them.
        try {
          for (const uid of await db.roomsForDevice(device.id)) {
            const presence = await roomPresence(uid, null);
            for (const m of presence.members) {
              if (m.deviceHash === device.id) continue;
              const rel = await roomPresence(uid, m.deviceHash);
              emitToDevice(m.deviceHash, 'room_members', {
                channelId: 'room:' + uid, uid,
                members: publicMembers(rel),
                memberCount: rel.memberCount, onlineCount: rel.onlineCount,
                maxMembers: groupLimit(),
              });
            }
          }
        } catch { /* presence refresh is best-effort */ }
      }
      emitStats();
    });

    /* Device identity: random token from localStorage, hashed here. */
    socket.on('hello', guard(async (payload, done) => {
      const token = String(payload.deviceId || '');
      if (!DEVICE_RE.test(token)) return done({ ok: false, error: 'invalid_device' });
      const hash = deviceHash(token);
      if (socket.data.device && socket.data.device.id !== hash) {
        const oldSet = online.get(socket.data.device.id);
        if (oldSet) {
          oldSet.delete(socket.id);
          if (!oldSet.size) online.delete(socket.data.device.id);
        }
      }
      let device = await db.getOrCreateDevice(hash, randomNickname());
      if (featureOn('privacyControlsEnabled') &&
          payload.privacy && typeof payload.privacy === 'object') {
        device = await db.setDevicePrivacy(hash,
          normalizePrivacy(payload.privacy, device.privacy)) || device;
      }
      await db.touchDeviceLastSeen(hash).catch(() => {});
      device = await db.getDevice(hash) || device;
      socket.data.device = device;
      socket.data.ageConfirmed = payload.ageConfirmed === true;
      if (!online.has(hash)) online.set(hash, new Set());
      online.get(hash).add(socket.id);
      emitStats();
      const unbannedNotice = device.unban_notice;
      if (unbannedNotice) await db.setDeviceUnbanNotice(hash, false);
      done({
        ok: true, nickname: device.nickname, restricted: device.restricted,
        privacy: privacyOf(device),
        settings: publicSettings(),
        unbannedNotice,
        helpMessages: await db.appealMessages(hash),
      });
    }));

    socket.on('privacy_settings', guard(async (payload, done) => {
      const device = me();
      if (!device) return done({ ok: false, error: 'unauthorized' });
      if (!featureOn('privacyControlsEnabled')) {
        return done(featureDisabled('Privacy controls'));
      }
      const privacy = normalizePrivacy(
        payload.privacy || payload, device.privacy);
      const updated = await db.setDevicePrivacy(device.id, privacy);
      socket.data.device = updated || { ...device, privacy };
      // Refresh presence everywhere this device is a member.
      try {
        for (const uid of await db.roomsForDevice(device.id)) {
          const presence = await roomPresence(uid, null);
          for (const m of presence.members) {
            const rel = await roomPresence(uid, m.deviceHash);
            emitToDevice(m.deviceHash, 'room_members', {
              channelId: 'room:' + uid, uid,
              members: publicMembers(rel),
              memberCount: rel.memberCount, onlineCount: rel.onlineCount,
              maxMembers: groupLimit(),
            });
          }
        }
      } catch { /* presence refresh is best-effort */ }
      const ch = channel();
      if (ch && ch.type === 'live') {
        const partner = partnerSocket(socket);
        if (partner) {
          partner.emit('peer_presence', {
            channelId: ch.id,
            peerOnline: privacy.onlineStatus,
            peerLastSeenAt: privacy.lastSeen && !privacy.onlineStatus
              ? (socket.data.device.lastSeenAt || null) : null,
          });
        }
      }
      done({ ok: true, privacy });
    }));

    socket.on('age_confirm', guard(async (payload, done) => {
      socket.data.ageConfirmed = payload.confirmed === true;
      done({ ok: true, ageConfirmed: socket.data.ageConfirmed });
    }));
    const ageGateError = () => (featureOn('ageGateEnabled') &&
      !socket.data.ageConfirmed)
      ? { ok: false, error: 'age_confirmation_required',
          message: 'Soulmate is 18+ only. Please confirm your age first.' }
      : null;

    /* ---- option 1: direct live chat ---- */
    socket.on('live_join', guard(async (payload, done) => {
      const device = me();
      if (!device) return done({ ok: false, error: 'unauthorized' });
      const ageErr = ageGateError(); if (ageErr) return done(ageErr);
      if (device.restricted) return done({ ok: false, error: 'restricted', restricted: true });
      if (siteSettings.maintenance) return done({ ok: false, error: 'maintenance', message: 'Soulmate is taking a short break.' });
      if (!siteSettings.liveChatEnabled) return done({ ok: false, error: 'live_disabled', message: 'Direct Live Chat is turned off right now.' });
      if (!takeToken(`${device.id}:livejoin`, 10, 60000)) return done({ ok: false, error: 'rate_limited' });
      leaveChannel(socket, 'left');
      done(await tryMatch(socket));
    }));
    socket.on('live_next', guard(async (payload, done) => {
      const device = me();
      if (!device) return done({ ok: false, error: 'unauthorized' });
      const ageErr = ageGateError(); if (ageErr) return done(ageErr);
      if (device.restricted) return done({ ok: false, error: 'restricted', restricted: true });
      if (siteSettings.maintenance) return done({ ok: false, error: 'maintenance', message: 'Soulmate is taking a short break.' });
      if (!siteSettings.liveChatEnabled) return done({ ok: false, error: 'live_disabled', message: 'Direct Live Chat is turned off right now.' });
      if (!takeToken(`${device.id}:livenext`, 6, 10000)) return done({ ok: false, error: 'rate_limited', message: 'Slow down a moment before the next person.' });
      leaveChannel(socket, 'next');
      done(await tryMatch(socket));
    }));
    socket.on('live_leave', guard(async (payload, done) => {
      leaveChannel(socket, 'left');
      emitStats();
      done({ ok: true });
    }));

    /* ---- option 2: shared-UID room ---- */
    socket.on('generate_uid', guard(async (payload, done) => {
      const device = me();
      if (!device) return done({ ok: false, error: 'unauthorized' });
      if (siteSettings.maintenance) return done({ ok: false, error: 'maintenance', message: 'Soulmate is taking a short break.' });
      if (!siteSettings.uidEnabled) return done({ ok: false, error: 'uid_disabled', message: 'UID group chat is turned off right now.' });
      if (!takeToken(`${device.id}:genuid`, 10, 60000)) {
        return done({ ok: false, error: 'rate_limited' });
      }
      for (let i = 0; i < 20; i++) {
        const uid = randomUid();
        if (!(await db.getRoom(uid))) return done({ ok: true, uid });
      }
      done({ ok: false, error: 'server_error' });
    }));

    async function joinRoom(device, uid) {
      for (let attempt = 0; attempt < 4; attempt++) {
        let room = await db.getRoom(uid);
        if (!room) {
          try { room = await db.createRoom(uid); }
          catch { room = await db.getRoom(uid); } // lost a create race
        }
        const members = await db.roomMembers(uid);
        const mine = members.find((m) => m.deviceHash === device.id);
        if (mine) return { room, side: mine.side, members, isNew: false };
        if (members.length >= groupLimit()) return { error: 'room_full' };
        const taken = new Set(members.map((m) => m.side));
        const side = GROUP_SLOTS.find((slot) => !taken.has(slot));
        if (!side) return { error: 'room_full' };
        try {
          await db.addRoomMember(uid, side, device.id);
          return { room, side, members: await db.roomMembers(uid), isNew: true };
        } catch { /* slot claimed in a race — re-evaluate */ }
      }
      return { error: 'room_full' };
    }

    /* ---- protocol helpers (receipts / pin / unread) ---- */
    const memberSeenId = (member, room) => member.seenMessageId ||
      (room && member.slot === 'a' ? room.seenA
        : room && member.slot === 'b' ? room.seenB : null) || null;
    async function seenTsOf(seenId, messages) {
      if (!seenId) return 0;
      const found = (messages || []).find((m) => m.id === seenId);
      if (found) return found.ts;
      const msg = await db.getRoomMessageLight(seenId);
      return msg ? msg.ts : 0;
    }
    function countUnread(messages, deviceId, seenTs, hiddenSet, blockedSet) {
      let n = 0;
      for (const m of messages) {
        if (m.fromDevice === deviceId || m.ts <= seenTs) continue;
        if (isDeleted(m) || isExpired(m) || hiddenSet.has(m.id)) continue;
        if (blockedSet && blockedSet.has(m.fromDevice)) continue;
        n += 1;
      }
      return n;
    }
    async function roomReactionsMap(uid, side, presence) {
      const rows = await db.roomReactions(uid);
      const slotNickname = new Map(
        presence.members.map((m) => [m.slot, m.nickname]));
      const byMsg = new Map();
      for (const r of rows) {
        if (!byMsg.has(r.message_id)) byMsg.set(r.message_id, []);
        byMsg.get(r.message_id).push({
          emoji: r.emoji, slot: r.side,
          nickname: slotNickname.get(r.side) || 'Partner',
          mine: r.side === side,
        });
      }
      const out = new Map();
      for (const [id, list] of byMsg) {
        const mine = list.find((r) => r.mine);
        const peer = list.find((r) => !r.mine);
        out.set(id, {
          list,
          me: mine ? mine.emoji : null,
          peer: peer ? peer.emoji : null,
        });
      }
      return out;
    }
    const emptyReactions = () => ({ list: [], me: null, peer: null });
    /* Per-message delivered/read lists from receipts + seen pointers
       (a member whose seen pointer is at/after the message counts as
       read; ts from their read receipt when one exists). */
    async function roomReceiptSummaries(uid, presence, room, messages, receiptRows) {
      const rows = receiptRows || await db.roomReceipts(uid);
      const receiptsByMsg = new Map();
      for (const r of rows) {
        if (!receiptsByMsg.has(r.messageId)) receiptsByMsg.set(r.messageId, []);
        receiptsByMsg.get(r.messageId).push(r);
      }
      const memberSeen = [];
      for (const m of presence.members) {
        memberSeen.push({
          slot: m.slot, nickname: m.nickname, deviceHash: m.deviceHash,
          readReceipts: !m.privacy || m.privacy.readReceipts,
          seenTs: await seenTsOf(memberSeenId(m, room), messages),
        });
      }
      const privacyByDevice = new Map(presence.members.map(
        (m) => [m.deviceHash, m.privacy || { readReceipts: true }]));
      const nicknameCache = new Map(
        presence.members.map((m) => [m.deviceHash, m.nickname]));
      const nicknameFor = async (deviceHash, slot) => {
        const member = presence.members.find((m) => m.slot === slot);
        if (member && member.deviceHash === deviceHash) return member.nickname;
        if (!nicknameCache.has(deviceHash)) {
          const d = await db.getDevice(deviceHash);
          nicknameCache.set(deviceHash, d ? d.nickname : 'Partner');
        }
        return nicknameCache.get(deviceHash);
      };
      const out = new Map();
      for (const m of messages) {
        const delivered = new Map();
        const read = new Map();
        for (const r of receiptsByMsg.get(m.id) || []) {
          if (r.deviceHash === m.fromDevice) continue;
          if (!privacyByDevice.has(r.deviceHash)) {
            const d = await db.getDevice(r.deviceHash);
            privacyByDevice.set(r.deviceHash, privacyOf(d));
          }
          const readAllowed = privacyByDevice.get(r.deviceHash).readReceipts;
          const nickname = await nicknameFor(r.deviceHash, r.slot);
          if (r.deliveredAt || r.readAt) {
            delivered.set(r.slot, {
              slot: r.slot, nickname, ts: r.deliveredAt || r.readAt || null,
            });
          }
          if (r.readAt && readAllowed) {
            read.set(r.slot, { slot: r.slot, nickname, ts: r.readAt });
          }
        }
        for (const member of memberSeen) {
          if (member.deviceHash === m.fromDevice) continue;
          if (!member.readReceipts) continue;
          if (!member.seenTs || member.seenTs < m.ts) continue;
          if (!read.has(member.slot)) {
            read.set(member.slot, {
              slot: member.slot, nickname: member.nickname, ts: null,
            });
          }
          if (!delivered.has(member.slot)) {
            delivered.set(member.slot, {
              slot: member.slot, nickname: member.nickname,
              ts: read.get(member.slot).ts,
            });
          }
        }
        const bySlot = (a, b) => String(a.slot).localeCompare(String(b.slot));
        out.set(m.id, {
          deliveredBy: [...delivered.values()].sort(bySlot),
          readBy: [...read.values()].sort(bySlot),
        });
      }
      return out;
    }
    async function pinnedForRoom(room, presence) {
      if (!room || !room.pinnedMessageId) return null;
      const msg = await db.getRoomMessageLight(room.pinnedMessageId);
      if (!msg || msg.roomUid !== room.uid || isDeleted(msg) || isExpired(msg)) {
        await db.setRoomPinned(room.uid, null).catch(() => {});
        room.pinnedMessageId = null;
        return null;
      }
      const sender = presence
        ? presence.members.find((m) => m.deviceHash === msg.fromDevice)
        : null;
      const senderDevice = sender ? null : await db.getDevice(msg.fromDevice);
      return pinnedObject({
        ...msg,
        fromNickname: sender ? sender.nickname
          : (senderDevice ? senderDevice.nickname : 'Partner'),
      });
    }

    async function handleRoomJoin(payload, done) {
      const device = me();
      if (!device) return done({ ok: false, error: 'unauthorized' });
      const ageErr = ageGateError(); if (ageErr) return done(ageErr);
      if (device.restricted) return done({ ok: false, error: 'restricted', restricted: true });
      if (siteSettings.maintenance) return done({ ok: false, error: 'maintenance', message: 'Soulmate is taking a short break.' });
      if (!siteSettings.uidEnabled) return done({ ok: false, error: 'uid_disabled', message: 'UID group chat is turned off right now.' });
      const uid = normalizeUid(payload.uid);
      if (!UID_RE.test(uid)) {
        return done({
          ok: false, error: 'invalid_uid',
          message: 'UID must be 3–40 letters, numbers, dashes or underscores.',
        });
      }
      if (!takeToken(`${device.id}:roomjoin`, 20, 60000)) {
        return done({ ok: false, error: 'rate_limited' });
      }
      leaveChannel(socket, 'left');
      const joined = await joinRoom(device, uid);
      if (joined.error === 'room_full') {
        return done({
          ok: false, error: 'room_full',
          message: `This group is full (${groupLimit()} people).`,
        });
      }
      const { room, side, isNew } = joined;
      const channelId = 'room:' + uid;
      socket.data.channel = { type: 'room', id: channelId, uid, side };
      const presence = await roomPresence(uid, device.id);
      const others = presence.members.filter((m) => !m.me);
      const solePeer = presence.memberCount === 2 ? others[0] : null;
      const blockedHashes = await blockedHashesFor(device.id);
      const blockedSlots = presence.members
        .filter((m) => blockedHashes.has(m.deviceHash)).map((m) => m.slot);
      const stored = (await db.listRoomMessages(uid, 200))
        .filter((m) => !isExpired(m));
      const reactionsByMsg = await roomReactionsMap(uid, side, presence);
      const [hiddenIds, starredIds, lightMessages] = await Promise.all([
        db.roomHiddenIds(uid, device.id),
        db.roomStarredIds(uid, device.id),
        db.listRoomMessagesLight(uid),
      ]);
      const hiddenSet = new Set(hiddenIds);
      const starredSet = new Set(starredIds);
      const receiptSummaries = await roomReceiptSummaries(
        uid, presence, room, stored);
      const messages = [];
      for (const m of stored) {
        if (blockedHashes.has(m.fromDevice)) continue;
        if (hiddenSet.has(m.id)) continue; // deleted for me
        const sender = presence.members.find((x) => x.deviceHash === m.fromDevice);
        const senderDevice = sender ? null : await db.getDevice(m.fromDevice);
        messages.push(presentMessage({
          ...m,
          fromNickname: sender ? sender.nickname
            : (senderDevice ? senderDevice.nickname : 'Partner'),
          fromSlot: m.fromSide,
          starred: starredSet.has(m.id),
          ...(m.fromDevice === device.id
            ? { receipts: receiptSummaries.get(m.id) } : {}),
        }, device.id, channelId,
        reactionsByMsg.get(m.id) || emptyReactions()));
      }
      const myMemberRow = presence.members.find((m) => m.me);
      const mySeenMessageId = myMemberRow
        ? memberSeenId(myMemberRow, room) : null;
      const mySeenTs = await seenTsOf(mySeenMessageId, lightMessages);
      const unreadCount = countUnread(
        lightMessages, device.id, mySeenTs, hiddenSet, blockedHashes);
      const pinned = await pinnedForRoom(room, presence);
      const myMember = presence.members.find((m) => m.me);
      const legacyYou = side === 'a' ? room.consentA
        : side === 'b' ? room.consentB : false;
      const legacyPeer = side === 'a' ? room.consentB
        : side === 'b' ? room.consentA : false;
      const consent = {
        you: Boolean((myMember && myMember.consent) || legacyYou),
        peer: solePeer ? Boolean(solePeer.consent || legacyPeer) : false,
        group: presence.memberCount > 2,
        memberCount: presence.memberCount,
      };
      consent.both = consent.you && consent.peer && presence.memberCount === 2;
      const seenState = [];
      for (const m of presence.members) {
        if (m.privacy && !m.privacy.readReceipts) continue;
        const seenId = memberSeenId(m, room);
        if (!seenId) continue;
        const seenMsg = stored.find((x) => x.id === seenId);
        seenState.push({
          slot: m.slot, nickname: m.nickname, messageId: seenId,
          ts: seenMsg ? seenMsg.ts : null, me: m.me,
        });
      }
      done({
        ok: true, mode: 'room', channelId, uid, side, isNew,
        isGroup: presence.memberCount > 2,
        memberCount: presence.memberCount,
        onlineCount: presence.onlineCount,
        maxMembers: groupLimit(),
        members: publicMembers(presence),
        peerJoined: presence.memberCount > 1,
        peerOnline: solePeer ? solePeer.online : presence.onlineCount > 1,
        peerLastSeenAt: solePeer && !solePeer.online
          ? (solePeer.lastSeenAt || null) : null,
        peerNickname: solePeer ? solePeer.nickname : null,
        youNickname: device.nickname,
        blocked: solePeer ? blockedHashes.has(solePeer.deviceHash) : false,
        blockedSlots, consent, seenState,
        peerSeenMessageId: solePeer && solePeer.privacy.readReceipts
          ? memberSeenId(solePeer, room) : null,
        chatName: room.name || null,
        pinned, mySeenMessageId, unreadCount, starredIds,
        messages,
      });
      // Joining = those peer messages reached my device: mark
      // delivered receipts (last 50 in history) and tell senders.
      const peerHistory = stored.filter((m) =>
        m.fromDevice !== device.id && !blockedHashes.has(m.fromDevice) &&
        !hiddenSet.has(m.id) && !isDeleted(m) && !isExpired(m)).slice(-50);
      for (const m of peerHistory) {
        const receipt = await db.upsertRoomReceipt(
          m.id, side, device.id, { deliveredAt: Date.now() });
        if (receipt.deliveredNew) {
          emitToDevice(m.fromDevice, 'delivered', {
            channelId, messageId: m.id, slot: side,
            nickname: device.nickname, ts: receipt.deliveredAt,
          });
        }
      }
      // Tell the group: presence for everyone, join note only for a
      // genuinely new member (not a same-device re-entry).
      for (const m of others) {
        const rel = await roomPresence(uid, m.deviceHash);
        emitToDevice(m.deviceHash, isNew ? 'room_member_joined' : 'room_members', {
          channelId, uid,
          nickname: device.nickname, slot: side,
          peerNickname: device.nickname, // legacy field
          members: publicMembers(rel),
          memberCount: rel.memberCount, onlineCount: rel.onlineCount,
          maxMembers: groupLimit(),
        });
      }
    }
    socket.on('room_join', guard(handleRoomJoin));
    socket.on('room_leave', guard(async (payload, done) => {
      leaveChannel(socket, 'left');
      done({ ok: true });
    }));

    /* Accept-from-anywhere: callee taps Accept on the top banner while
       on home / waiting / another chat. Re-enter the call's channel
       first (UID room join, or re-attach this socket to the live pair),
       then the client answers. Only a call participant may rejoin. */
    socket.on('call_rejoin', guard(async (payload, done) => {
      const device = me();
      if (!device) return done({ ok: false, error: 'unauthorized' });
      if (device.restricted) return done({ ok: false, error: 'restricted', restricted: true });
      const channelId = String(payload.channelId || '');
      const call = calls.get(channelId);
      if (!call || (call.caller !== device.id && call.callee !== device.id)) {
        return done({ ok: false, error: 'no_call' });
      }
      const ch = channel();
      if (ch && ch.id === channelId) {
        return done({ ok: true, alreadyInChat: true, channelId });
      }
      if (channelId.startsWith('room:')) {
        return handleRoomJoin({ uid: channelId.slice(5) }, done);
      }
      if (channelId.startsWith('live:')) {
        const pair = livePairs.get(channelId);
        if (!pair) return done({ ok: false, error: 'no_call' });
        const idx = pair.sockets.findIndex(
          (s2) => s2.data.device && s2.data.device.id === device.id);
        if (idx < 0) return done({ ok: false, error: 'no_call' });
        leaveChannel(socket, 'left');
        const old = pair.sockets[idx];
        if (old !== socket) {
          pair.consent.set(socket.id, Boolean(pair.consent.get(old.id)));
          pair.consent.delete(old.id);
          pair.sockets[idx] = socket;
        }
        removeFromWaiting(socket);
        socket.data.channel = { type: 'live', id: channelId };
        ensureLivePair(pair);
        const partner = pair.sockets.find((s2) => s2 !== socket);
        const you = Boolean(pair.consent.get(socket.id));
        const peer = partner ? Boolean(pair.consent.get(partner.id)) : false;
        const allLive = [...pair.messages.values()];
        const myStars = pair.stars.get(device.id) || new Set();
        let mySeenMessageId = null;
        let unreadCount = 0;
        for (const m of allLive) {
          if (m.fromDevice === device.id) continue;
          const receipt = pair.receipts.get(m.id)?.get(device.id);
          if (receipt && receipt.readAt) mySeenMessageId = m.id;
          else if (!isDeleted(m) && !pair.hidden.has(device.id + '|' + m.id)) {
            unreadCount += 1;
          }
        }
        const pinnedMsg = pair.pinnedMessageId
          ? pair.messages.get(pair.pinnedMessageId) : null;
        return done({
          ok: true, state: 'matched', channelId, mode: 'live',
          peerNickname: partner ? partner.data.device.nickname : 'Partner',
          youNickname: device.nickname,
          consent: { you, peer, both: you && peer },
          chatName: null,
          pinned: pinnedObject(pinnedMsg),
          starredIds: [...myStars].filter((id) => pair.messages.has(id)),
          unreadCount, mySeenMessageId,
          peerOnline: partner ? privacyOf(partner.data.device).onlineStatus : false,
          peerLastSeenAt: partner && !privacyOf(partner.data.device).onlineStatus &&
              privacyOf(partner.data.device).lastSeen
            ? (partner.data.device.lastSeenAt || null) : null,
          messages: allLive
            .filter((m) => !isExpired(m) &&
              !pair.hidden.has(device.id + '|' + m.id))
            .map((m) => presentLiveMessage(pair, m, device.id, channelId)),
        });
      }
      return done({ ok: false, error: 'no_call' });
    }));

    /* ---- shared channel helpers ---- */
    /* The single other person: live pair, or a UID chat with exactly
       two members. In a group (>2) there is no single peer. */
    async function peerOf(socket) {
      const ch = channel();
      if (!ch) return null;
      if (ch.type === 'live') {
        const partner = partnerSocket(socket);
        return partner
          ? { device: partner.data.device, socket: partner,
              online: Boolean(partner.connected) }
          : null;
      }
      const presence = await roomPresence(ch.uid, me().id);
      if (presence.memberCount !== 2) return null;
      const peerMember = presence.members.find((m) => !m.me);
      if (!peerMember) return null;
      const device = await db.getDevice(peerMember.deviceHash);
      return {
        device, member: peerMember, slot: peerMember.slot,
        online: peerMember.online,
      };
    }
    async function roomMemberList(ch) {
      const presence = await roomPresence(ch.uid, me().id);
      return presence;
    }
    async function channelGate(payload) {
      const device = me();
      if (!device) return { error: 'unauthorized' };
      if (siteSettings.maintenance) return { error: 'maintenance' };
      if (device.restricted) return { error: 'restricted', restricted: true };
      const ch = channel();
      if (!ch || payload.channelId !== ch.id) return { error: 'not_in_channel' };
      if (ch.type === 'live' && !partnerSocket(socket)) return { error: 'no_partner' };
      if (ch.type === 'room') {
        const presence = await roomPresence(ch.uid, device.id);
        if (!presence.members.some((m) => m.me)) {
          return { error: 'not_in_channel' };
        }
        // A block stops the whole chat only in a 2-person UID chat.
        // In a group it only hides the two blocked people from
        // each other; everyone else keeps chatting.
        if (presence.memberCount === 2) {
          const peer = presence.members.find((m) => !m.me);
          if (peer && await db.isBlockedPair(device.id, peer.deviceHash)) {
            return { error: 'blocked' };
          }
        }
        return { device, ch, presence };
      }
      return { device, ch };
    }
    /* Deliver to the live partner, or broadcast to every other group
       member. `data` may be a function(recipient) for per-recipient
       presentation. Blocked pairs never receive each other's
       messages/typing/reactions in a group. Returns true if at
       least one live socket received it. */
    async function deliverToOthers(event, data, opts = {}) {
      const ch = channel();
      if (!ch) return false;
      const build = typeof data === 'function' ? data : () => data;
      if (ch.type === 'live') {
        const partner = partnerSocket(socket);
        if (!partner) return false;
        partner.emit(event, build({
          deviceHash: partner.data.device.id,
          nickname: partner.data.device.nickname, slot: null,
        }));
        return true;
      }
      const presence = opts.presence || await roomPresence(ch.uid, me().id);
      const blockedHashes = opts.filterBlocked
        ? await blockedHashesFor(me().id) : new Set();
      let delivered = false;
      for (const m of presence.members) {
        if (m.me || blockedHashes.has(m.deviceHash)) continue;
        if (emitToDevice(m.deviceHash, event, build(m))) delivered = true;
      }
      return delivered;
    }
    // Legacy name kept for call-consent notifications (2-person only).
    async function deliverToPeer(event, data) {
      return deliverToOthers(event, data);
    }
    async function resolveReply(ch, payload) {
      const ref = (payload || {}).replyTo;
      if (ref === undefined || ref === null) return { replyTo: null };
      const targetId = String((ref && ref.id) || '');
      let target = null;
      if (ch.type === 'live') {
        const pair = livePairs.get(ch.id);
        target = pair ? pair.messages.get(targetId) : null;
      } else {
        const m = await db.getRoomMessage(targetId);
        if (m && m.roomUid === ch.uid) {
          const sender = await db.getDevice(m.fromDevice);
          target = { ...m, fromNickname: sender ? sender.nickname : 'Partner' };
        }
      }
      if (!target) return { error: 'invalid_reply' };
      return {
        replyTo: {
          id: target.id, fromDevice: target.fromDevice,
          nickname: target.fromNickname || null,
          kind: target.kind, snippet: snippetOf(target),
        },
      };
    }
    function rememberLive(ch, msg) {
      const pair = livePairs.get(ch.id);
      if (!pair) return;
      pair.messages.set(msg.id, msg);
      pair.recent.push({
        from: msg.fromDevice, nickname: msg.fromNickname,
        text: snippetOf(msg), ts: msg.ts,
      });
      if (pair.recent.length > 10) pair.recent.shift();
      if (pair.messages.size > 300) {
        pair.messages.delete(pair.messages.keys().next().value);
      }
    }
    async function storeRoom(ch, msg) {
      await db.addRoomMessage({
        id: msg.id, roomUid: ch.uid, fromSide: ch.side,
        fromDevice: msg.fromDevice, kind: msg.kind, text: msg.text,
        media: msg.media, mime: msg.mime, duration: msg.duration,
        replyTo: msg.replyTo, meta: msg.meta || null, ts: msg.ts,
      });
    }
    /* Look a message up inside the current channel (either mode),
       normalised with fromNickname / fromSlot. Live returns the
       stored object itself so edits/deletes mutate in place. */
    async function findChannelMessage(ch, messageId) {
      const id = String(messageId || '');
      if (!id) return null;
      if (ch.type === 'live') {
        const pair = ensureLivePair(livePairs.get(ch.id));
        return pair ? (pair.messages.get(id) || null) : null;
      }
      const m = await db.getRoomMessage(id);
      if (!m || m.roomUid !== ch.uid) return null;
      const sender = await db.getDevice(m.fromDevice);
      return {
        ...m,
        fromNickname: sender ? sender.nickname : 'Partner',
        fromSlot: m.fromSide,
      };
    }
    /* Optional media caption: cleaned like a message, max 200 chars.
       Serious abuse blocks the whole send (strike + warning). */
    async function cleanCaption(device, ch, payload) {
      if (payload.caption === undefined || payload.caption === null) {
        return { caption: null };
      }
      const raw = String(payload.caption).slice(0, 200).trim();
      if (!raw) return { caption: null };
      const { text, abuse } = cleanMessage(raw);
      if (abuse && abuse.severity === 'serious') {
        const warning = await handleSeriousAbuse(
          device, raw, abuse, ch.type + '_chat');
        return { error: 'abuse_blocked', abuse: warning };
      }
      return { caption: text.slice(0, 200) };
    }

    socket.on('message', guard(async (payload, done) => {
      const { device, ch, error, restricted } = await channelGate(payload);
      if (error) return done({ ok: false, error, restricted: Boolean(restricted) });
      if (!takeToken(`${device.id}:msg`, 5, 400)) {
        return done({ ok: false, error: 'rate_limited' });
      }
      const raw = String(payload.text || '').slice(0, MAX_MESSAGE_LEN).trim();
      if (!raw) return done({ ok: false, error: 'empty' });
      if (wantsDisappearing(payload) && !featureOn('disappearingEnabled')) {
        return done(featureDisabled('Disappearing messages'));
      }
      const { text, maskedProfanity, maskedContact, abuse } = cleanMessage(raw);
      if (abuse && abuse.severity === 'serious') {
        const warning = await handleSeriousAbuse(device, raw, abuse, ch.type + '_chat');
        return done({ ok: false, error: 'abuse_blocked', abuse: warning });
      }
      const { replyTo, error: replyError } = await resolveReply(ch, payload);
      if (replyError) return done({ ok: false, error: replyError });
      const ts = Date.now();
      const meta = disappearingMeta(payload, ts);
      const msg = {
        id: crypto.randomUUID(), fromDevice: device.id,
        fromNickname: device.nickname, fromSlot: ch.side || null,
        kind: 'text', text, replyTo, ts,
        meta: Object.keys(meta).length ? meta : null,
      };
      if (ch.type === 'room') await storeRoom(ch, msg);
      else rememberLive(ch, msg);
      const delivered = await deliverToOthers('message',
        (r) => presentMessage(msg, r.deviceHash, ch.id),
        { filterBlocked: true });
      done({
        ok: true, id: msg.id, text, maskedProfanity, maskedContact, delivered,
        ts: msg.ts, status: 'sent',
        ...(msg.meta ? { meta: msg.meta } : {}),
        ...(replyTo ? { replyTo: presentMessage(msg, device.id, ch.id).replyTo } : {}),
        ...(abuse ? { abuse: { severity: 'mild', category: abuse.category, message: 'Please keep it friendly — rough words are hidden.' } } : {}),
      });
    }));

    async function relayMedia(kind, payload, done) {
      const { device, ch, error, restricted } = await channelGate(payload);
      if (error) return done({ ok: false, error, restricted: Boolean(restricted) });
      const mediaGate = { image: ['imagesEnabled', 'Photo sending'],
        voice: ['voiceMessagesEnabled', 'Voice messages'],
        video: ['videoMessagesEnabled', 'Video messages'] }[kind];
      if (mediaGate && !featureOn(mediaGate[0])) {
        return done(featureDisabled(mediaGate[1]));
      }
      if (payload.viewOnce && !featureOn('viewOnceEnabled')) {
        return done(featureDisabled('View once'));
      }
      if (wantsDisappearing(payload) && !featureOn('disappearingEnabled')) {
        return done(featureDisabled('Disappearing messages'));
      }
      const buf = toBuffer(payload.data);
      if (!buf || buf.length === 0) return done({ ok: false, error: 'empty' });
      const cap = kind === 'video' ? MAX_VIDEO_BYTES : MAX_MEDIA_BYTES;
      if (buf.length > cap) return done({ ok: false, error: 'too_large' });
      const mime = kind === 'image' ? detectImageType(buf)
        : kind === 'video' ? detectVideoType(buf) : detectAudioType(buf);
      if (!mime) return done({ ok: false, error: 'invalid_type' });
      let duration = null;
      if (kind === 'voice' || kind === 'video') {
        const maxSec = kind === 'video' ? MAX_VIDEO_SECONDS : MAX_VOICE_SECONDS;
        duration = Number(payload.duration);
        if (!Number.isFinite(duration) || duration <= 0 || duration > maxSec + 5) {
          return done({ ok: false, error: 'invalid_duration' });
        }
        duration = Math.min(Math.round(duration), maxSec);
      }
      const { replyTo, error: replyError } = await resolveReply(ch, payload);
      if (replyError) return done({ ok: false, error: replyError });
      const { caption, error: captionError, abuse: captionAbuse } =
        await cleanCaption(device, ch, payload);
      if (captionError) {
        return done({ ok: false, error: captionError, abuse: captionAbuse });
      }
      if (!takeToken(`${device.id}:media`, 3, 4000)) {
        return done({ ok: false, error: 'rate_limited' });
      }
      const ts = Date.now();
      const viewOnce = Boolean(payload.viewOnce) &&
        (kind === 'image' || kind === 'video');
      const meta = {
        ...(caption ? { caption } : {}),
        ...disappearingMeta(payload, ts),
        ...(viewOnce ? { viewOnce: true, viewOnceOpened: false } : {}),
      };
      const msg = {
        id: crypto.randomUUID(), fromDevice: device.id,
        fromNickname: device.nickname, fromSlot: ch.side || null,
        kind, media: buf, mime, duration, replyTo, ts,
        meta: Object.keys(meta).length ? meta : null,
      };
      if (ch.type === 'room') await storeRoom(ch, msg);
      else rememberLive(ch, msg);
      const delivered = await deliverToOthers(kind,
        (r) => presentMessage(msg, r.deviceHash, ch.id),
        { filterBlocked: true });
      done({
        ok: true, id: msg.id, delivered, ts: msg.ts, status: 'sent',
        ...(msg.meta ? { meta: msg.meta } : {}),
        ...(replyTo ? { replyTo: presentMessage(msg, device.id, ch.id).replyTo } : {}),
      });
    }
    socket.on('image', guard((p, d) => relayMedia('image', p, d)));
    socket.on('voice', guard((p, d) => relayMedia('voice', p, d)));
    socket.on('video', guard((p, d) => relayMedia('video', p, d)));

    /* ---- structured messages: sticker / GIF ----
       Delivered on the 'message' event with their kind; persisted in
       UID rooms (meta JSON), ephemeral in live chat. ---- */
    async function sendStructured(msg, done, replyTo) {
      const ch = channel();
      if (ch.type === 'room') await storeRoom(ch, msg);
      else rememberLive(ch, msg);
      const delivered = await deliverToOthers('message',
        (r) => presentMessage(msg, r.deviceHash, ch.id),
        { filterBlocked: true });
      done({
        ok: true, id: msg.id, delivered, ts: msg.ts, status: 'sent',
        ...(msg.meta ? { meta: msg.meta } : {}),
        ...(replyTo ? { replyTo: presentMessage(msg, msg.fromDevice, ch.id).replyTo } : {}),
      });
    }
    socket.on('sticker', guard(async (payload, done) => {
      const { device, ch, error, restricted } = await channelGate(payload);
      if (error) return done({ ok: false, error, restricted: Boolean(restricted) });
      const kind = payload.kind === 'gif' ? 'gif' : 'sticker';
      if (kind === 'gif' && !featureOn('gifsEnabled')) {
        return done(featureDisabled('GIFs'));
      }
      if (kind === 'sticker' && !featureOn('stickersEnabled')) {
        return done(featureDisabled('Stickers'));
      }
      if (wantsDisappearing(payload) && !featureOn('disappearingEnabled')) {
        return done(featureDisabled('Disappearing messages'));
      }
      const stickerId = String(payload.stickerId || '');
      const allowed = kind === 'gif' ? GIF_IDS : STICKER_IDS;
      if (!allowed.has(stickerId)) return done({ ok: false, error: 'invalid_sticker' });
      if (!takeToken(`${device.id}:msg`, 5, 400)) {
        return done({ ok: false, error: 'rate_limited' });
      }
      const { replyTo, error: replyError } = await resolveReply(ch, payload);
      if (replyError) return done({ ok: false, error: replyError });
      const { caption, error: captionError, abuse: captionAbuse } =
        await cleanCaption(device, ch, payload);
      if (captionError) {
        return done({ ok: false, error: captionError, abuse: captionAbuse });
      }
      const ts = Date.now();
      await sendStructured({
        id: crypto.randomUUID(), fromDevice: device.id,
        fromNickname: device.nickname, fromSlot: ch.side || null,
        kind, replyTo, ts,
        meta: { stickerId, ...(caption ? { caption } : {}),
          ...disappearingMeta(payload, ts) },
      }, done, replyTo);
    }));

    socket.on('reaction', guard(async (payload, done) => {
      const { device, ch, error } = await channelGate(payload);
      if (error) return done({ ok: false, error });
      if (!featureOn('reactionsEnabled')) {
        return done(featureDisabled('Emoji reactions'));
      }
      const messageId = String(payload.messageId || '');
      const emoji = payload.emoji;
      if (emoji !== null && emoji !== undefined && !REACTION_EMOJIS.includes(emoji)) {
        return done({ ok: false, error: 'invalid_emoji' });
      }
      if (!takeToken(`${device.id}:react`, 10, 300)) {
        return done({ ok: false, error: 'rate_limited' });
      }
      let next;
      if (ch.type === 'room') {
        const target = await db.getRoomMessage(messageId);
        if (!target || target.roomUid !== ch.uid) {
          return done({ ok: false, error: 'invalid_message' });
        }
        const current = await db.getRoomReaction(messageId, ch.side);
        next = (!emoji || current === emoji) ? null : emoji;
        await db.setRoomReaction(messageId, ch.side, next);
      } else {
        const pair = livePairs.get(ch.id);
        if (!pair || !pair.messages.has(messageId)) {
          return done({ ok: false, error: 'invalid_message' });
        }
        const key = messageId + '|' + socket.id;
        const current = pair.reactions.get(key) || null;
        next = (!emoji || current === emoji) ? null : emoji;
        if (next) pair.reactions.set(key, next);
        else pair.reactions.delete(key);
      }
      const event = {
        channelId: ch.id, messageId, emoji: next,
        slot: ch.side || null, nickname: device.nickname,
      };
      await deliverToOthers('reaction', event, { filterBlocked: true });
      done({ ok: true, ...event });
    }));

    /* Record a delivered/read receipt for a peer message in either
       mode; returns the stored timestamps. */
    async function recordReceipt(ch, device, target, { deliveredAt = null, readAt = null }) {
      if (ch.type === 'room') {
        const receipt = await db.upsertRoomReceipt(
          target.id, ch.side, device.id, { deliveredAt, readAt });
        return { deliveredAt: receipt.deliveredAt, readAt: receipt.readAt };
      }
      const pair = ensureLivePair(livePairs.get(ch.id));
      if (!pair.receipts.has(target.id)) pair.receipts.set(target.id, new Map());
      const byDevice = pair.receipts.get(target.id);
      const existing = byDevice.get(device.id) || {
        deliveredAt: null, readAt: null,
        nickname: device.nickname, slot: null,
      };
      if (deliveredAt && !existing.deliveredAt) existing.deliveredAt = deliveredAt;
      if (readAt && !existing.readAt) existing.readAt = readAt;
      if (readAt && !existing.deliveredAt) existing.deliveredAt = readAt;
      existing.nickname = device.nickname;
      byDevice.set(device.id, existing);
      return { deliveredAt: existing.deliveredAt, readAt: existing.readAt };
    }

    socket.on('delivered', guard(async (payload, done) => {
      const { device, ch, error, restricted } = await channelGate(payload);
      if (error) return done({ ok: false, error, restricted: Boolean(restricted) });
      if (!takeToken(`${device.id}:receipt`, 30, 200)) {
        return done({ ok: false, error: 'rate_limited' });
      }
      const target = await findChannelMessage(ch, payload.messageId);
      if (!target) return done({ ok: false, error: 'invalid_message' });
      if (target.fromDevice === device.id) {
        return done({ ok: false, error: 'own_message' });
      }
      if (isDeleted(target)) return done({ ok: true, messageId: target.id });
      const { deliveredAt } = await recordReceipt(
        ch, device, target, { deliveredAt: Date.now() });
      if (!(await db.isBlockedPair(device.id, target.fromDevice))) {
        emitToDevice(target.fromDevice, 'delivered', {
          channelId: ch.id, messageId: target.id,
          slot: ch.side || null, nickname: device.nickname, ts: deliveredAt,
        });
      }
      done({ ok: true, messageId: target.id, ts: deliveredAt });
    }));

    socket.on('seen', guard(async (payload, done) => {
      const device = me();
      const ch = channel();
      if (!device || !ch || payload.channelId !== ch.id) {
        return done({ ok: false, error: 'not_in_channel' });
      }
      if (device.restricted) {
        return done({ ok: false, error: 'restricted', restricted: true });
      }
      if (!takeToken(`${device.id}:receipt`, 30, 200)) {
        return done({ ok: false, error: 'rate_limited' });
      }
      const messageId = String(payload.messageId || '');
      const target = await findChannelMessage(ch, messageId);
      if (!target) return done({ ok: false, error: 'invalid_message' });
      if (target.fromDevice === device.id) return done({ ok: false, error: 'own_message' });
      const now = Date.now();
      if (!privacyOf(device).readReceipts) {
        // Read receipts off: no seen pointer, no read receipt, no
        // seen event. Delivered may still be recorded.
        await recordReceipt(ch, device, target, { deliveredAt: now });
        return done({ ok: true, messageId, suppressed: true });
      }
      if (ch.type === 'room') {
        await db.setRoomSeen(ch.uid, ch.side, messageId, device.id);
      }
      const { readAt } = await recordReceipt(
        ch, device, target, { deliveredAt: now, readAt: now });
      await deliverToOthers('seen', {
        channelId: ch.id, messageId,
        slot: ch.side || null, nickname: device.nickname, ts: readAt,
      }, { filterBlocked: true });
      done({ ok: true, messageId, ts: readAt });
    }));

    /* View once: first eligible recipient to open consumes the media.
       The stored media is deleted before the ack returns it, so it
       cannot be opened again or read from history/admin afterwards.
       In a group the first opener consumes it for everyone. */
    socket.on('view_once_open', guard(async (payload, done) => {
      const { device, ch, error, restricted } = await channelGate(payload);
      if (error) return done({ ok: false, error, restricted: Boolean(restricted) });
      if (!featureOn('viewOnceEnabled')) {
        return done(featureDisabled('View once'));
      }
      if (!takeToken(`${device.id}:viewonce`, 10, 1000)) {
        return done({ ok: false, error: 'rate_limited' });
      }
      const messageId = String(payload.messageId || '');
      if (viewOnceOpening.has(messageId)) {
        return done({ ok: false, error: 'already_opened' });
      }
      viewOnceOpening.add(messageId);
      try {
        const target = await findChannelMessage(ch, messageId);
        if (!target || !isViewOnce(target) ||
            (target.kind !== 'image' && target.kind !== 'video')) {
          return done({ ok: false, error: 'invalid_message' });
        }
        if (target.fromDevice === device.id) {
          return done({ ok: false, error: 'own_message' });
        }
        if (isDeleted(target) || isExpired(target) || viewOnceOpened(target) ||
            !target.media) {
          return done({ ok: false, error: 'already_opened' });
        }
        if (await db.isBlockedPair(device.id, target.fromDevice)) {
          return done({ ok: false, error: 'blocked' });
        }
        const openedAt = Date.now();
        const media = Buffer.from(target.media);
        const mime = target.mime;
        const duration = target.duration || null;
        const caption = (target.meta && target.meta.caption) || null;
        const meta = { ...(target.meta || {}), viewOnce: true,
          viewOnceOpened: true, viewOnceOpenedAt: openedAt,
          viewOnceOpenedByNickname: device.nickname };
        delete meta.caption;
        if (ch.type === 'room') {
          await db.deleteRoomMessageContent(target.id, meta);
        } else {
          target.media = null; target.mime = null;
          target.duration = null; target.meta = meta;
        }
        await deliverToOthers('view_once_opened', {
          channelId: ch.id, messageId: target.id,
          openedByNickname: device.nickname, ts: openedAt,
        }, { filterBlocked: true });
        done({ ok: true, messageId: target.id, kind: target.kind,
          data: media, mime, duration, caption, openedAt });
      } finally {
        viewOnceOpening.delete(messageId);
      }
    }));

    socket.on('typing', guard(async (payload) => {
      if (!featureOn('typingEnabled')) return;
      const ch = channel();
      if (!me() || me().restricted || !ch || payload.channelId !== ch.id) return;
      await deliverToOthers('typing', {
        channelId: ch.id, isTyping: Boolean(payload.isTyping),
        slot: ch.side || null, nickname: me().nickname,
      }, { filterBlocked: true });
    }));

    socket.on('recording', guard(async (payload) => {
      const ch = channel();
      if (!me() || me().restricted || !ch || payload.channelId !== ch.id) return;
      if (!takeToken(`${me().id}:recording`, 10, 500)) return;
      const kind = payload.kind === 'video' ? 'video' : 'voice';
      await deliverToOthers('recording', {
        channelId: ch.id, kind,
        isRecording: Boolean(payload.isRecording),
        slot: ch.side || null, nickname: me().nickname,
      }, { filterBlocked: true });
    }));

    /* ---- message actions: edit / delete / star / pin / forward ---- */
    socket.on('edit_message', guard(async (payload, done) => {
      const { device, ch, error, restricted } = await channelGate(payload);
      if (error) return done({ ok: false, error, restricted: Boolean(restricted) });
      if (!featureOn('messageEditEnabled')) {
        return done(featureDisabled('Message editing'));
      }
      if (!takeToken(`${device.id}:edit`, 5, 1000)) {
        return done({ ok: false, error: 'rate_limited' });
      }
      const target = await findChannelMessage(ch, payload.messageId);
      if (!target) return done({ ok: false, error: 'invalid_message' });
      if (target.fromDevice !== device.id) {
        return done({ ok: false, error: 'not_own' });
      }
      if (target.kind !== 'text' || isDeleted(target)) {
        return done({ ok: false, error: 'invalid_message' });
      }
      if (Date.now() - target.ts > 15 * 60 * 1000) {
        return done({ ok: false, error: 'edit_expired' });
      }
      const raw = String(payload.text || '').slice(0, MAX_MESSAGE_LEN).trim();
      if (!raw) return done({ ok: false, error: 'invalid_message' });
      const { text, abuse } = cleanMessage(raw);
      if (abuse && abuse.severity === 'serious') {
        const warning = await handleSeriousAbuse(
          device, raw, abuse, ch.type + '_chat');
        return done({ ok: false, error: 'abuse_blocked', abuse: warning });
      }
      const editedAt = Date.now();
      const meta = { ...(target.meta || {}), editedAt };
      if (ch.type === 'room') {
        await db.updateRoomMessageText(target.id, text, meta);
      } else {
        target.text = text;
        target.meta = meta;
      }
      await deliverToOthers('message_edited', {
        channelId: ch.id, messageId: target.id, text, editedAt,
      }, { filterBlocked: true });
      done({ ok: true, messageId: target.id, text, editedAt });
    }));

    socket.on('delete_message', guard(async (payload, done) => {
      const { device, ch, error, restricted } = await channelGate(payload);
      if (error) return done({ ok: false, error, restricted: Boolean(restricted) });
      if (!takeToken(`${device.id}:delete`, 10, 1000)) {
        return done({ ok: false, error: 'rate_limited' });
      }
      const scope = payload.scope === 'me' ? 'me'
        : payload.scope === 'everyone' ? 'everyone' : null;
      if (!scope) return done({ ok: false, error: 'invalid_scope' });
      const target = await findChannelMessage(ch, payload.messageId);
      if (!target) return done({ ok: false, error: 'invalid_message' });
      if (scope === 'me') {
        if (ch.type === 'room') await db.hideRoomMessage(target.id, device.id);
        else {
          ensureLivePair(livePairs.get(ch.id))
            .hidden.add(device.id + '|' + target.id);
        }
        return done({ ok: true, messageId: target.id, scope });
      }
      if (target.fromDevice !== device.id) {
        return done({ ok: false, error: 'not_own' });
      }
      const meta = { ...(target.meta || {}), deleted: true };
      delete meta.caption;
      let wasPinned = false;
      if (ch.type === 'room') {
        await db.deleteRoomMessageContent(target.id, meta);
        const room = await db.getRoom(ch.uid);
        if (room && room.pinnedMessageId === target.id) {
          wasPinned = true;
          await db.setRoomPinned(ch.uid, null);
        }
      } else {
        target.text = null;
        target.media = null;
        target.mime = null;
        target.duration = null;
        target.meta = meta;
        const pair = ensureLivePair(livePairs.get(ch.id));
        if (pair.pinnedMessageId === target.id) {
          wasPinned = true;
          pair.pinnedMessageId = null;
        }
      }
      await deliverToOthers('message_deleted', {
        channelId: ch.id, messageId: target.id, scope: 'everyone',
      }, { filterBlocked: true });
      if (wasPinned) {
        await deliverToOthers('pinned_message', {
          channelId: ch.id, pinned: null,
        }, { filterBlocked: true });
      }
      done({
        ok: true, messageId: target.id, scope,
        ...(wasPinned ? { pinned: null } : {}),
      });
    }));

    socket.on('star_message', guard(async (payload, done) => {
      const { device, ch, error, restricted } = await channelGate(payload);
      if (error) return done({ ok: false, error, restricted: Boolean(restricted) });
      if (!takeToken(`${device.id}:star`, 10, 500)) {
        return done({ ok: false, error: 'rate_limited' });
      }
      const target = await findChannelMessage(ch, payload.messageId);
      if (!target || isDeleted(target) || isExpired(target)) {
        return done({ ok: false, error: 'invalid_message' });
      }
      let starred;
      if (ch.type === 'room') {
        starred = await db.toggleRoomStar(target.id, device.id);
      } else {
        const pair = ensureLivePair(livePairs.get(ch.id));
        if (!pair.stars.has(device.id)) pair.stars.set(device.id, new Set());
        const mine = pair.stars.get(device.id);
        if (mine.has(target.id)) { mine.delete(target.id); starred = false; }
        else { mine.add(target.id); starred = true; }
      }
      done({ ok: true, messageId: target.id, starred });
    }));

    socket.on('starred_list', guard(async (payload, done) => {
      const { device, ch, error, restricted, presence } =
        await channelGate(payload);
      if (error) return done({ ok: false, error, restricted: Boolean(restricted) });
      if (!takeToken(`${device.id}:starlist`, 10, 1000)) {
        return done({ ok: false, error: 'rate_limited' });
      }
      let messages;
      if (ch.type === 'room') {
        const [starred, hiddenIds, reactionsByMsg, room] = await Promise.all([
          db.roomStarredMessages(ch.uid, device.id),
          db.roomHiddenIds(ch.uid, device.id),
          roomReactionsMap(ch.uid, ch.side, presence),
          db.getRoom(ch.uid),
        ]);
        const hiddenSet = new Set(hiddenIds);
        const visible = starred.filter((m) => !hiddenSet.has(m.id) && !isExpired(m));
        const summaries = await roomReceiptSummaries(
          ch.uid, presence, room, visible);
        messages = [];
        for (const m of visible) {
          const sender = presence.members.find(
            (x) => x.deviceHash === m.fromDevice);
          const senderDevice = sender ? null : await db.getDevice(m.fromDevice);
          messages.push(presentMessage({
            ...m,
            fromNickname: sender ? sender.nickname
              : (senderDevice ? senderDevice.nickname : 'Partner'),
            fromSlot: m.fromSide, starred: true,
            ...(m.fromDevice === device.id
              ? { receipts: summaries.get(m.id) } : {}),
          }, device.id, ch.id, reactionsByMsg.get(m.id) || emptyReactions()));
        }
      } else {
        const pair = ensureLivePair(livePairs.get(ch.id));
        const mine = pair.stars.get(device.id) || new Set();
        messages = [...pair.messages.values()]
          .filter((m) => mine.has(m.id) && !isExpired(m) &&
            !pair.hidden.has(device.id + '|' + m.id))
          .map((m) => presentLiveMessage(pair, m, device.id, ch.id));
      }
      done({ ok: true, messages });
    }));

    socket.on('pin_message', guard(async (payload, done) => {
      const { device, ch, error, restricted } = await channelGate(payload);
      if (error) return done({ ok: false, error, restricted: Boolean(restricted) });
      if (!takeToken(`${device.id}:pin`, 10, 1000)) {
        return done({ ok: false, error: 'rate_limited' });
      }
      let pinned = null;
      if (payload.messageId !== null && payload.messageId !== undefined) {
        const target = await findChannelMessage(ch, payload.messageId);
        if (!target || isDeleted(target) || isExpired(target)) {
          return done({ ok: false, error: 'invalid_message' });
        }
        pinned = pinnedObject(target);
        if (ch.type === 'room') await db.setRoomPinned(ch.uid, target.id);
        else ensureLivePair(livePairs.get(ch.id)).pinnedMessageId = target.id;
      } else if (ch.type === 'room') {
        await db.setRoomPinned(ch.uid, null);
      } else {
        ensureLivePair(livePairs.get(ch.id)).pinnedMessageId = null;
      }
      await deliverToOthers('pinned_message', {
        channelId: ch.id, pinned,
      }, { filterBlocked: true });
      done({ ok: true, pinned });
    }));

    socket.on('forward_message', guard(async (payload, done) => {
      if (!siteSettings.uidEnabled) return done({ ok: false, error: 'uid_disabled' });
      const { device, ch, error, restricted } = await channelGate(payload);
      if (error) return done({ ok: false, error, restricted: Boolean(restricted) });
      if (!takeToken(`${device.id}:forward`, 5, 2000)) {
        return done({ ok: false, error: 'rate_limited' });
      }
      const targetUid = normalizeUid(payload.targetUid);
      if (!UID_RE.test(targetUid)) {
        return done({ ok: false, error: 'invalid_uid' });
      }
      const ids = [...new Set(
        (Array.isArray(payload.messageIds) ? payload.messageIds : [])
          .map((id) => String(id)))].slice(0, 20);
      if (!ids.length) return done({ ok: false, error: 'invalid_message' });
      const sources = [];
      for (const id of ids) {
        const src = await findChannelMessage(ch, id);
        if (!src) return done({ ok: false, error: 'invalid_message' });
        // View-once and expired content can never be forwarded.
        if (!isDeleted(src) && !isExpired(src) && !isViewOnce(src)) {
          sources.push(src);
        }
      }
      if (!sources.length) {
        return done({ ok: true, targetUid, forwarded: [], messages: [] });
      }
      // Blocked 2-person target: refuse before joining it.
      const existingRoom = await db.getRoom(targetUid);
      if (existingRoom) {
        const members = await db.roomMembers(targetUid);
        const amMember = members.some((m) => m.deviceHash === device.id);
        const others = members.filter((m) => m.deviceHash !== device.id);
        if (others.length === 1 && members.length <= 2 &&
            await db.isBlockedPair(device.id, others[0].deviceHash)) {
          return done({ ok: false, error: 'blocked' });
        }
        if (!amMember && members.length >= groupLimit()) {
          return done({ ok: false, error: 'room_full' });
        }
      }
      const joined = await joinRoom(device, targetUid);
      if (joined.error) return done({ ok: false, error: joined.error });
      const targetChannelId = 'room:' + targetUid;
      const presence = await roomPresence(targetUid, device.id);
      if (presence.memberCount === 2) {
        const peer = presence.members.find((m) => !m.me);
        if (peer && await db.isBlockedPair(device.id, peer.deviceHash)) {
          return done({ ok: false, error: 'blocked' });
        }
      }
      const blockedHashes = await blockedHashesFor(device.id);
      const others = presence.members.filter(
        (m) => !m.me && !blockedHashes.has(m.deviceHash));
      if (joined.isNew) {
        for (const m of others) {
          const rel = await roomPresence(targetUid, m.deviceHash);
          emitToDevice(m.deviceHash, 'room_member_joined', {
            channelId: targetChannelId, uid: targetUid,
            nickname: device.nickname, slot: joined.side,
            peerNickname: device.nickname,
            members: publicMembers(rel),
            memberCount: rel.memberCount, onlineCount: rel.onlineCount,
            maxMembers: groupLimit(),
          });
        }
      }
      const baseTs = Date.now();
      const forwarded = [];
      const myMessages = [];
      for (let i = 0; i < sources.length; i++) {
        const src = sources[i];
        const meta = { ...(src.meta || {}), forwarded: true };
        delete meta.editedAt;
        delete meta.deleted;
        delete meta.expiresAt;
        delete meta.disappearingSec;
        delete meta.viewOnce;
        delete meta.viewOnceOpened;
        const msg = {
          id: crypto.randomUUID(), fromDevice: device.id,
          fromNickname: device.nickname, fromSlot: joined.side,
          kind: src.kind, text: src.text || null,
          media: src.media ? Buffer.from(src.media) : null,
          mime: src.mime || null, duration: src.duration || null,
          replyTo: null, meta, ts: baseTs + i,
        };
        await db.addRoomMessage({
          id: msg.id, roomUid: targetUid, fromSide: joined.side,
          fromDevice: device.id, kind: msg.kind, text: msg.text,
          media: msg.media, mime: msg.mime, duration: msg.duration,
          replyTo: null, meta, ts: msg.ts,
        });
        forwarded.push(msg.id);
        myMessages.push(presentMessage(
          { ...msg, starred: false, receipts: { deliveredBy: [], readBy: [] } },
          device.id, targetChannelId, emptyReactions()));
        const event = msg.kind === 'image' ? 'image'
          : msg.kind === 'video' ? 'video'
          : msg.kind === 'voice' ? 'voice' : 'message';
        for (const m of others) {
          emitToDevice(m.deviceHash, event, presentMessage(
            { ...msg, starred: false }, m.deviceHash,
            targetChannelId, emptyReactions()));
        }
      }
      done({ ok: true, targetUid, forwarded, messages: myMessages });
    }));

    socket.on('message_info', guard(async (payload, done) => {
      const { device, ch, error, restricted, presence } =
        await channelGate(payload);
      if (error) return done({ ok: false, error, restricted: Boolean(restricted) });
      if (!takeToken(`${device.id}:msginfo`, 20, 500)) {
        return done({ ok: false, error: 'rate_limited' });
      }
      const target = await findChannelMessage(ch, payload.messageId);
      if (!target) return done({ ok: false, error: 'invalid_message' });
      let summary;
      if (ch.type === 'room') {
        const room = await db.getRoom(ch.uid);
        const summaries = await roomReceiptSummaries(
          ch.uid, presence, room, [target],
          await db.roomReceiptsForMessage(target.id));
        summary = summaries.get(target.id);
      } else {
        summary = liveReceiptSummary(
          ensureLivePair(livePairs.get(ch.id)), target.id);
      }
      done({
        ok: true,
        info: {
          id: target.id, ts: target.ts, sentAt: target.ts,
          delivered: summary.deliveredBy, read: summary.readBy,
          editedAt: (target.meta && target.meta.editedAt) || null,
          forwarded: Boolean(target.meta && target.meta.forwarded),
        },
      });
    }));

    socket.on('rename_chat', guard(async (payload, done) => {
      const { device, ch, error, restricted } = await channelGate(payload);
      if (error) return done({ ok: false, error, restricted: Boolean(restricted) });
      if (!takeToken(`${device.id}:rename`, 5, 5000)) {
        return done({ ok: false, error: 'rate_limited' });
      }
      let name = String(payload.name || '').trim().slice(0, 60).trim();
      if (name) {
        const cleaned = cleanMessage(name);
        if (cleaned.abuse && cleaned.abuse.severity === 'serious') {
          const warning = await handleSeriousAbuse(
            device, name, cleaned.abuse, 'rename_chat');
          return done({ ok: false, error: 'abuse_blocked', abuse: warning });
        }
        name = cleaned.text.trim().slice(0, 60).trim();
      }
      const finalName = name || null;
      if (ch.type === 'room') {
        await db.setRoomName(ch.uid, finalName);
        await deliverToOthers('chat_renamed', {
          channelId: ch.id, name: finalName, byNickname: device.nickname,
        }, { filterBlocked: true });
      }
      done({ ok: true, name: finalName });
    }));

    socket.on('recent_summary', guard(async (payload, done) => {
      const device = me();
      if (!device) return done({ ok: false, error: 'unauthorized' });
      if (device.restricted) {
        return done({ ok: false, error: 'restricted', restricted: true });
      }
      if (!takeToken(`${device.id}:recent`, 20, 1000)) {
        return done({ ok: false, error: 'rate_limited' });
      }
      const uids = [...new Set(
        (Array.isArray(payload.uids) ? payload.uids : [])
          .map((u) => normalizeUid(u)))].slice(0, 20);
      const blockedHashes = await blockedHashesFor(device.id);
      const chats = [];
      for (const uid of uids) {
        if (!UID_RE.test(uid)) { chats.push({ uid, exists: false }); continue; }
        const room = await db.getRoom(uid);
        if (!room) { chats.push({ uid, exists: false }); continue; }
        const members = await db.roomMembers(uid);
        const mine = members.find((m) => m.deviceHash === device.id);
        if (!mine) { chats.push({ uid, exists: false }); continue; }
        const [light, hiddenIds] = await Promise.all([
          db.listRoomMessagesLight(uid),
          db.roomHiddenIds(uid, device.id),
        ]);
        const hiddenSet = new Set(hiddenIds);
        const mySeenMessageId = memberSeenId(
          { slot: mine.side, seenMessageId: mine.seenMessageId }, room);
        const mySeenTs = await seenTsOf(mySeenMessageId, light);
        const visible = light.filter((m) =>
          !isDeleted(m) && !isExpired(m) && !hiddenSet.has(m.id) &&
          !blockedHashes.has(m.fromDevice));
        const last = visible[visible.length - 1] || null;
        let lastFromNickname = null;
        if (last) {
          if (last.fromDevice === device.id) {
            lastFromNickname = device.nickname;
          } else {
            const sender = await db.getDevice(last.fromDevice);
            lastFromNickname = sender ? sender.nickname : 'Partner';
          }
        }
        chats.push({
          uid, exists: true, name: room.name || null,
          memberCount: members.length,
          unreadCount: countUnread(
            light, device.id, mySeenTs, hiddenSet, blockedHashes),
          lastTs: last ? last.ts : null,
          lastSnippet: last ? snippetOf(last) : null,
          lastFromNickname, mySeenMessageId,
        });
      }
      done({ ok: true, chats });
    }));

    /* ---- block / report ----
       Live + 2-person UID: block stops the chat / disconnects.
       Group UID: block/report target one chosen member (targetSlot);
       the pair is hidden from each other, the group carries on. */
    async function resolveTarget(payload) {
      const ch = channel();
      if (ch.type === 'live') {
        const peer = await peerOf(socket);
        return peer ? { ...peer, slot: null, nickname: peer.device.nickname } : null;
      }
      const presence = await roomPresence(ch.uid, me().id);
      let target = null;
      if (payload.targetSlot) {
        target = presence.members.find(
          (m) => m.slot === String(payload.targetSlot) && !m.me) || null;
      } else if (presence.memberCount === 2) {
        target = presence.members.find((m) => !m.me) || null;
      }
      if (!target) return null;
      const device = await db.getDevice(target.deviceHash);
      return { device, member: target, slot: target.slot,
               nickname: target.nickname, online: target.online,
               memberCount: presence.memberCount };
    }
    socket.on('block', guard(async (payload, done) => {
      const device = me();
      const ch = channel();
      if (!device || !ch || payload.channelId !== ch.id) {
        return done({ ok: false, error: 'not_in_channel' });
      }
      const peer = await resolveTarget(payload);
      if (!peer) return done({ ok: false, error: 'choose_person' });
      await db.blockPair(device.id, peer.device.id, 'block');
      if (ch.type === 'live') {
        // Live block = disconnect now, never rematch this device pair.
        endLivePair(socket, 'blocked');
        emitStats();
        return done({ ok: true, disconnected: true });
      }
      emitToDevice(peer.device.id, 'blocked_state', {
        channelId: ch.id, blocked: true,
        bySlot: ch.side || null, byNickname: device.nickname,
        group: peer.memberCount > 2,
      });
      done({
        ok: true, disconnected: false,
        targetSlot: peer.slot, targetNickname: peer.nickname,
        group: peer.memberCount > 2,
      });
    }));
    socket.on('unblock', guard(async (payload, done) => {
      const device = me();
      const ch = channel();
      if (!device || !ch || ch.type !== 'room' || payload.channelId !== ch.id) {
        return done({ ok: false, error: 'not_in_channel' });
      }
      const peer = await resolveTarget(payload);
      if (!peer) return done({ ok: false, error: 'choose_person' });
      const blocks = await db.listBlocks();
      const mine = blocks.find((b) => b.id === db.pairKey(device.id, peer.device.id) &&
        b.blockerId === device.id);
      if (!mine) return done({ ok: false, error: 'not_blocker' });
      await db.removeBlock(mine.id);
      emitToDevice(peer.device.id, 'blocked_state', {
        channelId: ch.id, blocked: false,
        bySlot: ch.side || null, byNickname: device.nickname,
        group: peer.memberCount > 2,
      });
      done({ ok: true, targetSlot: peer.slot, group: peer.memberCount > 2 });
    }));
    socket.on('report', guard(async (payload, done) => {
      const device = me();
      if (device && !takeToken(`${device.id}:report`, 5, 60000)) {
        return done({ ok: false, error: 'rate_limited' });
      }
      const ch = channel();
      if (!device || !ch || payload.channelId !== ch.id) {
        return done({ ok: false, error: 'not_in_channel' });
      }
      const peer = await resolveTarget(payload);
      if (!peer) return done({ ok: false, error: 'choose_person' });
      const reason = ['abuse', 'sexual', 'spam', 'scam', 'underage', 'other']
        .includes(payload.reason) ? payload.reason : 'other';
      let excerpt = [];
      let reportedMessageId = null;
      const flagged = payload.messageId
        ? await findChannelMessage(ch, payload.messageId) : null;
      if (flagged) {
        reportedMessageId = flagged.id;
        excerpt = [{
          from: flagged.fromDevice,
          nickname: flagged.fromNickname || 'Partner',
          text: snippetOf(flagged), ts: flagged.ts,
        }];
      } else if (ch.type === 'room') {
        const history = (await db.listRoomMessages(ch.uid, 10))
          .filter((m) => !isExpired(m));
        excerpt = [];
        for (const m of history) {
          const sender = await db.getDevice(m.fromDevice);
          excerpt.push({
            from: m.fromDevice, nickname: sender ? sender.nickname : 'Partner',
            text: snippetOf(m), ts: m.ts,
          });
        }
      } else {
        const pair = livePairs.get(ch.id);
        excerpt = pair ? pair.recent.slice(-10) : [];
      }
      const report = await db.addReport({
        id: crypto.randomUUID(), ts: Date.now(), reason,
        note: String(payload.note || '').slice(0, 500),
        mode: ch.type, ...(ch.type === 'room' ? { uid: ch.uid } : {}),
        ...(reportedMessageId ? { reportedMessageId } : {}),
        reporterId: device.id, reporterNickname: device.nickname,
        reportedId: peer.device.id, reportedNickname: peer.nickname,
        excerpt, status: 'open',
      });
      await db.blockPair(device.id, peer.device.id, 'report');
      if (ch.type === 'live') {
        endLivePair(socket, 'blocked');
        emitStats();
        return done({ ok: true, reportId: report.id, disconnected: true });
      }
      emitToDevice(peer.device.id, 'blocked_state', {
        channelId: ch.id, blocked: true,
        bySlot: ch.side || null, byNickname: device.nickname,
        group: peer.memberCount > 2,
      });
      done({
        ok: true, reportId: report.id, disconnected: false,
        targetSlot: peer.slot, targetNickname: peer.nickname,
        group: peer.memberCount > 2,
      });
    }));

    /* ---- audio calls: BOTH sides must enable "Allow audio call".
       Server enforces consent on every signal, in both modes. ---- */
    async function consentState(socket) {
      const ch = channel();
      if (!ch) return null;
      if (ch.type === 'live') {
        const pair = livePairs.get(ch.id);
        const partner = partnerSocket(socket);
        if (!pair || !partner) return null;
        const you = Boolean(pair.consent.get(socket.id));
        const peer = Boolean(pair.consent.get(partner.id));
        return { you, peer, both: you && peer, group: false, memberCount: 2 };
      }
      const room = await db.getRoom(ch.uid);
      if (!room) return null;
      const presence = await roomPresence(ch.uid, me().id);
      const mine = presence.members.find((m) => m.me);
      const legacyYou = ch.side === 'a' ? room.consentA
        : ch.side === 'b' ? room.consentB : false;
      const you = Boolean((mine && mine.consent) || legacyYou);
      if (presence.memberCount !== 2) {
        return { you, peer: false, both: false,
                 group: presence.memberCount > 2,
                 memberCount: presence.memberCount };
      }
      const peerMember = presence.members.find((m) => !m.me);
      const legacyPeer = ch.side === 'a' ? room.consentB
        : ch.side === 'b' ? room.consentA : false;
      const peer = Boolean((peerMember && peerMember.consent) || legacyPeer);
      return { you, peer, both: you && peer, group: false, memberCount: 2 };
    }
    socket.on('call_consent', guard(async (payload, done) => {
      if (siteSettings.maintenance) return done({ ok: false, error: 'maintenance', message: 'Soulmate is taking a short break.' });
      if (!siteSettings.callsEnabled) return done({ ok: false, error: 'calls_disabled', message: 'Audio calls are turned off right now.' });
      const device = me();
      const ch = channel();
      if (!device || !ch || payload.channelId !== ch.id) {
        return done({ ok: false, error: 'not_in_channel' });
      }
      const allow = Boolean(payload.allow);
      if (ch.type === 'room') {
        const presence = await roomPresence(ch.uid, device.id);
        if (presence.memberCount > 2) {
          return done({
            ok: false, error: 'group_call',
            message: 'Audio calls work in 2-person chats.',
            group: true, memberCount: presence.memberCount,
          });
        }
        await db.setRoomConsent(ch.uid, ch.side, allow, device.id);
      } else {
        const pair = livePairs.get(ch.id);
        if (!pair) return done({ ok: false, error: 'no_partner' });
        pair.consent.set(socket.id, allow);
      }
      if (!allow && calls.has(ch.id)) {
        calls.delete(ch.id);
        await deliverToPeer('call_ended',
          { channelId: ch.id, reason: 'consent_revoked' });
      }
      const mine = await consentState(socket);
      const peer = await peerOf(socket);
      if (peer && mine) {
        await deliverToPeer('call_consent_state', {
          channelId: ch.id,
          you: mine.peer, peer: mine.you, both: mine.both,
          group: false, memberCount: 2,
        });
      }
      done({ ok: true, channelId: ch.id, ...mine });
    }));
    function validSdp(sdp, type) {
      return sdp && sdp.type === type && typeof sdp.sdp === 'string' &&
        sdp.sdp.length > 0 && sdp.sdp.length <= MAX_SDP_LEN;
    }
    async function callGate(payload) {
      if (siteSettings.maintenance) return { error: 'maintenance' };
      if (!siteSettings.callsEnabled) return { error: 'calls_disabled' };
      const device = me();
      const ch = channel();
      if (!device) return { error: 'unauthorized' };
      if (device.restricted) return { error: 'restricted' };
      if (!ch || payload.channelId !== ch.id) return { error: 'not_in_channel' };
      if (ch.type === 'room') {
        const presence = await roomPresence(ch.uid, device.id);
        if (presence.memberCount > 2) {
          return { error: 'group_call',
                   message: 'Audio calls work in 2-person chats.' };
        }
      }
      const peer = await peerOf(socket);
      if (!peer) return { error: 'no_partner' };
      if (await db.isBlockedPair(device.id, peer.device.id)) return { error: 'blocked' };
      const consent = await consentState(socket);
      if (!consent || !consent.both) return { error: 'consent_required' };
      return { device, ch, peer };
    }
    socket.on('call_offer', guard(async (payload, done) => {
      const { device, ch, peer, error } = await callGate(payload);
      if (error) return done({ ok: false, error });
      if (!validSdp(payload.sdp, 'offer')) return done({ ok: false, error: 'invalid_sdp' });
      if (calls.has(ch.id)) return done({ ok: false, error: 'busy' });
      if (!peer.online) return done({ ok: false, error: 'peer_offline' });
      calls.set(ch.id, { caller: device.id, callee: peer.device.id, state: 'ringing' });
      // Delivered to every live socket of the callee device, whatever
      // screen they are on; if none actually received it, say so
      // instead of ringing forever.
      const delivered = emitToDevice(peer.device.id, 'call_incoming', {
        channelId: ch.id, from: device.nickname, sdp: payload.sdp,
        mode: ch.type, uid: ch.type === 'room' ? ch.uid : null,
      });
      if (!delivered) {
        calls.delete(ch.id);
        return done({ ok: false, error: 'peer_offline' });
      }
      done({ ok: true, ringing: true });
    }));
    /* Answer/ICE/decline/end are authorised by call participation, NOT
       by which screen/channel the socket is currently in: the callee
       may be on the homepage when the banner rings, and caller ICE
       arrives before the callee has re-entered the chat. */
    function callParticipant(payload) {
      const device = me();
      if (!device) return { error: 'unauthorized' };
      if (device.restricted) return { error: 'restricted' };
      const channelId = String((payload || {}).channelId || '');
      const call = calls.get(channelId);
      if (!call || (call.caller !== device.id && call.callee !== device.id)) {
        return { error: 'no_call' };
      }
      return { device, channelId, call };
    }
    socket.on('call_answer', guard(async (payload, done) => {
      const { device, channelId, call, error } = callParticipant(payload);
      if (error) return done({ ok: false, error });
      if (call.state !== 'ringing' || call.callee !== device.id) {
        return done({ ok: false, error: 'no_call' });
      }
      if (!validSdp(payload.sdp, 'answer')) return done({ ok: false, error: 'invalid_sdp' });
      call.state = 'active';
      emitToDevice(call.caller, 'call_answered', { channelId, sdp: payload.sdp });
      // Dismiss the banner on the callee's other tabs/devices.
      emitToDevice(call.callee, 'call_ended',
        { channelId, reason: 'answered_elsewhere' }, socket.id);
      done({ ok: true });
    }));
    socket.on('call_ice', guard(async (payload, done) => {
      const { device, channelId, call, error } = callParticipant(payload);
      if (error) return done({ ok: false, error });
      const candidate = payload.candidate;
      if (!candidate || JSON.stringify(candidate).length > 4096) {
        return done({ ok: false, error: 'invalid_candidate' });
      }
      const other = call.caller === device.id ? call.callee : call.caller;
      emitToDevice(other, 'call_ice', { channelId, candidate });
      done({ ok: true });
    }));
    socket.on('call_decline', guard(async (payload, done) => {
      const { device, channelId, call, error } = callParticipant(payload);
      if (error) return done({ ok: false, error });
      if (call.callee !== device.id) return done({ ok: false, error: 'no_call' });
      calls.delete(channelId);
      emitToDevice(call.caller, 'call_declined', { channelId });
      emitToDevice(call.callee, 'call_ended',
        { channelId, reason: 'declined_elsewhere' }, socket.id);
      done({ ok: true });
    }));
    socket.on('call_end', guard(async (payload, done) => {
      const { device, channelId, call, error } = callParticipant(payload);
      if (error) return done({ ok: true }); // already gone; end is idempotent
      calls.delete(channelId);
      const other = call.caller === device.id ? call.callee : call.caller;
      emitToDevice(other, 'call_ended', { channelId, reason: 'ended' });
      done({ ok: true });
    }));

    /* ---- Help Center appeal (restricted devices) ---- */
    socket.on('help_history', guard(async (payload, done) => {
      const device = me();
      if (!device) return done({ ok: false, error: 'unauthorized' });
      done({
        ok: true, restricted: device.restricted,
        messages: await db.appealMessages(device.id),
      });
    }));
    socket.on('help_message', guard(async (payload, done) => {
      const device = me();
      if (!device) return done({ ok: false, error: 'unauthorized' });
      if (!device.restricted) return done({ ok: false, error: 'not_restricted' });
      if (!takeToken(`${device.id}:help`, 5, 2000)) {
        return done({ ok: false, error: 'rate_limited' });
      }
      const raw = String(payload.text || '').slice(0, MAX_MESSAGE_LEN).trim();
      if (!raw) return done({ ok: false, error: 'empty' });
      const { text, abuse } = cleanMessage(raw);
      if (abuse && abuse.severity === 'serious') {
        const warning = await handleSeriousAbuse(device, raw, abuse, 'help_center');
        return done({ ok: false, error: 'abuse_blocked', abuse: warning });
      }
      const message = await db.addAppealMessage(
        crypto.randomUUID(), device.id, 'user', text);
      done({
        ok: true, message,
        ...(abuse ? { abuse: { severity: 'mild', category: abuse.category, message: 'Please keep it friendly — rough words are hidden.' } } : {}),
      });
    }));
  });

  return { app, httpServer, io, db };
}

module.exports = { createServer, UID_RE };
