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
  const app = express();
  app.disable('x-powered-by');
  if (process.env.TRUST_PROXY === '1') app.set('trust proxy', 1);
  app.use(express.json({ limit: '32kb' }));
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
        "font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:; " +
        "media-src 'self' blob:; script-src 'self'; connect-src 'self' ws: wss:");
    next();
  });
  const publicDir = path.join(__dirname, '..', 'public');
  app.use(express.static(publicDir, {
    maxAge: '1h', index: 'index.html',
    setHeaders(res, filePath) {
      // App shell must never be stale on phones: a cached old app.js
      // is exactly how fixed call UI "does not appear" for the owner.
      if (/(index\.html|app\.js|styles\.css|sw\.js)$/.test(filePath)) {
        res.setHeader('Cache-Control', 'no-cache, must-revalidate');
      }
    },
  }));

  const online = new Map();      // deviceHash -> Set<socketId>
  const socketById = new Map();  // socketId -> socket
  const waiting = [];            // sockets waiting for a live partner
  const livePairs = new Map();   // channelId -> {sockets, consent, messages, recent}
  const calls = new Map();       // channelId -> {caller, callee, state}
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

  app.get('/api/health', async (req, res) => {
    res.json({
      ok: true, service: 'soulmate-chat', mode: 'live+uid',
      storage: db.kind,
      uptimeSec: Math.round(process.uptime()),
    });
  });
  // Public stats carry NO online count (owner: a small number makes
  // the site look empty). Real counts live in /api/admin/stats only.
  app.get('/api/stats', (req, res) => res.json({ ok: true, live: true }));

  /* ---------------- admin / moderation ---------------- */
  function requireAdmin(req, res, next) {
    if (!adminToken) return res.status(503).json({ error: 'Admin is not configured (set ADMIN_TOKEN).' });
    if (!timingSafeEqualStr(req.get('x-admin-token'), adminToken)) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    next();
  }
  const adminUserId = (req) =>
    String((req.body || {}).userId || (req.body || {}).guestId || '');

  app.get('/api/admin/stats', requireAdmin, async (req, res) => {
    const [rooms, devices, reports, blocks, banned, appeals] = await Promise.all([
      db.countRooms(), db.countDevices(), db.listReports(),
      db.listBlocks(), db.listRestrictedDevices(), db.listAppeals(),
    ]);
    res.json({
      rooms, devices, users: devices, conversations: rooms,
      online: online.size, liveOnline: liveOnlineCount(),
      reports: reports.length, blocks: blocks.length,
      restricted: banned.length, appeals: appeals.length,
    });
  });
  app.get('/api/admin/rooms', requireAdmin, async (req, res) => {
    res.json({ rooms: await db.listRooms() });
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
    res.json({ ok: true, message });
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
    io.emit('stats', { live: true }); // no public online count
  }
  /* Group-room presence: members with nickname + online flag.
     `me` is relative to the recipient device. */
  async function roomPresence(uid, recipientHash) {
    const rows = await db.roomMembers(uid);
    const members = [];
    for (const m of rows) {
      const d = await db.getDevice(m.deviceHash);
      members.push({
        slot: m.side, deviceHash: m.deviceHash,
        nickname: d ? d.nickname : 'Partner',
        online: online.has(m.deviceHash),
        me: m.deviceHash === recipientHash,
        consent: m.consent, seenMessageId: m.seenMessageId,
      });
    }
    return {
      members,
      memberCount: members.length,
      onlineCount: members.filter((m) => m.online).length,
      maxMembers: MAX_GROUP_MEMBERS,
    };
  }
  const publicMembers = (presence) => presence.members.map((m) => ({
    slot: m.slot, nickname: m.nickname, online: m.online, me: m.me,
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

  /* Present a message to one recipient (mine / peer relative). */
  function presentMessage(m, recipientHash, channelId, reactions) {
    const meta = m.meta || null;
    return {
      id: m.id, channelId,
      mine: m.fromDevice === recipientHash,
      fromNickname: m.fromNickname || null,
      fromSlot: m.fromSlot || m.fromSide || null,
      kind: m.kind, text: m.text,
      ...(meta ? { meta } : {}),
      ...(m.media ? { data: m.media, mime: m.mime } : {}),
      ...(m.kind === 'voice' || m.kind === 'video' ? { duration: m.duration } : {}),
      ...(m.replyTo ? {
        replyTo: {
          id: m.replyTo.id,
          from: m.replyTo.fromDevice === recipientHash ? 'me' : 'peer',
          nickname: m.replyTo.nickname || null,
          kind: m.replyTo.kind, snippet: m.replyTo.snippet,
        },
      } : {}),
      ...(reactions ? { reactions } : {}),
      ts: m.ts,
    };
  }
  function snippetOf(m) {
    return (m.kind === 'text' ? (m.text || '')
      : m.kind === 'image' ? '[image]'
      : m.kind === 'video' ? '[video message]'
      : m.kind === 'sticker' ? '[sticker]'
      : m.kind === 'gif' ? '[GIF]'
      : '[voice message]')
      .slice(0, MAX_SNIPPET_LEN);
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
  async function tryMatch(socket) {
    // Find the longest-waiting compatible stranger: not same device,
    // not a blocked device pair.
    for (let i = 0; i < waiting.length; i++) {
      const other = waiting[i];
      if (other === socket || !other.connected) continue;
      if (other.data.device.id === socket.data.device.id) continue;
      if (await db.isBlockedPair(socket.data.device.id, other.data.device.id)) continue;
      waiting.splice(i, 1);
      removeFromWaiting(socket);
      const channelId = 'live:' + crypto.randomUUID();
      const pair = {
        sockets: [socket, other],
        consent: new Map([[socket.id, false], [other.id, false]]),
        messages: new Map(), recent: [],
        reactions: new Map(),
      };
      livePairs.set(channelId, pair);
      socket.data.channel = { type: 'live', id: channelId };
      other.data.channel = { type: 'live', id: channelId };
      const payloadFor = (s, peer) => ({
        ok: true, state: 'matched', channelId, mode: 'live',
        peerNickname: peer.data.device.nickname,
        youNickname: s.data.device.nickname,
        consent: { you: false, peer: false, both: false },
        messages: [],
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
                maxMembers: MAX_GROUP_MEMBERS,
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
      const device = await db.getOrCreateDevice(hash, randomNickname());
      socket.data.device = device;
      if (!online.has(hash)) online.set(hash, new Set());
      online.get(hash).add(socket.id);
      emitStats();
      const unbannedNotice = device.unban_notice;
      if (unbannedNotice) await db.setDeviceUnbanNotice(hash, false);
      done({
        ok: true, nickname: device.nickname, restricted: device.restricted,
        unbannedNotice,
        helpMessages: await db.appealMessages(hash),
      });
    }));

    /* ---- option 1: direct live chat ---- */
    socket.on('live_join', guard(async (payload, done) => {
      const device = me();
      if (!device) return done({ ok: false, error: 'unauthorized' });
      if (device.restricted) return done({ ok: false, error: 'restricted', restricted: true });
      leaveChannel(socket, 'left');
      done(await tryMatch(socket));
    }));
    socket.on('live_next', guard(async (payload, done) => {
      const device = me();
      if (!device) return done({ ok: false, error: 'unauthorized' });
      if (device.restricted) return done({ ok: false, error: 'restricted', restricted: true });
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
        if (members.length >= MAX_GROUP_MEMBERS) return { error: 'room_full' };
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

    async function handleRoomJoin(payload, done) {
      const device = me();
      if (!device) return done({ ok: false, error: 'unauthorized' });
      if (device.restricted) return done({ ok: false, error: 'restricted', restricted: true });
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
          message: 'This group is full (20 people).',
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
      const stored = await db.listRoomMessages(uid, 200);
      const reactionRows = await db.roomReactions(uid);
      const slotNickname = new Map(
        presence.members.map((m) => [m.slot, m.nickname]));
      const reactionsByMsg = new Map();
      for (const r of reactionRows) {
        if (!reactionsByMsg.has(r.message_id)) reactionsByMsg.set(r.message_id, []);
        reactionsByMsg.get(r.message_id).push({
          emoji: r.emoji, slot: r.side,
          nickname: slotNickname.get(r.side) || 'Partner',
          mine: r.side === side,
        });
      }
      const presentReactions = (list) => {
        const items = list || [];
        const mine = items.find((r) => r.mine);
        const peer = items.find((r) => !r.mine);
        return {
          list: items,
          me: mine ? mine.emoji : null,
          peer: peer ? peer.emoji : null,
        };
      };
      const messages = [];
      for (const m of stored) {
        if (blockedHashes.has(m.fromDevice)) continue;
        const sender = presence.members.find((x) => x.deviceHash === m.fromDevice);
        const senderDevice = sender ? null : await db.getDevice(m.fromDevice);
        messages.push(presentMessage({
          ...m,
          fromNickname: sender ? sender.nickname
            : (senderDevice ? senderDevice.nickname : 'Partner'),
          fromSlot: m.fromSide,
        }, device.id, channelId, presentReactions(reactionsByMsg.get(m.id))));
      }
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
        const seenId = m.seenMessageId ||
          (m.slot === 'a' ? room.seenA : m.slot === 'b' ? room.seenB : null);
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
        maxMembers: MAX_GROUP_MEMBERS,
        members: publicMembers(presence),
        peerJoined: presence.memberCount > 1,
        peerOnline: solePeer ? solePeer.online : presence.onlineCount > 1,
        peerNickname: solePeer ? solePeer.nickname : null,
        youNickname: device.nickname,
        blocked: solePeer ? blockedHashes.has(solePeer.deviceHash) : false,
        blockedSlots, consent, seenState,
        peerSeenMessageId: solePeer
          ? (solePeer.seenMessageId ||
             (solePeer.slot === 'a' ? room.seenA : room.seenB))
          : null,
        messages,
      });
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
          maxMembers: MAX_GROUP_MEMBERS,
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
        const partner = pair.sockets.find((s2) => s2 !== socket);
        const you = Boolean(pair.consent.get(socket.id));
        const peer = partner ? Boolean(pair.consent.get(partner.id)) : false;
        return done({
          ok: true, state: 'matched', channelId, mode: 'live',
          peerNickname: partner ? partner.data.device.nickname : 'Partner',
          youNickname: device.nickname,
          consent: { you, peer, both: you && peer },
          messages: [...pair.messages.values()]
            .map((m) => presentMessage(m, device.id, channelId)),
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

    socket.on('message', guard(async (payload, done) => {
      const { device, ch, error, restricted } = await channelGate(payload);
      if (error) return done({ ok: false, error, restricted: Boolean(restricted) });
      if (!takeToken(`${device.id}:msg`, 5, 400)) {
        return done({ ok: false, error: 'rate_limited' });
      }
      const raw = String(payload.text || '').slice(0, MAX_MESSAGE_LEN).trim();
      if (!raw) return done({ ok: false, error: 'empty' });
      const { text, maskedProfanity, maskedContact, abuse } = cleanMessage(raw);
      if (abuse && abuse.severity === 'serious') {
        const warning = await handleSeriousAbuse(device, raw, abuse, ch.type + '_chat');
        return done({ ok: false, error: 'abuse_blocked', abuse: warning });
      }
      const { replyTo, error: replyError } = await resolveReply(ch, payload);
      if (replyError) return done({ ok: false, error: replyError });
      const msg = {
        id: crypto.randomUUID(), fromDevice: device.id,
        fromNickname: device.nickname, fromSlot: ch.side || null,
        kind: 'text', text, replyTo, ts: Date.now(),
      };
      if (ch.type === 'room') await storeRoom(ch, msg);
      else rememberLive(ch, msg);
      const delivered = await deliverToOthers('message',
        (r) => presentMessage(msg, r.deviceHash, ch.id),
        { filterBlocked: true });
      done({
        ok: true, id: msg.id, text, maskedProfanity, maskedContact, delivered,
        ...(replyTo ? { replyTo: presentMessage(msg, device.id, ch.id).replyTo } : {}),
        ...(abuse ? { abuse: { severity: 'mild', category: abuse.category, message: 'Please keep it friendly — rough words are hidden.' } } : {}),
      });
    }));

    async function relayMedia(kind, payload, done) {
      const { device, ch, error, restricted } = await channelGate(payload);
      if (error) return done({ ok: false, error, restricted: Boolean(restricted) });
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
      if (!takeToken(`${device.id}:media`, 3, 4000)) {
        return done({ ok: false, error: 'rate_limited' });
      }
      const msg = {
        id: crypto.randomUUID(), fromDevice: device.id,
        fromNickname: device.nickname, fromSlot: ch.side || null,
        kind, media: buf, mime, duration, replyTo, ts: Date.now(), meta: null,
      };
      if (ch.type === 'room') await storeRoom(ch, msg);
      else rememberLive(ch, msg);
      const delivered = await deliverToOthers(kind,
        (r) => presentMessage(msg, r.deviceHash, ch.id),
        { filterBlocked: true });
      done({
        ok: true, id: msg.id, delivered,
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
        ok: true, id: msg.id, delivered,
        ...(replyTo ? { replyTo: presentMessage(msg, msg.fromDevice, ch.id).replyTo } : {}),
      });
    }
    socket.on('sticker', guard(async (payload, done) => {
      const { device, ch, error, restricted } = await channelGate(payload);
      if (error) return done({ ok: false, error, restricted: Boolean(restricted) });
      const kind = payload.kind === 'gif' ? 'gif' : 'sticker';
      const stickerId = String(payload.stickerId || '');
      const allowed = kind === 'gif' ? GIF_IDS : STICKER_IDS;
      if (!allowed.has(stickerId)) return done({ ok: false, error: 'invalid_sticker' });
      if (!takeToken(`${device.id}:msg`, 5, 400)) {
        return done({ ok: false, error: 'rate_limited' });
      }
      const { replyTo, error: replyError } = await resolveReply(ch, payload);
      if (replyError) return done({ ok: false, error: replyError });
      await sendStructured({
        id: crypto.randomUUID(), fromDevice: device.id,
        fromNickname: device.nickname, fromSlot: ch.side || null,
        kind, replyTo, ts: Date.now(), meta: { stickerId },
      }, done, replyTo);
    }));

    socket.on('reaction', guard(async (payload, done) => {
      const { device, ch, error } = await channelGate(payload);
      if (error) return done({ ok: false, error });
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

    socket.on('seen', guard(async (payload, done) => {
      const device = me();
      const ch = channel();
      if (!device || !ch || payload.channelId !== ch.id) {
        return done({ ok: false, error: 'not_in_channel' });
      }
      const messageId = String(payload.messageId || '');
      if (ch.type === 'room') {
        const target = await db.getRoomMessage(messageId);
        if (!target || target.roomUid !== ch.uid) {
          return done({ ok: false, error: 'invalid_message' });
        }
        if (target.fromDevice === device.id) return done({ ok: false, error: 'own_message' });
        await db.setRoomSeen(ch.uid, ch.side, messageId, device.id);
      } else {
        const pair = livePairs.get(ch.id);
        const target = pair && pair.messages.get(messageId);
        if (!target) return done({ ok: false, error: 'invalid_message' });
        if (target.fromDevice === device.id) return done({ ok: false, error: 'own_message' });
      }
      await deliverToOthers('seen', {
        channelId: ch.id, messageId,
        slot: ch.side || null, nickname: device.nickname,
      }, { filterBlocked: true });
      done({ ok: true, messageId });
    }));

    socket.on('typing', guard(async (payload) => {
      const ch = channel();
      if (!me() || !ch || payload.channelId !== ch.id) return;
      await deliverToOthers('typing', {
        channelId: ch.id, isTyping: Boolean(payload.isTyping),
        slot: ch.side || null, nickname: me().nickname,
      }, { filterBlocked: true });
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
      const ch = channel();
      if (!device || !ch || payload.channelId !== ch.id) {
        return done({ ok: false, error: 'not_in_channel' });
      }
      const peer = await resolveTarget(payload);
      if (!peer) return done({ ok: false, error: 'choose_person' });
      const reason = ['abuse', 'sexual', 'spam', 'scam', 'underage', 'other']
        .includes(payload.reason) ? payload.reason : 'other';
      let excerpt = [];
      if (ch.type === 'room') {
        const history = await db.listRoomMessages(ch.uid, 10);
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
