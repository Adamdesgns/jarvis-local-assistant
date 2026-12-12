const os = require('node:os');
const path = require('node:path');

// Where Windows really keeps Downloads, Documents and the rest. People move
// them (to another drive, or OneDrive does it for them), so "home folder plus
// the name" is only a guess: a tester who had moved his Downloads was told the
// Windows default. Electron asks Windows itself; plain Node (the tests) has no
// such call and falls back to the guess.
const FOLDERS = {
  downloads: 'Downloads', documents: 'Documents', desktop: 'Desktop',
  pictures: 'Pictures', music: 'Music', videos: 'Videos'
};

// "my downloads folder" -> "downloads". Empty when it is not one of them.
function folderKey(value) {
  const name = String(value || '').toLowerCase().trim()
    .replace(/^(?:(?:my|the|our)\s+)+/, '').replace(/\s+(?:folder|directory)$/, '');
  if (name === 'download') return 'downloads';
  return Object.prototype.hasOwnProperty.call(FOLDERS, name) ? name : '';
}

// Where the folder sits when nobody has moved it.
function defaultFolder(key) {
  return path.join(os.homedir(), FOLDERS[key]);
}

function knownFolder(key) {
  try {
    const { app } = require('electron');
    const real = app && app.getPath(key);
    if (real) return real;
  } catch { /* not running inside Electron */ }
  return defaultFolder(key);
}

// The folders a new install starts with. Never a whole drive: someone who keeps
// Downloads at D:\ has not agreed to all of D:.
function approvedByDefault(locate = knownFolder) {
  return ['documents', 'desktop', 'downloads'].map((key) => locate(key))
    .filter((folder) => path.resolve(folder) !== path.parse(path.resolve(folder)).root);
}

module.exports = { approvedByDefault, FOLDERS, folderKey, defaultFolder, knownFolder };
