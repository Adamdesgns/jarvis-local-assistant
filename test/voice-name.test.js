const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { LocalVoiceService } = require('../core/local-voice-service');

// A tester renamed his assistant Dexter. The voice check said "Hey Dexter is
// working" while he only answered to Hey Jarvis. The engine's name is fixed
// when it starts, so a rename it missed has to show, and be put right.

function voiceNamed(name) {
  const settings = { assistantName: name };
  const events = [];
  const voice = new LocalVoiceService({
    voiceRoot: path.join(__dirname, 'no-such-voice-folder'),
    scriptPath: 'x.py',
    config: { getSettings: () => ({ ...settings }) },
    emit: (channel, payload) => events.push([channel, payload])
  });
  return { voice, settings, events };
}

// Stands in for a running engine started under `name`.
function running(voice, name) {
  voice.process = { stdin: { writable: false }, kill: () => {} };
  voice.listeningFor = name;
}

test('a rename the running engine missed is seen, and only then', () => {
  const { voice, settings } = voiceNamed('DEXTER');
  assert.equal(voice.renamedSinceStart(), false, 'not running: nothing to catch up');
  running(voice, 'DEXTER');
  assert.equal(voice.renamedSinceStart(), false);
  settings.assistantName = 'Jarvis';
  assert.equal(voice.renamedSinceStart(), true);
  settings.assistantName = '  DEXTER ';
  assert.equal(voice.renamedSinceStart(), false, 'the same name, as the engine is given it');
});

test('catching up restarts the engine on the new name', async () => {
  const { voice } = voiceNamed('DEXTER');
  running(voice, 'JARVIS');
  const calls = [];
  voice.stop = () => calls.push('stop');
  voice.start = () => calls.push('start');
  assert.equal(voice.catchUpName(5), true);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(calls, ['stop', 'start'], 'an engine that never says it exited is restarted anyway');
  running(voice, 'DEXTER');
  assert.equal(voice.catchUpName(5), false, 'already on his name: left alone');
});

test('a wake is labelled with the name the engine heard, not the one in Settings', () => {
  const { voice, events } = voiceNamed('DEXTER');
  running(voice, 'JARVIS');
  voice.feed(`${JSON.stringify({ type: 'wake', score: 0.9 })}\n`);
  const [, payload] = events.find(([channel]) => channel === 'wake:detected');
  assert.equal(payload.label, 'HEY JARVIS');
  assert.equal(payload.name, 'JARVIS');
});

test('the voice check reports which name the engine listens for', async () => {
  const { voice } = voiceNamed('DEXTER');
  running(voice, 'JARVIS');
  const result = await voice.diagnose();
  // Not installed here, so it stops early; the name is still reported.
  assert.equal(result.listeningFor, 'JARVIS');
  voice.process = null;
  assert.equal((await voice.diagnose()).listeningFor, '', 'nothing running, nothing listening');
});

test('first-run naming restarts a voice engine that is already running', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const handler = main.slice(main.indexOf("ipcMain.handle('onboarding:name'"), main.indexOf("ipcMain.handle('onboarding:heard'"));
  assert.match(handler, /localVoice\.catchUpName\(\)/);
});

test('first-run naming skips the say-it-back when voice is not installed', () => {
  const renderer = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer.js'), 'utf8');
  assert.match(renderer, /runFirstRunNaming\(\{ voiceInstalled: bootstrap\.voiceStatus\?\.installed !== false \}\)/);
  const block = renderer.slice(renderer.indexOf('if (!voiceInstalled) {'), renderer.indexOf('if (!voiceInstalled) {') + 900);
  assert.match(block, /\$\('naming-record'\)\.hidden = true;/);
});

test('the restart waits for the old engine to exit, and starts once', async () => {
  const { EventEmitter } = require('node:events');
  const { voice } = voiceNamed('DEXTER');
  running(voice, 'JARVIS');
  const child = Object.assign(new EventEmitter(), { stdin: { writable: false }, kill: () => {} });
  voice.process = child;
  const calls = [];
  voice.stop = () => calls.push('stop');
  voice.start = () => calls.push('start');
  voice.catchUpName(500);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(calls, ['stop'], 'not while the old one is still running');
  child.emit('exit', 0);
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.deepEqual(calls, ['stop', 'start']);
});
