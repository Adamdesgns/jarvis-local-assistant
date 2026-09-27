const test = require('node:test');
const assert = require('node:assert/strict');
const { createVisibilityShim } = require('../src/visibility-shim');

// The shim overlays document.hidden / document.visibilityState with the
// window:visibility flag pushed from the main process, and fires a real
// visibilitychange event when the answer changes. Every orb skin already
// pauses on exactly that signal — this makes the signal true again.

class FakeDocument {
  constructor() {
    this.listeners = new Map();
    this.nativeHidden = false;
  }
  get hidden() { return this.nativeHidden; }
  get visibilityState() { return this.nativeHidden ? 'hidden' : 'visible'; }
  addEventListener(type, cb) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(cb);
  }
  dispatchEvent(event) {
    (this.listeners.get(event.type) || []).forEach((cb) => cb(event));
    return true;
  }
}

// node:test runs without a DOM; the shim only needs type + dispatch.
class FakeEvent {
  constructor(type) { this.type = type; }
}

test('window hidden makes document.hidden true and fires one visibilitychange', () => {
  const doc = new FakeDocument();
  let fired = 0;
  doc.addEventListener('visibilitychange', () => { fired += 1; });
  const shim = createVisibilityShim(doc, { EventCtor: FakeEvent });

  assert.equal(doc.hidden, false);
  shim.setWindowVisible(false);
  assert.equal(doc.hidden, true);
  assert.equal(doc.visibilityState, 'hidden');
  assert.equal(fired, 1);

  shim.setWindowVisible(true);
  assert.equal(doc.hidden, false);
  assert.equal(doc.visibilityState, 'visible');
  assert.equal(fired, 2);
});

test('repeating the same visibility does not fire duplicate events', () => {
  const doc = new FakeDocument();
  let fired = 0;
  doc.addEventListener('visibilitychange', () => { fired += 1; });
  const shim = createVisibilityShim(doc, { EventCtor: FakeEvent });

  shim.setWindowVisible(false);
  shim.setWindowVisible(false);
  assert.equal(fired, 1);
  shim.setWindowVisible(true);
  shim.setWindowVisible(true);
  assert.equal(fired, 2);
});

test('a natively hidden document stays hidden even while the window flag says visible', () => {
  const doc = new FakeDocument();
  doc.nativeHidden = true;
  const shim = createVisibilityShim(doc, { EventCtor: FakeEvent });
  shim.setWindowVisible(true);
  assert.equal(doc.hidden, true);
  assert.equal(doc.visibilityState, 'hidden');
});

test('the skins’ real pause pattern works end to end: visibilitychange listener reads document.hidden', () => {
  const doc = new FakeDocument();
  const shim = createVisibilityShim(doc, { EventCtor: FakeEvent });

  // This is the exact shape used by plasma.js, aurora.js, classic.js, etc.
  let running = true;
  doc.addEventListener('visibilitychange', () => {
    if (doc.hidden) running = false; else running = true;
  });

  shim.setWindowVisible(false);
  assert.equal(running, false);
  shim.setWindowVisible(true);
  assert.equal(running, true);
});

// document.hidden alone only reaches the orbs' JS loops. CSS animations don't
// listen for it, and with occlusion tracking off a hidden window with any
// running animation keeps compositing at full refresh rate. Measured
// 2026-09-26: the 30px .mini-core logo spinner alone held the GPU process at
// ~80% with JARVIS in orb mode; pausing it dropped that to 0%.
class FakeClassList {
  constructor() { this.set = new Set(); }
  toggle(name, force) { if (force) this.set.add(name); else this.set.delete(name); return force; }
  contains(name) { return this.set.has(name); }
}

test('a hidden window tags <html> with window-hidden so CSS animations can pause', () => {
  const doc = new FakeDocument();
  doc.documentElement = { classList: new FakeClassList() };
  const shim = createVisibilityShim(doc, { EventCtor: FakeEvent });

  assert.equal(doc.documentElement.classList.contains('window-hidden'), false);
  shim.setWindowVisible(false);
  assert.equal(doc.documentElement.classList.contains('window-hidden'), true);
  shim.setWindowVisible(true);
  assert.equal(doc.documentElement.classList.contains('window-hidden'), false);
});

test('both windows’ stylesheets pause every CSS animation under html.window-hidden', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  for (const sheet of ['styles.css', 'widget.css']) {
    const css = fs.readFileSync(path.join(__dirname, '..', 'src', sheet), 'utf8');
    const rule = css.match(/html\.window-hidden \*,\s*html\.window-hidden \*::before,\s*html\.window-hidden \*::after\s*\{([^}]*)\}/);
    assert.ok(rule, `${sheet} is missing the html.window-hidden pause rule`);
    assert.match(rule[1], /animation-play-state:\s*paused\s*!important/, `${sheet} rule must pause animations`);
  }
});
