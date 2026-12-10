// Is this program on this PC? Asked before launching, because Windows answers
// a missing one with its own error box ("cannot find 'code.cmd'") while the
// launch call itself reports success.
//
// Looks in the two places Windows' own `start` does: the PATH folders and the
// registry's App Paths list.
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const APP_PATHS = 'Software\\Microsoft\\Windows\\CurrentVersion\\App Paths';

// lstat, not stat: Store apps are links in PATH that cannot be followed.
function present(file) {
  try { fs.lstatSync(file); return true; } catch { return false; }
}

function onPath(command, env = process.env) {
  const folders = String(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean);
  const endings = path.extname(command) ? [''] : String(env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';');
  return folders.some((folder) => endings.some((ending) => present(path.join(folder.replace(/"/g, ''), command + ending))));
}

function registered(command, run = execFile) {
  const exe = /\.exe$/i.test(command) ? command : `${command}.exe`;
  const ask = (hive) => new Promise((resolve) => {
    run('reg.exe', ['query', `${hive}\\${APP_PATHS}\\${exe}`, '/ve'], { windowsHide: true, timeout: 4000 }, (error, stdout) => {
      if (error) return resolve(false);
      const value = /REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/m.exec(String(stdout || ''))?.[1];
      if (!value) return resolve(false);
      // The entry can outlive an uninstall, so check the program is there.
      resolve(present(value.replace(/"/g, '').replace(/%([^%]+)%/g, (all, name) => process.env[name] || all)));
    });
  });
  return Promise.all([ask('HKCU'), ask('HKLM')]).then((answers) => answers.some(Boolean));
}

async function isInstalled(command) {
  const name = String(command || '').trim();
  if (!name) return false;
  if (path.isAbsolute(name)) return present(name);
  // A link like "ms-settings:" is not a file; let Windows decide.
  if (/^[a-z][a-z0-9+.-]+:/i.test(name)) return true;
  return onPath(name) || registered(name);
}

module.exports = { isInstalled, onPath, registered };
