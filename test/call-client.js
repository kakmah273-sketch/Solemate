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

/* v33: owner removed audio call, voice messages and video
   recording entirely. No microphone use anywhere in client. */
assert(!html.includes('id="callBtn"') && !html.includes('id="consentPill"') &&
  !html.includes('id="incomingCallBanner"') && !html.includes('id="callConsentToggle"'),
  'v33: no call button / Allow pill / incoming banner');
assert(!app.includes('showIncomingCall') && !app.includes('RTCPeerConnection') &&
  !app.includes("emitAck('call_offer'") && !app.includes('RING_PATTERNS'),
  'v33: no call signaling or ringtone in client');
assert(!app.includes('getUserMedia'),
  'v33: no getUserMedia anywhere (no mic permission popup ever)');
assert(!html.includes('id="voiceBtn"') && !html.includes('id="recordBar"') &&
  !html.includes('id="attachVideoBtn"') && !html.includes('id="videoPanel"'),
  'v33: no mic button, voice bar, or video recording UI');
assert(app.includes('function addVoiceMessage') && app.includes('function addVideoMessage'),
  'v33: old voice/video bubbles in history still play');
assert(app.includes("addEventListener('controllerchange'"),
  'service worker force-update reloads stale shells once');
assert(html.includes('app.js?v=51') && html.includes('styles.css?v=51'),
  'cache version bumped to v41');
const sw = fs.readFileSync(path.join(__dirname, '..', 'public', 'sw.js'), 'utf8');
assert(sw.includes('awami-league-chat-v51') && sw.includes('app.js?v=51') && sw.includes('styles.css?v=51'),
  'service worker cache v41 everywhere');
assert(css.includes('.chat-shell .chat-head .back-btn,.chat-shell .chat-head .overflow-btn{') &&
  css.includes('color:#33424a;background:transparent'),
  'v36: three-dot + back arrow dark on light header (were white/invisible)');
assert(css.includes('.chat-shell[data-mode="dark"] .chat-head .overflow-btn{color:#d7dee2}') &&
  css.includes('.chat-shell[data-mode="dark"] .chat-brand-meta strong{color:#e9edef}'),
  'v36: three-dot + brand light on dark header via data-mode');
assert(css.includes('.chat-shell .overflow-btn svg{width:22px;height:22px'),
  'v36: three dots proper visible size, tap target unchanged');
const headHtml = html.slice(html.indexOf('chat-head'), html.indexOf('uid-bar'));
assert(headHtml.includes('chat-corner-photo') && headHtml.includes('/hasina.jpg') && headHtml.includes('id="chatBrandName">Awami League Chat') &&
  headHtml.includes('id="activeIndicator"') && headHtml.includes('>Active</span>'),
  'v40: header = small boat logo + Awami League Chat + Active only');
assert(!headHtml.includes('peerName') && !headHtml.includes('peerStatus') &&
  !headHtml.includes('Private chat') && !headHtml.includes('Active now') &&
  !headHtml.includes('Disconnected'),
  'v33: no peer name/status/Private chat text in header');
assert(app.includes("Number(currentConv.onlineCount || 0) >= 2") &&
  app.includes("ind.classList.toggle('hidden', !active)"),
  'v33: Active shown only when both sides connected');
assert(css.includes('.chat-shell .next-inline-btn{') &&
  css.includes('min-width:60px') && !html.includes('liveActionBar'),
  'v34: slim inline NEXT beside composer, no separate bar');
assert(css.includes('.chat-shell #imagePreviewBar{display:flex') &&
  !html.includes('Send this image?'),
  'v33: compact image preview bar');
assert(css.includes('.chat-shell .seen-label{font-size:.66rem'),
  'v33: small Seen label');
assert(css.includes('.chat-shell #sendBtn{background:#c3cfca;box-shadow:none}') &&
  css.includes('.chat-shell .composer.has-text #sendBtn{background:#075e54'),
  'v35: Send only round button, grey empty / deep-teal with text');
assert(!css.includes('#0084ff'), 'no Messenger blue in Soulmate identity');
assert(css.includes('--al-green:#006a4e') && css.includes('--al-red:#f42a41'), 'v39: Awami League green/red identity');
assert(!/(^|\n)\s*\.peer\{[^}]*flex:1/.test(css),
  'header .peer flex rule is scoped (must not stretch .msg.peer bubbles)');
assert(css.includes('.chat-head .peer{') && css.includes('flex:1 1 auto'),
  'chat header peer still flexes in header row');
assert(css.includes('.messages>.msg-wrap') && css.includes('flex:0 0 auto'),
  'message wraps never grow in the column');
assert(/\.msg\{height:auto;min-height:0;flex:0 0 auto/.test(css),
  'bubbles size to content, never stretch');
assert(html.includes('/logo.png') && html.includes('hero-logo'), 'official logo in topbar + homepage');
const icon = fs.readFileSync(path.join(__dirname, '..', 'public', 'icon.svg'), 'utf8');
assert(icon.includes('/logo.png'), 'v43: favicon official logo');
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
assert(!app.includes('Audio calls work'), 'v33: no group call explanation');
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
assert(html.includes('imageViewOnceToggle') && app.includes('view_once_open'),
  'view once added (owner v24 privacy list supersedes earlier exclusion)');
assert(!html.includes('id="attachVideoBtn"') && !app.includes('openVideoRecorder'),
  'v33: video recording removed from attachment sheet');
assert(app.includes('function addVideoMessage') && app.includes("socket.on('video'"),
  'v33: received/old video bubbles still render');

/* ---- v17: full message controls + chat settings ---- */
assert(html.includes('id="chatSettingsBtn"') && html.includes('id="settingsModal"') &&
  html.includes('Chat settings'), 'overflow has Chat settings sheet');
assert(html.includes('id="starredBtn"') && html.includes('id="starredModal"') &&
  app.includes("emitAck('starred_list'"), 'starred messages view');
assert(html.includes('id="selectBtn"') && html.includes('id="selectBar"') &&
  html.includes('id="selectCopyBtn"') && !html.includes('id="selectForwardBtn"') &&
  html.includes('id="selectStarBtn"') && html.includes('id="selectDeleteBtn"') &&
  app.includes('function enterSelectMode'), 'select multiple bar');
assert(html.includes('id="pinnedBanner"') && html.includes('id="pinnedUnpinBtn"') &&
  app.includes("emitAck('pin_message'") && app.includes("socket.on('pinned_message'"),
  'pinned banner + pin/unpin');
assert(!html.includes('id="forwardModal"') && !html.includes('id="forwardUidInput"') &&
  !app.includes("emitAck('forward_message'") && !app.includes('openForwardModal') &&
  !app.includes("add('Forward'"),
  'v35: Forward removed from menu/select/modal entirely');
assert(html.includes('id="infoModal"') && app.includes("emitAck('message_info'"),
  'message info modal');
assert(app.includes("emitAck('edit_message'") && html.includes('id="editBar"') &&
  app.includes("socket.on('message_edited'") && app.includes('15 * 60 * 1000'),
  'edit own text within 15 minutes, inline edit bar');
assert(app.includes("'delete_message'") && app.includes('confirmDeleteMessage') &&
  app.includes('🚫 This message was deleted') && app.includes("socket.on('message_deleted'"),
  'delete for everyone/me with placeholder + confirm');
assert(app.includes("emitAck('star_message'") && app.includes('entry.starred'),
  'star/unstar');
assert(css.includes('.msg-ticks.read') && css.includes('#38bdf8') &&
  app.includes('function renderTicks') && app.includes("socket.on('delivered'") &&
  app.includes("socket.emit('delivered'"), 'ticks sent/delivered/read-blue + delivered emit');
assert(app.includes('✓✓') && app.includes('isGroupChat() ? read'),
  'group read tick shows count');
assert(!app.includes('Forwarded') && app.includes("'Edited'") &&
  !css.includes('.msg-forwarded') && css.includes('.msg-caption'),
  'v35: no Forwarded label; edited label + media caption kept');
assert(app.includes('function fmtDayLabel') && app.includes("'Today'") &&
  app.includes("'Yesterday'") && css.includes('.date-divider'),
  'date separators Today/Yesterday/date');
assert(app.includes('unreadDividerBeforeId') && app.includes('Unread messages') &&
  app.includes('mySeenMessageId') && css.includes('.unread-divider'),
  'unread divider from mySeenMessageId/unreadCount');
assert(app.includes('scrollToMessage(replyTo.id)') && css.includes('highlight-flash'),
  'reply quote tap jumps + highlights');
assert(!app.includes("socket.on('recording'") && !html.includes('recordingIcon'),
  'v33: no recording indicator (no recording anywhere)');
assert(html.includes('id="attachCameraBtn"') && html.includes('id="cameraInput"') &&
  html.includes('capture="environment"') && html.includes('id="cameraBtn"'),
  'camera in attach sheet + composer, capture input');
assert(app.includes("store.get('drafts'") && app.includes('saveDraft(chatKey()') &&
  app.includes("'Draft: '") && css.includes('.draft-preview'),
  'per-chat drafts + recent Draft preview');
assert(html.includes('id="imageCaptionInput"') && app.includes('slice(0, 200)'),
  'image caption input sent as caption <=200');
assert(css.includes('.msg-body{user-select:text') && app.includes('Select text') &&
  app.includes('function selectMessageText'), 'text selection');
assert(app.includes("addEventListener('paste'") && app.includes('clipboardData'),
  'paste image into composer');
assert(!app.includes("emitAck('rename_chat'") &&
  !html.includes('id="chatNameInput"') && !html.includes('id="chatNameSaveBtn"'),
  'v35: Chat name option removed from settings');
assert(html.includes('data-wallpaper="cream"') && html.includes('data-wallpaper="mint"') &&
  html.includes('data-wallpaper="pearl"') && !html.includes('id="wallpaperUpload"') &&
  !html.includes('data-wallpaper="custom"') && !app.includes('compressWallpaper') &&
  css.includes('[data-wallpaper="cream"]'),
  'v35: built-in backgrounds only, no My photo upload');
assert(!html.includes('id="themeChips"') && !html.includes('data-theme="violet"') &&
  app.includes("shell.dataset.theme = 'ocean'"),
  'v36: separate theme option removed, fixed Classic');
assert(!html.includes('data-bubble=') && !html.includes('id="bubbleChips"') &&
  app.includes("shell.dataset.bubble = 'rounded'"),
  'v35: Bubble style option removed, fixed rounded bubbles');
assert(!html.includes('id="fontSizeChips"') && !html.includes('data-fontsize=') &&
  app.includes("shell.dataset.fontsize = 'm'"),
  'v36: font size option removed, fixed size');
assert(!html.includes('data-tone=') && !html.includes('id="toneChips"') &&
  !html.includes('id="notifToggleBtn"') &&
  app.includes('notifications always off, no toggle, no tone'),
  'v36: notification option removed, always off');
assert(!html.includes('data-ringtone') && !app.includes('ringToneInt'),
  'v33: call ringtone settings removed');
assert(!html.includes('id="mediaHideToggleBtn"') &&
  app.includes("shell.classList.remove('hide-media')"),
  'v36: hide-media option removed from settings');
assert(!html.includes('id="pinModal"') && !html.includes('id="lockSetBtn"') &&
  !app.includes('hashPin') && app.includes('cleanStoredPrefs'),
  'v35: Chat lock removed, stored PIN locks stripped (never traps)');
assert(html.includes('id="archivedToggle"') && html.includes('id="archivedList"') &&
  app.includes('pinnedChat') && app.includes("emitAck('recent_summary'") &&
  app.includes('handleOtherRoomMessage') && css.includes('.unread-badge'),
  'archive/mute/pin recent + summary + unread badge');
assert(app.includes("store.get('chatPrefs'") || app.includes("allChatPrefs"),
  'per-chat prefs in soulmate:chatPrefs');
assert(app.includes('reportMessageId') && app.includes('messageId: reportMessageId'),
  'report a specific message');
/* ---- design clarity audit asserts ---- */
assert(css.includes('.msg-menu-item{') && /msg-menu-item\{[^}]*min-height:44px/.test(css),
  'menu items 44px touch targets');
assert(/\.chip\{[^}]*min-height:44px/.test(css) || css.includes('.chip,.toggle-btn{min-height:44px}'),
  'settings chips 44px');
assert(css.includes('width:min(560px,calc(100vw - 24px))'),
  'modals/settings capped to viewport width');
assert(css.includes('width:min(300px,calc(100vw - 24px))') &&
  css.includes('max-height:min(46dvh,380px)'),
  'message menu fits mobile and scrolls');
assert(css.includes('@media (max-width:460px)') && css.includes('.camera-btn{display:none}'),
  'composer never squeezed at 360px (camera moves to attach sheet)');
assert(css.includes('--muted:#a7b8cf'), 'muted text contrast raised');
assert(/\.overflow-item\{min-height:44px/.test(css), 'overflow items 44px');
assert(css.includes('.recent-dots{') && /recent-dots\{[^}]*min-width:44px;min-height:44px/.test(css),
  'recent row menu button 44px');

console.log('  \u2713 v33 client: no call/voice/video, clean header, SW update');
console.log('ALL CALL CLIENT CHECKS PASSED');

/* ---- v18: full-control admin + login hardening ---- */
const adminHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'admin.html'), 'utf8');
const serverJs = fs.readFileSync(path.join(__dirname, '..', 'src', 'server.js'), 'utf8');
assert(adminHtml.includes('id="loginForm"') && adminHtml.includes('Admin login'),
  'admin has username+password login form');
assert(!adminHtml.includes('x-admin-token') && !adminHtml.includes('Admin token'),
  'no token paste in admin UI');
for (const tab of ['Overview', 'All Chats', 'Users', 'Reports', 'Appeals', 'Blocks',
                   'Restricted', 'Announcement', 'Site Controls', 'Action Log', 'Account']) {
  assert(adminHtml.includes('>' + tab), 'admin tab: ' + tab);
}
assert(html.includes('announcementBarChat') && html.includes('maintenanceOverlay'),
  'in-chat announcement banner + maintenance overlay present');
assert(html.includes('Bangladesh Awami League Chatting Site is taking a short break'), 'maintenance message present');
assert(app.includes('applySiteSettings') && app.includes("socket.on('site_settings'"),
  'public site applies admin settings live');
assert(serverJs.includes('scryptSync') && serverJs.includes('ADMIN_USERNAME') &&
  serverJs.includes('ADMIN_PASSWORD'), 'scrypt password verify from env credentials');
assert(serverJs.includes('HttpOnly; SameSite=Strict'), 'signed httpOnly SameSite=Strict session cookie');
assert(serverJs.includes('admin_login_locked'), 'brute-force lockout logged');
assert(!serverJs.includes("req.get('x-admin-token')"), 'token-header auth removed server-side');
assert(serverJs.includes("frame-ancestors 'none'"), 'CSP frame-ancestors set');
/* ---- v19: hidden owner entry ---- */
assert(app.includes('hiddenOwnerEntry') && app.includes("typed === 'admin'"),
  'typing admin opens admin login');
assert(app.includes("t.tagName === 'INPUT'") && app.includes("t.tagName === 'TEXTAREA'") && app.includes('t.isContentEditable'),
  'admin typing ignored inside fields/composer');
assert(app.includes('taps >= 5') && app.includes("querySelectorAll('.brand, .hero-logo')"),
  'five logo taps open admin');
assert(app.includes("window.location.hash === '#owner'"), '#owner link opens admin');
assert(!html.includes('href="/admin.html"') && !html.includes("href='/admin.html'"),
  'no visible admin link on public page');
/* ---- v20: admin JS external (CSP script-src 'self' blocks inline) ---- */
assert(!/<script(?!\s+src=)/.test(adminHtml), 'admin.html has no inline script (CSP-safe)');
assert(adminHtml.includes('<script src="/admin.js?v=51"></script>'), 'admin.html loads external admin.js');
const adminJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'admin.js'), 'utf8');
assert(adminJs.includes('loginForm') && adminJs.includes('/api/admin/login'),
  'admin.js contains the login handler');
assert(!/\son(click|submit|change|input|load)=/.test(adminHtml), 'no inline event handlers in admin.html');
assert(!/<script(?!\s+src=|\s+type="application\/ld\+json")/.test(html),
  'index.html has no inline executable script (CSP-safe)');
assert(serverJs.includes("script-src 'self'") && !serverJs.includes("script-src 'self' 'unsafe-inline'"),
  'CSP script-src stays strict, no unsafe-inline');
console.log('call-client checks passed');
/* ---- v21: composer scrollbar hidden ---- */
assert(css.includes('.composer textarea::-webkit-scrollbar') && css.includes('scrollbar-width:none'),
  'message box shows no up/down scrollbar arrows beside Send');
/* ---- v22: compact admin history ---- */
assert(adminHtml.includes('.history-thread{') && adminHtml.includes('width:fit-content;max-width:78%'),
  'admin history uses small fit-content chat bubbles');
assert(adminJs.includes('historyHtml') && adminJs.includes('senderSides') && adminJs.includes('history-del'),
  'admin history alternates senders with a small delete button');
assert(!adminHtml.includes('.history-msg{display:flex;gap:12px'),
  'no big full-width history boxes in admin');
assert(serverJs.includes('admin\\.html|admin\\.js'),
  'admin shell served no-cache so fixes appear on reopen');
/* ---- v23: phone back + compact settings ---- */
assert(app.includes('handlePhoneBack') && app.includes('closeTopLayer') &&
  app.includes("window.addEventListener('popstate'"),
  'phone back closes top layer and returns to chat');
assert(app.includes("'settingsModal'") && app.includes('ensureBackGuard'),
  'back guard covers chat settings and other functions');
assert(html.includes('id="settingsBackBtn"') && app.includes('settingsBackBtn'),
  'chat settings has a visible back button');
assert(css.includes('.settings-modal{width:min(380px') &&
  css.includes('.chip{min-height:38px'),
  'chat settings minimized with clear compact font');
/* ---- v24: privacy ---- */
assert(html.includes('Privacy · Private chat') && html.includes('Privacy · Private chat'),
  'honest Private chat label in settings, plain text (v35)');
assert(!/end-to-end|End-to-End|E2EE/i.test(html + app + adminHtml + adminJs),
  'no fake end-to-end encryption claim anywhere');
assert(!html.includes('id="readReceiptsToggleBtn"') &&
  !html.includes('id="onlineStatusToggleBtn"') &&
  !html.includes('id="lastSeenToggleBtn"') &&
  html.includes('id="disappearingChips"') &&
  serverJs.includes('readReceipts: true'),
  'v36: read receipts automatic on; disappearing kept');
assert(html.includes('id="privacyBlockBtn"') && html.includes('id="privacyReportBtn"') &&
  app.includes('privacyBlockBtn') && app.includes('privacyReportBtn'),
  'block/report contact buttons in privacy section');
assert(html.includes('id="imageViewOnceToggle"') &&
  !html.includes('id="videoViewOnceToggle"') &&
  app.includes('view_once_open') && app.includes('addViewOnceMessage'),
  'view once toggle for photo preview (video recording removed v33)');
assert(app.includes('view-once-hidden') &&
  app.includes('Screenshots cannot be fully blocked on the web'),
  'view-once screenshot deterrent with honest wording');
assert(!html.includes('id="fingerprintToggleBtn"') &&
  !html.includes('id="fingerprintUnlockBtn"') &&
  !app.includes('navigator.credentials.create') &&
  !app.includes('isUserVerifyingPlatformAuthenticatorAvailable'),
  'v35: Fingerprint option removed entirely');
assert(app.includes("socket.emit('privacy_settings'") &&
  app.includes('disappearingPayload') && app.includes('expiresAt'),
  'privacy settings sent to server; disappearing payload wired');
assert(serverJs.includes('privacy_read_receipts') ||
  fs.readFileSync(path.join(__dirname, '..', 'src', 'db.js'), 'utf8')
    .includes('privacy_read_receipts'),
  'privacy persisted on server device record');

/* ---- v25: whole website under admin control ---- */
assert(adminHtml.includes('data-feature="viewOnceEnabled"') &&
  adminHtml.includes('data-feature="imagesEnabled"') &&
  adminHtml.includes('data-feature="disappearingEnabled"') &&
  !adminHtml.includes('data-feature="chatLockEnabled"') &&
  !adminHtml.includes('data-feature="fingerprintEnabled"') &&
  !adminHtml.includes('data-feature="privacyControlsEnabled"') &&
  adminHtml.includes('data-feature="typingEnabled"'),
  'admin Site Controls has feature toggles');
assert(adminHtml.includes('data-content="siteName"') &&
  adminHtml.includes('data-content="heroTagline"') &&
  adminHtml.includes('data-content="liveTitle"') &&
  adminHtml.includes('data-content="uidTitle"') &&
  adminHtml.includes('data-content="privateChatLabel"'),
  'admin Site Controls has editable site content');
assert(adminHtml.includes('id="ovViewOnce"') &&
  adminHtml.includes('id="ovDisappearing"') &&
  !adminHtml.includes('id="ovPrivacyOff"'),
  'admin Overview shows view-once/disappearing counts');
assert(adminJs.includes("querySelectorAll('[data-feature]')") &&
  adminJs.includes("querySelectorAll('[data-content]')") &&
  adminJs.includes('features, content'),
  'admin saves feature toggles + content');
assert(app.includes('FEATURE_DEFAULTS') && app.includes('featureOn(') &&
  app.includes("querySelectorAll('[data-feature]')") &&
  app.includes('featureOffToast'),
  'client hides admin-disabled features and toasts feature-off');
assert(html.includes('id="heroTitle"') && html.includes('id="liveTitle"') &&
  html.includes('id="uidTitle"') && !html.includes('id="privateChatLabel"') &&
  app.includes("setText('heroTitle'") &&
  app.includes("setText('chatBrandName', shortName)"),
  'editable content applied via textContent');
assert(serverJs.includes('FEATURE_KEYS') &&
  serverJs.includes('feature_disabled') &&
  serverJs.includes('CONTENT_DEFAULTS'),
  'server feature gates + content defaults');
assert(!/end-to-end|End-to-End|E2EE/i.test(html + app + adminHtml + adminJs),
  'still no fake end-to-end encryption claim anywhere (v25)');

/* ---- v26 UI/UX clarity ---- */
assert(html.includes('app.js?v=51') && html.includes('styles.css?v=51') &&
  sw.includes('awami-league-chat-v51') && adminHtml.includes('/admin.js?v=51'),
  'v41 cache everywhere');
assert(css.includes(':focus-visible') && adminHtml.includes(':focus-visible'),
  'visible focus indicators site + admin');
assert(html.includes('aria-live="polite" aria-atomic="true"') &&
  html.includes('role="log"') && html.includes('skip-link'),
  'aria-live toast, message log role, skip link');
assert(!html.includes('chatEmpty') && !html.includes('say hello') &&
  app.includes('empty-state') && adminJs.includes('empty-state'),
  'v37: no empty-chat box; starred/admin empty states kept');
assert(app.includes("e.key === 'Escape'") && app.includes('closeTopLayer()') &&
  app.includes("e.key === 'Tab'"),
  'Esc closes top layer, Tab trapped in open modal');
assert(html.includes('id="dropOverlay"') && app.includes('Drop image to send') === false &&
  html.includes('Drop image to send') && app.includes("addEventListener('drop'"),
  'drag & drop image into chat with overlay');
assert(app.includes("confirm('Block this person?") &&
  app.includes("confirm('Block this contact?") &&
  adminJs.includes("confirm('Delete room"),
  'confirmation before block and admin destructive actions');
assert(html.includes('title="Connect one-to-one') &&
  html.includes('title="Create a new group UID') &&
  html.includes('aria-describedby="uidError"') &&
  app.includes("setAttribute('aria-invalid', 'true')"),
  'tooltips + validation feedback on UID form');
assert(adminHtml.includes('id="adminBreadcrumb"') &&
  adminHtml.includes('role="tablist"') && adminHtml.includes('aria-selected="true"') &&
  adminJs.includes('adminBreadcrumbCurrent'),
  'admin breadcrumb + active tab indicator');
assert(css.includes('--muted:#9db0c9') && css.includes('min-width:44px;min-height:44px') &&
  css.includes('overflow-x:clip') && css.includes('prefers-reduced-motion'),
  'contrast, touch targets, no horizontal overflow, reduced motion');
assert(app.includes('toast-error') && app.includes('toast-success') &&
  css.includes('.spinner.small'),
  'success/error toast kinds + loading spinner');
/* rejection list stays absent */
assert(!/end-to-end|End-to-End|E2EE/i.test(html + app + adminHtml + adminJs),
  'v26: still no fake encryption claim');
assert(html.includes('Privacy · Private chat') && html.includes('id="onlineCount"'),
  'v26: Private chat label, no public numeric online count');
assert(!/rain/i.test(html.split('chat-scene')[1].split('chat-head')[0]),
  'v26: no falling rain in animated background');

/* ---- v28: chatting page like owner's reference screenshot ---- */
assert(css.includes('.chat-shell .chat-head{background:#008069'),
  'v28: deep teal-green chat header');
assert(css.includes('background-color:#ece5dd') &&
  css.includes('.chat-shell[data-wallpaper="scene"] .chat-scene{display:none}'),
  'v28: cream chat background, animated scene replaced on chat page');
assert(css.includes('.chat-shell .msg.peer{background:#fff') &&
  css.includes('.chat-shell .msg.me{background:#d9fdd3'),
  'v28: light grey peer bubble, pale-green own bubble');
assert(css.includes('color:#111b21') && css.includes('.msg-ticks.read{color:#53bdeb}'),
  'v28: dark bubble text, blue read ticks');
assert(css.includes('.chat-shell .msg.system') && css.includes('background:#fdf3c6') &&
  css.includes('.chat-shell .time-divider'),
  'v28: centered system/date pills');
assert(html.includes('placeholder="Type a message"') &&
  html.indexOf('id="emojiBtn"') < html.indexOf('id="messageInput"') &&
  html.indexOf('id="messageInput"') < html.indexOf('id="attachBtn"') &&
  html.indexOf('id="attachBtn"') < html.indexOf('id="cameraBtn"') &&
  !html.includes('id="voiceBtn"') && html.includes('id="sendBtn"'),
  'v33: composer pill emoji/type/attach/camera + Send only (no mic)');
assert(css.includes('.chat-shell #voiceBtn,.chat-shell #sendBtn') &&
  css.includes('background:#00a884') && css.includes('border-radius:50%') &&
  app.includes("$('composer').classList.toggle('has-text'"),
  'v33: round Send button, green when text present');
assert(app.includes('bubble.insertBefore(label, bubble.firstChild)') &&
  css.includes('.chat-shell .msg-sender'),
  'v28: group sender name inside peer bubble');
assert(css.includes('[data-theme]:not([data-theme="ocean"])') &&
  css.includes('.chat-shell[data-fontsize="m"] .msg'),
  'v28: custom theme/font-size prefs still override default');
assert(!/end-to-end|End-to-End|E2EE/i.test(html + app + adminHtml + adminJs) &&
  html.includes('Privacy · Private chat'),
  'v28: still no fake encryption claim, Private chat kept');

/* ---- v28: owner phone-test fixes + 10 backgrounds ---- */
assert(html.includes('app.js?v=51') && html.includes('styles.css?v=51') &&
  sw.includes('awami-league-chat-v51') && adminHtml.includes('/admin.js?v=51'),
  'v41 cache everywhere');
assert(css.includes('.chat-shell .back-btn{') &&
  css.includes('background:transparent;border:0;border-radius:50%') &&
  css.includes('.chat-shell .chat-brand-meta strong{'),
  'v33: plain back arrow, small Soulmate brand in header');
assert(!html.includes('class="peer-status-row"') && !html.includes('id="peerStatus"'),
  'v33: peer status row removed from header');
assert(css.includes('-webkit-tap-highlight-color:transparent') &&
  css.includes('.chat-shell #messageInput:focus') &&
  css.includes('outline:none;box-shadow:none;border:0') &&
  css.includes('.chat-shell .composer-pill:focus-within'),
  'v28: no focus border/outline mark while chatting');
assert(css.includes('.chat-shell[data-bubble="rounded"] .msg:not(.image-msg)') &&
  css.includes('border-radius:8px') &&
  css.includes('.chat-shell .msg-meta{float:none;justify-content:flex-end'),
  'v28: screenshot bubble radius, time bottom-right inside');
const wpNames = ['cream','mint','sky','blush','lavender','sand','sage','peach','mist','pearl'];
assert(wpNames.every((n) => html.includes('data-wallpaper="' + n + '"') &&
  css.includes('[data-wallpaper="' + n + '"]{--wp-bg:')),
  'v28: 10 soft chat backgrounds with preview swatches');
assert(app.includes("wallpaper: 'cream'") && app.includes('WALLPAPER_LEGACY') &&
  app.includes('normalizeWallpaper') && html.includes('Chat background') &&
  html.includes('wallpaper-swatch') && css.includes('.wallpaper-swatch.active::after'),
  'v28: Cream default, legacy prefs mapped, picker in Theme settings');
assert(!/end-to-end|End-to-End|E2EE/i.test(html + app + adminHtml + adminJs) &&
  html.includes('Privacy · Private chat'),
  'v28: still no fake encryption claim, Private chat kept');

/* ---- v29: mobile sending — keyboard stays, message crisp ---- */
assert(app.includes('refocusComposer') &&
  app.includes("input.focus({ preventScroll: true })"),
  'v29: send tap keeps textarea focus, keyboard stays open');

/* ---- v30: send tap must actually send (v29 touchstart bug) ---- */
assert(!app.includes("'touchstart'") &&
  app.includes("$('sendBtn').addEventListener('pointerdown'") &&
  app.includes("$('sendBtn').addEventListener('pointerup'") &&
  app.includes("$('sendBtn').addEventListener('click', sendChatMessage)"),
  'v30: no touchstart preventDefault suppressing send click; pointerup+click send');
assert(app.includes('getBoundingClientRect') &&
  app.includes('input.value = \'\';\n    refocusComposer();'),
  'v30: pointerup inside button only; input cleared synchronously, no double-send');
assert(html.includes('app.js?v=51') && sw.includes('awami-league-chat-v51'),
  'v35 cache');
assert(css.includes('.chat-shell[data-theme="ocean"] .msg.me:not(.sticker-msg)') &&
  css.includes('background:#d9fdd3;color:#111b21;opacity:1;filter:none'),
  'v29: own bubble pale-green with crisp dark text, no fade/blur');
assert(css.includes('overscroll-behavior:contain') &&
  css.includes('@media (max-width:1024px){.chat-shell{height:calc(100dvh - 54px)}}'),
  'v29: stable chat layout, no interface jump on keyboard');
assert(!/end-to-end|End-to-End|E2EE/i.test(html + app + adminHtml + adminJs),
  'v29: still no fake encryption claim');

/* ---- v33: WhatsApp messaging behaviour ---- */
assert(html.includes('id="jumpBottomBtn"') && html.includes('id="jumpUnreadBadge"') &&
  app.includes('function updateJumpBottomBtn()') && app.includes('jumpUnreadCount += 1') &&
  app.includes('wasNearBottom') && css.includes('.chat-shell .jump-bottom-btn{'),
  'v33: jump-to-bottom button with unread badge, no yank while reading history');
assert(app.includes('is typing…') && app.includes('typingRow'),
  'v33: typing indicator in chat area, header stays clean');
assert(app.includes("const tempId = 'tmp-'") && app.includes('pending: true') &&
  app.includes("entry.ticksEl.textContent = '🕐'") &&
  app.includes('msgRegistry.delete(tempId)') && app.includes('entry.pending = false'),
  'v33: instant optimistic bubble with clock, ack swaps id/tick');
assert(app.includes("window.matchMedia('(pointer: coarse)')") &&
  app.includes('mobile Enter = new line'),
  'v33: mobile Enter newline, desktop Enter sends');
assert(css.includes('@keyframes msgIn') && css.includes('.chat-shell .msg-wrap.msg-in') &&
  !/msgIn[^}]*blur/.test(css) && css.includes('@keyframes sendPop') &&
  css.includes('.chat-shell .composer.has-text #sendBtn'),
  'v33: subtle message-in + mic/send morph, never blur');
assert(css.includes('.chat-shell .msg-wrap.group-prev .msg::before{display:none}') &&
  app.includes('function refreshGrouping()'),
  'v33: grouped consecutive bubbles, tail only on first of group');
assert(html.includes('app.js?v=51') && sw.includes('awami-league-chat-v51'),
  'v35 cache');
assert(!/end-to-end|End-to-End|E2EE/i.test(html + app + adminHtml + adminJs) &&
  html.includes('Privacy · Private chat'),
  'v33: still no fake encryption claim, Private chat kept');

/* ---- v33 spec ---- */
assert(html.includes('Meet someone new. Every next.') &&
  html.includes('Bangladesh Awami League Chatting Site') && html.includes('Sheikh Hasina is coming, Bangladesh is coming.'), 'v40: tagline + full brand + slogan, English only');
assert(html.includes('ageGateModal') && app.includes('ageConfirmed18') &&
  app.includes('age_confirm'), 'v33: 18+ age gate client');
assert(html.includes('id="nextBtn"') && html.includes('>NEXT</button>') &&
  html.includes('id="disconnectBtn"') && !html.includes('liveActionBar'),
  'v34: NEXT inline, Disconnect in overflow menu');
assert(html.includes('searching-rings') &&
  html.includes('Searching for someone'), 'v33: searching animation');
assert(css.includes('.chat-shell .msg.peer{background:#f0f2f5}'),
  'v33: light grey incoming bubbles');
assert(html.includes('https://bangladesh-awami-league.onrender.com/og-image.png'),
  'v33: absolute og:image');
assert(app.includes("stats.online + ' online'"),
  'v33: real online counter updates');
assert(html.includes('app.js?v=51') && sw.includes('awami-league-chat-v51'),
  'v35 cache');
assert(!/End-to-End Encryption|end-to-end encrypted/i.test(html + app),
  'v33: still no fake encryption claim');

/* ---- v34: settings/back never disconnects + [NEXT][text][Send] ---- */
assert(!app.includes('consumeBackGuard') && !app.includes('suppressNextPop') &&
  !app.includes('backGuardActive'),
  'v34: old single-guard consume/suppress design removed');
assert((app.match(/try \{ history\.back\(\)/g) || []).length === 1 &&
  app.includes('function continueLeaving()'),
  'v34: history.back only when leaving from home, never on settings close');
assert(app.includes('function phoneBackAction(screen, layerCount)') &&
  app.includes('function desiredBackGuardDepth(screen, layerCount)') &&
  app.includes('let backGuardDepth = 0'),
  'v34: depth-counted back guard state machine');
assert(app.includes("'ageGateModal'") && app.includes("pendingAgeAction = null; hide('ageGateModal')"),
  'v34: age gate is a back layer (back closes it, stays on site)');
for (const id of ['muteToggleBtn','muteMenuBtn','wallpaperChips',
  'disappearingChips','privacyReportBtn','privacyBlockBtn',
  'settingsCloseBtn','settingsBackBtn']) {
  assert(html.includes('id="' + id + '"') && app.includes(id),
    'v34: settings control present + bound: ' + id);
}
const settingsSegment = app.slice(app.indexOf('/* ---- chat settings ---- */'),
  app.indexOf('/* ---- chat settings ---- */') + 9000);
assert(!settingsSegment.includes('history.back') &&
  !settingsSegment.includes('showScreen(') &&
  !settingsSegment.includes('live_leave') &&
  !settingsSegment.includes('room_leave'),
  'v34: no settings handler navigates or leaves the chat');
assert(app.includes('pendingSwReload = true') &&
  app.includes('function maybeReloadForSw()') &&
  app.includes("if (currentScreen !== 'home' || openLayerCount() > 0) return;"),
  'v34: SW update reload deferred out of chat/settings');
assert(app.includes('function maybeRejoinRoom()') &&
  app.includes('roomJoinedSocketId'),
  'v34: silent UID-room rejoin after socket reconnect');
const composerHtml = html.slice(html.indexOf('<form class="composer"'),
  html.indexOf('</form>', html.indexOf('<form class="composer"')));
assert(composerHtml.indexOf('id="nextBtn"') > -1 &&
  composerHtml.indexOf('id="nextBtn"') < composerHtml.indexOf('id="messageInput"') &&
  composerHtml.indexOf('id="messageInput"') < composerHtml.indexOf('id="sendBtn"'),
  'v34: row order [NEXT left][text box][Send right]');
assert(!html.includes('liveActionBar') && !html.includes('nextBigBtn') &&
  html.indexOf('id="disconnectBtn"') < html.indexOf('id="uidBar"'),
  'v34: separate NEXT/Disconnect bar gone, Disconnect in overflow menu');
assert(css.includes('@media (max-width:380px)') &&
  css.includes('.chat-shell .next-inline-btn{min-width:52px') &&
  css.includes('.chat-shell .composer-pill .icon-btn{width:32px'),
  'v34: 320px row fits, icons shrink, no overlap');
assert(app.includes("$('nextBtn').classList.toggle('hidden', res.mode !== 'live')") &&
  app.includes("$('disconnectBtn').classList.toggle('hidden', res.mode !== 'live')"),
  'v34: NEXT/Disconnect live-only, UID composer full width');
console.log('  ✓ v34 client: back/settings safe, [NEXT][text][Send]');

assert(html.includes('id="onlineCountChat"') && html.includes('online-pill') &&
  app.includes("chatCount.textContent = String(stats.online)"),
  'v34: header shows real server online count, compact pill');
assert(html.includes('id="darkModeBtn"') && html.includes('Dark mode: Off') &&
  app.includes("store.set('darkMode', !darkModeOn())") &&
  app.includes('function applyDarkMode()') &&
  css.includes('.chat-shell[data-mode="dark"] .messages') &&
  css.includes('.chat-shell[data-mode="dark"] .msg.peer'),
  'v34: Dark mode menu toggle, persisted, dark chat theme');
console.log('  ✓ v34 header: online count + dark mode menu');

/* ---- v35: design maturity + settings trim + swipe + no Forward ---- */
assert(html.includes('family=Inter') && !html.includes('Space+Grotesk') &&
  !html.includes('Plus+Jakarta') && css.includes("--font:'Inter'"),
  'v35: Inter typography, playful display fonts gone');
assert(css.includes('.chat-shell .chat-head{background:#fbfcfb') &&
  css.includes('.chat-shell .chat-logo,.chat-shell .chat-logo .logo-mark{width:26px') &&
  css.includes('.chat-shell .chat-brand-meta strong{font-size:.96rem;font-weight:600'),
  'v35: Muse-app-like soft neutral header, small crisp logo + wordmark');
assert(css.includes('.chat-shell .active-indicator{gap:5px') &&
  css.includes('background:none') && css.includes('.chat-shell .active-dot{width:6px'),
  'v35: Active is a subtle dot + clean text, no pill/badge');
assert(css.includes('.chat-shell .online-pill{background:transparent') &&
  css.includes('.chat-shell .next-inline-btn{height:44px') &&
  css.includes('background:#075e54;color:#fff'),
  'v35: online count clean text, mature NEXT button');
assert(css.includes('.settings-modal{border-radius:20px') &&
  css.includes('.chip{border-radius:8px;font-weight:550}') &&
  css.includes('.chat-shell .msg.peer{background:#fff') &&
  css.includes('.chat-shell .msg.me{background:#e7f6ec'),
  'v35: professional settings sheet, rectangular chips, refined bubbles');
assert(!html.includes('😊</button>') && !html.includes('📌') &&
  !html.includes('👁 Once') && !html.includes('⭐ Starred') &&
  app.includes("add('Reply'") && !app.includes("add('↩️ Reply'"),
  'v35: no emoji-as-UI in chrome (SVG icons / plain labels)');
for (const gone of ['pinModal','lockSetBtn','lockRemoveBtn','fingerprintToggleBtn',
  'onlineStatusToggleBtn','lastSeenToggleBtn','toneChips','bubbleChips',
  'wallpaperUpload','chatNameInput','chatNameSaveBtn','forwardModal',
  'selectForwardBtn']) {
  assert(!html.includes('id="' + gone + '"'), 'v35 absent from site: ' + gone);
}
assert(html.includes('id="muteToggleBtn"') &&
  html.includes('id="wallpaperChips"') &&
  html.includes('id="disappearingChips"') &&
  !html.includes('id="themeChips"') &&
  !html.includes('id="fontSizeChips"') &&
  !html.includes('id="readReceiptsToggleBtn"'),
  'v36: settings = background + disappearing + mute + report/block only');
assert(!serverJs.includes("'chatLockEnabled'") &&
  !serverJs.includes("'fingerprintEnabled'") &&
  serverJs.includes("error: 'forward_removed'") &&
  serverJs.includes('onlineStatus: true') && serverJs.includes('lastSeen: true'),
  'v35: admin/server cleaned; forward rejected; online/last-seen automatic');
assert(app.includes('bubble.setPointerCapture(e.pointerId)') &&
  app.includes('function attachMsgGestures(wrap, bubble, id)') &&
  app.includes('attachMsgGestures(wrap, bubble, id);') &&
  app.includes('entry.deleted || entry.pending') &&
  app.includes('swipeVibrated') &&
  app.includes("focus({ preventScroll: true })") &&
  css.includes('-webkit-user-drag:none'),
  'v35: swipe-to-reply wired for every bubble (pointer capture, guards, haptic)');
console.log('  \u2713 v35 client: mature design, settings trim, swipe, no Forward');

assert(css.includes('scrollbar-width:none') &&
  css.includes('*::-webkit-scrollbar{width:0;height:0;display:none}') &&
  css.includes('.chat-shell .messages{overflow-x:hidden') &&
  adminHtml.includes('*::-webkit-scrollbar'),
  'v38: no visible scrollbar bars (chat/homepage/settings/menus/admin), scroll intact');
console.log('  \u2713 v38 client: scrollbar bars hidden');

assert(html.includes('<h1 id="heroTitle">Bangladesh Awami League Chatting Site</h1>') &&
  html.includes('For the Awami League, for the whole of Bangladesh. Sheikh Hasina is coming, Bangladesh is coming.') &&
  html.includes('<img src="/hasina.jpg" alt="Sheikh Hasina"') &&
  html.includes('<strong>Sheikh Hasina</strong>') &&
  html.includes('The future helmsman of Bangladesh and the architect of future Bengal.') &&
  html.includes('<title>Bangladesh Awami League Chatting Site') &&
  !/official/i.test(html),
  'v40: full English name/slogan/portrait caption, no official claim (v46: Bengali breaking news only)');
assert(css.includes('.chat-shell .chat-head{background:var(--al-green)') &&
  css.includes('.chat-shell .composer.has-text #sendBtn{background:var(--al-red)') &&
  css.includes('.chat-shell .next-inline-btn{background:var(--al-green)'),
  'v39: green header/NEXT, red Send');
assert(adminHtml.includes('<title>Bangladesh Awami League Chatting Site — Admin</title>') &&
  adminHtml.includes('--bg:#05231a'),
  'v40: admin renamed + green palette');
console.log('  \u2713 v40 client: Awami League Chatting Site, portrait, slogan');

assert(css.includes(".msg-avatar,.seen-avatar,.typing-avatar{background-image:url('/hasina.jpg')") &&
  html.includes('search-avatar"><img src="/hasina.jpg" alt="Sheikh Hasina"'),
  'v40: tiny photo avatars in chat header/waiting/messages, no person name in corner');
console.log('  \u2713 v40 client: tiny corner photo everywhere in chat');

// v41: minimized clear design (owner: v40 too big, albd.org style)
assert(css.includes('v41: design minimization') &&
  css.includes('.hero h1{font-size:21px') &&
  css.includes('.hero-portrait img{width:76px;height:96px') &&
  css.includes('.topbar{background:var(--al-green);border-bottom:3px solid var(--al-red)') &&
  css.includes('--bg:#f4f6f4') &&
  css.includes('.option-card{margin-top:9px;padding:11px 14px') &&
  css.includes('.chat-shell .chat-head{background:var(--al-green);color:#fff;min-height:48px') &&
  css.includes('.chat-shell .composer-pill{min-height:44px') &&
  !html.includes('Chatting Site Chatting Site'),
  'v41: minimized white/green/red design, small hero/portrait/cards/chat');
console.log('  \u2713 v41 client: minimized clear Awami League style design');

// v42: no visible Soulmate branding (link domain itself is Render-side)
assert(!/soulmate/i.test(html.replace(/soulmate-f3ne\.onrender\.com/g,'')) &&
  !/soulmate/i.test(adminHtml) && !/soulmate/i.test(css) &&
  sw.includes('awami-league-chat-v51') && html.includes('app.js?v=51'),
  'v42: no visible Soulmate name in page/admin/css, cache v42');
console.log('  \u2713 v42 client: Soulmate branding removed from visible site');
// v43: official Awami League logo everywhere + new canonical URL
assert((html.match(/\/logo\.png/g)||[]).length >= 15 && adminHtml.includes('/logo.png') &&
  html.includes('https://bangladesh-awami-league.onrender.com/og-image.png') &&
  !html.includes('soulmate-f3ne') && sw.includes('awami-league-chat-v51') && html.includes('app.js?v=51'),
  'v43: official logo everywhere, new URL, cache v43');
console.log('  \u2713 v43 client: official logo everywhere');

// v44 breaking news + latest updates, no Facebook embed
assert(html.includes('ব্রেকিং নিউজ') && html.includes('latestList') && !html.includes('plugins/page.php') && !html.includes('<iframe'), 'v44/v46: Bengali breaking + latest list, no FB embed');
console.log('  \u2713 v44 client: breaking news, no Facebook embed');

// v46 news fetch fix: seed + fallbacks so /api/news never returns empty
const serverSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'server.js'), 'utf8');
assert(serverSrc.includes('NEWS_SEED') && serverSrc.includes('41834') &&
  serverSrc.includes('https://www.albd.org/bn/') && serverSrc.includes('https://albd.org/bn/category/news') &&
  serverSrc.includes('12000') && serverSrc.includes('Chrome/131.0.0.0') &&
  sw.includes('awami-league-chat-v51') && html.includes('app.js?v=51'),
  'v46: seeded news cache, 12s browser-header fetch with fallbacks+retry, cache v46');
console.log('  \u2713 v46 client: news seed + fetch fallbacks, cache v46');

// v46 layout + Bengali breaking + admin CRUD
assert(html.indexOf('hero-logo') < html.indexOf('id="heroTitle"') &&
  html.indexOf('id="heroTitle"') < html.indexOf('id="breakingNews"') &&
  html.indexOf('id="breakingNews"') < html.indexOf('hero-slogan') &&
  !html.includes('breaking-bar') &&
  html.includes('ব্রেকিং নিউজ') && html.includes('সর্বশেষ সংবাদ') &&
  html.includes('home-grid') && html.includes('home-side'),
  'v46: logo -> name -> Bengali breaking in main place, options to one side');
const adminJs46 = fs.readFileSync(path.join(__dirname, '..', 'public', 'admin.js'), 'utf8');
const dbSrc46 = fs.readFileSync(path.join(__dirname, '..', 'src', 'db.js'), 'utf8');
assert(adminHtml.includes('data-tab="breaking"') &&
  adminHtml.includes('id="breakingTitle"') &&
  adminJs46.includes('/api/admin/breaking-news') &&
  serverSrc.includes("app.post('/api/admin/breaking-news'") &&
  serverSrc.includes("io.emit('breaking_news'") &&
  dbSrc46.includes('CREATE TABLE IF NOT EXISTS breaking_news'),
  'v46: admin breaking CRUD, DB-persisted, socket push');
console.log('  ✓ v46 client: Bengali breaking layout + admin CRUD');

// v47 Facebook pinned post breaking, first in rotation
assert(serverSrc.includes('PINNED_BREAKING') && serverSrc.includes('যশোর সদর') &&
  html.includes('যশোর সদর') && sw.includes('awami-league-chat-v51') &&
  html.includes('app.js?v=51'), 'v47: pinned post top breaking, cache v50');
console.log('  \u2713 v47 client: Facebook pinned post breaking');

assert(css.includes('v48: breaking news full text') && css.includes('.breaking-headline,.breaking-text') &&
  css.includes('white-space:normal') && css.includes('-webkit-line-clamp:unset') &&
  app.includes('}, 9000);') && html.includes('app.js?v=51'),
  'v48: breaking full text no truncation, slower rotation, cache v50');

// v50 mobile admin app (PWA)
const adminManifest = fs.readFileSync(path.join(__dirname, '..', 'public', 'manifest-admin.webmanifest'), 'utf8');
const adminJs49 = fs.readFileSync(path.join(__dirname, '..', 'public', 'admin.js'), 'utf8');
assert(adminManifest.includes('"name": "Bangladesh Awami League Admin"') &&
  adminManifest.includes('"start_url": "/admin.html"') &&
  adminManifest.includes('"display": "standalone"') &&
  adminManifest.includes('/icon-192.png') && adminManifest.includes('/icon-512.png') &&
  adminHtml.includes('manifest-admin.webmanifest') && adminHtml.includes('apple-touch-icon') &&
  adminHtml.includes('theme-color') && adminHtml.includes('id="installBtn"') &&
  adminHtml.includes('Add to Home screen') && adminHtml.includes('id="quickBreakingBtn"') &&
  adminHtml.indexOf('data-tab="breaking"') < adminHtml.indexOf('data-tab="chats"') &&
  adminJs49.includes('beforeinstallprompt') && adminJs49.includes("serviceWorker.register('/sw.js')") &&
  sw.includes('/admin.html') && sw.includes('manifest-admin.webmanifest') &&
  sw.includes("startsWith('/api')") && html.includes('app.js?v=51'),
  'v50: mobile admin PWA installable, breaking quick-add, API network');
console.log('  \u2713 v50 client: mobile admin app (PWA)');

assert(['overview','breaking','chats','users','reports','appeals','blocks','restricted','announce','controls','log','account']
  .every((tab) => adminHtml.includes('data-tab="' + tab + '"') && adminHtml.includes('data-panel="' + tab + '"')) &&
  adminHtml.includes('v50b: every admin tab usable on mobile'),
  'v50: all 12 admin tabs in mobile app, full control');
console.log('  \u2713 v50 client: all admin tabs mobile');

// v50 captions plain text, no link/click, admin delete/add all
const captionJs = app.slice(app.indexOf('v50 breaking captions'));
assert(html.includes('<p class="breaking-headline" id="breakingText"') &&
  !html.includes('breakingSource') && !captionJs.includes('.href') &&
  !captionJs.includes("createElement('a')") &&
  captionJs.includes("createElement('div')"),
  'v50: breaking caption plain text, no link/click');
assert(!adminHtml.includes('breakingUrl') &&
  adminHtml.includes('নতুন caption যোগ করুন') &&
  adminJs49.includes('captionKind') &&
  serverSrc.includes('breaking_caption_state') === false &&
  fs.readFileSync(path.join(__dirname, '..', 'src', 'db.js'), 'utf8')
    .includes('breaking_caption_state') &&
  serverSrc.includes('isBuiltinCaption') && serverSrc.includes('adminCaptions'),
  'v50: admin all captions delete/edit/add, tombstone persist');
console.log('  \u2713 v50 client: captions no-link, admin delete/add all');

// v51 poster caption: scene backgrounds, place label, clear Bengali font, no link
assert(html.includes('breaking-poster') && html.includes('breakingScene') && html.includes('breakingPlace') &&
  html.includes('Baloo+Da+2') && app.includes('SCENES') && app.includes('বেনাপোল সীমান্ত') &&
  app.includes('গোপালগঞ্জ') && css.includes('.breaking-poster') && css.includes('Baloo Da 2'),
  'v51 poster: illustrated scenes, place label, crystal-clear Bengali caption font');
console.log('  ✓ v51 client: breaking caption poster designs');
