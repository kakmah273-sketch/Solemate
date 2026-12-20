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
    id, value: '', textContent: '', innerHTML: '', disabled: false, hidden: false,
    style: {}, dataset: {},
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
      toggle: (c, force) => { if (force === undefined) force = !classes.has(c); force ? classes.add(c) : classes.delete(c); return force; },
    },
    _handlers: {},
    addEventListener(ev, fn) { (this._handlers[ev] = this._handlers[ev] || []).push(fn); },
    dispatch(ev, arg) { (this._handlers[ev] || []).forEach((fn) => fn(arg || { preventDefault() {}, key: '' })); },
    click() { this.dispatch('click'); },
    appendChild() {}, append() {}, focus() {}, select() {},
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
  runScenario('io-never-connects', () => ({ connected: false, on() {}, once() {}, emit() {} }));
  console.log(failures ? `\n${failures} FAILURES` : '\nALL HOMEPAGE CLICK CHECKS PASSED');
  process.exit(failures ? 1 : 0);
})();
