'use strict';
/**
 * Bangladesh Awami League Chatting Site storage (direct live chat + shared-UID rooms).
 *
 * Two backends, one async repository interface:
 *  - PostgreSQL when DATABASE_URL is set (Neon free tier works; this is
 *    what production should use so devices, UID rooms,
 *    messages, blocks, reports and appeals survive restarts/redeploys).
 *  - SQLite (Node's built-in node:sqlite, no extra dependency) as the
 *    local/dev fallback, file from SOULMATE_DB_FILE or ./data/soulmate.db.
 *    Tests pass ':memory:'.
 *
 * Media (images / voice messages) is stored with the message record so
 * conversation history reloads complete. Existing caps still apply
 * (5 MB, type verified by magic bytes in src/server.js).
 */
const fs = require('fs');
const path = require('path');

const SCHEMA = (blobType, intType) => [
  `CREATE TABLE IF NOT EXISTS users (
     id TEXT PRIMARY KEY,
     password_hash TEXT NOT NULL,
     created_at ${intType} NOT NULL,
     restricted INTEGER NOT NULL DEFAULT 0,
     ban_reason TEXT,
     ban_report_id TEXT,
     ban_ts ${intType},
     unban_notice INTEGER NOT NULL DEFAULT 0,
     strike_count INTEGER NOT NULL DEFAULT 0,
     privacy_read_receipts INTEGER NOT NULL DEFAULT 1,
     privacy_online_status INTEGER NOT NULL DEFAULT 1,
     privacy_last_seen INTEGER NOT NULL DEFAULT 1,
     last_seen_at ${intType}
   )`,
  `CREATE TABLE IF NOT EXISTS sessions (
     token_hash TEXT PRIMARY KEY,
     user_id TEXT NOT NULL,
     created_at ${intType} NOT NULL,
     expires_at ${intType} NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS requests (
     id TEXT PRIMARY KEY,
     from_id TEXT NOT NULL,
     to_id TEXT NOT NULL,
     status TEXT NOT NULL,
     created_at ${intType} NOT NULL,
     updated_at ${intType} NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS conversations (
     id TEXT PRIMARY KEY,
     user_a TEXT NOT NULL,
     user_b TEXT NOT NULL,
     created_at ${intType} NOT NULL,
     last_ts ${intType} NOT NULL,
     consent_a INTEGER NOT NULL DEFAULT 0,
     consent_b INTEGER NOT NULL DEFAULT 0,
     seen_a TEXT,
     seen_b TEXT
   )`,
  `CREATE TABLE IF NOT EXISTS messages (
     id TEXT PRIMARY KEY,
     conversation_id TEXT NOT NULL,
     from_id TEXT NOT NULL,
     kind TEXT NOT NULL,
     text TEXT,
     media ${blobType},
     mime TEXT,
     duration INTEGER,
     reply_to TEXT,
     ts ${intType} NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages (conversation_id, ts)`,
  `CREATE TABLE IF NOT EXISTS reactions (
     message_id TEXT NOT NULL,
     user_id TEXT NOT NULL,
     emoji TEXT NOT NULL,
     PRIMARY KEY (message_id, user_id)
   )`,
  `CREATE TABLE IF NOT EXISTS blocks (
     id TEXT PRIMARY KEY,
     blocker_id TEXT NOT NULL,
     blocked_id TEXT NOT NULL,
     source TEXT NOT NULL,
     ts ${intType} NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS reports (
     id TEXT PRIMARY KEY,
     ts ${intType} NOT NULL,
     data TEXT NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS appeal_messages (
     id TEXT PRIMARY KEY,
     user_id TEXT NOT NULL,
     sender TEXT NOT NULL,
     text TEXT NOT NULL,
     ts ${intType} NOT NULL,
     admin_read INTEGER NOT NULL DEFAULT 0
   )`,
  `CREATE TABLE IF NOT EXISTS strikes (
     id TEXT PRIMARY KEY,
     user_id TEXT NOT NULL,
     category TEXT NOT NULL,
     text TEXT NOT NULL,
     source TEXT NOT NULL,
     strike INTEGER NOT NULL,
     ts ${intType} NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS devices (
     device_hash TEXT PRIMARY KEY,
     nickname TEXT NOT NULL,
     created_at ${intType} NOT NULL,
     restricted INTEGER NOT NULL DEFAULT 0,
     ban_reason TEXT,
     ban_report_id TEXT,
     ban_ts ${intType},
     unban_notice INTEGER NOT NULL DEFAULT 0,
     strike_count INTEGER NOT NULL DEFAULT 0,
     privacy_read_receipts INTEGER NOT NULL DEFAULT 1,
     privacy_online_status INTEGER NOT NULL DEFAULT 1,
     privacy_last_seen INTEGER NOT NULL DEFAULT 1,
     last_seen_at ${intType}
   )`,
  `CREATE TABLE IF NOT EXISTS rooms (
     uid TEXT PRIMARY KEY,
     created_at ${intType} NOT NULL,
     last_ts ${intType} NOT NULL,
     consent_a INTEGER NOT NULL DEFAULT 0,
     consent_b INTEGER NOT NULL DEFAULT 0,
     seen_a TEXT,
     seen_b TEXT,
     name TEXT,
     pinned_message_id TEXT
   )`,
  `CREATE TABLE IF NOT EXISTS room_members (
     room_uid TEXT NOT NULL,
     side TEXT NOT NULL,
     device_hash TEXT NOT NULL,
     joined_at ${intType} NOT NULL,
     consent INTEGER NOT NULL DEFAULT 0,
     seen_message_id TEXT,
     PRIMARY KEY (room_uid, side),
     UNIQUE (room_uid, device_hash)
   )`,
  `CREATE TABLE IF NOT EXISTS room_messages (
     id TEXT PRIMARY KEY,
     room_uid TEXT NOT NULL,
     from_side TEXT NOT NULL,
     from_device TEXT NOT NULL,
     kind TEXT NOT NULL,
     text TEXT,
     media ${blobType},
     mime TEXT,
     duration INTEGER,
     reply_to TEXT,
     meta TEXT,
     ts ${intType} NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS idx_room_messages ON room_messages (room_uid, ts)`,
  `CREATE TABLE IF NOT EXISTS room_reactions (
     message_id TEXT NOT NULL,
     side TEXT NOT NULL,
     emoji TEXT NOT NULL,
     PRIMARY KEY (message_id, side)
   )`,
  `CREATE TABLE IF NOT EXISTS room_receipts (
     message_id TEXT NOT NULL,
     slot TEXT NOT NULL,
     device_hash TEXT NOT NULL,
     delivered_at ${intType},
     read_at ${intType},
     PRIMARY KEY (message_id, slot)
   )`,
  `CREATE TABLE IF NOT EXISTS room_stars (
     message_id TEXT NOT NULL,
     device_hash TEXT NOT NULL,
     PRIMARY KEY (message_id, device_hash)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_room_stars_device ON room_stars (device_hash)`,
  `CREATE TABLE IF NOT EXISTS room_hidden (
     message_id TEXT NOT NULL,
     device_hash TEXT NOT NULL,
     PRIMARY KEY (message_id, device_hash)
   )`,
  `CREATE INDEX IF NOT EXISTS idx_room_hidden_device ON room_hidden (device_hash)`,
  `CREATE TABLE IF NOT EXISTS site_settings (
     key TEXT PRIMARY KEY,
     value TEXT NOT NULL,
     updated_at ${intType} NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS admin_log (
     id TEXT PRIMARY KEY,
     action TEXT NOT NULL,
     detail TEXT,
     ts ${intType} NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS idx_admin_log_ts ON admin_log (ts)`,
  // v46: owner-added breaking news (admin CRUD, DB-persisted).
  `CREATE TABLE IF NOT EXISTS breaking_news (
     id TEXT PRIMARY KEY,
     title TEXT NOT NULL,
     url TEXT,
     enabled INTEGER NOT NULL DEFAULT 1,
     created_at ${intType} NOT NULL,
     updated_at ${intType} NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS idx_breaking_news_created ON breaking_news (created_at)`,
  // v50: admin state for built-in captions (pinned post + albd
  // headlines): edited title, on/off, deleted tombstone (never returns).
  `CREATE TABLE IF NOT EXISTS breaking_caption_state (
     key TEXT PRIMARY KEY,
     title TEXT,
     enabled INTEGER NOT NULL DEFAULT 1,
     deleted INTEGER NOT NULL DEFAULT 0,
     updated_at ${intType} NOT NULL
   )`,
];

function num(v) { return v === null || v === undefined ? v : Number(v); }

class Db {
  /** options: { databaseUrl, dbFile } — defaults from env. */
  constructor(options = {}) {
    this.databaseUrl = options.databaseUrl ?? process.env.DATABASE_URL ?? '';
    this.dbFile = options.dbFile ?? process.env.SOULMATE_DB_FILE ??
      path.join(__dirname, '..', 'data', 'soulmate.db');
    this.kind = this.databaseUrl ? 'postgres' : 'sqlite';
    this.pool = null;
    this.sqlite = null;
    this.ready = this.init();
  }

  async init() {
    if (this.kind === 'postgres') {
      const { Pool } = require('pg');
      const needsSsl = /sslmode=require|neon\.tech|supabase/.test(this.databaseUrl);
      this.pool = new Pool({
        connectionString: this.databaseUrl,
        ssl: needsSsl ? { rejectUnauthorized: false } : undefined,
        max: 5,
      });
      for (const stmt of SCHEMA('BYTEA', 'BIGINT')) await this.pool.query(stmt);
      await this.migrate();
    } else {
      const { DatabaseSync } = require('node:sqlite');
      if (this.dbFile !== ':memory:') {
        fs.mkdirSync(path.dirname(this.dbFile), { recursive: true });
      }
      this.sqlite = new DatabaseSync(this.dbFile);
      this.sqlite.exec('PRAGMA journal_mode = WAL;');
      for (const stmt of SCHEMA('BLOB', 'INTEGER')) this.sqlite.exec(stmt);
      await this.migrate();
    }
    return this;
  }

  /* Additive migrations for databases created before UID group chat:
     per-member call consent + seen pointer (rooms.consent_a/b and
     seen_a/b remain as legacy mirrors for the first two members). */
  async migrate() {
    for (const [table, col] of [
      ['room_members', 'consent INTEGER NOT NULL DEFAULT 0'],
      ['room_members', 'seen_message_id TEXT'],
      // Structured message payloads: sticker/gif
      // details and view-once state (JSON).
      ['room_messages', 'meta TEXT'],
      // Shared chat name + pinned message (receipts/stars/hidden
      // tables are created by SCHEMA above on existing databases).
      ['rooms', 'name TEXT'],
      ['rooms', 'pinned_message_id TEXT'],
      // v24 privacy controls + last seen (additive).
      ['devices', 'privacy_read_receipts INTEGER NOT NULL DEFAULT 1'],
      ['devices', 'privacy_online_status INTEGER NOT NULL DEFAULT 1'],
      ['devices', 'privacy_last_seen INTEGER NOT NULL DEFAULT 1'],
      ['devices', 'last_seen_at BIGINT'],
    ]) {
      try {
        if (this.kind === 'postgres') {
          await this.pool.query(
            `ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${col}`);
        } else {
          this.sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${col}`);
        }
      } catch { /* column already exists */ }
    }
  }

  /** Run a query with ? placeholders on either backend. Returns rows. */
  async q(sql, params = []) {
    await this.ready;
    if (this.kind === 'postgres') {
      let i = 0;
      const text = sql.replace(/\?/g, () => `$${++i}`);
      const res = await this.pool.query(text, params);
      return res.rows;
    }
    const stmt = this.sqlite.prepare(sql);
    if (/^\s*(select|pragma)/i.test(sql)) return stmt.all(...params);
    stmt.run(...params);
    return [];
  }

  async one(sql, params = []) {
    const rows = await this.q(sql, params);
    return rows[0] || null;
  }

  async close() {
    if (this.pool) await this.pool.end().catch(() => {});
    if (this.sqlite) try { this.sqlite.close(); } catch { /* noop */ }
  }

  /* ---------------- users & sessions ---------------- */
  async createUser(id, passwordHash) {
    await this.q(
      'INSERT INTO users (id, password_hash, created_at) VALUES (?, ?, ?)',
      [id, passwordHash, Date.now()]);
  }
  async getUser(id) {
    const u = await this.one('SELECT * FROM users WHERE id = ?', [id]);
    if (!u) return null;
    u.restricted = Boolean(u.restricted);
    u.unban_notice = Boolean(u.unban_notice);
    u.created_at = num(u.created_at); u.ban_ts = num(u.ban_ts);
    u.strike_count = num(u.strike_count);
    return u;
  }
  async countUsers() {
    const r = await this.one('SELECT COUNT(*) AS c FROM users');
    return num(r.c);
  }
  async createSession(tokenHash, userId, expiresAt) {
    await this.q(
      'INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
      [tokenHash, userId, Date.now(), expiresAt]);
  }
  async getSession(tokenHash) {
    const s = await this.one('SELECT * FROM sessions WHERE token_hash = ?', [tokenHash]);
    if (!s) return null;
    s.expires_at = num(s.expires_at);
    return s;
  }
  async deleteSession(tokenHash) {
    await this.q('DELETE FROM sessions WHERE token_hash = ?', [tokenHash]);
  }

  /* ---------------- restriction / strikes ---------------- */
  async setRestricted(userId, reason, reportId) {
    await this.q(
      'UPDATE users SET restricted = 1, ban_reason = ?, ban_report_id = ?, ban_ts = ? WHERE id = ?',
      [reason || null, reportId || null, Date.now(), userId]);
  }
  async clearRestricted(userId) {
    await this.q(
      'UPDATE users SET restricted = 0, ban_reason = NULL, ban_report_id = NULL, ban_ts = NULL, strike_count = 0 WHERE id = ?',
      [userId]);
  }
  async setUnbanNotice(userId, on) {
    await this.q('UPDATE users SET unban_notice = ? WHERE id = ?', [on ? 1 : 0, userId]);
  }
  async listRestricted() {
    const rows = await this.q(
      'SELECT id, ban_reason, ban_report_id, ban_ts FROM users WHERE restricted = 1 ORDER BY ban_ts DESC');
    return rows.map((r) => ({
      userId: r.id, nickname: r.id, reason: r.ban_reason,
      reportId: r.ban_report_id, ts: num(r.ban_ts),
    }));
  }
  async addStrike(id, userId, category, text, source) {
    const user = await this.getUser(userId);
    const count = (user ? user.strike_count : 0) + 1;
    await this.q('UPDATE users SET strike_count = ? WHERE id = ?', [count, userId]);
    await this.q(
      'INSERT INTO strikes (id, user_id, category, text, source, strike, ts) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [id, userId, category, text, source, count, Date.now()]);
    return count;
  }

  /* ---------------- connect requests ---------------- */
  async createRequest(id, fromId, toId) {
    const now = Date.now();
    await this.q(
      'INSERT INTO requests (id, from_id, to_id, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      [id, fromId, toId, 'pending', now, now]);
    return { id, fromId, toId, status: 'pending', ts: now };
  }
  async getRequest(id) {
    const r = await this.one('SELECT * FROM requests WHERE id = ?', [id]);
    return r ? this.mapRequest(r) : null;
  }
  async pendingRequestBetween(a, b) {
    const r = await this.one(
      `SELECT * FROM requests WHERE status = 'pending' AND
       ((from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?))
       ORDER BY created_at DESC`, [a, b, b, a]);
    return r ? this.mapRequest(r) : null;
  }
  async setRequestStatus(id, status) {
    await this.q('UPDATE requests SET status = ?, updated_at = ? WHERE id = ?',
      [status, Date.now(), id]);
  }
  async listRequestsFor(userId) {
    const rows = await this.q(
      `SELECT * FROM requests WHERE status = 'pending' AND (from_id = ? OR to_id = ?)
       ORDER BY created_at DESC`, [userId, userId]);
    return rows.map((r) => this.mapRequest(r));
  }
  mapRequest(r) {
    return {
      id: r.id, fromId: r.from_id, toId: r.to_id, status: r.status,
      ts: num(r.created_at),
    };
  }

  /* ---------------- conversations (= friendships) ----------------
     Accepting a request creates the conversation; that row IS the
     friendship. Both sides list it forever, tap to open, never need
     to search by ID again. Unfriend deletes the conversation. */
  async createConversation(id, a, b) {
    const [userA, userB] = [a, b].sort();
    const now = Date.now();
    await this.q(
      `INSERT INTO conversations (id, user_a, user_b, created_at, last_ts)
       VALUES (?, ?, ?, ?, ?)`, [id, userA, userB, now, now]);
    return this.getConversation(id);
  }
  async getConversation(id) {
    const c = await this.one('SELECT * FROM conversations WHERE id = ?', [id]);
    return c ? this.mapConversation(c) : null;
  }
  async conversationBetween(a, b) {
    const [userA, userB] = [a, b].sort();
    const c = await this.one(
      'SELECT * FROM conversations WHERE user_a = ? AND user_b = ?', [userA, userB]);
    return c ? this.mapConversation(c) : null;
  }
  async listConversations(userId) {
    const rows = await this.q(
      `SELECT * FROM conversations WHERE user_a = ? OR user_b = ?
       ORDER BY last_ts DESC`, [userId, userId]);
    return rows.map((r) => this.mapConversation(r));
  }
  async countConversations() {
    const r = await this.one('SELECT COUNT(*) AS c FROM conversations');
    return num(r.c);
  }
  async touchConversation(id, ts) {
    await this.q('UPDATE conversations SET last_ts = ? WHERE id = ?', [ts, id]);
  }
  async setConsent(conversationId, side, allow) {
    const col = side === 'a' ? 'consent_a' : 'consent_b';
    await this.q(`UPDATE conversations SET ${col} = ? WHERE id = ?`,
      [allow ? 1 : 0, conversationId]);
  }
  async setSeen(conversationId, side, messageId) {
    const col = side === 'a' ? 'seen_a' : 'seen_b';
    await this.q(`UPDATE conversations SET ${col} = ? WHERE id = ?`,
      [messageId, conversationId]);
  }
  async deleteConversation(id) {
    await this.q(
      'DELETE FROM reactions WHERE message_id IN (SELECT id FROM messages WHERE conversation_id = ?)', [id]);
    await this.q('DELETE FROM messages WHERE conversation_id = ?', [id]);
    await this.q('DELETE FROM conversations WHERE id = ?', [id]);
  }
  mapConversation(c) {
    return {
      id: c.id, userA: c.user_a, userB: c.user_b,
      createdAt: num(c.created_at), lastTs: num(c.last_ts),
      consentA: Boolean(c.consent_a), consentB: Boolean(c.consent_b),
      seenA: c.seen_a || null, seenB: c.seen_b || null,
    };
  }

  /* ---------------- messages & reactions ---------------- */
  async addMessage(m) {
    await this.q(
      `INSERT INTO messages (id, conversation_id, from_id, kind, text, media, mime, duration, reply_to, ts)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [m.id, m.conversationId, m.fromId, m.kind, m.text || null,
       m.media || null, m.mime || null, m.duration || null,
       m.replyTo ? JSON.stringify(m.replyTo) : null, m.ts]);
    await this.touchConversation(m.conversationId, m.ts);
  }
  async getMessage(id) {
    const r = await this.one('SELECT * FROM messages WHERE id = ?', [id]);
    return r ? this.mapMessage(r) : null;
  }
  async listMessages(conversationId, limit = 200) {
    const rows = await this.q(
      `SELECT * FROM messages WHERE conversation_id = ? ORDER BY ts DESC LIMIT ${Number(limit) || 200}`,
      [conversationId]);
    return rows.reverse().map((r) => this.mapMessage(r));
  }
  async lastMessage(conversationId) {
    const r = await this.one(
      'SELECT * FROM messages WHERE conversation_id = ? ORDER BY ts DESC', [conversationId]);
    return r ? this.mapMessage(r) : null;
  }
  async unreadCount(conversationId, userId, seenMessageId) {
    // Unread = peer messages after the last one I marked seen.
    let seenTs = 0;
    if (seenMessageId) {
      const seen = await this.one('SELECT ts FROM messages WHERE id = ?', [seenMessageId]);
      if (seen) seenTs = num(seen.ts);
    }
    const r = await this.one(
      `SELECT COUNT(*) AS c FROM messages
       WHERE conversation_id = ? AND from_id != ? AND ts > ?`,
      [conversationId, userId, seenTs]);
    return num(r.c);
  }
  mapMessage(r) {
    return {
      id: r.id, conversationId: r.conversation_id, fromId: r.from_id,
      kind: r.kind, text: r.text,
      media: r.media ? Buffer.from(r.media) : null,
      mime: r.mime, duration: r.duration === null ? null : num(r.duration),
      replyTo: r.reply_to ? JSON.parse(r.reply_to) : null,
      ts: num(r.ts),
    };
  }
  async setReaction(messageId, userId, emoji) {
    if (!emoji) {
      await this.q('DELETE FROM reactions WHERE message_id = ? AND user_id = ?',
        [messageId, userId]);
    } else {
      await this.q('DELETE FROM reactions WHERE message_id = ? AND user_id = ?',
        [messageId, userId]);
      await this.q(
        'INSERT INTO reactions (message_id, user_id, emoji) VALUES (?, ?, ?)',
        [messageId, userId, emoji]);
    }
  }
  async getReaction(messageId, userId) {
    const r = await this.one(
      'SELECT emoji FROM reactions WHERE message_id = ? AND user_id = ?',
      [messageId, userId]);
    return r ? r.emoji : null;
  }
  async reactionsForConversation(conversationId) {
    return this.q(
      `SELECT r.message_id, r.user_id, r.emoji FROM reactions r
       JOIN messages m ON m.id = r.message_id WHERE m.conversation_id = ?`,
      [conversationId]);
  }

  /* ---------------- devices (no account, no credential) ----------------
     Identity is a random device token kept in the browser; only its
     SHA-256 hash is stored here. */
  async getOrCreateDevice(deviceHash, nickname) {
    let d = await this.getDevice(deviceHash);
    if (!d) {
      await this.q(
        'INSERT INTO devices (device_hash, nickname, created_at) VALUES (?, ?, ?)',
        [deviceHash, nickname, Date.now()]);
      d = await this.getDevice(deviceHash);
    }
    return d;
  }
  async getDevice(deviceHash) {
    const d = await this.one('SELECT * FROM devices WHERE device_hash = ?', [deviceHash]);
    if (!d) return null;
    return {
      id: d.device_hash, nickname: d.nickname,
      created_at: num(d.created_at), restricted: Boolean(d.restricted),
      ban_reason: d.ban_reason, ban_report_id: d.ban_report_id,
      ban_ts: num(d.ban_ts), unban_notice: Boolean(d.unban_notice),
      strike_count: num(d.strike_count) || 0,
      privacy: {
        readReceipts: d.privacy_read_receipts === null ||
          d.privacy_read_receipts === undefined
          ? true : Boolean(d.privacy_read_receipts),
        onlineStatus: d.privacy_online_status === null ||
          d.privacy_online_status === undefined
          ? true : Boolean(d.privacy_online_status),
        lastSeen: d.privacy_last_seen === null ||
          d.privacy_last_seen === undefined
          ? true : Boolean(d.privacy_last_seen),
      },
      lastSeenAt: num(d.last_seen_at) || null,
    };
  }
  async setDevicePrivacy(deviceHash, privacy) {
    await this.q(
      `UPDATE devices SET privacy_read_receipts = ?,
         privacy_online_status = ?, privacy_last_seen = ?
       WHERE device_hash = ?`,
      [privacy.readReceipts ? 1 : 0, privacy.onlineStatus ? 1 : 0,
       privacy.lastSeen ? 1 : 0, deviceHash]);
    return this.getDevice(deviceHash);
  }
  async touchDeviceLastSeen(deviceHash, ts = Date.now()) {
    await this.q('UPDATE devices SET last_seen_at = ? WHERE device_hash = ?',
      [ts, deviceHash]);
  }
  async countDevices() {
    const r = await this.one('SELECT COUNT(*) AS c FROM devices');
    return num(r.c);
  }
  async setDeviceRestricted(deviceHash, reason, reportId) {
    await this.q(
      'UPDATE devices SET restricted = 1, ban_reason = ?, ban_report_id = ?, ban_ts = ? WHERE device_hash = ?',
      [reason || null, reportId || null, Date.now(), deviceHash]);
  }
  async clearDeviceRestricted(deviceHash) {
    await this.q(
      'UPDATE devices SET restricted = 0, ban_reason = NULL, ban_report_id = NULL, ban_ts = NULL, strike_count = 0 WHERE device_hash = ?',
      [deviceHash]);
  }
  async setDeviceUnbanNotice(deviceHash, on) {
    await this.q('UPDATE devices SET unban_notice = ? WHERE device_hash = ?',
      [on ? 1 : 0, deviceHash]);
  }
  async listRestrictedDevices() {
    const rows = await this.q(
      'SELECT device_hash, nickname, ban_reason, ban_report_id, ban_ts FROM devices WHERE restricted = 1 ORDER BY ban_ts DESC');
    return rows.map((r) => ({
      userId: r.device_hash, nickname: r.nickname, reason: r.ban_reason,
      reportId: r.ban_report_id, ts: num(r.ban_ts),
    }));
  }
  async addDeviceStrike(id, deviceHash, category, text, source) {
    const device = await this.getDevice(deviceHash);
    const count = (device ? device.strike_count : 0) + 1;
    await this.q('UPDATE devices SET strike_count = ? WHERE device_hash = ?', [count, deviceHash]);
    await this.q(
      'INSERT INTO strikes (id, user_id, category, text, source, strike, ts) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [id, deviceHash, category, text, source, count, Date.now()]);
    return count;
  }

  /* ---------------- shared-UID group rooms ----------------
     Anyone with the UID joins the same group chat, up to 20 distinct
     devices (slots a–t). The same device resumes its slot; history
     persists in room_messages and is never lost. Existing two-person
     rooms are simply groups that have not grown yet. */
  async getRoom(uid) {
    const r = await this.one('SELECT * FROM rooms WHERE uid = ?', [uid]);
    return r ? this.mapRoom(r) : null;
  }
  async createRoom(uid) {
    const now = Date.now();
    await this.q('INSERT INTO rooms (uid, created_at, last_ts) VALUES (?, ?, ?)',
      [uid, now, now]);
    return this.getRoom(uid);
  }
  async countRooms() {
    const r = await this.one('SELECT COUNT(*) AS c FROM rooms');
    return num(r.c);
  }
  mapRoom(r) {
    return {
      uid: r.uid, createdAt: num(r.created_at), lastTs: num(r.last_ts),
      consentA: Boolean(r.consent_a), consentB: Boolean(r.consent_b),
      seenA: r.seen_a || null, seenB: r.seen_b || null,
      name: r.name || null, pinnedMessageId: r.pinned_message_id || null,
    };
  }
  async setRoomName(uid, name) {
    await this.q('UPDATE rooms SET name = ? WHERE uid = ?', [name || null, uid]);
  }
  async setRoomPinned(uid, messageId) {
    await this.q('UPDATE rooms SET pinned_message_id = ? WHERE uid = ?',
      [messageId || null, uid]);
  }
  async roomMembers(uid) {
    const rows = await this.q(
      'SELECT * FROM room_members WHERE room_uid = ? ORDER BY side ASC', [uid]);
    return rows.map((r) => ({
      roomUid: r.room_uid, side: r.side, deviceHash: r.device_hash,
      joinedAt: num(r.joined_at),
      consent: Boolean(r.consent), seenMessageId: r.seen_message_id || null,
    }));
  }
  async addRoomMember(uid, side, deviceHash) {
    await this.q(
      'INSERT INTO room_members (room_uid, side, device_hash, joined_at) VALUES (?, ?, ?, ?)',
      [uid, side, deviceHash, Date.now()]);
  }
  async resetRoomMembers(uid) {
    await this.q('DELETE FROM room_members WHERE room_uid = ?', [uid]);
    await this.q(
      'UPDATE rooms SET consent_a = 0, consent_b = 0, seen_a = NULL, seen_b = NULL WHERE uid = ?',
      [uid]);
  }
  async listRooms(limit = 200) {
    const rows = await this.q(
      `SELECT r.*, (SELECT COUNT(*) FROM room_members m WHERE m.room_uid = r.uid) AS members,
              (SELECT COUNT(*) FROM room_messages x WHERE x.room_uid = r.uid) AS messages
       FROM rooms r ORDER BY r.last_ts DESC LIMIT ${Number(limit) || 200}`);
    const out = [];
    for (const r of rows) {
      const members = await this.roomMembers(r.uid);
      const withNames = [];
      for (const m of members) {
        const d = await this.getDevice(m.deviceHash);
        withNames.push({ side: m.side, deviceHash: m.deviceHash, nickname: d ? d.nickname : 'Unknown', joinedAt: m.joinedAt, restricted: Boolean(d && d.restricted), strikeCount: d ? d.strike_count : 0 });
      }
      out.push({
        uid: r.uid, name: r.name || null,
        pinnedMessageId: r.pinned_message_id || null,
        createdAt: num(r.created_at), lastTs: num(r.last_ts),
        memberCount: num(r.members), maxMembers: 20, messageCount: num(r.messages),
        members: withNames,
      });
    }
    return out;
  }
  async setRoomConsent(uid, side, allow, deviceHash) {
    if (deviceHash) {
      await this.q(
        'UPDATE room_members SET consent = ? WHERE room_uid = ? AND device_hash = ?',
        [allow ? 1 : 0, uid, deviceHash]);
    }
    if (side === 'a' || side === 'b') {
      const col = side === 'a' ? 'consent_a' : 'consent_b';
      await this.q(`UPDATE rooms SET ${col} = ? WHERE uid = ?`, [allow ? 1 : 0, uid]);
    }
  }
  async setRoomSeen(uid, side, messageId, deviceHash) {
    if (deviceHash) {
      await this.q(
        'UPDATE room_members SET seen_message_id = ? WHERE room_uid = ? AND device_hash = ?',
        [messageId, uid, deviceHash]);
    }
    if (side === 'a' || side === 'b') {
      const col = side === 'a' ? 'seen_a' : 'seen_b';
      await this.q(`UPDATE rooms SET ${col} = ? WHERE uid = ?`, [messageId, uid]);
    }
  }
  async roomsForDevice(deviceHash) {
    const rows = await this.q(
      'SELECT room_uid FROM room_members WHERE device_hash = ?', [deviceHash]);
    return rows.map((r) => r.room_uid);
  }
  async addRoomMessage(m) {
    await this.q(
      `INSERT INTO room_messages (id, room_uid, from_side, from_device, kind, text, media, mime, duration, reply_to, meta, ts)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [m.id, m.roomUid, m.fromSide, m.fromDevice, m.kind, m.text || null,
       m.media || null, m.mime || null, m.duration || null,
       m.replyTo ? JSON.stringify(m.replyTo) : null,
       m.meta ? JSON.stringify(m.meta) : null, m.ts]);
    await this.q('UPDATE rooms SET last_ts = ? WHERE uid = ?', [m.ts, m.roomUid]);
  }
  async getRoomMessage(id) {
    const r = await this.one('SELECT * FROM room_messages WHERE id = ?', [id]);
    return r ? this.mapRoomMessage(r) : null;
  }
  async listRoomMessages(uid, limit = 200) {
    const rows = await this.q(
      `SELECT * FROM room_messages WHERE room_uid = ? ORDER BY ts DESC LIMIT ${Number(limit) || 200}`,
      [uid]);
    return rows.reverse().map((r) => this.mapRoomMessage(r));
  }
  mapRoomMessage(r) {
    return {
      id: r.id, roomUid: r.room_uid, fromSide: r.from_side,
      fromDevice: r.from_device, kind: r.kind, text: r.text,
      media: r.media ? Buffer.from(r.media) : null,
      mime: r.mime, duration: r.duration === null ? null : num(r.duration),
      replyTo: r.reply_to ? JSON.parse(r.reply_to) : null,
      meta: r.meta ? JSON.parse(r.meta) : null,
      ts: num(r.ts),
    };
  }

  /* Light rows (no media blob) for unread counts / summaries. */
  async listRoomMessagesLight(uid, limit = 10000) {
    const rows = await this.q(
      `SELECT id, room_uid, from_side, from_device, kind, text, mime,
              duration, reply_to, meta, ts
       FROM room_messages WHERE room_uid = ? ORDER BY ts DESC
       LIMIT ${Number(limit) || 10000}`, [uid]);
    return rows.reverse().map((r) => this.mapRoomMessage(r));
  }
  async getRoomMessageLight(id) {
    const r = await this.one(
      `SELECT id, room_uid, from_side, from_device, kind, text, mime,
              duration, reply_to, meta, ts
       FROM room_messages WHERE id = ?`, [id]);
    return r ? this.mapRoomMessage(r) : null;
  }
  async updateRoomMessageMeta(id, meta) {
    await this.q('UPDATE room_messages SET meta = ? WHERE id = ?',
      [meta ? JSON.stringify(meta) : null, id]);
  }
  async updateRoomMessageText(id, text, meta) {
    await this.q('UPDATE room_messages SET text = ?, meta = ? WHERE id = ?',
      [text, meta ? JSON.stringify(meta) : null, id]);
  }
  async updateRoomMessageMedia(id, media, mime, duration, meta) {
    await this.q(
      'UPDATE room_messages SET media = ?, mime = ?, duration = ?, meta = ? WHERE id = ?',
      [media || null, mime || null, duration || null,
       meta ? JSON.stringify(meta) : null, id]);
  }
  /* Delete-for-everyone: content gone, placeholder meta remains. */
  async deleteRoomMessageContent(id, meta) {
    await this.q(
      `UPDATE room_messages
       SET text = NULL, media = NULL, mime = NULL, duration = NULL, meta = ?
       WHERE id = ?`,
      [meta ? JSON.stringify(meta) : null, id]);
  }

  /* ---------------- receipts / stars / hidden ---------------- */
  mapReceipt(r) {
    return {
      messageId: r.message_id, slot: r.slot, deviceHash: r.device_hash,
      deliveredAt: num(r.delivered_at), readAt: num(r.read_at),
    };
  }
  /* Earliest delivered/read time wins; returns the stored receipt
     plus whether this call newly set each timestamp. */
  async upsertRoomReceipt(messageId, slot, deviceHash, { deliveredAt = null, readAt = null } = {}) {
    const existing = await this.one(
      'SELECT * FROM room_receipts WHERE message_id = ? AND slot = ?',
      [messageId, slot]);
    if (!existing) {
      await this.q(
        `INSERT INTO room_receipts (message_id, slot, device_hash, delivered_at, read_at)
         VALUES (?, ?, ?, ?, ?)`,
        [messageId, slot, deviceHash, deliveredAt, readAt]);
      return {
        messageId, slot, deviceHash, deliveredAt, readAt,
        deliveredNew: Boolean(deliveredAt), readNew: Boolean(readAt),
      };
    }
    const nextDelivered = num(existing.delivered_at) || deliveredAt;
    const nextRead = num(existing.read_at) || readAt;
    await this.q(
      `UPDATE room_receipts SET device_hash = ?, delivered_at = ?, read_at = ?
       WHERE message_id = ? AND slot = ?`,
      [deviceHash, nextDelivered, nextRead, messageId, slot]);
    return {
      messageId, slot, deviceHash,
      deliveredAt: nextDelivered, readAt: nextRead,
      deliveredNew: !existing.delivered_at && Boolean(deliveredAt),
      readNew: !existing.read_at && Boolean(readAt),
    };
  }
  async roomReceipts(uid) {
    const rows = await this.q(
      `SELECT r.* FROM room_receipts r
       JOIN room_messages m ON m.id = r.message_id WHERE m.room_uid = ?`, [uid]);
    return rows.map((r) => this.mapReceipt(r));
  }
  async roomReceiptsForMessage(messageId) {
    const rows = await this.q(
      'SELECT * FROM room_receipts WHERE message_id = ?', [messageId]);
    return rows.map((r) => this.mapReceipt(r));
  }
  async toggleRoomStar(messageId, deviceHash) {
    const existing = await this.one(
      'SELECT message_id FROM room_stars WHERE message_id = ? AND device_hash = ?',
      [messageId, deviceHash]);
    if (existing) {
      await this.q(
        'DELETE FROM room_stars WHERE message_id = ? AND device_hash = ?',
        [messageId, deviceHash]);
      return false;
    }
    await this.q(
      'INSERT INTO room_stars (message_id, device_hash) VALUES (?, ?)',
      [messageId, deviceHash]);
    return true;
  }
  async roomStarredIds(uid, deviceHash) {
    const rows = await this.q(
      `SELECT s.message_id FROM room_stars s
       JOIN room_messages m ON m.id = s.message_id
       WHERE m.room_uid = ? AND s.device_hash = ? ORDER BY m.ts ASC`,
      [uid, deviceHash]);
    return rows.map((r) => r.message_id);
  }
  async roomStarredMessages(uid, deviceHash) {
    const rows = await this.q(
      `SELECT m.* FROM room_stars s
       JOIN room_messages m ON m.id = s.message_id
       WHERE m.room_uid = ? AND s.device_hash = ? ORDER BY m.ts ASC`,
      [uid, deviceHash]);
    return rows.map((r) => this.mapRoomMessage(r));
  }
  async hideRoomMessage(messageId, deviceHash) {
    await this.q(
      `INSERT INTO room_hidden (message_id, device_hash) VALUES (?, ?)
       ON CONFLICT (message_id, device_hash) DO NOTHING`,
      [messageId, deviceHash]);
  }
  async roomHiddenIds(uid, deviceHash) {
    const rows = await this.q(
      `SELECT h.message_id FROM room_hidden h
       JOIN room_messages m ON m.id = h.message_id
       WHERE m.room_uid = ? AND h.device_hash = ?`, [uid, deviceHash]);
    return rows.map((r) => r.message_id);
  }

  async setRoomReaction(messageId, side, emoji) {
    await this.q('DELETE FROM room_reactions WHERE message_id = ? AND side = ?',
      [messageId, side]);
    if (emoji) {
      await this.q(
        'INSERT INTO room_reactions (message_id, side, emoji) VALUES (?, ?, ?)',
        [messageId, side, emoji]);
    }
  }
  async getRoomReaction(messageId, side) {
    const r = await this.one(
      'SELECT emoji FROM room_reactions WHERE message_id = ? AND side = ?',
      [messageId, side]);
    return r ? r.emoji : null;
  }
  async roomReactions(uid) {
    return this.q(
      `SELECT r.message_id, r.side, r.emoji FROM room_reactions r
       JOIN room_messages m ON m.id = r.message_id WHERE m.room_uid = ?`, [uid]);
  }


  /* ---------------- blocks ---------------- */
  pairKey(a, b) { return [a, b].sort().join('|'); }
  async blockPair(blockerId, blockedId, source = 'block') {
    const id = this.pairKey(blockerId, blockedId);
    await this.q('DELETE FROM blocks WHERE id = ?', [id]);
    await this.q(
      'INSERT INTO blocks (id, blocker_id, blocked_id, source, ts) VALUES (?, ?, ?, ?, ?)',
      [id, blockerId, blockedId, source, Date.now()]);
    return { id, blockerId, blockedId, source };
  }
  async isBlockedPair(a, b) {
    const r = await this.one('SELECT id FROM blocks WHERE id = ?', [this.pairKey(a, b)]);
    return Boolean(r);
  }
  async removeBlock(id) {
    const before = await this.one('SELECT id FROM blocks WHERE id = ?', [id]);
    await this.q('DELETE FROM blocks WHERE id = ?', [id]);
    return Boolean(before);
  }
  async listBlocks() {
    const rows = await this.q('SELECT * FROM blocks ORDER BY ts DESC');
    return rows.map((r) => ({
      id: r.id, blockerId: r.blocker_id, blockedId: r.blocked_id,
      blockerNickname: r.blocker_id, blockedNickname: r.blocked_id,
      source: r.source, ts: num(r.ts),
    }));
  }


  /* ---------------- admin: settings / log / overview ---------------- */
  async getSiteSettings() {
    const rows = await this.q('SELECT key, value FROM site_settings');
    const out = {};
    for (const r of rows) { try { out[r.key] = JSON.parse(r.value); } catch { out[r.key] = r.value; } }
    return out;
  }
  async setSiteSettings(patch) {
    const now = Date.now();
    for (const [key, value] of Object.entries(patch || {})) {
      await this.q('DELETE FROM site_settings WHERE key = ?', [key]);
      await this.q('INSERT INTO site_settings (key, value, updated_at) VALUES (?, ?, ?)',
        [key, JSON.stringify(value), now]);
    }
    return this.getSiteSettings();
  }
  /* ---------------- v46 breaking news (admin) ---------------- */
  async listBreakingNews(onlyEnabled = false) {
    const rows = await this.q(
      'SELECT * FROM breaking_news' +
      (onlyEnabled ? ' WHERE enabled = 1' : '') +
      ' ORDER BY created_at DESC, id DESC LIMIT 100');
    return rows.map((r) => ({
      id: r.id, title: r.title, url: r.url || null,
      enabled: Boolean(r.enabled),
      createdAt: num(r.created_at), updatedAt: num(r.updated_at),
    }));
  }
  async addBreakingNews(item) {
    const now = Date.now();
    await this.q(
      'INSERT INTO breaking_news (id, title, url, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      [item.id, item.title, item.url || null, item.enabled === false ? 0 : 1, now, now]);
    return (await this.listBreakingNews()).find((x) => x.id === item.id);
  }
  async updateBreakingNews(id, patch) {
    const cur = (await this.listBreakingNews()).find((x) => x.id === id);
    if (!cur) return null;
    const next = { ...cur, ...patch };
    await this.q(
      'UPDATE breaking_news SET title = ?, url = ?, enabled = ?, updated_at = ? WHERE id = ?',
      [next.title, next.url || null, next.enabled ? 1 : 0, Date.now(), id]);
    return (await this.listBreakingNews()).find((x) => x.id === id);
  }
  async deleteBreakingNews(id) {
    const cur = (await this.listBreakingNews()).find((x) => x.id === id);
    if (!cur) return false;
    await this.q('DELETE FROM breaking_news WHERE id = ?', [id]);
    return true;
  }
  /* v50: built-in caption state (pinned / albd) */
  async listCaptionState() {
    const rows = await this.q('SELECT * FROM breaking_caption_state');
    const out = {};
    for (const r of rows) out[r.key] = {
      title: r.title || null, enabled: Boolean(r.enabled),
      deleted: Boolean(r.deleted), updatedAt: num(r.updated_at),
    };
    return out;
  }
  async setCaptionState(key, patch) {
    const cur = (await this.listCaptionState())[key] || {};
    const next = { title: null, enabled: true, deleted: false, ...cur, ...patch };
    await this.q('DELETE FROM breaking_caption_state WHERE key = ?', [key]);
    await this.q(
      'INSERT INTO breaking_caption_state (key, title, enabled, deleted, updated_at) VALUES (?, ?, ?, ?, ?)',
      [key, next.title || null, next.enabled ? 1 : 0, next.deleted ? 1 : 0, Date.now()]);
    return next;
  }
  async addAdminLog(action, detail) {
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
    await this.q('INSERT INTO admin_log (id, action, detail, ts) VALUES (?, ?, ?, ?)',
      [id, String(action).slice(0, 80), detail ? String(detail).slice(0, 500) : null, Date.now()]);
  }
  async listAdminLog(limit = 100) {
    const rows = await this.q(
      `SELECT * FROM admin_log ORDER BY ts DESC LIMIT ${Number(limit) || 100}`);
    return rows.map((r) => ({ id: r.id, action: r.action, detail: r.detail, ts: num(r.ts) }));
  }
  async adminOverview(dayStart) {
    const one = async (sql, params = []) => num((await this.one(sql, params)).c) || 0;
    // v25 feature visibility. View-once/disappearing live in message
    // meta JSON; counts only — admin never gets view-once media or
    // expired disappearing content.
    const viewOnceSent = await one(
      "SELECT COUNT(*) AS c FROM room_messages WHERE meta LIKE '%\"viewOnce\":true%'");
    const viewOnceOpened = await one(
      "SELECT COUNT(*) AS c FROM room_messages WHERE meta LIKE '%\"viewOnceOpened\":true%'");
    let disappearingActive = 0, disappearingExpired = 0;
    const expRows = await this.q(
      "SELECT meta FROM room_messages WHERE meta LIKE '%\"expiresAt\":%'");
    for (const r of expRows) {
      try {
        const meta = JSON.parse(r.meta);
        if (meta && meta.expiresAt) {
          if (Number(meta.expiresAt) > Date.now()) disappearingActive += 1;
          else disappearingExpired += 1;
        }
      } catch { /* ignore malformed meta */ }
    }
    return {
      viewOnceSent, viewOnceOpened,
      disappearingActive, disappearingExpired,
      privacyReadReceiptsOff: await one(
        'SELECT COUNT(*) AS c FROM devices WHERE privacy_read_receipts = 0'),
      rooms: await one('SELECT COUNT(*) AS c FROM rooms'),
      devices: await one('SELECT COUNT(*) AS c FROM devices'),
      members: await one('SELECT COUNT(*) AS c FROM room_members'),
      messages: await one('SELECT COUNT(*) AS c FROM room_messages'),
      messagesToday: await one('SELECT COUNT(*) AS c FROM room_messages WHERE ts >= ?', [dayStart]),
      restricted: await one('SELECT COUNT(*) AS c FROM devices WHERE restricted = 1'),
      blocks: await one('SELECT COUNT(*) AS c FROM blocks'),
    };
  }
  async searchDevices(query, limit = 50) {
    const q = String(query || '').trim().toLowerCase();
    const rows = await this.q('SELECT * FROM devices ORDER BY created_at DESC LIMIT 1000');
    const out = [];
    for (const d of rows) {
      if (q && !d.nickname.toLowerCase().includes(q) &&
          !d.device_hash.toLowerCase().includes(q)) continue;
      const rooms = await this.roomsForDevice(d.device_hash);
      const blocks = await this.q(
        'SELECT COUNT(*) AS c FROM blocks WHERE blocker_id = ? OR blocked_id = ?',
        [d.device_hash, d.device_hash]);
      out.push({
        id: d.device_hash, nickname: d.nickname, createdAt: num(d.created_at),
        restricted: Boolean(d.restricted), banReason: d.ban_reason,
        strikeCount: num(d.strike_count) || 0, rooms,
        blockCount: num(blocks[0].c) || 0,
        // v25: privacy toggle state + last seen for admin visibility.
        // Chat-lock PIN / fingerprint credential are device-local and
        // are never stored server-side, so they cannot appear here.
        privacy: {
          readReceipts: d.privacy_read_receipts === null ||
            d.privacy_read_receipts === undefined
            ? true : Boolean(d.privacy_read_receipts),
          onlineStatus: d.privacy_online_status === null ||
            d.privacy_online_status === undefined
            ? true : Boolean(d.privacy_online_status),
          lastSeen: d.privacy_last_seen === null ||
            d.privacy_last_seen === undefined
            ? true : Boolean(d.privacy_last_seen),
        },
        lastSeenAt: num(d.last_seen_at) || null,
      });
      if (out.length >= limit) break;
    }
    return out;
  }
  async removeRoomMember(uid, deviceHash) {
    const before = await this.one(
      'SELECT side FROM room_members WHERE room_uid = ? AND device_hash = ?', [uid, deviceHash]);
    if (!before) return false;
    await this.q('DELETE FROM room_members WHERE room_uid = ? AND device_hash = ?', [uid, deviceHash]);
    if (before.side === 'a') await this.q('UPDATE rooms SET consent_a = 0, seen_a = NULL WHERE uid = ?', [uid]);
    if (before.side === 'b') await this.q('UPDATE rooms SET consent_b = 0, seen_b = NULL WHERE uid = ?', [uid]);
    return true;
  }
  async clearRoomHistory(uid) {
    const ids = 'SELECT id FROM room_messages WHERE room_uid = ?';
    await this.q(`DELETE FROM room_reactions WHERE message_id IN (${ids})`, [uid]);
    await this.q(`DELETE FROM room_receipts WHERE message_id IN (${ids})`, [uid]);
    await this.q(`DELETE FROM room_stars WHERE message_id IN (${ids})`, [uid]);
    await this.q(`DELETE FROM room_hidden WHERE message_id IN (${ids})`, [uid]);
    const before = await this.one('SELECT COUNT(*) AS c FROM room_messages WHERE room_uid = ?', [uid]);
    await this.q('DELETE FROM room_messages WHERE room_uid = ?', [uid]);
    await this.q('UPDATE rooms SET pinned_message_id = NULL WHERE uid = ?', [uid]);
    return num(before.c) || 0;
  }
  async deleteRoom(uid) {
    const removed = await this.clearRoomHistory(uid);
    await this.q('DELETE FROM room_members WHERE room_uid = ?', [uid]);
    const before = await this.one('SELECT uid FROM rooms WHERE uid = ?', [uid]);
    await this.q('DELETE FROM rooms WHERE uid = ?', [uid]);
    return { existed: Boolean(before), messages: removed };
  }
  async getReport(id) {
    const r = await this.one('SELECT data FROM reports WHERE id = ?', [id]);
    return r ? JSON.parse(r.data) : null;
  }
  async updateReport(report) {
    await this.q('UPDATE reports SET data = ? WHERE id = ?',
      [JSON.stringify(report), report.id]);
    return report;
  }
  async deleteReport(id) {
    const before = await this.one('SELECT id FROM reports WHERE id = ?', [id]);
    await this.q('DELETE FROM reports WHERE id = ?', [id]);
    return Boolean(before);
  }

  /* ---------------- reports & appeals ---------------- */
  async addReport(report) {
    await this.q('INSERT INTO reports (id, ts, data) VALUES (?, ?, ?)',
      [report.id, report.ts, JSON.stringify(report)]);
    return report;
  }
  async listReports() {
    const rows = await this.q('SELECT data FROM reports ORDER BY ts DESC LIMIT 1000');
    return rows.map((r) => JSON.parse(r.data));
  }
  async addAppealMessage(id, userId, sender, text) {
    const ts = Date.now();
    await this.q(
      `INSERT INTO appeal_messages (id, user_id, sender, text, ts, admin_read)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [id, userId, sender, text, ts, sender === 'admin' ? 1 : 0]);
    return { id, from: sender, text, ts };
  }
  async appealMessages(userId) {
    const rows = await this.q(
      'SELECT * FROM appeal_messages WHERE user_id = ? ORDER BY ts ASC', [userId]);
    return rows.map((r) => ({ id: r.id, from: r.sender, text: r.text, ts: num(r.ts) }));
  }
  async listAppeals() {
    const rows = await this.q(
      `SELECT user_id, MAX(ts) AS updated, COUNT(*) AS c,
              SUM(CASE WHEN sender = 'user' AND admin_read = 0 THEN 1 ELSE 0 END) AS unread
       FROM appeal_messages GROUP BY user_id ORDER BY updated DESC`);
    const out = [];
    for (const r of rows) {
      const msgs = await this.appealMessages(r.user_id);
      out.push({
        userId: r.user_id, nickname: r.user_id,
        updatedAt: num(r.updated), unread: num(r.unread) || 0,
        messageCount: num(r.c),
        lastMessage: msgs[msgs.length - 1] || null,
      });
    }
    return out;
  }
  async markAppealRead(userId) {
    await this.q(
      "UPDATE appeal_messages SET admin_read = 1 WHERE user_id = ? AND sender = 'user'",
      [userId]);
  }
}

module.exports = { Db };
