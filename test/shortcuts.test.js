const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { DEFAULT_SETTINGS } = require('../core/defaults');
const { mergeSettings } = require('../core/config-store');
const { ToolService } = require('../core/tool-service');
const { isInstalled } = require('../core/app-finder');
const S = require('../src/shortcuts');

// JARVIS goes to strangers: nothing may assume the developer's own PC.

test('a fresh install launches nothing of the developer\'s', () => {
  const fresh = mergeSettings(DEFAULT_SETTINGS, undefined);
  assert.deepEqual(fresh.focusApps, []);
  assert.deepEqual(fresh.routines, {});
  assert.doesNotMatch(JSON.stringify(fresh.quickCommands), /anvil/i);
});

test('nothing a user sees names the developer, his PC or his projects', () => {
  const root = path.join(__dirname, '..');
  const files = ['src/index.html', 'src/renderer.js', 'src/command-center.js', 'src/mobile/index.html', 'main.js',
    ...fs.readdirSync(path.join(root, 'core')).filter((name) => name.endsWith('.js')).map((name) => `core/${name}`)];
  for (const file of files) {
    const shown = fs.readFileSync(path.join(root, file), 'utf8').split(/\r?\n/).filter((line) => !/^\s*(?:\/\/|\*|\/\*)/.test(line)).join('\n');
    assert.doesNotMatch(shown, /anvil|adamscraft|the bench|alienware|RTX 5060|wlox/i, file);
  }
});

test('quick commands: defaults for an old install, the user\'s list as saved, empty stays empty', () => {
  assert.deepEqual(mergeSettings(DEFAULT_SETTINGS, { settingsVersion: 11 }).quickCommands, S.defaultQuickCommands());
  assert.deepEqual(mergeSettings(DEFAULT_SETTINGS, { quickCommands: [] }).quickCommands, []);
  const mine = [{ label: 'PLAY MUSIC', command: 'open music' }];
  assert.deepEqual(mergeSettings(DEFAULT_SETTINGS, { quickCommands: mine }).quickCommands, mine);
  assert.deepEqual(S.cleanQuickCommands([null, {}, { label: 'x' }, { label: ' a  b ', command: ' c ' }]), [{ label: 'a b', command: 'c' }]);
});

test('quick command buttons show their first word small', () => {
  assert.deepEqual(S.splitLabel('start briefing'), { small: 'START', large: 'BRIEFING' });
  assert.deepEqual(S.splitLabel('Music'), { small: '', large: 'MUSIC' });
  assert.equal(S.normalizeQuickCommand('', 'x').ok, false);
  assert.equal(S.normalizeQuickCommand('x', ' ').ok, false);
});

test('moveItem reorders and never falls off an end', () => {
  assert.deepEqual(S.moveItem(['a', 'b', 'c'], 1, -1), ['b', 'a', 'c']);
  assert.deepEqual(S.moveItem(['a', 'b'], 0, -1), ['a', 'b']);
  assert.deepEqual(S.moveItem(['a', 'b'], 1, 1), ['a', 'b']);
});

test('a program path is kept only when the user picked it', () => {
  const saved = [{ label: 'Saved', path: 'C:\\Apps\\saved.exe' }];
  const picked = new Set(['C:\\Apps\\new.exe']);
  const asked = ['notepad', ...saved, { label: 'New', path: 'C:\\Apps\\new.exe' }, { label: 'Sneaky', path: 'C:\\Temp\\sneaky.exe' }, { label: 'Script', path: 'C:\\x.bat' }];
  assert.deepEqual(S.trustedFocusApps(asked, saved, picked).map(S.focusLabel), ['notepad', 'Saved', 'New']);
});

function focusTools(focusApps, installed) {
  const launched = [];
  const tools = new ToolService({
    config: { getSettings: () => ({ focusApps, applications: { chrome: { command: 'chrome.exe' }, 'vs code': { command: 'code.cmd' } } }) },
    shell: { openPath: async (file) => { launched.push(file); return ''; } },
    app: {},
    platform: 'win32',
    isInstalled: async (command) => installed.includes(command),
    launchProcess: (_shell, args) => { launched.push(args[5]); const child = new EventEmitter(); child.unref = () => {}; return child; }
  });
  return { tools, launched };
}

test('focus mode with no apps points at Settings', async () => {
  const result = await focusTools([], []).tools.openFocusMode();
  assert.equal(result.ok, false);
  assert.match(result.message, /Pick your apps in Settings/);
});

test('focus mode skips a missing app with a plain reason', async () => {
  const { tools, launched } = focusTools(['chrome', 'vs code'], ['chrome.exe']);
  const result = await tools.openFocusMode();
  assert.equal(result.ok, true);
  assert.equal(result.message, "Focus mode is on. I opened chrome. I skipped vs code because it isn't installed on this PC.");
  assert.doesNotMatch(result.message, /code\.cmd/);
  assert.deepEqual(launched, ['chrome.exe']);
});

test('focus mode opens a picked program, and skips one since deleted', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-focus-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const here = path.join(dir, 'here.exe'); fs.writeFileSync(here, '');
  const { tools, launched } = focusTools([{ label: 'Here', path: here }, { label: 'Gone', path: path.join(dir, 'gone.exe') }], []);
  const result = await tools.openFocusMode();
  assert.deepEqual(launched, [here]);
  assert.match(result.message, /I opened Here\. I skipped Gone/);
});

test('opening a missing app says so instead of launching it', async () => {
  const { tools, launched } = focusTools([], []);
  const result = await tools.openApplication('vs code');
  assert.equal(result.message, "vs code isn't installed on this PC.");
  assert.deepEqual(launched, []);
});

test('app finder: finds what Windows has, not what it has not', { skip: process.platform !== 'win32' }, async () => {
  assert.equal(await isInstalled('notepad.exe'), true);
  assert.equal(await isInstalled('no-such-app-jarvis.exe'), false);
  assert.equal(await isInstalled(''), false);
  assert.equal(await isInstalled('ms-settings:'), true);
});
