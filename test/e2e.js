'use strict';
/**
 * End-to-end tests for Soulmate's two-option model with real Socket.IO
 * clients against the real server (SQLite in-memory storage):
 *  1) Direct Live Chat — auto-pairing, waiting, Next, block/no-rematch.
 *  2) Search UID — anyone with the SAME UID joins one persistent
 *     group chat (up to 20); history never lost. Calls need exactly 2.
 * Run: npm test
 */
const assert = require('assert');
const { io: clientIo } = require('socket.io-client');
const { createServer } = require('../src/server');

const ADMIN_TOKEN = 'test-session-secret';
const ADMIN_USERNAME = 'owner';
const ADMIN_PASSWORD = 'correct-horse-42';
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
let deviceSeq = 0;
const newDeviceToken = () =>
  'device-token-' + (++deviceSeq) + '-' + 'x'.repeat(24);

async function main() {
  const { httpServer, io, db } = createServer({
    adminToken: ADMIN_TOKEN, adminUsername: ADMIN_USERNAME,
    adminPassword: ADMIN_PASSWORD, dbFile: ':memory:',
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
    return { status: res.status, headers: res.headers,
      data: await res.json().catch(() => ({})) };
  }
  let adminCookie = '';
  async function adminLogin(password = ADMIN_PASSWORD, username = ADMIN_USERNAME) {
    const res = await api('/api/admin/login', {
      method: 'POST',
      headers: { 'x-soulmate-admin': '1' },
      body: JSON.stringify({ username, password }),
    });
    const setCookie = res.headers.get('set-cookie') || '';
    if (res.status === 200) adminCookie = setCookie.split(';')[0];
    return { ...res, setCookie };
  }
  async function adminApi(path, opts = {}) {
    if (!adminCookie) {
      const login = await adminLogin();
      assert.strictEqual(login.status, 200, 'admin login works: ' + JSON.stringify(login.data));
      assert.ok(/HttpOnly/i.test(login.setCookie), 'session cookie httpOnly');
      assert.ok(/SameSite=Strict/i.test(login.setCookie), 'session cookie SameSite=Strict');
    }
    return api(path, {
      ...opts,
      headers: { 'x-soulmate-admin': '1', cookie: adminCookie, ...(opts.headers || {}) },
    });
  }
  async function connectDevice(token = newDeviceToken()) {
    const s = newClient();
    await waitEvent(s, 'connect');
    const hello = await emitAck(s, 'hello', { deviceId: token, ageConfirmed: true });
    assert.strictEqual(hello.ok, true, `hello failed: ${JSON.stringify(hello)}`);
    return { socket: s, token, hello };
  }

  try {
    const health = (await api('/api/health')).data;
    assert.strictEqual(health.ok, true);
    assert.strictEqual(health.mode, 'live+uid');
    ok('GET /api/health ok (live+uid mode)');

    const home = await (await fetch(`${base}/`)).text();
    assert.ok(home.includes('Direct Live Chat'), 'option 1 present');
    assert.ok(home.includes('Search UID'), 'option 2 present');
    assert.ok(home.includes('Generate UID'), 'Generate UID visible before entering');
    assert.ok(home.includes('up to 20'), 'group limit explained');
    assert.ok(home.includes('logo-mark'), 'Soulmate logo present');
    assert.ok(home.includes('No sign-up'), 'No sign-up kept');
    assert.ok(!home.includes('status-strip'), 'status strip removed (minimal homepage)');
    assert.ok(home.includes('class="uid-input"'), 'full-width UID input');
    assert.ok(home.includes('Meet someone new. Every next.'), 'v32 tagline');
    assert.ok(home.includes('id="onlineCount"'), 'v32 real online counter element');
    assert.ok(home.includes('ageGateModal') && home.includes('18+'),
      'v32 age gate present');
    assert.ok(home.includes('nextBigBtn') && home.includes('disconnectBtn'),
      'v32 prominent NEXT + Disconnect');
    assert.ok(home.includes('Searching for someone…'), 'searching screen');
    assert.ok(home.includes('https://soulmate-f3ne.onrender.com/og-image.png'),
      'absolute og:image URL');
    const pubStats = (await api('/api/stats')).data;
    assert.strictEqual(typeof pubStats.online, 'number',
      'public stats carry REAL online count');
    const ogRes = await fetch(`${base}/og-image.png`);
    assert.strictEqual(ogRes.status, 200, 'og-image route 200');
    assert.ok(/image\/png/.test(ogRes.headers.get('content-type') || ''),
      'og-image content-type png');
    const ogBytes = Buffer.from(await ogRes.arrayBuffer());
    assert.ok(ogBytes.length > 1000 &&
      ogBytes[0] === 0x89 && ogBytes[1] === 0x50,
      'og-image PNG magic bytes');
    // PIN-lock inputs use type="password"; no password account wording.
    assert.ok(!/password/i.test(home.replace(/type="password"/g, '')),
      'no password anywhere on homepage (PIN input type aside)');
    assert.ok(!home.includes('Create my ID'), 'no account creation');
    assert.ok(!/[ঀ-৿]/.test(home), 'homepage has no Bengali text (English UI)');
    assert.ok(home.includes('Hind+Siliguri'), 'Bengali chat font loaded');
    assert.ok(home.includes('warningAlert'), 'abuse warning alert present');
    const appJs = await (await fetch(`${base}/app.js`)).text();
    assert.ok(!/password/i.test(appJs), 'no password in client code');
    ok('homepage: exactly two options, Generate UID upfront, no sign-up');

    /* ---------- option 1: direct live chat ---------- */
    const A = await connectDevice();
    const B = await connectDevice();
    assert.ok(A.hello.nickname && B.hello.nickname, 'random pseudonym user IDs');
    assert.strictEqual(A.hello.restricted, false);

    const aJoin = await emitAck(A.socket, 'live_join', {});
    assert.strictEqual(aJoin.state, 'waiting', 'first person waits');
    ok('live: first entrant is in waiting state');

    const aMatchedP = waitEvent(A.socket, 'live_matched');
    const bJoin = await emitAck(B.socket, 'live_join', {});
    assert.strictEqual(bJoin.state, 'matched');
    const aMatched = await aMatchedP;
    assert.strictEqual(aMatched.channelId, bJoin.channelId, 'same live channel');
    assert.strictEqual(bJoin.peerNickname, A.hello.nickname);
    assert.strictEqual(aMatched.peerNickname, B.hello.nickname);
    const liveId = bJoin.channelId;
    ok('live: second entrant auto-connects one-to-one, pseudonyms shown');

    const bMsgP = waitEvent(B.socket, 'message');
    const aSend = await emitAck(A.socket, 'message',
      { channelId: liveId, text: 'হ্যালো! কেমন আছো?' });
    assert.strictEqual(aSend.ok, true);
    const bMsg = await bMsgP;
    assert.strictEqual(bMsg.text, 'হ্যালো! কেমন আছো?', 'Bangla message intact');
    assert.strictEqual(bMsg.mine, false);
    const aMsgP = waitEvent(A.socket, 'message');
    const bSend = await emitAck(B.socket, 'message',
      { channelId: liveId, text: 'ভালো আছি!', replyTo: { id: bMsg.id } });
    assert.strictEqual(bSend.ok, true);
    const aMsg = await aMsgP;
    assert.strictEqual(aMsg.replyTo.id, bMsg.id, 'reply quotes original');
    assert.strictEqual(aMsg.replyTo.from, 'me', 'quote sender relative to recipient');
    ok('live: messages both ways, Bangla, reply/quote');

    const aReactP = waitEvent(A.socket, 'reaction');
    const react = await emitAck(B.socket, 'reaction',
      { channelId: liveId, messageId: bMsg.id, emoji: '❤️' });
    assert.strictEqual(react.ok, true);
    assert.strictEqual((await aReactP).emoji, '❤️');
    const aSeenP = waitEvent(A.socket, 'seen');
    const seen = await emitAck(B.socket, 'seen',
      { channelId: liveId, messageId: bMsg.id });
    assert.strictEqual(seen.ok, true);
    assert.strictEqual((await aSeenP).messageId, bMsg.id);
    ok('live: reaction + Seen delivered');

    const bImgP = waitEvent(B.socket, 'image');
    const imgSend = await emitAck(A.socket, 'image',
      { channelId: liveId, data: PNG });
    assert.strictEqual(imgSend.ok, true);
    assert.ok(Buffer.from((await bImgP).data).equals(PNG));
    const fakeImg = await emitAck(A.socket, 'image',
      { channelId: liveId, data: Buffer.from('not an image at all......') });
    assert.strictEqual(fakeImg.ok, false, 'fake image rejected');
    const bVoiceP = waitEvent(B.socket, 'voice');
    const voiceSend = await emitAck(A.socket, 'voice',
      { channelId: liveId, data: WEBM, duration: 3 });
    assert.strictEqual(voiceSend.ok, true);
    assert.strictEqual((await bVoiceP).duration, 3);
    ok('live: image + voice relayed, fake media rejected');

    // Call consent: neither allowed -> offer never reaches peer.
    let incoming = null;
    B.socket.once('call_incoming', (d) => { incoming = d; });
    const earlyOffer = await emitAck(A.socket, 'call_offer',
      { channelId: liveId, sdp: FAKE_SDP_OFFER });
    assert.strictEqual(earlyOffer.ok, false);
    assert.strictEqual(earlyOffer.error, 'consent_required');
    await sleep(150);
    assert.strictEqual(incoming, null, 'call did not reach peer without consent');
    await emitAck(A.socket, 'call_consent', { channelId: liveId, allow: true });
    const stillNo = await emitAck(A.socket, 'call_offer',
      { channelId: liveId, sdp: FAKE_SDP_OFFER });
    assert.strictEqual(stillNo.error, 'consent_required', 'one-sided consent is not enough');
    const aConsentP = waitEvent(A.socket, 'call_consent_state');
    await emitAck(B.socket, 'call_consent', { channelId: liveId, allow: true });
    assert.strictEqual((await aConsentP).both, true);
    const bIncomingP = waitEvent(B.socket, 'call_incoming');
    const offer = await emitAck(A.socket, 'call_offer',
      { channelId: liveId, sdp: FAKE_SDP_OFFER });
    assert.strictEqual(offer.ok, true);
    assert.strictEqual((await bIncomingP).sdp.sdp, FAKE_SDP_OFFER.sdp);
    const aAnsweredP = waitEvent(A.socket, 'call_answered');
    const answer = await emitAck(B.socket, 'call_answer',
      { channelId: liveId, sdp: FAKE_SDP_ANSWER });
    assert.strictEqual(answer.ok, true);
    await aAnsweredP;
    const bIceP = waitEvent(B.socket, 'call_ice');
    await emitAck(A.socket, 'call_ice',
      { channelId: liveId, candidate: { candidate: 'candidate:1' } });
    await bIceP;
    const bEndedP = waitEvent(B.socket, 'call_ended');
    await emitAck(A.socket, 'call_end', { channelId: liveId });
    await bEndedP;
    ok('live: mutual-consent audio call enforced (offer/answer/ICE/end)');

    // Next: B leaves A, waits; C enters and matches B.
    const aLeftP = waitEvent(A.socket, 'partner_left');
    const bNext = await emitAck(B.socket, 'live_next', {});
    assert.strictEqual(bNext.state, 'waiting');
    await aLeftP;
    const C = await connectDevice();
    const bMatched2P = waitEvent(B.socket, 'live_matched');
    const cJoin = await emitAck(C.socket, 'live_join', {});
    assert.strictEqual(cJoin.state, 'matched');
    const bMatched2 = await bMatched2P;
    assert.strictEqual(bMatched2.channelId, cJoin.channelId);
    assert.notStrictEqual(cJoin.channelId, liveId);
    ok('live: Next disconnects partner and rematches with next entrant');

    // Block in live: disconnect + never rematch that device pair.
    const bLeftP = waitEvent(B.socket, 'partner_left');
    const cBlock = await emitAck(C.socket, 'block',
      { channelId: cJoin.channelId });
    assert.strictEqual(cBlock.ok, true);
    assert.strictEqual(cBlock.disconnected, true);
    await bLeftP;
    const bRejoin = await emitAck(B.socket, 'live_join', {});
    assert.strictEqual(bRejoin.state, 'waiting');
    const cRejoin = await emitAck(C.socket, 'live_join', {});
    assert.strictEqual(cRejoin.state, 'waiting',
      'blocked pair is never rematched (both keep waiting)');
    const D = await connectDevice();
    const bMatched3P = waitEvent(B.socket, 'live_matched');
    const dJoin = await emitAck(D.socket, 'live_join', {});
    assert.strictEqual(dJoin.state, 'matched', 'D matches B, skipping blocked C');
    await bMatched3P;
    await emitAck(B.socket, 'live_leave', {});
    await emitAck(D.socket, 'live_leave', {});
    await emitAck(C.socket, 'live_leave', {});
    await emitAck(A.socket, 'live_leave', {});
    ok('live: block disconnects and prevents rematch of that pair');

    /* ---------- option 2: shared-UID room ---------- */
    const gen = await emitAck(A.socket, 'generate_uid', {});
    assert.strictEqual(gen.ok, true);
    assert.match(gen.uid, /^[a-z]+-[a-z]+-\d{4}$/, 'generated UID format');
    const uid = gen.uid;
    ok('UID: Generate UID returns shareable word-word-1234 UID');

    const aRoom = await emitAck(A.socket, 'room_join', { uid });
    assert.strictEqual(aRoom.ok, true);
    assert.strictEqual(aRoom.side, 'a');
    assert.strictEqual(aRoom.peerJoined, false, 'waiting for the other person');
    assert.deepStrictEqual(aRoom.messages, []);
    const roomId = aRoom.channelId;
    const aRoomMsg = await emitAck(A.socket, 'message',
      { channelId: roomId, text: 'আমি এসে গেছি, তুমি একই UID দিয়ে ঢোকো।' });
    assert.strictEqual(aRoomMsg.ok, true);
    assert.strictEqual(aRoomMsg.delivered, false, 'stored while partner away');
    ok('UID room: first person enters with UID, message stored offline');

    const aPeerJoinedP = waitEvent(A.socket, 'room_member_joined');
    const bRoom = await emitAck(B.socket, 'room_join', { uid: uid.toUpperCase() });
    assert.strictEqual(bRoom.ok, true, 'same UID (any case) enters same room');
    assert.strictEqual(bRoom.side, 'b');
    assert.strictEqual(bRoom.channelId, roomId);
    assert.strictEqual(bRoom.messages.length, 1, 'history waiting for partner');
    assert.strictEqual(bRoom.messages[0].mine, false);
    assert.strictEqual(bRoom.memberCount, 2);
    assert.strictEqual(bRoom.maxMembers, 20);
    const joinedEvt = await aPeerJoinedP;
    assert.strictEqual(joinedEvt.nickname, B.hello.nickname, 'join event names the member');
    assert.strictEqual(joinedEvt.memberCount, 2);
    ok('UID room: second person with SAME UID lands in same chat + history');

    const aRoomMsgP = waitEvent(A.socket, 'message');
    const bRoomSend = await emitAck(B.socket, 'message', {
      channelId: roomId, text: 'পেয়ে গেছি!',
      replyTo: { id: bRoom.messages[0].id },
    });
    assert.strictEqual(bRoomSend.ok, true);
    const aGot = await aRoomMsgP;
    assert.strictEqual(aGot.replyTo.snippet.includes('আমি এসে গেছি'), true);
    const aRoomReactP = waitEvent(A.socket, 'reaction');
    await emitAck(B.socket, 'reaction',
      { channelId: roomId, messageId: bRoom.messages[0].id, emoji: '👍' });
    assert.strictEqual((await aRoomReactP).emoji, '👍');
    const aRoomSeenP = waitEvent(A.socket, 'seen');
    await emitAck(B.socket, 'seen',
      { channelId: roomId, messageId: bRoom.messages[0].id });
    assert.strictEqual((await aRoomSeenP).messageId, bRoom.messages[0].id);
    const bRoomImgP = waitEvent(B.socket, 'image');
    await emitAck(A.socket, 'image', { channelId: roomId, data: PNG });
    await bRoomImgP;
    const aRoomVoiceP = waitEvent(A.socket, 'voice');
    await emitAck(B.socket, 'voice',
      { channelId: roomId, data: WEBM, duration: 5 });
    assert.strictEqual((await aRoomVoiceP).duration, 5);
    ok('UID room: message/reply/reaction/Seen/image/voice both ways');

    // Call consent in room.
    const roomEarlyOffer = await emitAck(A.socket, 'call_offer',
      { channelId: roomId, sdp: FAKE_SDP_OFFER });
    assert.strictEqual(roomEarlyOffer.error, 'consent_required');
    await emitAck(A.socket, 'call_consent', { channelId: roomId, allow: true });
    const roomOneSide = await emitAck(A.socket, 'call_offer',
      { channelId: roomId, sdp: FAKE_SDP_OFFER });
    assert.strictEqual(roomOneSide.error, 'consent_required',
      'one-side consent cannot call in UID room');
    const aRoomConsentP = waitEvent(A.socket, 'call_consent_state');
    await emitAck(B.socket, 'call_consent', { channelId: roomId, allow: true });
    assert.strictEqual((await aRoomConsentP).both, true,
      'both consent state reaches peer in UID room');
    const bRoomIncomingP = waitEvent(B.socket, 'call_incoming');
    const roomOffer = await emitAck(A.socket, 'call_offer',
      { channelId: roomId, sdp: FAKE_SDP_OFFER });
    assert.strictEqual(roomOffer.ok, true);
    await bRoomIncomingP;
    const aRoomAnsweredP = waitEvent(A.socket, 'call_answered');
    await emitAck(B.socket, 'call_answer',
      { channelId: roomId, sdp: FAKE_SDP_ANSWER });
    await aRoomAnsweredP;
    const bRoomIceP = waitEvent(B.socket, 'call_ice');
    await emitAck(A.socket, 'call_ice',
      { channelId: roomId, candidate: { candidate: 'candidate:room-a' } });
    assert.strictEqual((await bRoomIceP).candidate.candidate, 'candidate:room-a');
    const aRoomIceP = waitEvent(A.socket, 'call_ice');
    await emitAck(B.socket, 'call_ice',
      { channelId: roomId, candidate: { candidate: 'candidate:room-b' } });
    assert.strictEqual((await aRoomIceP).candidate.candidate, 'candidate:room-b');
    await emitAck(B.socket, 'call_end', { channelId: roomId });
    ok('UID room: mutual-consent audio call enforced');

    /* Incoming call must ring even when callee is NOT in the chat
       (homepage), with Accept/Reject working from there. This is the
       owner's "no Receive/Cancel option appears" bug. */
    await emitAck(B.socket, 'room_leave', {}); // B back on homepage
    const bHomeIncomingP = waitEvent(B.socket, 'call_incoming');
    const homeOffer = await emitAck(A.socket, 'call_offer',
      { channelId: roomId, sdp: FAKE_SDP_OFFER });
    assert.strictEqual(homeOffer.ok, true);
    assert.strictEqual(homeOffer.ringing, true);
    const homeIncoming = await bHomeIncomingP;
    assert.strictEqual(homeIncoming.channelId, roomId);
    assert.strictEqual(homeIncoming.mode, 'room');
    assert.strictEqual(homeIncoming.uid, uid);
    // Caller ICE arrives before callee re-enters: must still deliver.
    const bHomeIceP = waitEvent(B.socket, 'call_ice');
    const homeIce = await emitAck(A.socket, 'call_ice',
      { channelId: roomId, candidate: { candidate: 'candidate:home' } });
    assert.strictEqual(homeIce.ok, true, 'ICE accepted while callee on homepage');
    assert.strictEqual((await bHomeIceP).candidate.candidate, 'candidate:home');
    // Reject from homepage reaches caller.
    const aDeclinedP = waitEvent(A.socket, 'call_declined');
    const homeDecline = await emitAck(B.socket, 'call_decline',
      { channelId: roomId });
    assert.strictEqual(homeDecline.ok, true, 'decline works from homepage');
    await aDeclinedP;
    ok('call: rings on homepage, ICE + Reject work outside the chat');

    // Accept from homepage: rejoin channel first, then answer.
    const bHomeIncoming2P = waitEvent(B.socket, 'call_incoming');
    await emitAck(A.socket, 'call_offer',
      { channelId: roomId, sdp: FAKE_SDP_OFFER });
    await bHomeIncoming2P;
    const rejoin = await emitAck(B.socket, 'call_rejoin',
      { channelId: roomId });
    assert.strictEqual(rejoin.ok, true, 'call_rejoin from homepage');
    assert.strictEqual(rejoin.channelId, roomId);
    assert.strictEqual(rejoin.mode, 'room');
    assert.ok(rejoin.messages.length >= 4, 'rejoin restores chat history');
    const aHomeAnsweredP = waitEvent(A.socket, 'call_answered');
    const homeAnswer = await emitAck(B.socket, 'call_answer',
      { channelId: roomId, sdp: FAKE_SDP_ANSWER });
    assert.strictEqual(homeAnswer.ok, true);
    await aHomeAnsweredP;
    await emitAck(A.socket, 'call_end', { channelId: roomId });
    ok('call: Accept from homepage rejoins UID chat then answers');

    // Caller cancels while ringing: callee (homepage) gets call_ended
    // so the banner dismisses instead of ringing forever.
    await emitAck(B.socket, 'room_leave', {});
    const bRingP = waitEvent(B.socket, 'call_incoming');
    await emitAck(A.socket, 'call_offer',
      { channelId: roomId, sdp: FAKE_SDP_OFFER });
    await bRingP;
    const bDismissP = waitEvent(B.socket, 'call_ended');
    await emitAck(A.socket, 'call_end', { channelId: roomId });
    assert.strictEqual((await bDismissP).channelId, roomId);
    ok('call: caller cancel dismisses ringing banner on homepage');

    // Callee reconnects (new socket, same device, homepage): the call
    // must be delivered to the NEW socket, not a stale socket id.
    B.socket.disconnect();
    await sleep(150);
    const B2 = await connectDevice(B.token);
    const b2IncomingP = waitEvent(B2.socket, 'call_incoming');
    const reconOffer = await emitAck(A.socket, 'call_offer',
      { channelId: roomId, sdp: FAKE_SDP_OFFER });
    assert.strictEqual(reconOffer.ok, true,
      'offer after callee reconnect: ' + JSON.stringify(reconOffer));
    assert.strictEqual((await b2IncomingP).channelId, roomId,
      'incoming delivered to reconnected socket');
    const aReconDeclinedP = waitEvent(A.socket, 'call_declined');
    await emitAck(B2.socket, 'call_decline', { channelId: roomId });
    await aReconDeclinedP;
    // Put B back in the room for the checks that follow.
    const bBack = await emitAck(B2.socket, 'room_join', { uid });
    assert.strictEqual(bBack.ok, true);
    B.socket = B2.socket;
    ok('call: delivery reaches callee after reconnect (no stale socket)');

    // History persists across disconnect + re-entry on same device.
    A.socket.disconnect();
    await sleep(120);
    const A2 = await connectDevice(A.token);
    assert.strictEqual(A2.hello.nickname, A.hello.nickname, 'same device, same ID');
    const aRoom2 = await emitAck(A2.socket, 'room_join', { uid });
    assert.strictEqual(aRoom2.ok, true);
    assert.strictEqual(aRoom2.side, 'a', 'resumes own side');
    assert.strictEqual(aRoom2.messages.length, 4, 'full history reloads');
    const imgInHistory = aRoom2.messages.find((m) => m.kind === 'image');
    assert.ok(imgInHistory && Buffer.from(imgInHistory.data).equals(PNG),
      'image history reloads complete');
    const voiceInHistory = aRoom2.messages.find((m) => m.kind === 'voice');
    assert.ok(voiceInHistory && voiceInHistory.duration === 5);
    assert.strictEqual(aRoom2.messages[0].reactions.peer, '👍',
      'reactions persist');
    assert.ok(aRoom2.peerSeenMessageId, 'Seen state persists');
    assert.strictEqual(aRoom2.consent.both, true, 'call consent persists');
    ok('UID room: re-entering same UID restores side + full history, never lost');

    // Invalid UID rejected clearly.
    const badUid = await emitAck(C.socket, 'room_join', { uid: 'x!' });
    assert.strictEqual(badUid.ok, false);
    assert.strictEqual(badUid.error, 'invalid_uid');
    ok('UID room: invalid UID rejected with clear error');


    /* ---------- UID group chat: 3rd/4th join, broadcast, limit ---------- */
    const groupUid = 'group-test-7777';
    const G = await connectDevice();
    const H = await connectDevice();
    const cGroup = await emitAck(C.socket, 'room_join', { uid: groupUid });
    const cDJoinP = waitEvent(C.socket, 'room_member_joined');
    const dGroup = await emitAck(D.socket, 'room_join', { uid: groupUid });
    await cDJoinP; // drain D's join event before listening for G's
    assert.strictEqual(dGroup.memberCount, 2, 'starts as 2-person UID chat');
    const cJoinEvtP = waitEvent(C.socket, 'room_member_joined');
    const gGroup = await emitAck(G.socket, 'room_join', { uid: groupUid });
    assert.strictEqual(gGroup.ok, true, 'third device CAN join now');
    assert.strictEqual(gGroup.memberCount, 3);
    assert.strictEqual(gGroup.isGroup, true);
    assert.strictEqual((await cJoinEvtP).nickname, G.hello.nickname, '"X joined" event');
    const hGroup = await emitAck(H.socket, 'room_join', { uid: groupUid });
    assert.strictEqual(hGroup.ok, true, 'fourth device CAN join');
    assert.strictEqual(hGroup.memberCount, 4);
    assert.strictEqual(hGroup.members.length, 4, 'member list for header');
    assert.ok(hGroup.onlineCount >= 4, 'online count for header');
    const groupId = hGroup.channelId;
    ok('group: 3rd and 4th devices join the same UID group');

    const dGroupMsgP = waitEvent(D.socket, 'message');
    const gGroupMsgP = waitEvent(G.socket, 'message');
    const hGroupMsgP = waitEvent(H.socket, 'message');
    const cGroupSend = await emitAck(C.socket, 'message',
      { channelId: groupId, text: 'hello group' });
    assert.strictEqual(cGroupSend.ok, true);
    for (const p of [dGroupMsgP, gGroupMsgP, hGroupMsgP]) {
      const m = await p;
      assert.strictEqual(m.text, 'hello group', 'group message reaches all');
      assert.strictEqual(m.fromNickname, C.hello.nickname, 'sender name on group message');
      assert.strictEqual(m.fromSlot, cGroup.side, 'sender slot on group message');
    }
    const cTypingP = waitEvent(C.socket, 'typing');
    D.socket.emit('typing', { channelId: groupId, isTyping: true });
    const typingEvt = await cTypingP;
    assert.strictEqual(typingEvt.nickname, D.hello.nickname, 'typing shows who');
    const cSeenP = waitEvent(C.socket, 'seen');
    await emitAck(G.socket, 'seen', { channelId: groupId, messageId: cGroupSend.id });
    const seenEvt = await cSeenP;
    assert.strictEqual(seenEvt.nickname, G.hello.nickname, 'seen shows who (seen-by)');
    const cReactP = waitEvent(C.socket, 'reaction');
    const gReactP = waitEvent(G.socket, 'reaction');
    await emitAck(H.socket, 'reaction',
      { channelId: groupId, messageId: cGroupSend.id, emoji: '😂' });
    assert.strictEqual((await cReactP).nickname, H.hello.nickname);
    await gReactP;
    const dGroupImgP = waitEvent(D.socket, 'image');
    const hGroupImgP = waitEvent(H.socket, 'image');
    await emitAck(G.socket, 'image', { channelId: groupId, data: PNG });
    await dGroupImgP; await hGroupImgP;
    const abuseGroup = await emitAck(H.socket, 'message',
      { channelId: groupId, text: 'fuck you bitch' });
    assert.strictEqual(abuseGroup.error, 'abuse_blocked', 'abuse warning works in group');
    ok('group: broadcast + sender names + typing/seen/reaction/image/abuse');

    const groupConsent = await emitAck(C.socket, 'call_consent',
      { channelId: groupId, allow: true });
    assert.strictEqual(groupConsent.ok, false);
    assert.strictEqual(groupConsent.error, 'group_call');
    assert.strictEqual(groupConsent.message, 'Audio calls work in 2-person chats.');
    const groupOffer = await emitAck(C.socket, 'call_offer',
      { channelId: groupId, sdp: FAKE_SDP_OFFER });
    assert.strictEqual(groupOffer.error, 'group_call', 'no call in >2 group');
    ok('group: audio call explains 2-person only (2-person call untouched)');

    // Group report targets one member; pair hidden, group carries on.
    const hBlockedP = waitEvent(H.socket, 'blocked_state');
    const groupReport = await emitAck(G.socket, 'report',
      { channelId: groupId, reason: 'spam', targetSlot: hGroup.side });
    assert.strictEqual(groupReport.ok, true);
    assert.strictEqual(groupReport.group, true);
    assert.strictEqual(groupReport.targetNickname, H.hello.nickname);
    assert.strictEqual((await hBlockedP).group, true);
    let gGotH = null;
    G.socket.once('message', (m) => { gGotH = m; });
    const cGotHP = waitEvent(C.socket, 'message');
    const hSend = await emitAck(H.socket, 'message',
      { channelId: groupId, text: 'still here group' });
    assert.strictEqual(hSend.ok, true, 'blocked member can still talk to group');
    assert.strictEqual((await cGotHP).text, 'still here group');
    await sleep(200);
    assert.strictEqual(gGotH, null, 'reporter does not receive blocked member');
    ok('group: report/block hides one pair, group keeps chatting');

    // 20-member limit: fill a room, 21st distinct device rejected.
    const fullUid = 'full-group-2020';
    const fillers = [];
    for (let i = 0; i < 20; i++) {
      const dev = await connectDevice();
      fillers.push(dev);
      const joined = await emitAck(dev.socket, 'room_join', { uid: fullUid });
      assert.strictEqual(joined.ok, true, 'member ' + (i + 1) + ' joins');
      assert.strictEqual(joined.memberCount, i + 1);
    }
    const extra = await connectDevice();
    const rejected = await emitAck(extra.socket, 'room_join', { uid: fullUid });
    assert.strictEqual(rejected.ok, false);
    assert.strictEqual(rejected.error, 'room_full');
    assert.strictEqual(rejected.message, 'This group is full (20 people).');
    const rejoinFull = await emitAck(fillers[0].socket, 'room_join', { uid: fullUid });
    assert.strictEqual(rejoinFull.ok, true, 'existing member re-enters full group');
    assert.strictEqual(rejoinFull.memberCount, 20);
    ok('group: 20 limit enforced, 21st rejected, member re-entry ok');
    for (const dev of [...fillers, extra]) dev.socket.disconnect();
    await sleep(150);

    /* ---------- sticker / GIF / video message ---------- */
    const P = await connectDevice();
    const Q = await connectDevice();
    const featUid = 'features-room-14';
    await emitAck(P.socket, 'room_join', { uid: featUid });
    const qJoin = await emitAck(Q.socket, 'room_join', { uid: featUid });
    const featId = qJoin.channelId;
    const qStickerP = waitEvent(Q.socket, 'message');
    const stickerSend = await emitAck(P.socket, 'sticker',
      { channelId: featId, kind: 'sticker', stickerId: 'heart' });
    assert.strictEqual(stickerSend.ok, true);
    const qSticker = await qStickerP;
    assert.strictEqual(qSticker.kind, 'sticker');
    assert.strictEqual(qSticker.meta.stickerId, 'heart');
    const qGifP = waitEvent(Q.socket, 'message');
    const gifSend = await emitAck(P.socket, 'sticker',
      { channelId: featId, kind: 'gif', stickerId: 'hearts' });
    assert.strictEqual(gifSend.ok, true);
    assert.strictEqual((await qGifP).kind, 'gif');
    const badSticker = await emitAck(P.socket, 'sticker',
      { channelId: featId, kind: 'sticker', stickerId: 'not-real' });
    assert.strictEqual(badSticker.error, 'invalid_sticker');
    ok('UID group: sticker + GIF broadcast, invalid sticker rejected');

    const VIDEO_WEBM = Buffer.concat([
      Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(2048, 7)]);
    const qVideoP = waitEvent(Q.socket, 'video');
    const videoSend = await emitAck(P.socket, 'video',
      { channelId: featId, data: VIDEO_WEBM, duration: 12 });
    assert.strictEqual(videoSend.ok, true, 'video message accepted');
    const qVideo = await qVideoP;
    assert.strictEqual(qVideo.kind, 'video');
    assert.strictEqual(qVideo.mime, 'video/webm');
    assert.strictEqual(qVideo.duration, 12);
    assert.ok(Buffer.from(qVideo.data).equals(VIDEO_WEBM), 'video bytes broadcast');
    assert.ok(qVideo.fromNickname, 'video carries sender name (group)');
    const fakeVideo = await emitAck(P.socket, 'video',
      { channelId: featId, data: Buffer.from('not a video at all....'), duration: 5 });
    assert.strictEqual(fakeVideo.error, 'invalid_type', 'fake video rejected');
    const longVideo = await emitAck(P.socket, 'video',
      { channelId: featId, data: VIDEO_WEBM, duration: 90 });
    assert.strictEqual(longVideo.error, 'invalid_duration', 'over-60s video rejected');
    const qRejoin = await emitAck(Q.socket, 'room_join', { uid: featUid });
    const histVideo = qRejoin.messages.find((m) => m.id === videoSend.id);
    assert.ok(histVideo && histVideo.kind === 'video' && histVideo.data &&
      histVideo.duration === 12, 'history: video message persisted');
    assert.ok(qRejoin.messages.some((m) => m.kind === 'sticker') &&
      qRejoin.messages.some((m) => m.kind === 'gif'),
      'history: sticker/GIF persisted');
    ok('UID group: video message broadcast, validated, persisted');
    P.socket.disconnect(); Q.socket.disconnect();
    await sleep(150);

    // Live chat: sticker + video message too.
    const R = await connectDevice();
    const S = await connectDevice();
    await emitAck(R.socket, 'live_join', {});
    const rMatchedP = waitEvent(R.socket, 'live_matched');
    const sJoin = await emitAck(S.socket, 'live_join', {});
    const rMatched = await rMatchedP;
    const sStickerP = waitEvent(S.socket, 'message');
    await emitAck(R.socket, 'sticker',
      { channelId: rMatched.channelId, kind: 'gif', stickerId: 'laughing' });
    assert.strictEqual((await sStickerP).kind, 'gif');
    const MP4 = Buffer.concat([
      Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(1024, 3)]);
    const sVideoP = waitEvent(S.socket, 'video');
    const liveVideo = await emitAck(R.socket, 'video',
      { channelId: rMatched.channelId, data: MP4, duration: 8 });
    assert.strictEqual(liveVideo.ok, true);
    const sVideo = await sVideoP;
    assert.strictEqual(sVideo.kind, 'video');
    assert.strictEqual(sVideo.mime, 'video/mp4', 'Safari MP4 video accepted');
    assert.strictEqual(sVideo.duration, 8);
    ok('live: GIF + video message');
    R.socket.disconnect(); S.socket.disconnect();
    await sleep(150);

    /* ---------- admin: stats, rooms, member reset ---------- */
    const stats = (await adminApi('/api/admin/stats')).data;
    assert.ok(stats.rooms >= 1, 'stats count rooms');
    assert.ok(typeof stats.liveOnline === 'number', 'stats count live online');
    assert.ok(stats.devices >= 4, 'stats count devices');
    const rooms = (await adminApi('/api/admin/rooms')).data.rooms;
    const roomRow = rooms.find((r) => r.uid === uid);
    assert.ok(roomRow, 'room listed for admin');
    assert.strictEqual(roomRow.memberCount, 2);
    assert.strictEqual(roomRow.maxMembers, 20, 'admin sees max 20');
    assert.strictEqual(roomRow.messageCount, 4);
    ok('admin: stats (rooms/live/devices) + room list');

    const reset = await adminApi('/api/admin/rooms/reset-members', {
      method: 'POST', body: JSON.stringify({ uid }),
    });
    assert.strictEqual(reset.data.ok, true);
    assert.strictEqual(reset.data.resetMembers, 2);
    const cRoom2 = await emitAck(C.socket, 'room_join', { uid });
    assert.strictEqual(cRoom2.ok, true, 'new device can claim after reset');
    assert.strictEqual(cRoom2.side, 'a');
    assert.ok(cRoom2.messages.length >= 2, 'history kept after reset (blocked sender hidden)');
    const dRoom2 = await emitAck(D.socket, 'room_join', { uid });
    assert.strictEqual(dRoom2.ok, true);
    assert.strictEqual(dRoom2.side, 'b');
    const aRoom3 = await emitAck(A2.socket, 'room_join', { uid });
    assert.strictEqual(aRoom3.ok, true, 'third device now joins as group member');
    assert.strictEqual(aRoom3.memberCount, 3);
    assert.strictEqual(aRoom3.isGroup, true);
    assert.strictEqual(aRoom3.messages.length, 4, 'history kept for group member');
    ok('admin: member reset keeps history; room grows into a group');
    // Reset again so the report check below is a clean 2-person room.
    const reset2 = await adminApi('/api/admin/rooms/reset-members', {
      method: 'POST', body: JSON.stringify({ uid }),
    });
    assert.strictEqual(reset2.data.resetMembers, 3);
    const cRoom3 = await emitAck(C.socket, 'room_join', { uid });
    const dRoom3 = await emitAck(D.socket, 'room_join', { uid });
    assert.strictEqual(cRoom3.ok && dRoom3.ok, true);
    assert.strictEqual(dRoom3.memberCount, 2);

    // Report in UID room -> admin report + block stops messaging.
    const dBlockedP = waitEvent(D.socket, 'blocked_state');
    const report = await emitAck(C.socket, 'report',
      { channelId: roomId, reason: 'abuse' });
    assert.strictEqual(report.ok, true);
    assert.strictEqual((await dBlockedP).blocked, true);
    const dMsgAfterBlock = await emitAck(D.socket, 'message',
      { channelId: roomId, text: 'hello?' });
    assert.strictEqual(dMsgAfterBlock.ok, false);
    assert.strictEqual(dMsgAfterBlock.error, 'blocked');
    const reports1 = (await adminApi('/api/admin/reports')).data.reports;
    assert.ok(reports1.some((r) => r.id === report.reportId && r.uid === uid),
      'room report reaches admin with UID');
    ok('UID room: report reaches admin and blocks messaging');

    /* ---------- abuse: warning, auto-report, restriction, appeal ---------- */
    const E = await connectDevice();
    const F = await connectDevice();
    await emitAck(E.socket, 'live_join', {});
    const eMatchedP = waitEvent(E.socket, 'live_matched');
    const fJoin = await emitAck(F.socket, 'live_join', {});
    assert.strictEqual(fJoin.state, 'matched');
    const eMatched = await eMatchedP;
    let lastAbuse = null;
    for (let i = 0; i < 3; i++) {
      lastAbuse = await emitAck(E.socket, 'message',
        { channelId: eMatched.channelId, text: 'fuck you bitch' });
      assert.strictEqual(lastAbuse.error, 'abuse_blocked');
      assert.strictEqual(lastAbuse.abuse.strike, i + 1);
    }
    assert.strictEqual(lastAbuse.abuse.restricted, true);
    await sleep(200); // restriction applies
    const eRejoin = await emitAck(E.socket, 'live_join', {});
    assert.strictEqual(eRejoin.ok, false);
    assert.strictEqual(eRejoin.error, 'restricted');
    const eRoomJoin = await emitAck(E.socket, 'room_join', { uid: 'some-uid-1234' });
    assert.strictEqual(eRoomJoin.error, 'restricted');
    const reports2 = (await adminApi('/api/admin/reports')).data.reports;
    const autoReports = reports2.filter((r) => r.auto);
    assert.ok(autoReports.length >= 3, 'auto-reports filed for each strike');
    ok('abuse: serious blocked + strike + auto-report; 3rd restricts device');

    const helpSend = await emitAck(E.socket, 'help_message',
      { text: 'Sorry, I will not do it again. Please unban me.' });
    assert.strictEqual(helpSend.ok, true);
    const appeals = (await adminApi('/api/admin/appeals')).data.appeals;
    assert.strictEqual(appeals.length, 1);
    const appealId = appeals[0].userId;
    const eHelpP = waitEvent(E.socket, 'help_message');
    const reply = await adminApi('/api/admin/appeals/reply', {
      method: 'POST',
      body: JSON.stringify({ userId: appealId, text: 'OK, access restored.' }),
    });
    assert.strictEqual(reply.data.ok, true);
    assert.strictEqual((await eHelpP).text, 'OK, access restored.');
    const eUnbannedP = waitEvent(E.socket, 'unbanned');
    const unban = await adminApi('/api/admin/unban', {
      method: 'POST', body: JSON.stringify({ userId: appealId }),
    });
    assert.strictEqual(unban.data.ok, true);
    await eUnbannedP;
    const eJoinAgain = await emitAck(E.socket, 'live_join', {});
    assert.strictEqual(eJoinAgain.ok, true, 'can chat again after unban');
    await emitAck(E.socket, 'live_leave', {});
    await emitAck(F.socket, 'live_leave', {});
    ok('Help Center: appeal, admin reply, unban restores chat');

    /* ---------- protocol: recording/ticks/edit/delete/star/pin/
       forward/rename/recent/caption (UID room) ---------- */
    const U = await connectDevice();
    const V = await connectDevice();
    const protoUid = 'protocol-room-99';
    const uJoin = await emitAck(U.socket, 'room_join', { uid: protoUid });
    const vJoin = await emitAck(V.socket, 'room_join', { uid: protoUid });
    const protoId = uJoin.channelId;
    assert.strictEqual(vJoin.chatName, null);
    assert.strictEqual(vJoin.pinned, null);
    assert.deepStrictEqual(vJoin.starredIds, []);
    assert.strictEqual(vJoin.unreadCount, 0);
    assert.strictEqual(vJoin.mySeenMessageId, null);

    const vRecordingP = waitEvent(V.socket, 'recording');
    U.socket.emit('recording',
      { channelId: protoId, kind: 'voice', isRecording: true });
    const recordingEvt = await vRecordingP;
    assert.strictEqual(recordingEvt.kind, 'voice');
    assert.strictEqual(recordingEvt.isRecording, true);
    assert.strictEqual(recordingEvt.nickname, U.hello.nickname);
    assert.strictEqual(recordingEvt.slot, uJoin.side);
    ok('protocol: recording indicator broadcast with who/kind');

    const vCaptionP = waitEvent(V.socket, 'image');
    const captionSend = await emitAck(U.socket, 'image',
      { channelId: protoId, data: PNG, caption: '  hello caption  ' });
    assert.strictEqual(captionSend.ok, true);
    assert.strictEqual(captionSend.status, 'sent');
    assert.ok(captionSend.ts > 0, 'media ack carries ts');
    assert.strictEqual(captionSend.meta.caption, 'hello caption');
    const vCaption = await vCaptionP;
    assert.strictEqual(vCaption.meta.caption, 'hello caption',
      'caption delivered in meta');

    const vTextP = waitEvent(V.socket, 'message');
    const uText = await emitAck(U.socket, 'message',
      { channelId: protoId, text: 'ticks please' });
    assert.strictEqual(uText.ok, true);
    assert.strictEqual(uText.status, 'sent');
    assert.ok(uText.ts > 0, 'message ack carries ts');
    const vText = await vTextP;
    assert.strictEqual(vText.id, uText.id);

    const uDeliveredP = waitEvent(U.socket, 'delivered');
    const deliveredAck = await emitAck(V.socket, 'delivered',
      { channelId: protoId, messageId: uText.id });
    assert.strictEqual(deliveredAck.ok, true);
    const deliveredEvt = await uDeliveredP;
    assert.strictEqual(deliveredEvt.messageId, uText.id);
    assert.strictEqual(deliveredEvt.slot, vJoin.side);
    assert.strictEqual(deliveredEvt.nickname, V.hello.nickname);
    assert.ok(deliveredEvt.ts > 0, 'delivered event carries ts');
    const ownDelivered = await emitAck(U.socket, 'delivered',
      { channelId: protoId, messageId: uText.id });
    assert.strictEqual(ownDelivered.error, 'own_message');
    const uSeenP = waitEvent(U.socket, 'seen');
    const seenAck = await emitAck(V.socket, 'seen',
      { channelId: protoId, messageId: uText.id });
    assert.strictEqual(seenAck.ok, true);
    const seenEvt2 = await uSeenP;
    assert.strictEqual(seenEvt2.messageId, uText.id);
    assert.ok(seenEvt2.ts > 0, 'seen event carries ts');
    const info = await emitAck(U.socket, 'message_info',
      { channelId: protoId, messageId: uText.id });
    assert.strictEqual(info.ok, true);
    assert.strictEqual(info.info.sentAt, uText.ts);
    assert.strictEqual(info.info.delivered.length, 1);
    assert.strictEqual(info.info.delivered[0].slot, vJoin.side);
    assert.strictEqual(info.info.read.length, 1);
    assert.strictEqual(info.info.read[0].nickname, V.hello.nickname);
    assert.ok(info.info.read[0].ts > 0, 'message_info read ts');
    assert.strictEqual(info.info.editedAt, null);
    assert.strictEqual(info.info.forwarded, false);
    ok('protocol: delivered + read ticks, seen ts, message_info lists');

    const vEditedP = waitEvent(V.socket, 'message_edited');
    const editAck = await emitAck(U.socket, 'edit_message',
      { channelId: protoId, messageId: uText.id, text: 'ticks please (edited)' });
    assert.strictEqual(editAck.ok, true);
    assert.strictEqual(editAck.text, 'ticks please (edited)');
    assert.ok(editAck.editedAt >= uText.ts, 'edit ack editedAt');
    const editedEvt = await vEditedP;
    assert.strictEqual(editedEvt.messageId, uText.id);
    assert.strictEqual(editedEvt.text, 'ticks please (edited)');
    assert.strictEqual(editedEvt.editedAt, editAck.editedAt);
    const editOther = await emitAck(V.socket, 'edit_message',
      { channelId: protoId, messageId: uText.id, text: 'hijack' });
    assert.strictEqual(editOther.ok, false);
    assert.strictEqual(editOther.error, 'not_own', 'editing others rejected');
    const editMedia = await emitAck(U.socket, 'edit_message',
      { channelId: protoId, messageId: captionSend.id, text: 'nope' });
    assert.strictEqual(editMedia.error, 'invalid_message');
    const infoEdited = await emitAck(U.socket, 'message_info',
      { channelId: protoId, messageId: uText.id });
    assert.strictEqual(infoEdited.info.editedAt, editAck.editedAt);
    ok('protocol: edit own + editedAt broadcast; edit others/media rejected');

    const star1 = await emitAck(V.socket, 'star_message',
      { channelId: protoId, messageId: uText.id });
    assert.strictEqual(star1.starred, true);
    const starOff = await emitAck(V.socket, 'star_message',
      { channelId: protoId, messageId: uText.id });
    assert.strictEqual(starOff.starred, false, 'star toggles off');
    const starOn = await emitAck(V.socket, 'star_message',
      { channelId: protoId, messageId: uText.id });
    assert.strictEqual(starOn.starred, true);
    const vStarred = await emitAck(V.socket, 'starred_list',
      { channelId: protoId });
    assert.strictEqual(vStarred.ok, true);
    assert.strictEqual(vStarred.messages.length, 1);
    assert.strictEqual(vStarred.messages[0].id, uText.id);
    assert.strictEqual(vStarred.messages[0].starred, true);
    assert.strictEqual(vStarred.messages[0].meta.editedAt, editAck.editedAt);
    const uStarred = await emitAck(U.socket, 'starred_list',
      { channelId: protoId });
    assert.deepStrictEqual(uStarred.messages, [], 'stars are per-person');
    ok('protocol: star toggle + starred_list (per-person)');

    const uPinnedP = waitEvent(U.socket, 'pinned_message');
    const pinAck = await emitAck(V.socket, 'pin_message',
      { channelId: protoId, messageId: uText.id });
    assert.strictEqual(pinAck.ok, true);
    assert.strictEqual(pinAck.pinned.id, uText.id);
    assert.strictEqual(pinAck.pinned.snippet, 'ticks please (edited)');
    assert.strictEqual(pinAck.pinned.senderName, U.hello.nickname);
    assert.strictEqual(pinAck.pinned.ts, uText.ts);
    assert.strictEqual((await uPinnedP).pinned.id, uText.id);
    const vRejoin1 = await emitAck(V.socket, 'room_join', { uid: protoUid });
    assert.strictEqual(vRejoin1.pinned.id, uText.id, 'pinned in join response');
    assert.deepStrictEqual(vRejoin1.starredIds, [uText.id]);
    assert.strictEqual(vRejoin1.mySeenMessageId, uText.id);
    assert.strictEqual(vRejoin1.unreadCount, 0);
    const histCaption = vRejoin1.messages.find((m) => m.id === captionSend.id);
    assert.ok(histCaption && histCaption.meta.caption === 'hello caption',
      'caption preserved in history');
    const histOwn = vRejoin1.messages.find((m) => m.id === uText.id);
    assert.strictEqual(histOwn.starred, true, 'starred flag in history');
    const uRejoin1 = await emitAck(U.socket, 'room_join', { uid: protoUid });
    const histMine = uRejoin1.messages.find((m) => m.id === uText.id);
    assert.strictEqual(histMine.deliveredCount, 1, 'own history deliveredCount');
    assert.strictEqual(histMine.readCount, 1, 'own history readCount');
    assert.strictEqual(histMine.readBy[0].slot, vJoin.side);
    assert.strictEqual(histMine.meta.editedAt, editAck.editedAt);
    ok('protocol: pin + pinned/starred/receipts in join history');

    const vRenamedP = waitEvent(V.socket, 'chat_renamed');
    const renameAck = await emitAck(U.socket, 'rename_chat',
      { channelId: protoId, name: '  My Chat  ' });
    assert.strictEqual(renameAck.ok, true);
    assert.strictEqual(renameAck.name, 'My Chat');
    const renamedEvt = await vRenamedP;
    assert.strictEqual(renamedEvt.name, 'My Chat');
    assert.strictEqual(renamedEvt.byNickname, U.hello.nickname);
    const vRejoin2 = await emitAck(V.socket, 'room_join', { uid: protoUid });
    assert.strictEqual(vRejoin2.chatName, 'My Chat', 'chatName in join response');
    ok('protocol: rename chat shared (event + join chatName)');

    const vHideP = waitEvent(V.socket, 'message');
    const hideSend = await emitAck(U.socket, 'message',
      { channelId: protoId, text: 'hide me' });
    await vHideP;
    const hideAck = await emitAck(V.socket, 'delete_message',
      { channelId: protoId, messageId: hideSend.id, scope: 'me' });
    assert.strictEqual(hideAck.ok, true);
    const vRejoin3 = await emitAck(V.socket, 'room_join', { uid: protoUid });
    assert.ok(!vRejoin3.messages.some((m) => m.id === hideSend.id),
      'delete-for-me hidden in my history');
    const uRejoin2 = await emitAck(U.socket, 'room_join', { uid: protoUid });
    assert.ok(uRejoin2.messages.some((m) => m.id === hideSend.id),
      'delete-for-me still in sender history');

    const vDelP = waitEvent(V.socket, 'message');
    const delSend = await emitAck(U.socket, 'message',
      { channelId: protoId, text: 'delete me' });
    await vDelP;
    const vDeletedP = waitEvent(V.socket, 'message_deleted');
    const delAck = await emitAck(U.socket, 'delete_message',
      { channelId: protoId, messageId: delSend.id, scope: 'everyone' });
    assert.strictEqual(delAck.ok, true);
    const deletedEvt = await vDeletedP;
    assert.strictEqual(deletedEvt.messageId, delSend.id);
    assert.strictEqual(deletedEvt.scope, 'everyone');
    const delOther = await emitAck(V.socket, 'delete_message',
      { channelId: protoId, messageId: uText.id, scope: 'everyone' });
    assert.strictEqual(delOther.error, 'not_own');
    const vRejoin4 = await emitAck(V.socket, 'room_join', { uid: protoUid });
    const placeholder = vRejoin4.messages.find((m) => m.id === delSend.id);
    assert.ok(placeholder, 'deleted placeholder stays in history');
    assert.strictEqual(placeholder.text, null);
    assert.strictEqual(placeholder.meta.deleted, true);
    assert.strictEqual(placeholder.data, undefined, 'deleted carries no media');
    ok('protocol: delete-for-me (mine only) + delete-everyone placeholder');

    /* Forward text + captioned image into another UID room. */
    const W = await connectDevice();
    const fwdUid = 'forward-target-99';
    const wJoin = await emitAck(W.socket, 'room_join', { uid: fwdUid });
    assert.strictEqual(wJoin.ok, true);
    const wTextP = waitEvent(W.socket, 'message');
    const wImageP = waitEvent(W.socket, 'image');
    const fwdAck = await emitAck(U.socket, 'forward_message', {
      channelId: protoId,
      messageIds: [uText.id, captionSend.id],
      targetUid: fwdUid,
    });
    assert.strictEqual(fwdAck.ok, true, JSON.stringify(fwdAck));
    assert.strictEqual(fwdAck.targetUid, fwdUid);
    assert.strictEqual(fwdAck.forwarded.length, 2);
    assert.strictEqual(fwdAck.messages.length, 2);
    assert.strictEqual(fwdAck.messages[0].meta.forwarded, true);
    assert.strictEqual(fwdAck.messages[0].meta.editedAt, undefined,
      'forward drops edited label');
    assert.strictEqual(fwdAck.messages[1].meta.forwarded, true);
    assert.strictEqual(fwdAck.messages[1].meta.caption, 'hello caption',
      'forward preserves caption');
    const wText = await wTextP;
    assert.strictEqual(wText.text, 'ticks please (edited)');
    assert.strictEqual(wText.meta.forwarded, true);
    assert.strictEqual(wText.mine, false);
    const wImage = await wImageP;
    assert.strictEqual(wImage.meta.forwarded, true);
    assert.strictEqual(wImage.meta.caption, 'hello caption');
    assert.ok(Buffer.from(wImage.data).equals(PNG), 'forwarded image bytes');
    const wRejoin = await emitAck(W.socket, 'room_join', { uid: fwdUid });
    assert.strictEqual(wRejoin.messages.length, 2, 'forwarded in target history');
    assert.ok(wRejoin.messages.every((m) => m.meta.forwarded));
    const uTargetJoin = await emitAck(U.socket, 'room_join', { uid: fwdUid });
    assert.strictEqual(uTargetJoin.ok, true, 'forwarder joined target room');
    assert.strictEqual(uTargetJoin.memberCount, 2);
    // Forward to a manually entered (not yet existing) UID joins it.
    await emitAck(U.socket, 'room_join', { uid: protoUid });
    const enteredUid = 'entered-uid-123';
    const fwdEntered = await emitAck(U.socket, 'forward_message', {
      channelId: protoId, messageIds: [uText.id], targetUid: enteredUid,
    });
    assert.strictEqual(fwdEntered.ok, true, JSON.stringify(fwdEntered));
    const uEnteredJoin = await emitAck(U.socket, 'room_join',
      { uid: enteredUid });
    assert.strictEqual(uEnteredJoin.ok, true);
    assert.strictEqual(uEnteredJoin.messages.length, 1);
    assert.strictEqual(uEnteredJoin.messages[0].meta.forwarded, true);
    const fwdMissing = await emitAck(U.socket, 'forward_message', {
      channelId: uEnteredJoin.channelId,
      messageIds: ['no-such-message'], targetUid: fwdUid,
    });
    assert.strictEqual(fwdMissing.error, 'invalid_message');
    ok('protocol: forward text+image (meta, target receives, history, joins)');

    /* recent_summary: unread excludes hidden/deleted; no leak. */
    await emitAck(U.socket, 'room_join', { uid: protoUid });
    await emitAck(V.socket, 'room_leave', {});
    const unreadSend = await emitAck(U.socket, 'message',
      { channelId: protoId, text: 'unread one' });
    assert.strictEqual(unreadSend.ok, true);
    const summary = await emitAck(V.socket, 'recent_summary', {
      uids: [protoUid, 'no-such-room-99', enteredUid],
    });
    assert.strictEqual(summary.ok, true);
    const protoSummary = summary.chats.find((c) => c.uid === protoUid);
    assert.strictEqual(protoSummary.exists, true);
    assert.strictEqual(protoSummary.name, 'My Chat');
    assert.strictEqual(protoSummary.memberCount, 2);
    assert.strictEqual(protoSummary.unreadCount, 1,
      'unread excludes hidden + deleted');
    assert.strictEqual(protoSummary.lastSnippet, 'unread one');
    assert.strictEqual(protoSummary.lastFromNickname, U.hello.nickname);
    assert.ok(protoSummary.lastTs >= unreadSend.ts);
    assert.strictEqual(protoSummary.mySeenMessageId, uText.id);
    assert.deepStrictEqual(
      summary.chats.find((c) => c.uid === 'no-such-room-99'),
      { uid: 'no-such-room-99', exists: false });
    assert.deepStrictEqual(
      summary.chats.find((c) => c.uid === enteredUid),
      { uid: enteredUid, exists: false }, 'non-member room does not leak');
    ok('protocol: recent_summary unread/name/last, non-member hidden');

    const vRejoin5 = await emitAck(V.socket, 'room_join', { uid: protoUid });
    assert.strictEqual(vRejoin5.unreadCount, 1, 'join unreadCount');
    const uUnpinnedP = waitEvent(U.socket, 'pinned_message');
    const unpinAck = await emitAck(V.socket, 'pin_message',
      { channelId: protoId, messageId: null });
    assert.strictEqual(unpinAck.ok, true);
    assert.strictEqual(unpinAck.pinned, null);
    assert.strictEqual((await uUnpinnedP).pinned, null, 'unpin broadcast');
    const vRejoin6 = await emitAck(V.socket, 'room_join', { uid: protoUid });
    assert.strictEqual(vRejoin6.pinned, null, 'unpinned in join response');
    ok('protocol: unpin broadcast + join pinned null');

    /* Live mode: same protocol on the ephemeral pair. */
    const L1 = await connectDevice();
    const L2 = await connectDevice();
    await emitAck(L1.socket, 'live_join', {});
    const l1MatchedP = waitEvent(L1.socket, 'live_matched');
    const l2Join = await emitAck(L2.socket, 'live_join', {});
    const l1Matched = await l1MatchedP;
    const liveProtoId = l2Join.channelId;
    assert.strictEqual(l1Matched.pinned, null);
    assert.deepStrictEqual(l1Matched.starredIds, []);
    const l2RecordingP = waitEvent(L2.socket, 'recording');
    L1.socket.emit('recording',
      { channelId: liveProtoId, kind: 'video', isRecording: true });
    const liveRecording = await l2RecordingP;
    assert.strictEqual(liveRecording.kind, 'video');
    assert.strictEqual(liveRecording.slot, null);
    const l2MsgP = waitEvent(L2.socket, 'message');
    const l1Send = await emitAck(L1.socket, 'message',
      { channelId: liveProtoId, text: 'live ticks' });
    assert.strictEqual(l1Send.status, 'sent');
    await l2MsgP;
    const l1DeliveredP = waitEvent(L1.socket, 'delivered');
    await emitAck(L2.socket, 'delivered',
      { channelId: liveProtoId, messageId: l1Send.id });
    assert.strictEqual((await l1DeliveredP).messageId, l1Send.id);
    const l1SeenP = waitEvent(L1.socket, 'seen');
    await emitAck(L2.socket, 'seen',
      { channelId: liveProtoId, messageId: l1Send.id });
    assert.ok((await l1SeenP).ts > 0);
    const liveInfo = await emitAck(L1.socket, 'message_info',
      { channelId: liveProtoId, messageId: l1Send.id });
    assert.strictEqual(liveInfo.info.delivered.length, 1);
    assert.strictEqual(liveInfo.info.read.length, 1);
    assert.strictEqual(liveInfo.info.read[0].slot, null);
    const l2EditedP = waitEvent(L2.socket, 'message_edited');
    const liveEdit = await emitAck(L1.socket, 'edit_message',
      { channelId: liveProtoId, messageId: l1Send.id, text: 'live ticks edited' });
    assert.strictEqual(liveEdit.ok, true);
    assert.strictEqual((await l2EditedP).text, 'live ticks edited');
    const liveStar = await emitAck(L2.socket, 'star_message',
      { channelId: liveProtoId, messageId: l1Send.id });
    assert.strictEqual(liveStar.starred, true);
    const liveStarred = await emitAck(L2.socket, 'starred_list',
      { channelId: liveProtoId });
    assert.strictEqual(liveStarred.messages.length, 1);
    assert.strictEqual(liveStarred.messages[0].text, 'live ticks edited');
    const l1PinnedP = waitEvent(L1.socket, 'pinned_message');
    const livePin = await emitAck(L2.socket, 'pin_message',
      { channelId: liveProtoId, messageId: l1Send.id });
    assert.strictEqual(livePin.pinned.id, l1Send.id);
    assert.strictEqual((await l1PinnedP).pinned.snippet, 'live ticks edited');
    const liveRename = await emitAck(L1.socket, 'rename_chat',
      { channelId: liveProtoId, name: 'Live Name' });
    assert.deepStrictEqual(liveRename, { ok: true, name: 'Live Name' },
      'live rename is ack-only');
    const liveFwdUid = 'live-forward-55';
    const liveFwd = await emitAck(L1.socket, 'forward_message', {
      channelId: liveProtoId, messageIds: [l1Send.id], targetUid: liveFwdUid,
    });
    assert.strictEqual(liveFwd.ok, true, JSON.stringify(liveFwd));
    assert.strictEqual(liveFwd.messages[0].meta.forwarded, true);
    const l2DeletedP = waitEvent(L2.socket, 'message_deleted');
    const liveDelete = await emitAck(L1.socket, 'delete_message',
      { channelId: liveProtoId, messageId: l1Send.id, scope: 'everyone' });
    assert.strictEqual(liveDelete.ok, true);
    assert.strictEqual(liveDelete.pinned, null,
      'deleting pinned message clears the pin');
    assert.strictEqual((await l2DeletedP).scope, 'everyone');
    ok('protocol live: recording/ticks/info/edit/star/pin/rename/forward/delete');

    // Report with messageId: excerpt is exactly that message.
    const l2Msg2P = waitEvent(L2.socket, 'message');
    const l1Send2 = await emitAck(L1.socket, 'message',
      { channelId: liveProtoId, text: 'report this one' });
    await l2Msg2P;
    const msgReport = await emitAck(L2.socket, 'report', {
      channelId: liveProtoId, reason: 'spam', messageId: l1Send2.id,
    });
    assert.strictEqual(msgReport.ok, true);
    const allReports = (await adminApi('/api/admin/reports')).data.reports;
    const flaggedReport = allReports.find((r) => r.id === msgReport.reportId);
    assert.ok(flaggedReport, 'message report reaches admin');
    assert.strictEqual(flaggedReport.excerpt.length, 1);
    assert.strictEqual(flaggedReport.excerpt[0].text, 'report this one');
    assert.strictEqual(flaggedReport.reportedMessageId, l1Send2.id);
    ok('protocol: report messageId excerpt is that message only');


    /* ---------- full-control admin + login hardening ---------- */
    // Unauthenticated + old token header are both rejected.
    assert.strictEqual((await api('/api/admin/stats')).status, 401,
      'admin API blocked without session');
    assert.strictEqual((await api('/api/admin/stats', {
      headers: { 'x-admin-token': ADMIN_TOKEN },
    })).status, 401, 'token-header auth removed');
    const badLogin = await api('/api/admin/login', {
      method: 'POST', headers: { 'x-soulmate-admin': '1' },
      body: JSON.stringify({ username: 'owner', password: 'wrong-password' }),
    });
    assert.strictEqual(badLogin.status, 401);
    assert.strictEqual(badLogin.data.error, 'Invalid username or password.',
      'generic login error');
    const session = await adminApi('/api/admin/session');
    assert.strictEqual(session.data.authenticated, true);
    assert.strictEqual(session.data.username, ADMIN_USERNAME);
    ok('admin auth: session required, generic error, token header dead');

    // Overview numbers.
    const overview = (await adminApi('/api/admin/overview')).data;
    assert.ok(overview.rooms >= 1 && overview.devices >= 4, 'overview counts');
    assert.ok(typeof overview.messages === 'number' &&
      typeof overview.messagesToday === 'number' &&
      typeof overview.liveChats === 'number' &&
      typeof overview.pendingReports === 'number', 'overview fields');
    assert.strictEqual(overview.settings.groupLimit, 20);
    assert.strictEqual(overview.settings.adminPasswordHash, undefined,
      'password hash never exposed');
    ok('admin: overview dashboard numbers');

    // Dedicated room for admin operations.
    const admA = await connectDevice();
    const admB = await connectDevice();
    const admUid = 'admin-room-777';
    const admJoinA = await emitAck(admA.socket, 'room_join', { uid: admUid });
    const admJoinB = await emitAck(admB.socket, 'room_join', { uid: admUid });
    assert.ok(admJoinA.ok && admJoinB.ok);
    const admChan = admJoinA.channelId;
    const admMsgP = waitEvent(admB.socket, 'message');
    const admSend = await emitAck(admA.socket, 'message',
      { channelId: admChan, text: 'admin history check' });
    await admMsgP;
    const admImgP = waitEvent(admB.socket, 'image');
    await emitAck(admA.socket, 'image',
      { channelId: admChan, data: PNG, caption: 'pic' });
    await admImgP;
    const searchRooms = (await adminApi('/api/admin/rooms?q=admin-room')).data.rooms;
    assert.ok(searchRooms.some((r) => r.uid === admUid), 'room search by UID');
    const history = (await adminApi(
      '/api/admin/rooms/' + admUid + '/messages')).data;
    assert.strictEqual(history.messages.length, 2, 'admin reads full history');
    assert.strictEqual(history.messages[0].text, 'admin history check');
    assert.ok(history.messages[1].data.startsWith('data:image/'),
      'admin can view image');
    assert.strictEqual(history.members.length, 2);
    ok('admin: all-chats search + full history viewer');

    // Delete one message for everyone.
    const admDelP = waitEvent(admB.socket, 'message_deleted');
    const admDel = await adminApi('/api/admin/rooms/delete-message', {
      method: 'POST',
      body: JSON.stringify({ uid: admUid, messageId: admSend.id }),
    });
    assert.strictEqual(admDel.data.ok, true);
    assert.strictEqual((await admDelP).byAdmin, true);
    const history2 = (await adminApi(
      '/api/admin/rooms/' + admUid + '/messages')).data;
    assert.strictEqual(history2.messages[0].deleted, true);
    assert.strictEqual(history2.messages[0].text, null);
    ok('admin: delete single message for everyone');

    // Rename + user search.
    const renamed = await adminApi('/api/admin/rooms/rename', {
      method: 'POST', body: JSON.stringify({ uid: admUid, name: 'Admin Renamed' }),
    });
    assert.strictEqual(renamed.data.name, 'Admin Renamed');
    const userSearch = (await adminApi('/api/admin/users?q=' +
      encodeURIComponent(admA.hello.nickname))).data.users;
    const foundUser = userSearch.find((u) => u.rooms.includes(admUid));
    assert.ok(foundUser, 'user search finds member with rooms');
    assert.ok('strikeCount' in foundUser && 'restricted' in foundUser);
    ok('admin: rename room + user search');

    // Announcement banner + broadcast into rooms.
    const ann = await adminApi('/api/admin/announcement', {
      method: 'POST',
      body: JSON.stringify({ text: 'Hello from admin', enabled: true, broadcast: true }),
    });
    assert.strictEqual(ann.data.ok, true);
    assert.ok(ann.data.broadcastRooms >= 1, 'broadcast into rooms');
    const pubSettings = (await api('/api/site-settings')).data.settings;
    assert.strictEqual(pubSettings.announcement, 'Hello from admin');
    const history3 = (await adminApi(
      '/api/admin/rooms/' + admUid + '/messages')).data;
    assert.ok(history3.messages.some((m) => (m.text || '').includes('Hello from admin')),
      'announcement message in room history');
    await adminApi('/api/admin/announcement', {
      method: 'POST', body: JSON.stringify({ text: '', enabled: false }),
    });
    assert.strictEqual((await api('/api/site-settings')).data.settings.announcement, null);
    ok('admin: announcement banner + broadcast');

    // Kick member.
    const kickTarget = history.members.find((m) => m.side === 'b');
    const kicked = await adminApi('/api/admin/rooms/kick', {
      method: 'POST',
      body: JSON.stringify({ uid: admUid, deviceHash: kickTarget.deviceHash }),
    });
    assert.strictEqual(kicked.data.ok, true);
    const afterKick = (await adminApi(
      '/api/admin/rooms/' + admUid + '/messages')).data;
    assert.strictEqual(afterKick.members.length, 1, 'member kicked');
    ok('admin: kick member');

    // Feature toggles enforced server-side.
    await adminApi('/api/admin/settings', {
      method: 'POST',
      body: JSON.stringify({ liveChatEnabled: false, uidEnabled: false,
        callsEnabled: false, groupLimit: 2 }),
    });
    const tog = await connectDevice();
    assert.strictEqual((await emitAck(tog.socket, 'live_join', {})).error, 'live_disabled');
    assert.strictEqual((await emitAck(tog.socket, 'room_join',
      { uid: 'toggle-room-1' })).error, 'uid_disabled');
    assert.strictEqual((await emitAck(admA.socket, 'call_consent',
      { channelId: admChan, allow: true })).error, 'calls_disabled');
    await adminApi('/api/admin/settings', {
      method: 'POST',
      body: JSON.stringify({ liveChatEnabled: true, uidEnabled: true,
        callsEnabled: true }),
    });
    // Group limit 2: third member rejected with the new limit.
    const limA = await connectDevice(); const limB = await connectDevice();
    const limC = await connectDevice();
    await emitAck(limA.socket, 'room_join', { uid: 'limit-room-2' });
    await emitAck(limB.socket, 'room_join', { uid: 'limit-room-2' });
    const limThird = await emitAck(limC.socket, 'room_join', { uid: 'limit-room-2' });
    assert.strictEqual(limThird.error, 'room_full');
    assert.ok(limThird.message.includes('2 people'), 'limit in message');
    await adminApi('/api/admin/settings', {
      method: 'POST', body: JSON.stringify({ groupLimit: 20 }),
    });
    ok('admin: live/uid/calls toggles + group limit enforced');

    // Maintenance mode blocks visitors, admin still works.
    await adminApi('/api/admin/settings', {
      method: 'POST', body: JSON.stringify({ maintenance: true }),
    });
    assert.strictEqual((await api('/api/site-settings')).data.settings.maintenance, true);
    const maint = await connectDevice();
    assert.strictEqual((await emitAck(maint.socket, 'live_join', {})).error, 'maintenance');
    assert.strictEqual((await emitAck(maint.socket, 'room_join',
      { uid: 'maint-room-1' })).error, 'maintenance');
    assert.strictEqual((await adminApi('/api/admin/stats')).status, 200,
      'admin works during maintenance');
    await adminApi('/api/admin/settings', {
      method: 'POST', body: JSON.stringify({ maintenance: false }),
    });
    ok('admin: maintenance mode on/off');

    // Report resolve/dismiss + action log.
    const repList = (await adminApi('/api/admin/reports')).data.reports;
    if (repList.length) {
      const resolved = await adminApi('/api/admin/reports/resolve', {
        method: 'POST', body: JSON.stringify({ id: repList[0].id }),
      });
      assert.strictEqual(resolved.data.resolved, true);
    }
    const log = (await adminApi('/api/admin/log')).data.log;
    assert.ok(log.some((l) => l.action === 'admin_login'), 'login in action log');
    assert.ok(log.some((l) => l.action === 'delete_room' ||
      l.action === 'kick_member' || l.action === 'site_settings'),
      'admin actions logged');
    ok('admin: report resolve + action log');

    // Clear history + delete room.
    const cleared = await adminApi('/api/admin/rooms/clear-history', {
      method: 'POST', body: JSON.stringify({ uid: admUid }),
    });
    assert.ok(cleared.data.removed >= 1);
    assert.strictEqual((await adminApi(
      '/api/admin/rooms/' + admUid + '/messages')).data.messages.length, 0);
    const deletedRoom = await adminApi('/api/admin/rooms/delete', {
      method: 'POST', body: JSON.stringify({ uid: admUid }),
    });
    assert.strictEqual(deletedRoom.data.existed, true);
    assert.strictEqual((await adminApi(
      '/api/admin/rooms/' + admUid + '/messages')).status, 404);
    ok('admin: clear history + delete room');


    /* ---- v24: privacy — disappearing, view once, toggles ---- */
    function waitFor(socket, event, predicate, timeoutMs = 6000) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          socket.off(event, handler);
          reject(new Error('timeout waiting for matching "' + event + '"'));
        }, timeoutMs);
        function handler(data) {
          let match = false;
          try { match = predicate(data); } catch { match = false; }
          if (!match) return;
          clearTimeout(timer);
          socket.off(event, handler);
          resolve(data);
        }
        socket.on(event, handler);
      });
    }
    const pvA = await connectDevice();
    const pvB = await connectDevice();
    const pvUid = 'privacy-room-24';
    const pvJoinA = await emitAck(pvA.socket, 'room_join', { uid: pvUid });
    const pvJoinB = await emitAck(pvB.socket, 'room_join', { uid: pvUid });
    assert.strictEqual(pvJoinA.ok, true);
    assert.strictEqual(pvJoinB.ok, true);
    const pvChan = pvJoinA.channelId;

    // Disappearing: 1s test timer, then gone from history + admin.
    const vanishP = waitEvent(pvB.socket, 'message');
    const vanishSend = await emitAck(pvA.socket, 'message', {
      channelId: pvChan, text: 'this vanishes soon', expiresInSec: 1,
    });
    assert.strictEqual(vanishSend.ok, true);
    assert.ok(vanishSend.meta && vanishSend.meta.expiresAt > Date.now(),
      'disappearing expiry stored in meta');
    const vanishGot = await vanishP;
    assert.strictEqual(vanishGot.text, 'this vanishes soon');
    assert.ok(vanishGot.meta && vanishGot.meta.expiresAt,
      'peer receives expiry');
    await sleep(1300);
    const pvRejoin = await emitAck(pvB.socket, 'room_join', { uid: pvUid });
    assert.ok(!pvRejoin.messages.some((m) => m.id === vanishSend.id),
      'expired message not returned in history');
    const pvAdmin = await adminApi('/api/admin/rooms/' + pvUid + '/messages');
    assert.ok(!pvAdmin.data.messages.some((m) => m.id === vanishSend.id),
      'expired message not returned in admin history');
    ok('privacy: disappearing message expires from history + admin');

    // View once in a group: first open consumes it for everyone.
    const voC = await connectDevice();
    const voJoinC = await emitAck(voC.socket, 'room_join', { uid: pvUid });
    assert.strictEqual(voJoinC.ok, true);
    const voBP = waitEvent(pvB.socket, 'image');
    const voCP = waitEvent(voC.socket, 'image');
    const voSend = await emitAck(pvA.socket, 'image', {
      channelId: pvChan, data: PNG, caption: 'secret caption',
      viewOnce: true,
    });
    assert.strictEqual(voSend.ok, true);
    assert.ok(voSend.meta && voSend.meta.viewOnce === true);
    const voGotB = await voBP;
    await voCP;
    assert.ok(!voGotB.data, 'view-once media withheld until open');
    assert.ok(!voGotB.caption, 'view-once caption withheld until open');
    assert.strictEqual(voGotB.meta.viewOnce, true);
    const voAdminBefore = await adminApi(
      '/api/admin/rooms/' + pvUid + '/messages');
    const voAdminMsg = voAdminBefore.data.messages
      .find((m) => m.id === voSend.id);
    assert.ok(voAdminMsg && voAdminMsg.viewOnce === true &&
      voAdminMsg.viewOnceOpened === false && !voAdminMsg.caption &&
      voAdminMsg.mediaSize === 0,
      'admin sees placeholder only, even unopened');
    const voOwnOpen = await emitAck(pvA.socket, 'view_once_open', {
      channelId: pvChan, messageId: voSend.id,
    });
    assert.strictEqual(voOwnOpen.ok, false, 'sender cannot open own view-once');
    const voOpenedP = waitEvent(pvA.socket, 'view_once_opened');
    const voOpen = await emitAck(pvB.socket, 'view_once_open', {
      channelId: pvChan, messageId: voSend.id,
    });
    assert.strictEqual(voOpen.ok, true, JSON.stringify(voOpen));
    assert.ok(Buffer.from(voOpen.data).equals(PNG),
      'first opener receives the media once');
    assert.strictEqual(voOpen.caption, 'secret caption');
    assert.strictEqual((await voOpenedP).messageId, voSend.id,
      'sender told it was opened');
    const voSecond = await emitAck(voC.socket, 'view_once_open', {
      channelId: pvChan, messageId: voSend.id,
    });
    assert.strictEqual(voSecond.ok, false, 'group: first open consumes it');
    assert.strictEqual(voSecond.error, 'already_opened');
    const voStored = await db.getRoomMessage(voSend.id);
    assert.ok(!voStored.media, 'stored media deleted after opening');
    const voRejoin = await emitAck(voC.socket, 'room_join', { uid: pvUid });
    const voHist = voRejoin.messages.find((m) => m.id === voSend.id);
    assert.ok(voHist && !voHist.data &&
      voHist.meta.viewOnceOpened === true,
      'history keeps opened placeholder, no media');
    const voAdminAfter = await adminApi(
      '/api/admin/rooms/' + pvUid + '/messages');
    const voAdminAfterMsg = voAdminAfter.data.messages
      .find((m) => m.id === voSend.id);
    assert.ok(voAdminAfterMsg.viewOnceOpened === true &&
      voAdminAfterMsg.mediaSize === 0,
      'admin cannot view opened view-once media');
    ok('privacy: view once opens once (group first-open), media deleted');

    // Privacy toggles: read receipts / online / last seen.
    const tgA = await connectDevice();
    const tgB = await connectDevice();
    const tgUid = 'privacy-toggles-24';
    const tgJoinA = await emitAck(tgA.socket, 'room_join', { uid: tgUid });
    await emitAck(tgB.socket, 'room_join', { uid: tgUid });
    const tgChan = tgJoinA.channelId;
    const tgMembersHiddenP = waitFor(tgA.socket, 'room_members', (d) =>
      d.channelId === tgChan && d.members.some((m) =>
        m.nickname === tgB.hello.nickname && m.online === false &&
        !m.lastSeenAt));
    const tgOff = await emitAck(tgB.socket, 'privacy_settings', {
      privacy: { readReceipts: false, onlineStatus: false,
        lastSeen: false },
    });
    assert.strictEqual(tgOff.ok, true);
    assert.deepStrictEqual(tgOff.privacy, { readReceipts: false,
      onlineStatus: false, lastSeen: false });
    const tgHidden = await tgMembersHiddenP;
    assert.strictEqual(tgHidden.onlineCount, 1,
      'online-status off appears offline in presence count');
    let tgSeenFired = false;
    tgA.socket.once('seen', () => { tgSeenFired = true; });
    const tgMsgP = waitEvent(tgB.socket, 'message');
    const tgSend = await emitAck(tgA.socket, 'message', {
      channelId: tgChan, text: 'seen suppressed?',
    });
    await tgMsgP;
    const tgSeenAck = await emitAck(tgB.socket, 'seen', {
      channelId: tgChan, messageId: tgSend.id,
    });
    assert.strictEqual(tgSeenAck.suppressed, true,
      'read-receipts off suppresses seen');
    await sleep(250);
    assert.strictEqual(tgSeenFired, false, 'no seen event reaches sender');
    ok('privacy: read receipts + online status off are server-enforced');

    // Last seen shown when allowed, hidden when off.
    await emitAck(tgB.socket, 'privacy_settings', {
      privacy: { readReceipts: true, onlineStatus: false,
        lastSeen: true },
    });
    const tgOfflineP = waitFor(tgA.socket, 'room_members', (d) =>
      d.channelId === tgChan && d.members.some((m) =>
        m.nickname === tgB.hello.nickname && m.online === false &&
        typeof m.lastSeenAt === 'number'));
    tgB.socket.disconnect();
    await tgOfflineP;
    const tgRejoinA = await emitAck(tgA.socket, 'room_join', { uid: tgUid });
    assert.strictEqual(tgRejoinA.peerOnline, false);
    assert.strictEqual(typeof tgRejoinA.peerLastSeenAt, 'number',
      'last seen shown when allowed');
    const tgB2 = await connectDevice(tgB.token);
    // hello without privacy keeps stored settings; turn last seen off.
    await emitAck(tgB2.socket, 'privacy_settings', {
      privacy: { readReceipts: true, onlineStatus: true,
        lastSeen: false },
    });
    await emitAck(tgB2.socket, 'room_join', { uid: tgUid });
    tgB2.socket.disconnect();
    await sleep(300);
    const tgRejoinA2 = await emitAck(tgA.socket, 'room_join', { uid: tgUid });
    assert.strictEqual(tgRejoinA2.peerOnline, false);
    assert.ok(!tgRejoinA2.peerLastSeenAt, 'last seen hidden when off');
    ok('privacy: last seen shown/hidden per toggle');

    /* ---- v25: whole website under admin control ---- */
    // Content editing: applied to public settings, length-capped,
    // fake encryption wording rejected.
    const contentSave = await adminApi('/api/admin/settings', {
      method: 'POST',
      body: JSON.stringify({ content: {
        siteName: 'Soulmate Test', heroTagline: 'Hello <b>world</b>',
        privateChatLabel: 'Private chat' } }),
    });
    assert.strictEqual(contentSave.data.ok, true, JSON.stringify(contentSave.data));
    const pubContent = (await api('/api/site-settings')).data.settings;
    assert.strictEqual(pubContent.content.siteName, 'Soulmate Test');
    assert.strictEqual(pubContent.content.heroTagline, 'Hello <b>world</b>',
      'content served raw; client applies via textContent (XSS-safe)');
    assert.strictEqual(pubContent.features.viewOnceEnabled, true,
      'features default on in public settings');
    const fakeClaim = await adminApi('/api/admin/settings', {
      method: 'POST',
      body: JSON.stringify({ content: {
        privateChatLabel: 'End-to-End Encryption' } }),
    });
    assert.strictEqual(fakeClaim.status, 400,
      'fake encryption label rejected in admin content');
    await adminApi('/api/admin/settings', {
      method: 'POST',
      body: JSON.stringify({ content: {
        siteName: 'Soulmate',
        heroTagline: 'Chat live, or with your people by UID.' } }),
    });
    ok('admin v25: editable site content + fake-claim guard');

    // Feature toggles enforced server-side.
    const ftA = await connectDevice();
    const ftB = await connectDevice();
    const ftUid = 'feature-room-25';
    const ftJoinA = await emitAck(ftA.socket, 'room_join', { uid: ftUid });
    await emitAck(ftB.socket, 'room_join', { uid: ftUid });
    const ftChan = ftJoinA.channelId;
    const ftMsg = await emitAck(ftA.socket, 'message', {
      channelId: ftChan, text: 'feature test base',
    });
    assert.strictEqual(ftMsg.ok, true);
    await adminApi('/api/admin/settings', {
      method: 'POST',
      body: JSON.stringify({ features: {
        imagesEnabled: false, viewOnceEnabled: false,
        disappearingEnabled: false, stickersEnabled: false,
        reactionsEnabled: false, messageEditEnabled: false,
        privacyControlsEnabled: false } }),
    });
    assert.strictEqual((await emitAck(ftA.socket, 'image', {
      channelId: ftChan, data: PNG })).error, 'feature_disabled',
      'image sending blocked when admin turns it off');
    assert.strictEqual((await emitAck(ftA.socket, 'image', {
      channelId: ftChan, data: PNG, viewOnce: true })).error,
      'feature_disabled', 'view once blocked when off');
    assert.strictEqual((await emitAck(ftA.socket, 'message', {
      channelId: ftChan, text: 'vanish?', expiresInSec: 60 })).error,
      'feature_disabled', 'disappearing blocked when off');
    assert.strictEqual((await emitAck(ftA.socket, 'sticker', {
      channelId: ftChan, kind: 'sticker', stickerId: 'heart' })).error,
      'feature_disabled', 'stickers blocked when off');
    assert.strictEqual((await emitAck(ftB.socket, 'reaction', {
      channelId: ftChan, messageId: ftMsg.id, emoji: '❤️' })).error,
      'feature_disabled', 'reactions blocked when off');
    assert.strictEqual((await emitAck(ftA.socket, 'edit_message', {
      channelId: ftChan, messageId: ftMsg.id, text: 'edited' })).error,
      'feature_disabled', 'message edit blocked when off');
    assert.strictEqual((await emitAck(ftA.socket, 'privacy_settings', {
      privacy: { readReceipts: false } })).error, 'feature_disabled',
      'privacy controls locked when admin turns them off');
    // Plain text still works while features are off.
    assert.strictEqual((await emitAck(ftA.socket, 'message', {
      channelId: ftChan, text: 'plain still works' })).ok, true);
    await adminApi('/api/admin/settings', {
      method: 'POST',
      body: JSON.stringify({ features: {
        imagesEnabled: true, viewOnceEnabled: true,
        disappearingEnabled: true, stickersEnabled: true,
        reactionsEnabled: true, messageEditEnabled: true,
        privacyControlsEnabled: true } }),
    });
    assert.strictEqual((await emitAck(ftA.socket, 'image', {
      channelId: ftChan, data: PNG })).ok, true,
      'image sending works again after re-enable');
    ok('admin v25: feature toggles block server-side and re-enable');

    // Admin visibility: stats counts, users privacy, room markers.
    const stats25 = (await adminApi('/api/admin/stats')).data;
    assert.ok(stats25.viewOnceSent >= 1 && stats25.viewOnceOpened >= 1,
      'overview view-once counts');
    assert.ok(stats25.disappearingExpired >= 1,
      'overview disappearing expired count');
    assert.ok(typeof stats25.privacyReadReceiptsOff === 'number' &&
      typeof stats25.privacyOnlineStatusOff === 'number' &&
      typeof stats25.privacyLastSeenOff === 'number',
      'overview privacy-off counts');
    assert.ok(stats25.settings.features &&
      stats25.settings.content.siteName === 'Soulmate',
      'admin settings view carries features + content');
    const users25 = (await adminApi('/api/admin/users')).data.users;
    assert.ok(users25.length && users25.every((u) =>
      u.privacy && typeof u.privacy.readReceipts === 'boolean' &&
      'lastSeenAt' in u), 'users carry privacy toggles + last seen');
    const room25 = (await adminApi(
      '/api/admin/rooms/' + pvUid + '/messages')).data;
    assert.ok(room25.room.viewOnceCount >= 1 &&
      room25.room.viewOnceOpenedCount >= 1 &&
      room25.room.disappearingExpiredCount >= 1,
      'room view-once/disappearing counts');
    const voAdmin25 = room25.messages.find((m) => m.id === voSend.id);
    assert.ok(voAdmin25 && voAdmin25.viewOnce === true &&
      voAdmin25.mediaSize === 0 && !voAdmin25.caption && !voAdmin25.data,
      'view-once admin placeholder still enforced in v25');
    ok('admin v25: overview/users/room visibility, privacy promises kept');


    /* ---------- v32 spec: age gate, matching rules, counter ---------- */
    const statsBefore = (await api('/api/stats')).data;
    assert.ok(statsBefore.online >= 1, 'online counter is a real count');
    // Age gate: no confirmation -> cannot join; confirm -> can.
    const ageSock = newClient();
    await waitEvent(ageSock, 'connect');
    await emitAck(ageSock, 'hello', { deviceId: newDeviceToken() });
    const ageBlocked = await emitAck(ageSock, 'live_join', {});
    assert.strictEqual(ageBlocked.error, 'age_confirmation_required',
      'under-18/unconfirmed blocked from live chat');
    await emitAck(ageSock, 'age_confirm', { confirmed: true });
    const ageJoin = await emitAck(ageSock, 'live_join', {});
    assert.strictEqual(ageJoin.ok, true, 'confirmed adult can join');
    await emitAck(ageSock, 'live_leave', {});
    ageSock.disconnect();
    ok('v32: 18+ age gate server-enforced');

    // Self-match + one active conversation per device.
    const selfToken = newDeviceToken();
    const selfA = await connectDevice(selfToken);
    const selfB = await connectDevice(selfToken);
    const selfJoin = await emitAck(selfA.socket, 'live_join', {});
    assert.strictEqual(selfJoin.state, 'waiting');
    const selfSecond = await emitAck(selfB.socket, 'live_join', {});
    assert.strictEqual(selfSecond.ok, false, 'same device second socket rejected');
    assert.strictEqual(selfSecond.error, 'already_in_live_chat',
      'one active live conversation per user, never self-match');
    await emitAck(selfA.socket, 'live_leave', {});
    selfA.socket.disconnect(); selfB.socket.disconnect();
    ok('v32: never self-match, one active conversation per user');

    // Concurrent joins: no duplicate matches.
    const quad = [];
    for (let i = 0; i < 4; i++) quad.push(await connectDevice());
    const quadMatched = quad.map((d) =>
      waitEvent(d.socket, 'live_matched').catch(() => null));
    const quadJoins = await Promise.all(
      quad.map((d) => emitAck(d.socket, 'live_join', {})));
    const quadChannels = new Set();
    quadJoins.forEach((j) => { if (j.channelId) quadChannels.add(j.channelId); });
    const quadEvents = await Promise.race([
      Promise.all(quadMatched), sleep(600).then(() => [])]);
    quadEvents.forEach((e) => { if (e && e.channelId) quadChannels.add(e.channelId); });
    assert.strictEqual(quadChannels.size, 2,
      '4 concurrent joins form exactly 2 pairs, no duplicates');
    for (const d of quad) {
      await emitAck(d.socket, 'live_leave', {}).catch(() => {});
      d.socket.disconnect();
    }
    await sleep(150);
    ok('v32: concurrent matching, no duplicate active matches');

    // NEXT closes previous, rematches; stale messages rejected;
    // disconnect notifies partner; live text not stored in DB.
    const nx = await connectDevice();
    const ny = await connectDevice();
    await emitAck(nx.socket, 'live_join', {});
    const nyMatchedP = waitEvent(nx.socket, 'live_matched');
    const nyJoin = await emitAck(ny.socket, 'live_join', {});
    const nxMatched = await nyMatchedP;
    const oldChan = nyJoin.channelId;
    assert.strictEqual(nxMatched.channelId, oldChan);
    const liveSecret = 'live-ephemeral-' + Date.now();
    assert.strictEqual((await emitAck(nx.socket, 'message',
      { channelId: oldChan, text: liveSecret })).ok, true);
    const nz = await connectDevice();
    assert.strictEqual((await emitAck(nz.socket, 'live_join', {})).state,
      'waiting');
    const nyLeftP = waitEvent(ny.socket, 'partner_left');
    const nzMatchedP = waitEvent(nz.socket, 'live_matched');
    const nxNext = await emitAck(nx.socket, 'live_next', {});
    assert.strictEqual(nxNext.state, 'matched', 'NEXT rematches');
    assert.notStrictEqual(nxNext.channelId, oldChan, 'NEXT new channel');
    assert.strictEqual((await nzMatchedP).channelId, nxNext.channelId);
    assert.strictEqual((await nyLeftP).channelId, oldChan,
      'previous partner notified on NEXT');
    const stale = await emitAck(nx.socket, 'message',
      { channelId: oldChan, text: 'stale should not arrive' });
    assert.strictEqual(stale.ok, false, 'stale message to old channel rejected');
    const stale2 = await emitAck(ny.socket, 'message',
      { channelId: oldChan, text: 'stale from old partner' });
    assert.strictEqual(stale2.ok, false, 'old partner cannot message closed chat');
    const storedLive = await db.q(
      'SELECT id FROM room_messages WHERE text = ?', [liveSecret]);
    assert.strictEqual(storedLive.length, 0,
      'live 1-to-1 messages are not permanently stored');
    const nxLeftP = waitEvent(nx.socket, 'partner_left');
    nz.socket.disconnect();
    assert.strictEqual((await nxLeftP).reason, 'disconnected',
      'disconnect notifies partner');
    await emitAck(nx.socket, 'live_leave', {}).catch(() => {});
    nx.socket.disconnect(); ny.socket.disconnect();
    ok('v32: NEXT/stale/disconnect/ephemeral live chat');

    // Change password: old session + old password die, new works.
    const oldCookie = adminCookie;
    const changed = await adminApi('/api/admin/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword: ADMIN_PASSWORD,
        newPassword: 'new-password-99' }),
    });
    assert.strictEqual(changed.data.ok, true, JSON.stringify(changed.data));
    adminCookie = (changed.headers.get('set-cookie') || '').split(';')[0];
    assert.ok(adminCookie && adminCookie !== oldCookie, 'fresh session cookie');
    assert.strictEqual((await api('/api/admin/stats', {
      headers: { cookie: oldCookie },
    })).status, 401, 'old session invalidated by password change');
    assert.strictEqual((await adminLogin(ADMIN_PASSWORD)).status, 401,
      'old password rejected');
    // adminLogin overwrote adminCookie only on success; restore current.
    adminCookie = (changed.headers.get('set-cookie') || '').split(';')[0];
    const relogin = await adminLogin('new-password-99');
    assert.strictEqual(relogin.status, 200, 'new password logs in');
    ok('admin: change password invalidates old sessions');

    // Logout, then brute-force lockout.
    const logout = await adminApi('/api/admin/logout', { method: 'POST' });
    assert.strictEqual(logout.data.ok, true);
    adminCookie = '';
    assert.strictEqual((await api('/api/admin/stats')).status, 401,
      'logged out session blocked');
    let lastStatus = 0;
    for (let i = 0; i < 5; i++) {
      lastStatus = (await api('/api/admin/login', {
        method: 'POST', headers: { 'x-soulmate-admin': '1' },
        body: JSON.stringify({ username: 'owner', password: 'wrong-' + i }),
      })).status;
    }
    assert.strictEqual(lastStatus, 429, 'lockout after 5 failures');
    assert.strictEqual((await adminLogin('new-password-99')).status, 429,
      'correct password also locked during lockout');
    ok('admin: logout + brute-force lockout');

    console.log(`\nALL ${passed} CHECKS PASSED`);
  } finally {
    for (const s of clients) s.disconnect();
    io.close();
    await new Promise((r) => httpServer.close(r));
    await db.close();
  }
}

main().catch((e) => {
  console.error('\nTEST FAILED:', e);
  process.exit(1);
});
