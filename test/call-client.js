'use strict';
/* Client call regression checks. The 2026-12-18 "call does nothing" bug:
   call_incoming invoked showIncomingCall(), which was never defined, and
   incomingOffer was never assigned — callee silently never saw the call.
   These checks fail if that class of bug returns. */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'styles.css'), 'utf8');

assert(/function showIncomingCall\(data\)/.test(app), 'showIncomingCall is defined');
assert(/incomingOffer = data\.sdp/.test(app), 'incoming offer SDP is stored for accept');
assert(/callState = 'incoming'/.test(app), 'incoming state is set');
assert(app.includes('pendingIncoming = {'), 'pending incoming stored independent of currentConv');
assert(app.includes('showIncomingBanner(pendingIncoming.from)'),
  'compact top banner shown for incoming call');
assert(html.includes('id="incomingCallBanner"'), 'incoming banner in HTML');
assert(html.includes('id="incomingAcceptBtn"') && html.includes('>Accept<'),
  'banner has Accept button');
assert(html.includes('id="incomingDeclineBtn"') && html.includes('>Reject<'),
  'banner has Reject button');
assert(/\.incoming-call-banner\{[^}]*position:fixed;top:/.test(css),
  'banner is fixed at the TOP (not full-screen)');
assert(css.includes('z-index:1000'), 'banner above every screen');
assert(!app.includes('currentConv.channelId !== data.channelId) return;\n    showIncomingCall'),
  'call_incoming is NOT dropped when callee is outside that chat');
assert(app.includes("emitAck('call_rejoin'"),
  'accept-from-anywhere rejoins the channel before answering');
assert(app.includes('dismissIncomingCall('),
  'caller hang-up dismisses the ringing banner');
assert(app.includes('STR.callRinging'), 'caller sees Ringing feedback');
assert(app.includes("addEventListener('controllerchange'"),
  'service worker force-update reloads stale shells once');
assert(html.includes('app.js?v=10') && html.includes('styles.css?v=10'),
  'cache version bumped to v10');
assert(app.includes('navigator.vibrate'), 'incoming call vibrates on mobile');
assert(app.includes('turn:openrelay.metered.ca'), 'TURN relay fallback configured (mobile NAT)');
assert((app.match(/stun:/g) || []).length >= 3, 'multiple STUN servers configured');
assert(app.includes('armCallTimeout'), 'call timeouts armed (no endless ringing)');
assert(app.includes('STR.callFailed') && app.includes('STR.callNoAnswer'),
  'visible failure messages exist');
assert(!html.includes('id="callBtn" type="button" disabled'),
  'call button is not disabled (disabled = silent tap)');
assert(!css.includes('#0084ff'), 'no Messenger blue in Soulmate identity');
assert(css.includes('--accent:#29b6e8'), 'Soulmate cyan accent present');
assert(!/(^|\n)\s*\.peer\{[^}]*flex:1/.test(css),
  'header .peer flex rule is scoped (must not stretch .msg.peer bubbles)');
assert(css.includes('.chat-head .peer{') && css.includes('flex:1 1 auto'),
  'chat header peer still flexes in header row');
assert(css.includes('.messages>.msg-wrap') && css.includes('flex:0 0 auto'),
  'message wraps never grow in the column');
assert(/\.msg\{height:auto;min-height:0;flex:0 0 auto/.test(css),
  'bubbles size to content, never stretch');
console.log('  \u2713 call client: top banner any-screen, pending incoming, TURN, SW update');
console.log('ALL CALL CLIENT CHECKS PASSED');
