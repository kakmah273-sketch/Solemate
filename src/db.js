'use strict';
/**
 * Soulmate ID-model storage.
 *
 * Two backends, one async repository interface:
 *  - PostgreSQL when DATABASE_URL is set (Neon free tier works; this is
 *    what production should use so accounts, friends, conversations,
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
     strike_count INTEGER NOT NULL DEFAULT 0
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
    } else {
      const { DatabaseSync } = require('node:sqlite');
      if (this.dbFile !== ':memory:') {
        fs.mkdirSync(path.dirname(this.dbFile), { recursive: true });
      }
      this.sqlite = new DatabaseSync(this.dbFile);
      this.sqlite.exec('PRAGMA journal_mode = WAL;');
      for (const stmt of SCHEMA('BLOB', 'INTEGER')) this.sqlite.exec(stmt);
    }
    return this;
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
