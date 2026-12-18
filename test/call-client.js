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
assert(html.includes('app.js?v=16') && html.includes('styles.css?v=16'),
  'cache version bumped to v16');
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
assert(html.includes('logo-mark') && html.includes('hero-logo'), 'Soulmate logo in topbar + homepage');
const icon = fs.readFileSync(path.join(__dirname, '..', 'public', 'icon.svg'), 'utf8');
assert(icon.includes('#29b6e8') && icon.includes('#0e7ea8'), 'favicon is the two-bubble Soulmate logo');
assert(css.includes('body.in-chat .topbar{display:none}'), 'chat view: one slim header, topbar hidden');
assert(css.includes('.uid-bar{') && css.includes('flex-wrap:nowrap'), 'UID bar slim single line');
assert(!html.includes('status-strip'), 'homepage status strip removed');
assert(html.includes('No sign-up'), 'homepage keeps only No sign-up');
assert(html.includes('class="uid-input"'), 'full-width UID input');
assert(css.includes('.uid-input{') && css.includes('width:100%'), 'UID input full width in CSS');
assert(app.includes('function swipeReplyDecision(dx, dy)'), 'swipe-to-reply decision logic present');
assert(app.includes('swipeDx >= 48'), 'swipe threshold ~48px triggers reply');
assert(app.includes('navigator.vibrate(15)'), 'swipe reply haptic');
assert(css.includes('touch-action:pan-y'), 'vertical scroll preserved during swipe');
assert(css.includes('.swipe-reply-icon'), 'reply icon reveals during swipe');
assert(app.includes('room_member_joined'), 'group join events handled');
assert(app.includes('Audio calls work in 2-person chats.'), 'group call explanation present');
assert(app.includes('msg-sender') || css.includes('.msg-sender'), 'group sender name label');
assert(!app.includes('msg-action-btn') && !css.includes('msg-action-btn'),
  'no always-visible emoji/react button beside message bubbles');
assert(!app.includes("textContent = '😊'"), 'no automatic emoji beside every message');
assert(app.includes('openMsgMenu(id, bubble)') && app.includes('REACTION_EMOJIS'),
  'reactions still available via tap/long-press message menu');
assert(app.includes('reaction-badge') && css.includes('.reaction-badge'),
  'actual reactions still show as small badge on bubble corner');
assert(css.includes('auroraDrift') && css.includes('rgba(139,92,246') && css.includes('rgba(236,72,153'),
  'colourful aurora backdrop (cyan/violet/pink glows) present');
assert(html.includes('chat-scene') && html.includes('scene-umbrella') && html.includes('scene-figures'),
  'animated scene: two people under one umbrella behind chat');
assert(!css.includes('rainFall') && !css.includes('scene-rain') && !html.includes('scene-rain') &&
  !css.includes('scene-ripple') && !html.includes('scene-ripple'),
  'scene has no rain or puddle ripples (owner removed rain)');
assert(css.includes('heartFloat 20s') && css.includes('starTwinkle'),
  'scene animates gently: hearts float up slowly, stars twinkle');
assert(html.includes('cy="178"') && html.includes('opacity=".30"'),
  'moon sits lower and faint/hidden in the chat scene');
assert(css.includes('.chat-scene{position:absolute') && css.includes('pointer-events:none'),
  'scene sits dimmed behind messages, never blocks taps');
assert(css.includes('prefers-reduced-motion'), 'backdrop drift respects reduced motion');
assert(css.includes('.msg.system,.time-divider') && css.includes('rgba(5,10,24,.55)'),
  'system/time labels on dark pill, readable over backdrop');
assert(html.includes('id="attachSheet"') && html.includes('attachGifBtn') &&
  html.includes('attachStickerBtn') && html.includes('id="emojiBtn"'),
  'attachment sheet (+): Photo / GIF / Sticker + emoji picker button');
assert(html.includes('Built-in animated set'), 'GIF honestly labelled built-in set');
assert(!html.includes('attachDocBtn') && !html.includes('attachContactBtn'),
  'document/contact excluded by owner');
assert(app.includes('function formatMessageHtml') && app.includes('escapeHtml(text)'),
  'formatting escapes HTML before applying markers');
const fmtSrc = app.slice(app.indexOf('function escapeHtml'),
  app.indexOf('function showScreen'));
const formatMessageHtml = eval(fmtSrc + '; formatMessageHtml');
assert.strictEqual(formatMessageHtml('*bold* _it_ ~gone~ `code`'),
  '<strong>bold</strong> <em>it</em> <s>gone</s> <code>code</code>');
assert.strictEqual(formatMessageHtml('<script>alert(1)</script> *x*'),
  '&lt;script&gt;alert(1)&lt;/script&gt; <strong>x</strong>',
  'formatting cannot inject HTML');
assert(!app.includes('mymemory') && !html.includes('msgMenuTranslate'),
  'translation removed (not in owner final list)');
assert(!html.includes('viewOnceToggle') && !app.includes('view_once'),
  'view-once removed (not in owner final list)');
assert(html.includes('id="attachVideoBtn"') && html.includes('id="videoPanel"') &&
  html.includes('max 60s') && html.includes('max 8 MB'),
  'attachment sheet has Video Message, caps stated in UI');
assert(app.includes("facingMode: 'user'") && app.includes('MAX_VIDEO_SECONDS = 60') &&
  app.includes('MAX_VIDEO_BYTES = 8 * 1024 * 1024') &&
  app.includes('videoBitsPerSecond: 800000'),
  'video record: front camera, 60s/8MB caps, bitrate-capped');
assert(app.includes('function addVideoMessage') && app.includes("socket.on('video'") &&
  app.includes('STR.cameraDenied'),
  'inline video bubble + graceful camera-denied handling');
console.log('  \u2713 call client: top banner any-screen, pending incoming, TURN, SW update');
console.log('ALL CALL CLIENT CHECKS PASSED');
