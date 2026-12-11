const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const { build } = require('../package.json');

// electron-builder ships only what build.files names. preload-voice.js was
// added without being listed, so the neural voice worked from source and sat
// on "LOADING VOICE MODEL…" forever in every installed copy.
test('every preload script ships in the installer', () => {
  const preloads = fs.readdirSync(root).filter((name) => /^preload.*\.js$/.test(name));
  assert.ok(preloads.includes('preload-voice.js'));
  const missing = preloads.filter((name) => !build.files.includes(name));
  assert.deepEqual(missing, []);
});

// In an installed copy __dirname points inside app.asar. Electron's own fs can
// read files in there, but PowerShell, Python and ffmpeg cannot: they need a
// real file on disk. scripts/** is unpacked by asarUnpack, and packagedScript()
// is the one place that knows where the unpacked copy lives. read-screen.ps1
// and drive-screen.ps1 were wired with path.join(__dirname, 'scripts', ...),
// so screen reading and driving failed for every installed user (0.20.3).
test('main.js reaches scripts/ only through packagedScript()', () => {
  const source = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
  const fnStart = source.indexOf('function packagedScript(');
  assert.ok(fnStart >= 0, 'packagedScript() is still defined in main.js');
  const fnEnd = source.indexOf('\n}', fnStart);
  const outside = source.slice(0, fnStart) + source.slice(fnEnd);
  const offenders = outside.split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /__dirname\s*,\s*['"`]scripts\b|__dirname\s*\+\s*['"`][\\/]?scripts\b|\$\{__dirname\}[\\/]scripts\b/.test(line));
  assert.deepEqual(offenders, [], 'build scripts/ paths with packagedScript(), not __dirname');
});

test('scripts/ stays unpacked from the asar', () => {
  assert.ok(build.asarUnpack.includes('scripts/**/*'));
});

// Q3 (2026-12-09): the check above reads source; this one reads the real
// build. After `electron-builder --win --dir`, every file main.js hands to a
// program outside Node (PowerShell, Python) through packagedScript() must sit
// on disk in app.asar.unpacked, because those programs cannot open a file
// inside app.asar. Skipped when no unpacked build is present. A stale build can pass while
// current source would fail: rebuild before trusting it.
const unpacked = path.join(root, 'dist', 'win-unpacked', 'resources');
test('every script main.js hands to an outside program exists outside the asar in the --dir build', {
  skip: !fs.existsSync(path.join(unpacked, 'app.asar')) && 'no dist/win-unpacked build here (run electron-builder --win --dir)'
}, () => {
  const source = fs.readFileSync(path.join(root, 'main.js'), 'utf8');
  // packagedScript('x') directly, and runSetupScript({ script: 'x' }), which
  // passes its name on to packagedScript(). Any quote style. Plus the two files
  // setup-local-voice.ps1 hands to pip from the same folder.
  const names = [...source.matchAll(/packagedScript\(\s*['"`]([^'"`]+)['"`]\s*\)|\bscript:\s*['"`]([^'"`]+)['"`]/g)]
    .map((match) => match[1] || match[2])
    .concat(['local-voice-requirements.txt', 'local-voice-constraints.txt']);
  assert.ok(names.includes('read-screen.ps1') && names.includes('drive-screen.ps1') && names.includes('local_voice.py'),
    `expected the screen and voice scripts among ${names.join(', ')}`);
  const missing = names.filter((name) => !fs.existsSync(path.join(unpacked, 'app.asar.unpacked', 'scripts', name)));
  assert.deepEqual(missing, [], 'these would fail in an installed copy');
});

// go2rtc.exe is not in git, and electron-builder says nothing when a file it
// was told to ship is not there. 0.20.6 was built from a fresh checkout and
// went out without it: every camera's live view failed.
test('the camera streaming helper is in the build, and is the pinned one', {
  skip: !fs.existsSync(path.join(unpacked, 'app.asar')) && 'no dist/win-unpacked build here (run electron-builder --win --dir)'
}, () => {
  const helper = path.join(unpacked, 'go2rtc', 'go2rtc.exe');
  assert.ok(fs.existsSync(helper), 'run scripts/get-go2rtc.ps1, then build again');
  const pinned = fs.readFileSync(path.join(root, 'resources', 'go2rtc', 'go2rtc.exe.sha256'), 'utf8').trim().toLowerCase();
  const hash = require('node:crypto').createHash('sha256').update(fs.readFileSync(helper)).digest('hex');
  assert.equal(hash, pinned);
});
