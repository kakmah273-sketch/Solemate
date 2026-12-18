'use strict';
/**
 * End-to-end tests for the Soulmate ID model with real Socket.IO clients
 * against the real server (SQLite in-memory storage).
 * Run: npm test
 */
const assert = require('assert');
const { io: clientIo } = require('socket.io-client');
const { createServer } = require('../src/server');

const ADMIN_TOKEN = 'test-admin-token';
let passed = 0;
function ok(name) { passed += 1; console.log('  ✓', name); }
function waitEvent(socket, event, timeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`timeout waiting for "${event}"`)), timeoutMs);
    socket.once(event, (data) => { clearTimeout(timer); resolve(data); });
  });
}
function emitAck(socket, event, payload) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`timeout ack "${event}"`)), 6000);
    socket.emit(event, payload, (res) => { clearTimeout(timer); resolve(res); });
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(64, 1),
]);
const WEBM = Buffer.concat([
  Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(64, 2),
]);
const FAKE_SDP_OFFER = { type: 'offer', sdp: 'v=0 fake-offer' };
const FAKE_SDP_ANSWER = { type: 'answer', sdp: 'v=0 fake-answer' };

async function main() {
  const { httpServer, io, db } = createServer({
    adminToken: ADMIN_TOKEN, dbFile: ':memory:',
  });
  await new Promise((r) => httpServer.listen(0, '127.0.0.1', r));
  const port = httpServer.address().port;
  const base = `http://127.0.0.1:${port}`;
  console.log(`Test server on ${base} (storage: ${db.kind})`);

  const clients = [];
  function newClient() {
    const s = clientIo(base, { transports: ['websocket'], reconnection: false });
    clients.push(s);
    return s;
  }
  async function api(path, opts = {}) {
    const res = await fetch(base + path, {
      ...opts,
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    });
    return { status: res.status, data: await res.json().catch(() => ({})) };
  }
  const register = (id, password) =>
    api('/api/auth/register', { method: 'POST', body: JSON.stringify({ id, password }) });
  const login = (id, password) =>
    api('/api/auth/login', { method: 'POST', body: JSON.stringify({ id, password }) });
  async function connectAs(token) {
    const s = newClient();
    await waitEvent(s, 'connect');
    const res = await emitAck(s, 'auth', { token });
    assert.strictEqual(res.ok, true, `auth failed: ${JSON.stringify(res)}`);
    return { socket: s, auth: res };
  }

  try {
    const health = (await api('/api/health')).data;
    assert.strictEqual(health.ok, true);
    assert.strictEqual(health.mode, 'id');
    ok('GET /api/health ok (ID mode)');

    const home = await (await fetch(`${base}/`)).text();
    assert.ok(home.includes('Create my ID'), 'homepage offers Create ID');
    assert.ok(home.includes('Log in'), 'homepage offers Log in');
    assert.ok(!home.includes('Start Chatting'), 'random-stranger entry is gone');
    assert.ok(!/[ঀ-৿]/.test(home), 'homepage has no Bengali text');
    assert.ok(home.includes('My ID'), 'my-ID panel present');
    assert.ok(home.includes('Friends'), 'friends list present');
    assert.ok(home.includes('Your access is restricted'), 'restricted screen present');
    assert.ok(home.includes('Hind+Siliguri'), 'Bengali chat font loaded');
    assert.ok(home.includes('warningAlert'), 'abuse warning alert present');
    ok('homepage serves ID entry + friends inbox + restricted/Help Center + fonts');

    for (const p of ['/robots.txt', '/sitemap.xml', '/manifest.webmanifest',
                     '/sw.js', '/icon-512.png', '/og-image.png', '/admin']) {
      const r = await fetch(base + p);
      assert.strictEqual(r.status, 200, `${p} should be 200`);
    }
    ok('static assets + admin page served');

    const bad = await register('no spaces!', 'secret1');
    assert.strictEqual(bad.data.error, 'invalid_id');
    const weak = await register('valid_id', '123');
    assert.strictEqual(weak.data.error, 'weak_password');
    ok('invalid ID and weak password rejected with clear errors');

    const aReg = await register('blue_sky', 'secret-a');
    assert.strictEqual(aReg.data.ok, true);
    assert.ok(aReg.data.token);
    const dup = await register('BLUE_SKY', 'secret-x');
    assert.strictEqual(dup.status, 409);
    assert.strictEqual(dup.data.error, 'id_taken');
    ok('create ID works; duplicate ID (any case) rejected');

    const wrong = await login('blue_sky', 'wrong-pass');
    assert.strictEqual(wrong.status, 401);
    assert.strictEqual(wrong.data.error, 'invalid_credentials');
    const aLogin = await login('Blue_Sky', 'secret-a');
    assert.strictEqual(aLogin.data.ok, true);
    assert.strictEqual(aLogin.data.userId, 'blue_sky');
    ok('wrong password rejected; right password logs in (ID case-insensitive)');

    const bReg = await register('night_owl', 'secret-b');
    const cReg = await register('river_song', 'secret-c');
    assert.ok(bReg.data.ok && cReg.data.ok);

    const A = await connectAs(aLogin.data.token);
    const B = await connectAs(bReg.data.token);
    assert.strictEqual(A.auth.friends.length, 0);
    ok('authenticated sockets start with empty friends list');

    const anon = newClient();
    await waitEvent(anon, 'connect');
    const anonRes = await emitAck(anon, 'auth', { token: 'bogus' });
    assert.strictEqual(anonRes.ok, false);
    anon.disconnect();
    ok('bogus session token rejected');

    const notFound = await emitAck(A.socket, 'search_id', { id: 'nobody_here' });
    assert.deepStrictEqual(
      { ok: notFound.ok, found: notFound.found }, { ok: true, found: false });
    const selfSearch = await emitAck(A.socket, 'search_id', { id: 'blue_sky' });
    assert.strictEqual(selfSearch.relation, 'self');
    const foundB = await emitAck(A.socket, 'search_id', { id: 'Night_Owl' });
    assert.strictEqual(foundB.found, true);
    assert.strictEqual(foundB.userId, 'night_owl');
    assert.strictEqual(foundB.relation, 'none');
    assert.strictEqual(foundB.online, true);
    ok('search by ID: not found / self / found with relation');

    const selfReq = await emitAck(A.socket, 'send_request', { id: 'blue_sky' });
    assert.strictEqual(selfReq.error, 'self');
    const ghostReq = await emitAck(A.socket, 'send_request', { id: 'nobody_here' });
    assert.strictEqual(ghostReq.error, 'not_found');
    ok('request to self / unknown ID rejected');

    const bGotRequest = waitEvent(B.socket, 'request_received');
    const req1 = await emitAck(A.socket, 'send_request', { id: 'night_owl' });
    assert.strictEqual(req1.ok, true);
    const received = await bGotRequest;
    assert.strictEqual(received.request.fromId, 'blue_sky');
    const dupReq = await emitAck(A.socket, 'send_request', { id: 'night_owl' });
    assert.strictEqual(dupReq.alreadyPending, true);
    ok('connect request delivered; duplicate request is a no-op');

    const declined = await emitAck(B.socket, 'respond_request',
      { requestId: req1.request.id, accept: false });
    assert.strictEqual(declined.ok, true);
    const req2 = await emitAck(A.socket, 'send_request', { id: 'night_owl' });
    assert.strictEqual(req2.ok, true);
    assert.notStrictEqual(req2.request.id, req1.request.id);
    ok('decline works and re-request after decline works');

    const aAccepted = waitEvent(A.socket, 'request_accepted');
    const acceptRes = await emitAck(B.socket, 'respond_request',
      { requestId: req2.request.id, accept: true });
    assert.strictEqual(acceptRes.ok, true);
    const convId = acceptRes.conversationId;
    assert.ok(convId);
    const aNote = await aAccepted;
    assert.strictEqual(aNote.friendId, 'night_owl');
    ok('accept creates the conversation and notifies both sides');

    const aSync = await emitAck(A.socket, 'sync', {});
    const bSync = await emitAck(B.socket, 'sync', {});
    assert.strictEqual(aSync.friends.length, 1);
    assert.strictEqual(aSync.friends[0].friendId, 'night_owl');
    assert.strictEqual(bSync.friends.length, 1);
    assert.strictEqual(bSync.friends[0].friendId, 'blue_sky');
    assert.strictEqual(
      aSync.requests.incoming.length + aSync.requests.outgoing.length, 0);
    ok('after accept both see each other in friends list without searching');

    const again = await emitAck(A.socket, 'send_request', { id: 'night_owl' });
    assert.strictEqual(again.alreadyFriends, true);
    assert.strictEqual(again.conversationId, convId);
    ok('searching an existing friend opens the same conversation');

    const bMsg = waitEvent(B.socket, 'message');
    const sent = await emitAck(A.socket, 'message',
      { conversationId: convId, text: 'হ্যালো! আমি ঢাকা থেকে বলছি 😊' });
    assert.strictEqual(sent.ok, true);
    const got = await bMsg;
    assert.strictEqual(got.text, 'হ্যালো! আমি ঢাকা থেকে বলছি 😊');
    assert.strictEqual(got.fromId, 'blue_sky');
    ok('Bangla text message delivered in real time');

    const aSeen = waitEvent(A.socket, 'seen');
    const seenRes = await emitAck(B.socket, 'seen',
      { conversationId: convId, messageId: sent.id });
    assert.strictEqual(seenRes.ok, true);
    assert.strictEqual((await aSeen).messageId, sent.id);
    ok('Seen tick relayed');

    const reply = await emitAck(B.socket, 'message', {
      conversationId: convId, text: 'Nice to meet you!',
      replyTo: { id: sent.id },
    });
    assert.strictEqual(reply.ok, true);
    assert.strictEqual(reply.replyTo.snippet, 'হ্যালো! আমি ঢাকা থেকে বলছি 😊');
    const badReply = await emitAck(B.socket, 'message', {
      conversationId: convId, text: 'x', replyTo: { id: 'no-such-message' },
    });
    assert.strictEqual(badReply.error, 'invalid_reply');
    await emitAck(A.socket, 'seen', { conversationId: convId, messageId: reply.id });
    ok('reply/quote validated against conversation history');

    const react = await emitAck(B.socket, 'reaction',
      { conversationId: convId, messageId: sent.id, emoji: '❤️' });
    assert.strictEqual(react.emoji, '❤️');
    const unreact = await emitAck(B.socket, 'reaction',
      { conversationId: convId, messageId: sent.id, emoji: '❤️' });
    assert.strictEqual(unreact.emoji, null);
    await emitAck(B.socket, 'reaction',
      { conversationId: convId, messageId: sent.id, emoji: '👍' });
    const badEmoji = await emitAck(B.socket, 'reaction',
      { conversationId: convId, messageId: sent.id, emoji: '🔥' });
    assert.strictEqual(badEmoji.error, 'invalid_emoji');
    ok('reactions set/remove, whitelist enforced');

    const bImg = waitEvent(B.socket, 'image');
    const imgSent = await emitAck(A.socket, 'image',
      { conversationId: convId, data: PNG });
    assert.strictEqual(imgSent.ok, true);
    assert.ok(Buffer.from((await bImg).data).equals(PNG));
    const fakeImg = await emitAck(A.socket, 'image',
      { conversationId: convId, data: Buffer.from('not an image at all......') });
    assert.strictEqual(fakeImg.error, 'invalid_type');
    const bVoice = waitEvent(B.socket, 'voice');
    const voiceSent = await emitAck(A.socket, 'voice',
      { conversationId: convId, data: WEBM, duration: 4 });
    assert.strictEqual(voiceSent.ok, true);
    assert.strictEqual((await bVoice).duration, 4);
    ok('image + voice messages delivered, fake media rejected');

    B.socket.disconnect();
    await sleep(150);
    const offlineSent = await emitAck(A.socket, 'message',
      { conversationId: convId, text: 'Are you there?' });
    assert.strictEqual(offlineSent.ok, true);
    assert.strictEqual(offlineSent.delivered, false);
    ok('message to offline friend is stored, not lost');

    const bLogin = await login('night_owl', 'secret-b');
    const B2 = await connectAs(bLogin.data.token);
    assert.strictEqual(B2.auth.friends.length, 1);
    assert.strictEqual(B2.auth.friends[0].friendId, 'blue_sky');
    assert.ok(B2.auth.friends[0].unread >= 1, 'unread count present');
    assert.strictEqual(B2.auth.friends[0].lastMessage.text, 'Are you there?');
    ok('friend + unread + last message persist across re-login');

    const opened = await emitAck(B2.socket, 'open_conversation',
      { conversationId: convId });
    assert.strictEqual(opened.ok, true);
    const texts = opened.messages.map((m) => m.text || m.kind);
    assert.ok(texts.includes('হ্যালো! আমি ঢাকা থেকে বলছি 😊'));
    assert.ok(texts.includes('Are you there?'));
    const imgInHistory = opened.messages.find((m) => m.kind === 'image');
    assert.ok(imgInHistory && Buffer.from(imgInHistory.data).equals(PNG),
      'image stored with history');
    const voiceInHistory = opened.messages.find((m) => m.kind === 'voice');
    assert.ok(voiceInHistory && voiceInHistory.duration === 4);
    const reacted = opened.messages.find((m) => m.id === sent.id);
    assert.strictEqual(reacted.reactions.me, '👍');
    assert.strictEqual(opened.peerSeenMessageId, reply.id);
    ok('full history reloads: text, image, voice, reactions, seen');

    await emitAck(B2.socket, 'seen',
      { conversationId: convId, messageId: offlineSent.id });
    const bSync2 = await emitAck(B2.socket, 'sync', {});
    assert.strictEqual(bSync2.friends[0].unread, 0);
    ok('unread clears once seen');

    const noConsent = await emitAck(A.socket, 'call_offer',
      { conversationId: convId, sdp: FAKE_SDP_OFFER });
    assert.strictEqual(noConsent.error, 'consent_required');
    await emitAck(A.socket, 'call_consent', { conversationId: convId, allow: true });
    const oneSide = await emitAck(A.socket, 'call_offer',
      { conversationId: convId, sdp: FAKE_SDP_OFFER });
    assert.strictEqual(oneSide.error, 'consent_required');
    await emitAck(B2.socket, 'call_consent', { conversationId: convId, allow: true });
    const incoming = waitEvent(B2.socket, 'call_incoming');
    const offer = await emitAck(A.socket, 'call_offer',
      { conversationId: convId, sdp: FAKE_SDP_OFFER });
    assert.strictEqual(offer.ok, true);
    assert.strictEqual((await incoming).from, 'blue_sky');
    const answered = waitEvent(A.socket, 'call_answered');
    const ans = await emitAck(B2.socket, 'call_answer',
      { conversationId: convId, sdp: FAKE_SDP_ANSWER });
    assert.strictEqual(ans.ok, true);
    await answered;
    await emitAck(A.socket, 'call_end', { conversationId: convId });
    ok('audio call blocked without mutual consent, works with it');

    const C = await connectAs(cReg.data.token);
    const cReq = await emitAck(C.socket, 'send_request', { id: 'blue_sky' });
    const cAccept = await emitAck(A.socket, 'respond_request',
      { requestId: cReq.request.id, accept: true });
    const convAC = cAccept.conversationId;
    let lastAbuse = null;
    for (let i = 0; i < 3; i++) {
      lastAbuse = await emitAck(C.socket, 'message',
        { conversationId: convAC, text: 'fuck you bitch' });
      assert.strictEqual(lastAbuse.error, 'abuse_blocked');
      assert.strictEqual(lastAbuse.abuse.strike, i + 1);
    }
    assert.strictEqual(lastAbuse.abuse.restricted, true);
    await sleep(200);
    const cSync = await emitAck(C.socket, 'sync', {});
    assert.strictEqual(cSync.restricted, true);
    const cMsg = await emitAck(C.socket, 'message',
      { conversationId: convAC, text: 'hello?' });
    assert.strictEqual(cMsg.error, 'restricted');
    ok('serious abuse blocked + strike each time; 3rd strike auto-restricts');

    const adminHeaders = { 'x-admin-token': ADMIN_TOKEN };
    const reports = (await api('/api/admin/reports', { headers: adminHeaders })).data;
    const autos = reports.reports.filter(
      (r) => r.auto && r.reportedId === 'river_song');
    assert.strictEqual(autos.length, 3);
    const stats = (await api('/api/admin/stats', { headers: adminHeaders })).data;
    assert.strictEqual(stats.users, 3);
    assert.strictEqual(stats.conversations, 2);
    assert.strictEqual(stats.restricted, 1);
    ok('auto-reports in admin inbox; admin stats count users/conversations');

    const helpSent = await emitAck(C.socket, 'help_message',
      { text: 'Sorry, I will not do it again.' });
    assert.strictEqual(helpSent.ok, true);
    const cHelp = waitEvent(C.socket, 'help_message');
    const replyRes = await api('/api/admin/appeals/reply', {
      method: 'POST', headers: adminHeaders,
      body: JSON.stringify({ userId: 'river_song', text: 'OK, one more chance.' }),
    });
    assert.strictEqual(replyRes.data.ok, true);
    assert.strictEqual((await cHelp).text, 'OK, one more chance.');
    const cUnbanned = waitEvent(C.socket, 'unbanned');
    await api('/api/admin/unban', {
      method: 'POST', headers: adminHeaders,
      body: JSON.stringify({ userId: 'river_song' }),
    });
    await cUnbanned;
    const cMsg2 = await emitAck(C.socket, 'message',
      { conversationId: convAC, text: 'Thank you, I will behave.' });
    assert.strictEqual(cMsg2.ok, true);
    ok('Help Center appeal, admin reply and unban restore chat');

    const blocked = await emitAck(A.socket, 'block', { conversationId: convId });
    assert.strictEqual(blocked.ok, true);
    const bBlockedMsg = await emitAck(B2.socket, 'message',
      { conversationId: convId, text: 'hello?' });
    assert.strictEqual(bBlockedMsg.error, 'blocked');
    const aBlockedMsg = await emitAck(A.socket, 'message',
      { conversationId: convId, text: 'hello?' });
    assert.strictEqual(aBlockedMsg.error, 'blocked');
    const blocks = (await api('/api/admin/blocks', { headers: adminHeaders })).data;
    assert.strictEqual(blocks.blocks.length, 1);
    assert.strictEqual(blocks.blocks[0].blockerId, 'blue_sky');
    await api('/api/admin/blocks/remove', {
      method: 'POST', headers: adminHeaders,
      body: JSON.stringify({ id: blocks.blocks[0].id }),
    });
    const afterUnblock = await emitAck(B2.socket, 'message',
      { conversationId: convId, text: 'We can talk again' });
    assert.strictEqual(afterUnblock.ok, true);
    ok('block stops messaging both ways; admin removal restores it');

    const unfriended = await emitAck(A.socket, 'unfriend',
      { conversationId: convAC });
    assert.strictEqual(unfriended.ok, true);
    const aSync2 = await emitAck(A.socket, 'sync', {});
    assert.ok(!aSync2.friends.some((f) => f.friendId === 'river_song'));
    const cSync2 = await emitAck(C.socket, 'sync', {});
    assert.ok(!cSync2.friends.some((f) => f.friendId === 'blue_sky'));
    const goneMsg = await emitAck(C.socket, 'message',
      { conversationId: convAC, text: 'still there?' });
    assert.strictEqual(goneMsg.error, 'not_found');
    ok('unfriend removes the friendship and conversation for both');

    const friendly = await emitAck(A.socket, 'message', {
      conversationId: convId,
      text: 'Hello! Class was fun, photo pathao please, tumi kemon acho?',
    });
    assert.strictEqual(friendly.ok, true);
    assert.ok(friendly.text.includes('Hello'));
    ok('friendly Bangla/Roman/English message passes untouched');

    console.log(`\nALL ${passed} CHECKS PASSED`);
  } finally {
    for (const s of clients) s.disconnect();
    io.close();
    httpServer.close();
    await db.close();
  }
}

main().catch((e) => {
  console.error('TEST FAILED:', e);
  process.exit(1);
});
