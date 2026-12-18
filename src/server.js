'use strict';
/**
 * Soulmate — ID-based private chat (pivot 2026-12-18).
 *
 * Model: create your own ID + password (no email/phone), share your ID,
 * search a person's ID and send a connect request; when they accept you
 * automatically become friends — a permanent conversation both sides can
 * always reopen without searching again. Built for a specific few /
 * 100–200 people first. The previous random-stranger matching server is
 * kept dormant in src/dormant/ for a possible future version.
 *
 * Storage: PostgreSQL via DATABASE_URL (Neon), SQLite fallback locally
 * (src/db.js). Passwords are scrypt-hashed, session tokens stored hashed,
 * neither is ever visible to the admin.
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
const MAX_VOICE_SECONDS = 120;
const MAX_SDP_LEN = 64 * 1024;
const REACTION_EMOJIS = ['❤️', '😂', '😮', '😢', '😡', '👍'];
const MAX_SNIPPET_LEN = 120;
const ABUSE_STRIKE_LIMIT = 3;
const ABUSE_WARNING_TEXT =
  '⚠️ This kind of language is not allowed on Soulmate. ' +
  'Continuing may get you banned.';
const ID_RE = /^[A-Za-z0-9_]{3,24}$/;
const SESSION_MS = 180 * 24 * 60 * 60 * 1000;

function detectImageType(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf.toString('ascii', 0, 4) === 'GIF8') return 'image/gif';
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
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
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}
function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const hash = crypto.scryptSync(password, parts[1], 64);
  const expected = Buffer.from(parts[2], 'hex');
  return hash.length === expected.length && crypto.timingSafeEqual(hash, expected);
}
function tokenHash(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function createServer(options = {}) {
  const db = options.db || new Db(options);
  const adminToken = options.adminToken ?? process.env.ADMIN_TOKEN ?? '';
  const app = express();
  app.disable('x-powered-by');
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
  app.use(express.static(publicDir, { maxAge: '1h', index: 'index.html' }));

  const online = new Map(); // userId -> Set<socketId>
  const calls = new Map();  // conversationId -> {caller, state, startedAt}
  const buckets = new Map(); // rate-limit buckets keyed userId:kind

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

  app.get('/api/health', async (req, res) => {
    res.json({
      ok: true, service: 'soulmate-chat', mode: 'id',
      storage: db.kind, online: online.size,
      uptimeSec: Math.round(process.uptime()),
    });
  });
  app.get('/api/stats', (req, res) => res.json({ online: online.size }));

  /* ---------------- auth (ID + password, no email/phone) ---------------- */
  const authAttempts = new Map(); // ip -> {count, windowAt}
  function authRateLimited(req) {
    const ip = req.ip || 'unknown';
    const now = Date.now();
    let rec = authAttempts.get(ip);
    if (!rec || now - rec.windowAt > 10 * 60 * 1000) {
      rec = { count: 0, windowAt: now };
      authAttempts.set(ip, rec);
    }
    rec.count += 1;
    return rec.count > 60;
  }
  async function findUserByIdLoose(id) {
    const row = await db.one('SELECT id FROM users WHERE LOWER(id) = LOWER(?)', [id]);
    return row ? db.getUser(row.id) : null;
  }
  async function issueSession(userId) {
    const token = crypto.randomBytes(32).toString('hex');
    await db.createSession(tokenHash(token), userId, Date.now() + SESSION_MS);
    return token;
  }
  async function userFromToken(token) {
    if (!token) return null;
    const session = await db.getSession(tokenHash(token));
    if (!session || session.expires_at < Date.now()) return null;
    return db.getUser(session.user_id);
  }
  function bearer(req) {
    const h = String(req.get('authorization') || '');
    return h.startsWith('Bearer ') ? h.slice(7) : '';
  }

  app.post('/api/auth/register', async (req, res) => {
    try {
      if (authRateLimited(req)) return res.status(429).json({ ok: false, error: 'rate_limited', message: 'Too many attempts. Please wait a little.' });
      const id = String((req.body || {}).id || '').trim();
      const password = String((req.body || {}).password || '');
      if (!ID_RE.test(id)) {
        return res.status(400).json({ ok: false, error: 'invalid_id', message: 'ID must be 3–24 letters, numbers or underscores.' });
      }
      if (password.length < 6) {
        return res.status(400).json({ ok: false, error: 'weak_password', message: 'Password must be at least 6 characters.' });
      }
      if (await findUserByIdLoose(id)) {
        return res.status(409).json({ ok: false, error: 'id_taken', message: 'That ID is already taken. Try another one.' });
      }
      await db.createUser(id, hashPassword(password));
      const token = await issueSession(id);
      res.json({ ok: true, token, userId: id });
    } catch (e) { res.status(500).json({ ok: false, error: 'server_error' }); }
  });

  app.post('/api/auth/login', async (req, res) => {
    try {
      if (authRateLimited(req)) return res.status(429).json({ ok: false, error: 'rate_limited', message: 'Too many attempts. Please wait a little.' });
      const id = String((req.body || {}).id || '').trim();
      const password = String((req.body || {}).password || '');
      const user = ID_RE.test(id) ? await findUserByIdLoose(id) : null;
      if (!user || !verifyPassword(password, user.password_hash)) {
        return res.status(401).json({ ok: false, error: 'invalid_credentials', message: 'Wrong ID or password.' });
      }
      const token = await issueSession(user.id);
      res.json({ ok: true, token, userId: user.id, restricted: user.restricted });
    } catch (e) { res.status(500).json({ ok: false, error: 'server_error' }); }
  });

  app.post('/api/auth/logout', async (req, res) => {
    const token = bearer(req);
    if (token) await db.deleteSession(tokenHash(token)).catch(() => {});
    res.json({ ok: true });
  });

  app.get('/api/me', async (req, res) => {
    const user = await userFromToken(bearer(req));
    if (!user) return res.status(401).json({ ok: false, error: 'unauthorized' });
    res.json({ ok: true, userId: user.id, restricted: user.restricted });
  });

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
    const [users, conversations, reports, blocks, banned, appeals] = await Promise.all([
      db.countUsers(), db.countConversations(), db.listReports(),
      db.listBlocks(), db.listRestricted(), db.listAppeals(),
    ]);
    res.json({
      users, conversations, online: online.size,
      reports: reports.length, blocks: blocks.length,
      restricted: banned.length, appeals: appeals.length,
    });
  });
  app.get('/api/admin/reports', requireAdmin, async (req, res) => {
    res.json({ reports: await db.listReports() });
  });
  app.get('/api/admin/blocks', requireAdmin, async (req, res) => {
    res.json({ blocks: await db.listBlocks() });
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
      emitToUser(a, 'block_removed', { withId: b });
      emitToUser(b, 'block_removed', { withId: a });
    }
    res.json({ ok: true, removed, id });
  });
  app.get('/api/admin/banned', requireAdmin, async (req, res) => {
    res.json({ banned: await db.listRestricted() });
  });
  app.post('/api/admin/ban', requireAdmin, async (req, res) => {
    const userId = adminUserId(req);
    if (!userId) return res.status(400).json({ error: 'userId required' });
    const latestReport = (await db.listReports())
      .find((r) => r.reportedId === userId || r.reportedGuestId === userId);
    await db.setRestricted(userId,
      String((req.body || {}).reason || '').slice(0, 200) ||
        (latestReport ? latestReport.reason : null),
      latestReport ? latestReport.id : null);
    await applyRestriction(userId);
    res.json({ ok: true, banned: { userId } });
  });
  app.post('/api/admin/unban', requireAdmin, async (req, res) => {
    const userId = adminUserId(req);
    if (!userId) return res.status(400).json({ error: 'userId required' });
    const user = await db.getUser(userId);
    const wasBanned = Boolean(user && user.restricted);
    await db.clearRestricted(userId); // also resets strike counter
    if (online.has(userId)) emitToUser(userId, 'unbanned', {});
    else if (wasBanned) await db.setUnbanNotice(userId, true);
    res.json({ ok: true, unbanned: userId, wasBanned });
  });
  async function appealSummary(thread) {
    const user = await db.getUser(thread.userId);
    const latestReport = (await db.listReports())
      .find((r) => r.reportedId === thread.userId || r.reportedGuestId === thread.userId);
    return {
      ...thread,
      guestId: thread.userId, // admin UI compatibility
      banned: Boolean(user && user.restricted),
      ban: user && user.restricted
        ? { reason: user.ban_reason, ts: user.ban_ts } : null,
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
    emitToUser(userId, 'help_message', message);
    res.json({ ok: true, message });
  });
  app.get('/admin', (req, res) => res.sendFile(path.join(publicDir, 'admin.html')));

  const httpServer = http.createServer(app);
  const io = new Server(httpServer, {
    cors: { origin: false },
    maxHttpBufferSize: MAX_MEDIA_BYTES + 1024 * 1024,
    pingInterval: 20000,
    pingTimeout: 25000,
  });

  function emitToUser(userId, event, data) {
    const set = online.get(userId);
    if (!set) return false;
    for (const sid of set) io.to(sid).emit(event, data);
    return set.size > 0;
  }
  function emitStats() { io.emit('stats', { online: online.size }); }

  function sideOf(conv, userId) { return conv.userA === userId ? 'a' : 'b'; }
  function peerIdOf(conv, userId) { return conv.userA === userId ? conv.userB : conv.userA; }
  function consentFor(conv, userId) {
    const side = sideOf(conv, userId);
    const you = side === 'a' ? conv.consentA : conv.consentB;
    const peer = side === 'a' ? conv.consentB : conv.consentA;
    return { you, peer, both: conv.consentA && conv.consentB };
  }

  async function friendSummary(conv, userId) {
    const friendId = peerIdOf(conv, userId);
    const last = await db.lastMessage(conv.id);
    const seenId = sideOf(conv, userId) === 'a' ? conv.seenA : conv.seenB;
    return {
      conversationId: conv.id,
      friendId,
      online: online.has(friendId),
      blocked: await db.isBlockedPair(userId, friendId),
      unread: await db.unreadCount(conv.id, userId, seenId),
      lastTs: conv.lastTs,
      lastMessage: last ? {
        kind: last.kind,
        text: last.kind === 'text' ? last.text
          : last.kind === 'image' ? '[image]' : '[voice message]',
        fromId: last.fromId, ts: last.ts,
      } : null,
    };
  }
  async function friendsList(userId) {
    const convs = await db.listConversations(userId);
    return Promise.all(convs.map((c) => friendSummary(c, userId)));
  }
  async function pushFriends(userId) {
    if (online.has(userId)) {
      emitToUser(userId, 'friends', { friends: await friendsList(userId) });
    }
  }
  async function requestsFor(userId) {
    const all = await db.listRequestsFor(userId);
    return {
      incoming: all.filter((r) => r.toId === userId),
      outgoing: all.filter((r) => r.fromId === userId),
    };
  }
  async function pushRequests(userId) {
    if (online.has(userId)) {
      emitToUser(userId, 'requests', await requestsFor(userId));
    }
  }

  function publicMessage(m, reactions) {
    return {
      id: m.id, conversationId: m.conversationId, fromId: m.fromId,
      kind: m.kind, text: m.text,
      ...(m.media ? { data: m.media, mime: m.mime } : {}),
      ...(m.kind === 'voice' ? { duration: m.duration } : {}),
      ...(m.replyTo ? { replyTo: m.replyTo } : {}),
      ...(reactions ? { reactions } : {}),
      ts: m.ts,
    };
  }

  async function applyRestriction(userId) {
    // End any live call involving this user; they stay connected and
    // land on the restricted screen with the Help Center.
    for (const [convId, call] of calls) {
      if (call.caller === userId) calls.delete(convId);
    }
    emitToUser(userId, 'restricted', {
      helpMessages: await db.appealMessages(userId),
    });
  }

  async function handleSeriousAbuse(user, rawText, abuse, source) {
    const count = await db.addStrike(
      crypto.randomUUID(), user.id, abuse.category,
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
      reportedId: user.id, reportedNickname: user.id,
      excerpt: [{ from: user.id, nickname: user.id, text: String(rawText).slice(0, 500), ts: Date.now() }],
      status: 'open',
    });
    const willRestrict = count >= ABUSE_STRIKE_LIMIT && !user.restricted;
    const warning = {
      severity: 'serious', category: abuse.category, strike: count,
      limit: ABUSE_STRIKE_LIMIT,
      restricted: willRestrict || user.restricted,
      message: ABUSE_WARNING_TEXT +
        ` (Warning ${Math.min(count, ABUSE_STRIKE_LIMIT)} of ${ABUSE_STRIKE_LIMIT})`,
      reportId: report.id,
    };
    emitToUser(user.id, 'abuse_warning', warning);
    if (willRestrict) {
      await db.setRestricted(user.id, `auto: ${abuse.category} (strike ${count})`, report.id);
      const timer = setTimeout(() => applyRestriction(user.id), 60);
      timer.unref();
    }
    return warning;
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
    const ackOf = (ack) => (typeof ack === 'function' ? ack : () => {});
    const guard = (fn) => async (payload, ack) => {
      const done = ackOf(ack);
      try {
        // Refresh restriction state so bans/unbans apply immediately.
        if (socket.data.user) {
          socket.data.user = await db.getUser(socket.data.user.id) || socket.data.user;
        }
        await fn(payload || {}, done);
      }
      catch (e) { done({ ok: false, error: 'server_error' }); }
    };
    const me = () => socket.data.user || null;

    socket.on('disconnect', () => {
      const ip = socket.data.ip;
      if (ip) socketsPerIp.set(ip, Math.max(0, (socketsPerIp.get(ip) || 1) - 1));
      const user = me();
      if (!user) return;
      const set = online.get(user.id);
      if (set) {
        set.delete(socket.id);
        if (!set.size) {
          online.delete(user.id);
          // Calls cannot survive a full disconnect.
          for (const [convId, call] of calls) {
            if (call.caller === user.id || call.callee === user.id) {
              calls.delete(convId);
              emitToUser(call.caller === user.id ? call.callee : call.caller,
                'call_ended', { conversationId: convId, reason: 'disconnected' });
            }
          }
          // Tell friends presence changed.
          db.listConversations(user.id).then((convs) => {
            for (const c of convs) pushFriends(peerIdOf(c, user.id));
          }).catch(() => {});
        }
      }
      emitStats();
    });

    /** Authenticate the socket with the session token from login. */
    socket.on('auth', guard(async (payload, done) => {
      const token = String(payload.token || socket.handshake.auth?.token || '');
      const user = await userFromToken(token);
      if (!user) return done({ ok: false, error: 'unauthorized' });
      socket.data.user = user;
      if (!online.has(user.id)) online.set(user.id, new Set());
      online.get(user.id).add(socket.id);
      emitStats();
      const unbannedNotice = user.unban_notice;
      if (unbannedNotice) await db.setUnbanNotice(user.id, false);
      done({
        ok: true, userId: user.id, restricted: user.restricted,
        unbannedNotice,
        friends: await friendsList(user.id),
        requests: await requestsFor(user.id),
        helpMessages: await db.appealMessages(user.id),
      });
      db.listConversations(user.id).then((convs) => {
        for (const c of convs) pushFriends(peerIdOf(c, user.id));
      }).catch(() => {});
    }));

    socket.on('sync', guard(async (payload, done) => {
      const user = me();
      if (!user) return done({ ok: false, error: 'unauthorized' });
      const fresh = await db.getUser(user.id);
      socket.data.user = fresh;
      done({
        ok: true, userId: fresh.id, restricted: fresh.restricted,
        friends: await friendsList(fresh.id),
        requests: await requestsFor(fresh.id),
        helpMessages: await db.appealMessages(fresh.id),
      });
    }));

    /* ---- search by ID + connect requests ---- */
    async function relation(user, targetId) {
      if (targetId === user.id) return { relation: 'self' };
      const conv = await db.conversationBetween(user.id, targetId);
      if (conv) return { relation: 'friend', conversationId: conv.id };
      if (await db.isBlockedPair(user.id, targetId)) return { relation: 'blocked' };
      const pending = await db.pendingRequestBetween(user.id, targetId);
      if (pending) {
        return {
          relation: pending.fromId === user.id ? 'pending_outgoing' : 'pending_incoming',
          requestId: pending.id,
        };
      }
      return { relation: 'none' };
    }

    socket.on('search_id', guard(async (payload, done) => {
      const user = me();
      if (!user) return done({ ok: false, error: 'unauthorized' });
      const id = String(payload.id || '').trim();
      if (!ID_RE.test(id)) return done({ ok: false, error: 'invalid_id' });
      const target = await findUserByIdLoose(id);
      if (!target) return done({ ok: true, found: false });
      done({
        ok: true, found: true, userId: target.id,
        online: online.has(target.id),
        ...(await relation(user, target.id)),
      });
    }));

    socket.on('send_request', guard(async (payload, done) => {
      const user = me();
      if (!user) return done({ ok: false, error: 'unauthorized' });
      if (user.restricted) return done({ ok: false, error: 'restricted', restricted: true });
      if (!takeToken(`${user.id}:request`, 10, 60000)) {
        return done({ ok: false, error: 'rate_limited' });
      }
      const id = String(payload.id || '').trim();
      if (!ID_RE.test(id)) return done({ ok: false, error: 'invalid_id' });
      const target = await findUserByIdLoose(id);
      if (!target) return done({ ok: false, error: 'not_found' });
      if (target.id === user.id) return done({ ok: false, error: 'self' });
      const rel = await relation(user, target.id);
      if (rel.relation === 'friend') {
        return done({ ok: true, alreadyFriends: true, conversationId: rel.conversationId });
      }
      if (rel.relation === 'blocked') return done({ ok: false, error: 'blocked' });
      if (rel.relation === 'pending_outgoing') {
        return done({ ok: true, alreadyPending: true, requestId: rel.requestId });
      }
      if (rel.relation === 'pending_incoming') {
        // They already asked you — accept it right away.
        return acceptRequest(rel.requestId, user, done);
      }
      const request = await db.createRequest(crypto.randomUUID(), user.id, target.id);
      emitToUser(target.id, 'request_received', { request });
      await pushRequests(target.id);
      done({ ok: true, request });
    }));

    async function acceptRequest(requestId, user, done) {
      const request = await db.getRequest(requestId);
      if (!request || request.status !== 'pending') {
        return done({ ok: false, error: 'invalid_request' });
      }
      if (request.toId !== user.id) return done({ ok: false, error: 'not_yours' });
      if (await db.isBlockedPair(request.fromId, request.toId)) {
        await db.setRequestStatus(requestId, 'declined');
        return done({ ok: false, error: 'blocked' });
      }
      await db.setRequestStatus(requestId, 'accepted');
      let conv = await db.conversationBetween(request.fromId, request.toId);
      if (!conv) {
        conv = await db.createConversation(
          crypto.randomUUID(), request.fromId, request.toId);
      }
      // Friends now, permanently, both sides — no searching again.
      emitToUser(request.fromId, 'request_accepted', {
        conversationId: conv.id, friendId: request.toId,
      });
      emitToUser(request.toId, 'request_accepted', {
        conversationId: conv.id, friendId: request.fromId,
      });
      await pushFriends(request.fromId);
      await pushFriends(request.toId);
      await pushRequests(request.fromId);
      await pushRequests(request.toId);
      done({ ok: true, conversationId: conv.id, friendId: request.fromId });
    }

    socket.on('respond_request', guard(async (payload, done) => {
      const user = me();
      if (!user) return done({ ok: false, error: 'unauthorized' });
      if (user.restricted) return done({ ok: false, error: 'restricted', restricted: true });
      const requestId = String(payload.requestId || '');
      if (payload.accept) return acceptRequest(requestId, user, done);
      const request = await db.getRequest(requestId);
      if (!request || request.status !== 'pending' || request.toId !== user.id) {
        return done({ ok: false, error: 'invalid_request' });
      }
      await db.setRequestStatus(requestId, 'declined');
      emitToUser(request.fromId, 'request_declined', { requestId, byId: user.id });
      await pushRequests(request.fromId);
      await pushRequests(user.id);
      done({ ok: true, declined: true });
    }));

    socket.on('cancel_request', guard(async (payload, done) => {
      const user = me();
      if (!user) return done({ ok: false, error: 'unauthorized' });
      const request = await db.getRequest(String(payload.requestId || ''));
      if (!request || request.status !== 'pending' || request.fromId !== user.id) {
        return done({ ok: false, error: 'invalid_request' });
      }
      await db.setRequestStatus(request.id, 'cancelled');
      await pushRequests(request.toId);
      await pushRequests(user.id);
      done({ ok: true, cancelled: true });
    }));

    /* ---- conversations ---- */
    async function convFor(user, conversationId) {
      const conv = await db.getConversation(String(conversationId || ''));
      if (!conv) return null;
      if (conv.userA !== user.id && conv.userB !== user.id) return null;
      return conv;
    }

    socket.on('open_conversation', guard(async (payload, done) => {
      const user = me();
      if (!user) return done({ ok: false, error: 'unauthorized' });
      const conv = await convFor(user, payload.conversationId);
      if (!conv) return done({ ok: false, error: 'not_found' });
      const friendId = peerIdOf(conv, user.id);
      const messages = await db.listMessages(conv.id, 200);
      const reactionRows = await db.reactionsForConversation(conv.id);
      const reactionsByMsg = new Map();
      for (const r of reactionRows) {
        if (!reactionsByMsg.has(r.message_id)) {
          reactionsByMsg.set(r.message_id, { me: null, peer: null });
        }
        reactionsByMsg.get(r.message_id)[r.user_id === user.id ? 'me' : 'peer'] = r.emoji;
      }
      const peerSeenId = sideOf(conv, user.id) === 'a' ? conv.seenB : conv.seenA;
      done({
        ok: true, conversationId: conv.id, friendId,
        online: online.has(friendId),
        blocked: await db.isBlockedPair(user.id, friendId),
        consent: consentFor(conv, user.id),
        peerSeenMessageId: peerSeenId,
        messages: messages.map((m) =>
          publicMessage(m, reactionsByMsg.get(m.id) || { me: null, peer: null })),
      });
    }));

    async function resolveReply(conv, payload) {
      const ref = (payload || {}).replyTo;
      if (ref === undefined || ref === null) return { replyTo: null };
      const target = await db.getMessage(String((ref && ref.id) || ''));
      if (!target || target.conversationId !== conv.id) return { error: 'invalid_reply' };
      return {
        replyTo: {
          id: target.id, from: target.fromId, nickname: target.fromId,
          kind: target.kind,
          snippet: (target.kind === 'text' ? target.text
            : target.kind === 'image' ? '[image]' : '[voice message]')
            .slice(0, MAX_SNIPPET_LEN),
        },
      };
    }

    async function chatGate(user, conversationId) {
      if (!user) return { error: 'unauthorized' };
      if (user.restricted) return { error: 'restricted', restricted: true };
      const conv = await convFor(user, conversationId);
      if (!conv) return { error: 'not_found' };
      if (await db.isBlockedPair(user.id, peerIdOf(conv, user.id))) {
        return { error: 'blocked' };
      }
      return { conv };
    }

    socket.on('message', guard(async (payload, done) => {
      const user = me();
      const { conv, error, restricted } = await chatGate(user, payload.conversationId);
      if (error) return done({ ok: false, error, restricted: Boolean(restricted) });
      if (!takeToken(`${user.id}:msg`, 5, 400)) {
        return done({ ok: false, error: 'rate_limited' });
      }
      const raw = String(payload.text || '').slice(0, MAX_MESSAGE_LEN).trim();
      if (!raw) return done({ ok: false, error: 'empty' });
      const { text, maskedProfanity, maskedContact, abuse } = cleanMessage(raw);
      if (abuse && abuse.severity === 'serious') {
        const warning = await handleSeriousAbuse(user, raw, abuse, 'chat');
        return done({ ok: false, error: 'abuse_blocked', abuse: warning });
      }
      const { replyTo, error: replyError } = await resolveReply(conv, payload);
      if (replyError) return done({ ok: false, error: replyError });
      const msg = {
        id: crypto.randomUUID(), conversationId: conv.id, fromId: user.id,
        kind: 'text', text, replyTo, ts: Date.now(),
      };
      await db.addMessage(msg);
      const friendId = peerIdOf(conv, user.id);
      const delivered = emitToUser(friendId, 'message', publicMessage(msg));
      pushFriends(friendId); pushFriends(user.id);
      done({
        ok: true, id: msg.id, text, maskedProfanity, maskedContact, delivered,
        ...(replyTo ? { replyTo } : {}),
        ...(abuse ? { abuse: { severity: 'mild', category: abuse.category, message: 'Please keep it friendly — rough words are hidden.' } } : {}),
      });
    }));

    async function relayMedia(kind, payload, done) {
      const user = me();
      const { conv, error, restricted } = await chatGate(user, payload.conversationId);
      if (error) return done({ ok: false, error, restricted: Boolean(restricted) });
      const buf = toBuffer(payload.data);
      if (!buf || buf.length === 0) return done({ ok: false, error: 'empty' });
      if (buf.length > MAX_MEDIA_BYTES) return done({ ok: false, error: 'too_large' });
      const mime = kind === 'image' ? detectImageType(buf) : detectAudioType(buf);
      if (!mime) return done({ ok: false, error: 'invalid_type' });
      let duration = null;
      if (kind === 'voice') {
        duration = Number(payload.duration);
        if (!Number.isFinite(duration) || duration <= 0 || duration > MAX_VOICE_SECONDS + 5) {
          return done({ ok: false, error: 'invalid_duration' });
        }
        duration = Math.min(Math.round(duration), MAX_VOICE_SECONDS);
      }
      const { replyTo, error: replyError } = await resolveReply(conv, payload);
      if (replyError) return done({ ok: false, error: replyError });
      if (!takeToken(`${user.id}:media`, 3, 4000)) {
        return done({ ok: false, error: 'rate_limited' });
      }
      const msg = {
        id: crypto.randomUUID(), conversationId: conv.id, fromId: user.id,
        kind, media: buf, mime, duration, replyTo, ts: Date.now(),
      };
      await db.addMessage(msg); // stored: history reloads complete
      const friendId = peerIdOf(conv, user.id);
      const delivered = emitToUser(friendId, kind, publicMessage(msg));
      pushFriends(friendId); pushFriends(user.id);
      done({ ok: true, id: msg.id, delivered, ...(replyTo ? { replyTo } : {}) });
    }
    socket.on('image', guard((p, d) => relayMedia('image', p, d)));
    socket.on('voice', guard((p, d) => relayMedia('voice', p, d)));

    socket.on('reaction', guard(async (payload, done) => {
      const user = me();
      const { conv, error } = await chatGate(user, payload.conversationId);
      if (error) return done({ ok: false, error });
      const target = await db.getMessage(String(payload.messageId || ''));
      if (!target || target.conversationId !== conv.id) {
        return done({ ok: false, error: 'invalid_message' });
      }
      const emoji = payload.emoji;
      if (emoji !== null && emoji !== undefined && !REACTION_EMOJIS.includes(emoji)) {
        return done({ ok: false, error: 'invalid_emoji' });
      }
      if (!takeToken(`${user.id}:react`, 10, 300)) {
        return done({ ok: false, error: 'rate_limited' });
      }
      const current = await db.getReaction(target.id, user.id);
      const next = (!emoji || current === emoji) ? null : emoji;
      await db.setReaction(target.id, user.id, next);
      const event = {
        conversationId: conv.id, messageId: target.id, emoji: next, fromId: user.id,
      };
      emitToUser(peerIdOf(conv, user.id), 'reaction', event);
      done({ ok: true, ...event });
    }));

    socket.on('seen', guard(async (payload, done) => {
      const user = me();
      if (!user) return done({ ok: false, error: 'unauthorized' });
      const conv = await convFor(user, payload.conversationId);
      if (!conv) return done({ ok: false, error: 'not_found' });
      const target = await db.getMessage(String(payload.messageId || ''));
      if (!target || target.conversationId !== conv.id) {
        return done({ ok: false, error: 'invalid_message' });
      }
      if (target.fromId === user.id) return done({ ok: false, error: 'own_message' });
      await db.setSeen(conv.id, sideOf(conv, user.id), target.id);
      emitToUser(peerIdOf(conv, user.id), 'seen', {
        conversationId: conv.id, messageId: target.id, fromId: user.id,
      });
      pushFriends(user.id); // unread count clears
      done({ ok: true, messageId: target.id });
    }));

    socket.on('typing', guard(async (payload) => {
      const user = me();
      if (!user) return;
      const conv = await convFor(user, payload.conversationId);
      if (!conv) return;
      emitToUser(peerIdOf(conv, user.id), 'typing', {
        conversationId: conv.id, isTyping: Boolean(payload.isTyping),
      });
    }));

    /* ---- block / report / unfriend ---- */
    socket.on('block', guard(async (payload, done) => {
      const user = me();
      if (!user) return done({ ok: false, error: 'unauthorized' });
      const conv = await convFor(user, payload.conversationId);
      if (!conv) return done({ ok: false, error: 'not_found' });
      const friendId = peerIdOf(conv, user.id);
      await db.blockPair(user.id, friendId, 'block');
      emitToUser(friendId, 'blocked_state', { conversationId: conv.id, blocked: true });
      pushFriends(friendId); pushFriends(user.id);
      done({ ok: true });
    }));
    socket.on('unblock', guard(async (payload, done) => {
      const user = me();
      if (!user) return done({ ok: false, error: 'unauthorized' });
      const conv = await convFor(user, payload.conversationId);
      if (!conv) return done({ ok: false, error: 'not_found' });
      const friendId = peerIdOf(conv, user.id);
      const blocks = await db.listBlocks();
      const mine = blocks.find((b) => b.id === db.pairKey(user.id, friendId) &&
        b.blockerId === user.id);
      if (!mine) return done({ ok: false, error: 'not_blocker' });
      await db.removeBlock(mine.id);
      emitToUser(friendId, 'blocked_state', { conversationId: conv.id, blocked: false });
      pushFriends(friendId); pushFriends(user.id);
      done({ ok: true });
    }));
    socket.on('report', guard(async (payload, done) => {
      const user = me();
      if (!user) return done({ ok: false, error: 'unauthorized' });
      const conv = await convFor(user, payload.conversationId);
      if (!conv) return done({ ok: false, error: 'not_found' });
      const friendId = peerIdOf(conv, user.id);
      const reason = ['abuse', 'sexual', 'spam', 'scam', 'underage', 'other']
        .includes(payload.reason) ? payload.reason : 'other';
      const history = await db.listMessages(conv.id, 10);
      const report = await db.addReport({
        id: crypto.randomUUID(), ts: Date.now(), reason,
        note: String(payload.note || '').slice(0, 500),
        reporterId: user.id, reporterNickname: user.id,
        reportedId: friendId, reportedNickname: friendId,
        excerpt: history.map((m) => ({
          from: m.fromId, nickname: m.fromId,
          text: m.kind === 'text' ? m.text : `[${m.kind === 'image' ? 'image' : 'voice message'}]`,
          ts: m.ts,
        })),
        status: 'open',
      });
      await db.blockPair(user.id, friendId, 'report');
      emitToUser(friendId, 'blocked_state', { conversationId: conv.id, blocked: true });
      pushFriends(friendId); pushFriends(user.id);
      done({ ok: true, reportId: report.id });
    }));
    socket.on('unfriend', guard(async (payload, done) => {
      const user = me();
      if (!user) return done({ ok: false, error: 'unauthorized' });
      const conv = await convFor(user, payload.conversationId);
      if (!conv) return done({ ok: false, error: 'not_found' });
      const friendId = peerIdOf(conv, user.id);
      calls.delete(conv.id);
      await db.deleteConversation(conv.id);
      emitToUser(friendId, 'unfriended', { conversationId: conv.id, byId: user.id });
      pushFriends(friendId); pushFriends(user.id);
      done({ ok: true });
    }));

    /* ---- audio calls: BOTH friends must enable "Allow audio call"
       for this conversation. Server enforces on every signal. ---- */
    socket.on('call_consent', guard(async (payload, done) => {
      const user = me();
      const conv = user && await convFor(user, payload.conversationId);
      if (!conv) return done({ ok: false, error: 'not_found' });
      const allow = Boolean(payload.allow);
      await db.setConsent(conv.id, sideOf(conv, user.id), allow);
      const fresh = await db.getConversation(conv.id);
      if (!allow && calls.has(conv.id)) {
        calls.delete(conv.id);
        emitToUser(peerIdOf(conv, user.id), 'call_ended',
          { conversationId: conv.id, reason: 'consent_revoked' });
      }
      emitToUser(peerIdOf(conv, user.id), 'call_consent_state',
        { conversationId: conv.id, ...consentFor(fresh, peerIdOf(conv, user.id)) });
      done({ ok: true, conversationId: conv.id, ...consentFor(fresh, user.id) });
    }));
    function validSdp(sdp, type) {
      return sdp && sdp.type === type && typeof sdp.sdp === 'string' &&
        sdp.sdp.length > 0 && sdp.sdp.length <= MAX_SDP_LEN;
    }
    async function callGate(user, conversationId) {
      if (!user) return { error: 'unauthorized' };
      if (user.restricted) return { error: 'restricted' };
      const conv = await convFor(user, conversationId);
      if (!conv) return { error: 'not_found' };
      if (await db.isBlockedPair(user.id, peerIdOf(conv, user.id))) return { error: 'blocked' };
      if (!(conv.consentA && conv.consentB)) return { error: 'consent_required' };
      return { conv };
    }
    socket.on('call_offer', guard(async (payload, done) => {
      const user = me();
      const { conv, error } = await callGate(user, payload.conversationId);
      if (error) return done({ ok: false, error });
      if (!validSdp(payload.sdp, 'offer')) return done({ ok: false, error: 'invalid_sdp' });
      if (calls.has(conv.id)) return done({ ok: false, error: 'busy' });
      const friendId = peerIdOf(conv, user.id);
      if (!online.has(friendId)) return done({ ok: false, error: 'peer_offline' });
      calls.set(conv.id, { caller: user.id, callee: friendId, state: 'ringing' });
      emitToUser(friendId, 'call_incoming',
        { conversationId: conv.id, from: user.id, sdp: payload.sdp });
      done({ ok: true });
    }));
    socket.on('call_answer', guard(async (payload, done) => {
      const user = me();
      const { conv, error } = await callGate(user, payload.conversationId);
      if (error) return done({ ok: false, error });
      const call = calls.get(conv.id);
      if (!call || call.state !== 'ringing' || call.caller === user.id) {
        return done({ ok: false, error: 'no_call' });
      }
      if (!validSdp(payload.sdp, 'answer')) return done({ ok: false, error: 'invalid_sdp' });
      call.state = 'active';
      emitToUser(call.caller, 'call_answered',
        { conversationId: conv.id, sdp: payload.sdp });
      done({ ok: true });
    }));
    socket.on('call_ice', guard(async (payload, done) => {
      const user = me();
      const { conv, error } = await callGate(user, payload.conversationId);
      if (error) return done({ ok: false, error });
      if (!calls.has(conv.id)) return done({ ok: false, error: 'no_call' });
      const candidate = payload.candidate;
      if (!candidate || JSON.stringify(candidate).length > 4096) {
        return done({ ok: false, error: 'invalid_candidate' });
      }
      emitToUser(peerIdOf(conv, user.id), 'call_ice',
        { conversationId: conv.id, candidate });
      done({ ok: true });
    }));
    socket.on('call_decline', guard(async (payload, done) => {
      const user = me();
      const conv = user && await convFor(user, payload.conversationId);
      const call = conv && calls.get(conv.id);
      if (!call || call.caller === user.id) return done({ ok: false, error: 'no_call' });
      calls.delete(conv.id);
      emitToUser(call.caller, 'call_declined', { conversationId: conv.id });
      done({ ok: true });
    }));
    socket.on('call_end', guard(async (payload, done) => {
      const user = me();
      const conv = user && await convFor(user, payload.conversationId);
      if (conv && calls.has(conv.id)) {
        calls.delete(conv.id);
        emitToUser(peerIdOf(conv, user.id), 'call_ended',
          { conversationId: conv.id, reason: 'ended' });
      }
      done({ ok: true });
    }));

    /* ---- Help Center appeal (restricted users) ---- */
    socket.on('help_history', guard(async (payload, done) => {
      const user = me();
      if (!user) return done({ ok: false, error: 'unauthorized' });
      done({
        ok: true, restricted: user.restricted,
        messages: await db.appealMessages(user.id),
      });
    }));
    socket.on('help_message', guard(async (payload, done) => {
      const user = me();
      if (!user) return done({ ok: false, error: 'unauthorized' });
      if (!user.restricted) return done({ ok: false, error: 'not_restricted' });
      if (!takeToken(`${user.id}:help`, 5, 2000)) {
        return done({ ok: false, error: 'rate_limited' });
      }
      const raw = String(payload.text || '').slice(0, MAX_MESSAGE_LEN).trim();
      if (!raw) return done({ ok: false, error: 'empty' });
      const { text, abuse } = cleanMessage(raw);
      if (abuse && abuse.severity === 'serious') {
        const warning = await handleSeriousAbuse(user, raw, abuse, 'help_center');
        return done({ ok: false, error: 'abuse_blocked', abuse: warning });
      }
      const message = await db.addAppealMessage(
        crypto.randomUUID(), user.id, 'user', text);
      done({
        ok: true, message,
        ...(abuse ? { abuse: { severity: 'mild', category: abuse.category, message: 'Please keep it friendly — rough words are hidden.' } } : {}),
      });
    }));
  });

  return { app, httpServer, io, db };
}

module.exports = { createServer, ID_RE };
