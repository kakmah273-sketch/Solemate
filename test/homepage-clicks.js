'use strict';
/* Regression test: homepage buttons must visibly react even when the
   socket.io client library failed to load (server waking up / stale
   service-worker cache) or the socket never connects.
   Pure Node DOM stub — no extra dependencies. */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

let failures = 0;
function check(name, cond) {
  console.log((cond ? 'PASS' : 'FAIL') + ' ' + name);
  if (!cond) failures++;
}

function makeElement(id) {
  const classes = new Set(['hidden']);
  const el = {
    id, value: '', textContent: '', innerHTML: '', disabled: false, hidden: false, children: [],
    style: {}, dataset: {},
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
      toggle: (c, force) => { if (force === undefined) force = !classes.has(c); force ? classes.add(c) : classes.delete(c); return force; },
    },
    _handlers: {},
    addEventListener(ev, fn) { (this._handlers[ev] = this._handlers[ev] || []).push(fn); },
    dispatch(ev, arg) { (this._handlers[ev] || []).forEach((fn) => fn(arg || { preventDefault() {}, stopPropagation() {}, key: '', target: this, currentTarget: this })); },
    click() { this.dispatch('click'); },
    appendChild(c) { this.children.push(c); }, append(...cs) { this.children.push(...cs); }, focus() {}, select() {},
    setAttribute(k, v) { (this._attrs = this._attrs || {})[k] = v; },
    getAttribute(k) { return (this._attrs || {})[k]; },
    removeAttribute(k) { if (this._attrs) delete this._attrs[k]; },
    closest() { return null; }, contains() { return false; },
    querySelector() { return makeElement('q'); },
    querySelectorAll() { return []; },
  };
  return el;
}

function runScenario(label, ioStub) {
  const elements = new Map();
  const getEl = (id) => { if (!elements.has(id)) elements.set(id, makeElement(id)); return elements.get(id); };
  // screens start: home visible, others hidden (stub defaults hidden; fix home)
  getEl('screen-home').classList.remove('hidden');
  const docHandlers = {};
  const sandbox = {
    console, setTimeout, clearTimeout, setInterval, clearInterval,
    fetch: () => Promise.reject(new Error('offline')),
    localStorage: { _m: {}, getItem(k) { return this._m[k] ?? null; }, setItem(k, v) { this._m[k] = v; }, removeItem(k) { delete this._m[k]; } },
    navigator: {},
    document: {
      getElementById: getEl,
      createElement: (tag) => makeElement(tag),
      addEventListener(ev, fn) { (docHandlers[ev] = docHandlers[ev] || []).push(fn); },
      head: makeElement('head'),
      body: makeElement('body'),
      hidden: false,
    },
  };
  sandbox.window = sandbox;
  sandbox.window.scrollTo = () => {};
  sandbox.window.addEventListener = () => {};
  sandbox.globalThis = sandbox;
  if (ioStub !== undefined) sandbox.io = ioStub;
  vm.createContext(sandbox);
  const code = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  let threw = null;
  try {
    vm.runInContext(code, sandbox);
    (docHandlers['DOMContentLoaded'] || []).forEach((fn) => fn());
  } catch (e) { threw = e; }
  check(label + ': init does not throw', !threw);
  if (threw) console.log('  ', threw.message);

  // Generate UID: instant, visible confirmation
  getEl('uidGenerateBtn').click();
  check(label + ': Generate fills UID box', /^[a-z]+-[a-z]+-\d{4}$/.test(getEl('uidInput').value));
  check(label + ': Generate shows big confirmation', !getEl('uidGenerated').classList.contains('hidden')
    && getEl('uidGeneratedValue').textContent === getEl('uidInput').value);

  // Enter with spaces: 18+ age gate first, confirm, then normalized
  getEl('uidInput').value = '  My UID Test ';
  getEl('uidEnterBtn').click();
  check(label + ': 18+ age gate shows before chat',
    !getEl('ageGateModal').classList.contains('hidden'));
  getEl('ageConfirmBtn').click();
  check(label + ': Enter normalizes spaces to dashes', getEl('uidInput').value === 'my-uid-test');
  check(label + ': Enter visibly reacts (Connecting…)', getEl('uidEnterBtn').textContent === 'Connecting…');

  // Invalid UID: clear visible error
  getEl('uidInput').value = 'x!';
  getEl('uidInput').dispatch('keydown', { key: 'Enter', preventDefault() {} });
  check(label + ': invalid UID shows visible error', !getEl('uidError').classList.contains('hidden')
    && getEl('uidError').textContent.length > 10);

  // Live chat tap: waiting screen instantly
  getEl('liveChatBtn').click();
  check(label + ': Live Chat shows waiting screen instantly',
    !getEl('screen-waiting').classList.contains('hidden'));
  return { getEl, sandbox };
}

(async () => {
  const { sandbox } = runScenario('io-undefined', undefined);
  check('swipe: small move does nothing', sandbox.swipeReplyDecision(5, 2) === 'none');
  check('swipe: horizontal drag follows finger', sandbox.swipeReplyDecision(30, 4) === 'drag');
  check('swipe: 48px+ triggers reply', sandbox.swipeReplyDecision(48, 6) === 'reply');
  check('swipe: vertical scroll never hijacked', sandbox.swipeReplyDecision(6, 60) === 'scroll');
  check('swipe: leftward does not reply', sandbox.swipeReplyDecision(-60, 4) !== 'reply');
  check('swipe: diagonal mostly-vertical scrolls', sandbox.swipeReplyDecision(30, 40) === 'scroll');
  check('swipe: tap jitter does nothing', sandbox.swipeReplyDecision(3, 3) === 'none');
  // v35: stored removed-option prefs are stripped, custom wallpaper resets
  sandbox.localStorage.setItem('soulmate:chatPrefs', JSON.stringify({
    'room-x': { lockHash: 'sha256:abc', fingerprintLock: true,
      fingerprintCredentialId: 'cred', bubble: 'pill', tone: 'pop',
      wallpaper: 'custom', wallpaperData: 'data:image/jpeg;base64,x',
      localName: 'Old name', muted: true, theme: 'violet',
      fontSize: 'xl', notif: true, hideMedia: true },
  }));
  sandbox.cleanStoredPrefs();
  const cleaned = JSON.parse(sandbox.localStorage.getItem('soulmate:chatPrefs'))['room-x'];
  check('v35: old lock/fingerprint/bubble/tone/custom-photo/name prefs stripped',
    !('lockHash' in cleaned) && !('fingerprintLock' in cleaned) &&
    !('bubble' in cleaned) && !('tone' in cleaned) &&
    !('wallpaperData' in cleaned) && !('localName' in cleaned) &&
    cleaned.wallpaper === 'cream' && cleaned.muted === true &&
    !('theme' in cleaned) && !('fontSize' in cleaned) &&
    !('notif' in cleaned) && !('hideMedia' in cleaned));
  const html35 = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  for (const gone of ['pinModal', 'lockSetBtn', 'fingerprintToggleBtn',
    'onlineStatusToggleBtn', 'lastSeenToggleBtn', 'toneChips', 'bubbleChips',
    'wallpaperUpload', 'chatNameInput', 'forwardModal', 'selectForwardBtn',
    'themeChips', 'fontSizeChips', 'notifToggleBtn', 'readReceiptsToggleBtn',
    'mediaHideToggleBtn', 'pinChatToggleBtn', 'archiveToggleBtn']) {
    check('v35 settings trim absent: ' + gone, !html35.includes('id="' + gone + '"'));
  }
  check('v36: settings = background + disappearing + mute + report/block',
    html35.includes('id="wallpaperChips"') &&
    html35.includes('id="disappearingChips"') &&
    html35.includes('id="muteToggleBtn"') &&
    html35.includes('id="privacyReportBtn"') &&
    html35.includes('id="privacyBlockBtn"') &&
    html35.includes('id="muteMenuBtn"'));
  runScenario('io-never-connects', () => ({ connected: false, on() {}, once() {}, emit() {} }));

  /* ---- v34: back state machine (pure) ---- */
  check('v34 back: settings open in chat -> close layer only',
    sandbox.phoneBackAction('chat', 1) === 'close-layer');
  check('v34 back: any layer on home -> close layer only',
    sandbox.phoneBackAction('home', 1) === 'close-layer');
  check('v34 back: chat no layer -> home',
    sandbox.phoneBackAction('chat', 0) === 'chat-home');
  check('v34 back: waiting no layer -> home',
    sandbox.phoneBackAction('waiting', 0) === 'waiting-home');
  check('v34 back: home nothing open -> leave',
    sandbox.phoneBackAction('home', 0) === 'leave');
  check('v34 guard depth: chat+settings = 2, home = 0, home+modal = 1',
    sandbox.desiredBackGuardDepth('chat', 1) === 2 &&
    sandbox.desiredBackGuardDepth('home', 0) === 0 &&
    sandbox.desiredBackGuardDepth('home', 1) === 1 &&
    sandbox.desiredBackGuardDepth('chat', 2) === 3);

  /* ---- v34: every settings control, then Done/back, stays in chat ---- */
  const settingsRun = runScenario('settings-back', undefined);
  const getEl = settingsRun.getEl;
  const sb2 = settingsRun.sandbox;
  const inChatScreen = () => !getEl('screen-chat').classList.contains('hidden') &&
    getEl('screen-home').classList.contains('hidden');
  sb2.showScreen('chat');
  check('v34 settings: starts in chat', inChatScreen());
  const toggles = ['muteToggleBtn'];
  for (const id of toggles) {
    sb2.openChatSettings();
    getEl(id).click();
    check('v34 settings toggle stays in chat: ' + id,
      inChatScreen() && !getEl('settingsModal').classList.contains('hidden'));
    getEl('settingsCloseBtn').click(); // Done
    check('v34 Done after ' + id + ' returns to same chat',
      inChatScreen() && getEl('settingsModal').classList.contains('hidden'));
  }
  // Chips: built-in wallpaper/theme/font/disappearing only (v35 trim)
  const chipSets = [
    { wallpaper: 'mint' }, { disappearing: '3600' },
    { disappearing: '0' }, { wallpaper: 'cream' },
  ];
  for (const dataset of chipSets) {
    sb2.openChatSettings();
    const chip = { dataset };
    getEl('settingsModal').dispatch('click',
      { target: { closest: () => chip }, currentTarget: getEl('settingsModal') });
    check('v34 settings chip stays in chat: ' + JSON.stringify(dataset),
      inChatScreen() && !getEl('settingsModal').classList.contains('hidden'));
    getEl('settingsBackBtn').click(); // settings back arrow
    check('v34 settings back arrow returns to same chat',
      inChatScreen() && getEl('settingsModal').classList.contains('hidden'));
  }
  sb2.openChatSettings();
  // Backdrop tap closes settings only
  getEl('settingsModal').dispatch('click',
    { target: getEl('settingsModal'), currentTarget: getEl('settingsModal') });
  check('v34 backdrop close returns to same chat',
    inChatScreen() && getEl('settingsModal').classList.contains('hidden'));
  // Report entry from settings: opens report layer, back/close -> chat
  sb2.openChatSettings();
  getEl('privacyReportBtn').click();
  check('v34 report entry opens report, still in chat',
    inChatScreen() && !getEl('reportModal').classList.contains('hidden'));
  getEl('closeReport').click();
  check('v34 report close returns to same chat',
    inChatScreen() && getEl('reportModal').classList.contains('hidden'));
  // Overflow menu -> settings / starred, close -> chat
  getEl('overflowBtn').click();
  check('v34 overflow menu opens in chat',
    inChatScreen() && !getEl('overflowMenu').classList.contains('hidden'));
  getEl('chatSettingsBtn').click();
  check('v34 menu->settings stays in chat',
    inChatScreen() && !getEl('settingsModal').classList.contains('hidden'));
  getEl('settingsCloseBtn').click();
  getEl('starredBtn').click();
  check('v34 starred opens in chat',
    inChatScreen() && !getEl('starredModal').classList.contains('hidden'));
  getEl('starredCloseBtn').click();
  check('v34 starred close returns to same chat', inChatScreen());
  // Attach / emoji / sticker panels open+close in chat
  getEl('attachBtn').click();
  check('v34 attach sheet opens in chat',
    inChatScreen() && !getEl('attachSheet').classList.contains('hidden'));
  getEl('emojiBtn').click();
  check('v34 emoji panel opens in chat',
    inChatScreen() && !getEl('emojiPanel').classList.contains('hidden'));
  getEl('darkModeBtn').click();
  check('v34 dark mode on, still in chat',
    inChatScreen() && getEl('chatShell').dataset.mode === 'dark' &&
    getEl('darkModeBtn').textContent === 'Dark mode: On');
  getEl('darkModeBtn').click();
  check('v34 dark mode off, still in chat',
    inChatScreen() && getEl('chatShell').dataset.mode === 'light');
  console.log(failures ? `\n${failures} FAILURES` : '\nALL HOMEPAGE CLICK CHECKS PASSED');
  process.exit(failures ? 1 : 0);
})();
