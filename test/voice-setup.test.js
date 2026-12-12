const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { LocalVoiceService, setupDoneMessage, setupFailureReason } = require('../core/local-voice-service');

// Runs the REAL scripts/setup-local-voice.ps1 against stand-in py / python /
// winget programs. In 0.20.1 anyone who had some other Python but not 3.12 got
// "FullyQualifiedErrorId : NativeCommandError" and no voice, because the check
// for 3.12 was itself fatal.

const root = path.join(__dirname, '..');
const script = path.join(root, 'scripts', 'setup-local-voice.ps1');
const windows = { skip: process.platform !== 'win32' && 'Windows only' };
const system32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
const powershell = path.join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe');

let work;
let fakeExe;

test.before(() => {
  if (process.platform !== 'win32') return;
  work = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-voice-setup-'));
  fakeExe = path.join(work, 'fake.exe');
  const source = path.join(__dirname, 'fixtures', 'fake-python-tool.cs');
  const built = spawnSync(powershell, ['-NoProfile', '-Command',
    `Add-Type -Path '${source}' -OutputAssembly '${fakeExe}' -OutputType ConsoleApplication`], { encoding: 'utf8' });
  assert.ok(fs.existsSync(fakeExe), `could not build the stand-in program: ${built.stderr}`);
});

test.after(() => { if (work) fs.rmSync(work, { recursive: true, force: true }); });

// tools: which programs are on PATH. pythonVersion: what `python` is ('alias'
// is the Store stub). venvVersion: a voice environment left by an earlier run.
function runSetup({ tools = [], pythonVersion = 'alias', py312 = false, venvVersion = '', env = {} }) {
  const dir = fs.mkdtempSync(path.join(work, 'run-'));
  const at = (...parts) => path.join(dir, ...parts);
  for (const name of ['bin', 'state', 'local', 'data']) fs.mkdirSync(at(name));
  for (const tool of tools) fs.copyFileSync(fakeExe, at('bin', `${tool}.exe`));
  fs.writeFileSync(at('bin', 'version.txt'), pythonVersion);
  if (py312) fs.writeFileSync(at('state', 'has312'), '');
  if (venvVersion) {
    fs.mkdirSync(at('data', '.venv', 'Scripts'), { recursive: true });
    fs.copyFileSync(fakeExe, at('data', '.venv', 'Scripts', 'python.exe'));
    fs.writeFileSync(at('data', '.venv', 'version.txt'), venvVersion);
  }
  const clean = Object.fromEntries(Object.entries(process.env)
    .filter(([key]) => !['path', 'localappdata', 'programfiles'].includes(key.toLowerCase())));
  const result = spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script,
    '-DataRoot', at('data'), '-SourceRoot', path.dirname(script), '-NoPause'], {
    encoding: 'utf8',
    env: { ...clean, ...env, PATH: `${at('bin')};${system32}`, LOCALAPPDATA: at('local'), ProgramFiles: at('local'), FAKE_STATE: at('state') }
  });
  const log = at('state', 'calls.log');
  const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) : [];
  const versionFile = at('data', '.venv', 'version.txt');
  return {
    code: result.status,
    output: `${result.stdout}\n${result.stderr}`,
    calls,
    wingetRan: calls.some((call) => call.startsWith('winget ')),
    venvCall: calls.find((call) => call.includes('-m venv')) || '',
    venvVersion: fs.existsSync(versionFile) ? fs.readFileSync(versionFile, 'utf8') : ''
  };
}

function assertReady(run) {
  assert.equal(run.code, 0, run.output);
  assert.match(run.output, /LOCAL VOICE IS READY/);
  assert.equal(run.venvVersion, '3.12');
}

function assertFailed(run, reason) {
  assert.notEqual(run.code, 0, 'a failed setup must not report success');
  assert.doesNotMatch(run.output, /LOCAL VOICE IS READY/);
  assert.match(setupFailureReason(run.output), reason);
}

test('voice setup: Python 3.15 and the py launcher, but no 3.12 - installs 3.12', windows, () => {
  const run = runSetup({ tools: ['py', 'python', 'winget'], pythonVersion: '3.15' });
  assertReady(run);
  assert.ok(run.wingetRan);
});

test('voice setup: Python 3.15 without the py launcher - installs 3.12 instead of using 3.15', windows, () => {
  const run = runSetup({ tools: ['python', 'winget'], pythonVersion: '3.15' });
  assertReady(run);
  assert.ok(run.wingetRan);
});

test('voice setup: the Microsoft Store python stub does not count as Python', windows, () => {
  const run = runSetup({ tools: ['python', 'winget'], pythonVersion: 'alias' });
  assertReady(run);
  assert.ok(run.wingetRan);
});

test('voice setup: no Python at all - installs 3.12', windows, () => {
  const run = runSetup({ tools: ['winget'] });
  assertReady(run);
});

test('voice setup: py launcher already has 3.12 - uses it, installs nothing', windows, () => {
  const run = runSetup({ tools: ['py', 'python', 'winget'], pythonVersion: '3.15', py312: true });
  assertReady(run);
  assert.equal(run.wingetRan, false);
});

test('voice setup: plain python is 3.12 - uses it, installs nothing', windows, () => {
  const run = runSetup({ tools: ['python', 'winget'], pythonVersion: '3.12' });
  assertReady(run);
  assert.equal(run.wingetRan, false);
});

for (const [label, pythonVersion] of [
  ['Microsoft Store Python 3.12 (Windows hides its files from JARVIS)', "3.12|win-amd64|'C:/Program Files/WindowsApps/Python'"],
  ['32-bit Python 3.12', "3.12|win32|'C:/Python'"],
  ['ARM Python 3.12', "3.12|win-arm64|'C:/Python'"],
  ['Python 3.11', '3.11']
]) {
  test(`voice setup: ${label} is passed over for a 3.12 that works`, windows, () => {
    const run = runSetup({ tools: ['python', 'winget'], pythonVersion });
    assertReady(run);
    assert.ok(run.wingetRan);
  });
}

test('voice setup: no 3.12 and no winget - says where to get Python', windows, () => {
  assertFailed(runSetup({ tools: ['py', 'python'], pythonVersion: '3.15' }), /Python 3\.12.*64-bit.*python\.org/);
});

test('voice setup: winget fails - says where to get Python', windows, () => {
  const run = runSetup({ tools: ['py', 'python', 'winget'], pythonVersion: '3.15', env: { FAKE_WINGET_EXIT: '1' } });
  assertFailed(run, /Python 3\.12.*python\.org/);
});

test('voice setup: a voice environment that cannot be created is not reported as ready', windows, () => {
  assertFailed(runSetup({ tools: ['py'], py312: true, env: { FAKE_VENV_EXIT: '1' } }), /environment could not be created/);
});

test('voice setup: a failed package install is not reported as ready', windows, () => {
  assertFailed(runSetup({ tools: ['py'], py312: true, env: { FAKE_PIP_EXIT: '1' } }), /voice components/);
});

test('voice setup: a failed model download is not reported as ready', windows, () => {
  assertFailed(runSetup({ tools: ['py'], py312: true, env: { FAKE_PREPARE_EXIT: '1' } }), /speech models/);
});

for (const venvVersion of ['3.15', '3.11']) {
  test(`voice setup: an environment built on Python ${venvVersion} is rebuilt from scratch`, windows, () => {
    const run = runSetup({ tools: ['py'], py312: true, venvVersion });
    assertReady(run);
    assert.match(run.venvCall, /--clear/);
  });
}

test('voice setup: repairing a good environment does not wipe it', windows, () => {
  const run = runSetup({ tools: ['py'], py312: true, venvVersion: '3.12' });
  assertReady(run);
  assert.doesNotMatch(run.venvCall, /--clear/);
});

test('voice setup: packages are installed at the locked versions', windows, () => {
  const run = runSetup({ tools: ['py'], py312: true });
  assertReady(run);
  assert.match(run.calls.find((call) => call.includes('-r ')), /-c \S*local-voice-constraints\.txt/);
});

test('voice setup: every voice package is locked, and av stays where faster-whisper can use it', () => {
  const read = (name) => fs.readFileSync(path.join(root, 'scripts', name), 'utf8').split(/\r?\n/).filter((line) => line && !line.startsWith('#'));
  const locked = new Map(read('local-voice-constraints.txt').map((line) => line.split('==')));
  for (const line of read('local-voice-requirements.txt')) {
    const name = line.match(/^[\w-]+/)[0];
    assert.ok(locked.get(name), `${name} must be locked in local-voice-constraints.txt`);
  }
  // av 19 dropped an option faster-whisper 1.2.1 passes, so every transcription failed.
  if (locked.get('faster-whisper') === '1.2.1') assert.ok(Number.parseInt(locked.get('av'), 10) < 19);
});

test('voice setup message: a failure shows the script\'s own reason', () => {
  const reason = setupFailureReason('noise\r\nVOICE SETUP FAILED: Python 3.12 is missing.\r\nmore noise');
  assert.equal(reason, 'Python 3.12 is missing.');
  assert.equal(setupDoneMessage(1, reason), 'Voice setup stopped: Python 3.12 is missing.');
});

test('voice setup message: a failure with no reason still gives the exit code', () => {
  assert.equal(setupFailureReason('nothing useful'), '');
  assert.match(setupDoneMessage(1, ''), /code 1/);
});

// A voice engine whose python.exe exists but cannot run, so every start() that
// gets through leaves a "could not start" status behind.
async function withVoice(check) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-voice-service-'));
  const statuses = [];
  const voice = new LocalVoiceService({
    voiceRoot: dir,
    scriptPath: 'x.py',
    config: { getSettings: () => ({}) },
    emit: (channel, payload) => { if (channel === 'voice:status') statuses.push(payload); }
  });
  fs.mkdirSync(path.dirname(voice.pythonPath()), { recursive: true });
  fs.writeFileSync(voice.pythonPath(), 'not a program');
  try { await check(voice, statuses); }
  finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('voice setup: the reason it failed stays on screen when the engine starts back up', () => withVoice(async (voice, statuses) => {
  await voice.beginSetup();
  voice.endSetup('Voice setup stopped: no internet.');
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.ok(statuses.length >= 1, 'the engine reported in');
  for (const status of statuses) assert.equal(status.message, 'Voice setup stopped: no internet.');
  assert.equal(voice.getStatus().message, 'Voice setup stopped: no internet.');

  await voice.beginSetup();
  assert.doesNotMatch(voice.getStatus().message, /no internet/, 'running setup again clears it');
}));

test('voice setup: nothing can start the engine until setup is finished', () => withVoice(async (voice, statuses) => {
  await voice.beginSetup();
  voice.start();
  await assert.rejects(voice.transcribe(Buffer.from('x')), /being set up/);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(statuses.length, 0);

  voice.endSetup('');
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.ok(statuses.length >= 1, 'the engine starts again after setup');
}));

test('voice setup: waits for the running engine to let go of its files', () => withVoice(async (voice) => {
  const engine = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['pipe', 'ignore', 'ignore'] });
  voice.process = engine;
  try {
    await voice.beginSetup();
    assert.ok(engine.exitCode !== null || engine.signalCode !== null, 'the engine is gone before setup begins');
  } finally { engine.kill(); }
}));

// Bugbot, PR 7: the speech check runs after the models are on disk, so a
// failure there is not the internet. It used to say it was.
test('voice setup: a failed speech check does not blame the internet', windows, () => {
  const run = runSetup({ tools: ['py'], py312: true, env: { FAKE_PREPARE_EXIT: '3' } });
  assertFailed(run, /could not turn speech into text/);
  assert.doesNotMatch(setupFailureReason(run.output), /internet/i);
});

test('voice setup: the speech-check exit code matches between local_voice.py and setup', () => {
  const python = fs.readFileSync(path.join(root, 'scripts', 'local_voice.py'), 'utf8');
  const setup = fs.readFileSync(script, 'utf8');
  const code = python.match(/^SPEECH_CHECK_FAILED = (\d+)\r?$/m);
  assert.ok(code, 'local_voice.py defines SPEECH_CHECK_FAILED');
  assert.ok(setup.includes(`$LASTEXITCODE -eq ${code[1]})`), `setup-local-voice.ps1 checks exit ${code[1]}`);
  assert.match(python, /sys\.exit\(SPEECH_CHECK_FAILED\)/);
});

// Bugbot, PR 7: after a failed setup the old engine can start again and say
// wake ready, which turned the main voice light green over the failure.
test('voice setup: status says setup failed until the next setup starts', () => withVoice(async (voice) => {
  await voice.beginSetup();
  voice.endSetup('Voice setup stopped: no internet.');
  assert.equal(voice.getStatus().setupFailed, true);
  await voice.beginSetup();
  assert.equal(voice.getStatus().setupFailed, false);
  voice.endSetup('');
  assert.equal(voice.getStatus().setupFailed, false);
}));

test('voice light: a failed setup never shows green', () => {
  const renderer = fs.readFileSync(path.join(root, 'src', 'renderer.js'), 'utf8');
  const body = renderer.slice(renderer.indexOf('function renderVoiceStatus('), renderer.indexOf('async function startRecording('));
  assert.match(body, /const wake = Boolean\(status\?\.wakeReady\) && !setupFailed;/);
});

// Bugbot, PR 7: Voice Diagnostics started python.exe from the environment
// setup was rebuilding, which can lock its files mid-install.
test('voice diagnostics: does not start python while setup is running', () => withVoice(async (voice) => {
  await voice.beginSetup();
  const result = await voice.diagnose();
  assert.match(result.statusMessage, /being set up/);
  assert.deepEqual(result.checks, {});
  voice.endSetup('');
}));

// Found in review, 0.20.4: a check started just before Repair Voice kept running
// for up to 25 s and held the same files. Setup now stops it first.
test('voice setup: stops a Voice Diagnostics check that was already running', () => withVoice(async (voice) => {
  const check = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['pipe', 'ignore', 'ignore'] });
  voice.diagnoseChild = check;
  try {
    await voice.beginSetup();
    assert.ok(check.exitCode !== null || check.signalCode !== null, 'the check is gone before setup begins');
  } finally { check.kill(); voice.endSetup(''); }
}));
