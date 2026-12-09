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
