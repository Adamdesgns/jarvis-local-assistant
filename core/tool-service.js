const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const appFinder = require('./app-finder');
const { cleanFocusApps, focusLabel } = require('../src/shortcuts');
const { looksLikeAFile } = require('./file-claims');
const { logSearch } = require('./search-notes');
const places = require('./known-folders');
const { LATEST, tidy, wordsOf, placeIn, hasFullName, readings, rankOf } = require('./file-names');

const SKIP_DIRECTORIES = new Set([
  '.git', '.svn', 'node_modules', 'AppData', '$Recycle.Bin',
  'System Volume Information', 'Windows', 'ProgramData', '.venv'
]);
const SEARCH_FILLER = new Set(['the', 'a', 'an', 'my', 'file', 'folder', 'document', 'please', 'for', 'me', 'called', 'named']);
const EXTERNAL_OPEN_TIMEOUT_MS = 8000;
const SEARCH_TIME_LIMIT_MS = 15000;

// Processes JARVIS will never close, no matter what alias or casing a
// request arrives in. explorer.exe IS the Windows shell (taskbar, Start
// menu, desktop) — killing it takes the owner's whole desktop down, not
// just a window. "Close File Explorer" is handled as a special case
// (#closeExplorerWindows) that closes folder *windows* via COM, never the
// process itself. JARVIS's own process name is added at call time in
// closeApplication, since it depends on how JARVIS is currently running
// (packaged exe vs. `electron .` in dev vs. under `node --test`).
const SYSTEM_PROCESS_DENYLIST = new Set([
  'explorer', 'csrss', 'winlogon', 'services', 'lsass', 'smss', 'wininit', 'svchost', 'system', 'registry'
]);

function normalize(value) {
  return String(value || '').trim().toLowerCase();
}

// Pure normalisation: lowercase, trimmed, ".exe" suffix stripped. Used to
// compare a resolved application's command (e.g. "explorer.exe") against
// the denylist and against JARVIS's own executable name, so "Explorer",
// "explorer.exe", and "EXPLORER" all resolve to the same "explorer".
function normalizeProcessName(value) {
  return String(value || '').trim().toLowerCase().replace(/\.exe$/, '');
}

// Pure denylist decision, independent of I/O, so it can be unit tested
// directly. `selfProcessName` is JARVIS's own current executable name
// (also normalised here) — passing it in keeps this function pure instead
// of reaching for `process.execPath` itself.
function isProtectedProcess(name, selfProcessName) {
  const normalized = normalizeProcessName(name);
  if (!normalized) return false;
  if (SYSTEM_PROCESS_DENYLIST.has(normalized)) return true;
  if (selfProcessName && normalized === normalizeProcessName(selfProcessName)) return true;
  return false;
}

function withTimeout(promise, timeoutMs, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs}ms.`)), timeoutMs);
  });
  return Promise.race([Promise.resolve(promise), timeout]).finally(() => clearTimeout(timer));
}

function fileInfo(fullPath, entry, stats) {
  return {
    name: entry.name,
    path: fullPath,
    type: entry.isDirectory() ? 'folder' : 'file',
    extension: entry.isDirectory() ? '' : path.extname(entry.name).slice(1).toLowerCase(),
    size: stats?.size || 0,
    modifiedAt: stats?.mtime?.toISOString?.() || null
  };
}

function isInside(folder, target) {
  const rest = path.relative(path.resolve(folder), path.resolve(target));
  return rest !== '' && rest.split(path.sep)[0] !== '..' && !path.isAbsolute(rest);
}

class ToolService {
  constructor({ config, shell, app, emit, launchProcess, isInstalled, platform, log, now, knownFolder }) {
    this.config = config;
    this.shell = shell;
    this.app = app;
    this.emit = emit || (() => {});
    this.launchProcess = launchProcess || spawn;
    this.isInstalled = isInstalled || appFinder.isInstalled;
    this.platform = platform || process.platform;
    this.log = log;
    this.now = now || Date.now;
    this.knownFolder = knownFolder || places.knownFolder;
  }

  setEmitter(emit) {
    this.emit = emit || (() => {});
  }

  resolveApplication(name) {
    const query = normalize(name).replace(/^(the|my)\s+/, '');
    const applications = this.config.getSettings().applications;
    for (const [canonical, details] of Object.entries(applications)) {
      const candidates = [canonical, ...(details.aliases || [])].map(normalize);
      if (candidates.includes(query) || candidates.some((item) => query.includes(item))) {
        return { canonical, ...details };
      }
    }
    return null;
  }

  async openApplication(name) {
    const application = this.resolveApplication(name);
    if (!application) return { ok: false, message: `I don't have an approved launcher for “${name}” yet.` };
    if (this.platform !== 'win32') {
      return { ok: false, message: `${application.canonical} only opens on a Windows PC.` };
    }
    // Windows answers a missing app with its own raw error box, so look first.
    if (!(await this.isInstalled(application.command))) {
      return { ok: false, missing: true, message: `I couldn't find ${application.canonical} on this PC.` };
    }
    try {
      const commandArgs = ['/d', '/s', '/c', 'start', '""', application.command, ...(application.args || [])];
      const child = this.launchProcess(process.env.ComSpec || 'cmd.exe', commandArgs, {
        detached: true, stdio: 'ignore', shell: false, windowsHide: false
      });
      child.unref();
      return { ok: true, message: `Opening ${application.canonical}.` };
    } catch (error) {
      return { ok: false, message: `I couldn't open ${application.canonical}: ${error.message}` };
    }
  }

  // Closes an approved application gracefully — never a force-kill. The app
  // name is only ever used as data to look up a canonical entry in the
  // approved applications registry (same resolveApplication used by
  // openApplication); it is never interpolated into a command string that
  // gets evaluated by a shell. System/shell processes are refused outright,
  // except explorer.exe, which gets the special window-closing path so the
  // shell itself is never touched. See #gracefulClose and
  // #closeExplorerWindows for the two mechanisms.
  async closeApplication(name) {
    const application = this.resolveApplication(name);
    if (!application) {
      return { ok: false, message: `I don't have an approved app matching "${name}" to close.` };
    }

    const processName = normalizeProcessName(application.command);
    const selfProcessName = normalizeProcessName(path.basename(process.execPath));

    if (isProtectedProcess(processName, selfProcessName)) {
      if (processName === 'explorer') return this.#closeExplorerWindows();
      return {
        ok: false,
        message: `I won't close ${application.canonical}, sir. It's a core Windows process — or me — and force-quitting it could take down your desktop, or take me down with it. Refusing this one on principle.`
      };
    }

    if (process.platform !== 'win32') {
      return { ok: false, message: `${application.canonical} only closes on a Windows PC.` };
    }

    return this.#gracefulClose(application.canonical, `${processName}.exe`);
  }

  // Graceful close only: taskkill /IM without /F asks Windows to send the
  // normal close request (WM_CLOSE) to the app's window(s), the same
  // mechanism as clicking the X or calling CloseMainWindow() — the app gets
  // a chance to prompt "save changes?" before it exits. We never add /F.
  // If the app refuses to close (taskkill reports it "can only be
  // terminated forcefully"), that is reported honestly and left alone —
  // JARVIS does not escalate to a force kill.
  #gracefulClose(canonicalName, imageName) {
    return new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        finish({ ok: false, message: `${canonicalName} didn't confirm closing in time. It may be waiting on a prompt of its own.` });
      }, EXTERNAL_OPEN_TIMEOUT_MS);
      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };
      let child;
      try {
        child = this.launchProcess('taskkill.exe', ['/IM', imageName], { stdio: ['ignore', 'pipe', 'pipe'], shell: false, windowsHide: true });
      } catch (error) {
        finish({ ok: false, message: `I couldn't close ${canonicalName}: ${error.message}` });
        return;
      }
      let output = '';
      child.stdout?.on('data', (chunk) => { output += chunk; });
      child.stderr?.on('data', (chunk) => { output += chunk; });
      child.once('error', (error) => finish({ ok: false, message: `I couldn't close ${canonicalName}: ${error.message}` }));
      child.once('close', (code) => {
        const text = output.toLowerCase();
        if (code === 0) {
          finish({ ok: true, message: `Closed ${canonicalName}.` });
        } else if (text.includes('forcefully')) {
          finish({ ok: false, message: `${canonicalName} didn't close gracefully — forcing it risks losing unsaved work, so I won't. Please save and close it yourself, sir.` });
        } else if (text.includes('not found') || text.includes('no running instance')) {
          finish({ ok: false, message: `${canonicalName} doesn't appear to be running.` });
        } else {
          finish({ ok: false, message: `I couldn't close ${canonicalName} gracefully.${output.trim() ? ` ${output.trim()}` : ''}` });
        }
      });
    });
  }

  // "Close File Explorer" must close the file-browser *windows*, never the
  // explorer.exe process — that process is the Windows shell (taskbar,
  // Start menu, desktop icons). This uses the Shell.Application COM object
  // to enumerate open windows and calls .Quit() on each Explorer-hosted one
  // individually — the documented way to close a folder window without
  // touching the shell process that hosts it. The PowerShell script below
  // is a fixed constant with no interpolated data of any kind (per the
  // house rule against model/user-built shell strings) — it takes no
  // arguments and enumerates purely by asking Windows what is open.
  #closeExplorerWindows() {
    const script = 'try { $shell = New-Object -ComObject Shell.Application; $closed = 0; '
      + 'foreach ($w in @($shell.Windows())) { try { if ($w.FullName -and ($w.FullName -match "explorer\\.exe$")) { $w.Quit(); $closed++ } } catch {} }; '
      + 'Write-Output ("CLOSED:" + $closed) } catch { Write-Output "CLOSED:ERROR" }';
    return new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        finish({ ok: false, message: `File Explorer didn't confirm closing in time. Your desktop and taskbar are untouched.` });
      }, EXTERNAL_OPEN_TIMEOUT_MS);
      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };
      let child;
      try {
        child = this.launchProcess('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { stdio: ['ignore', 'pipe', 'pipe'], shell: false, windowsHide: true });
      } catch (error) {
        finish({ ok: false, message: `I couldn't close File Explorer windows: ${error.message}` });
        return;
      }
      let output = '';
      child.stdout?.on('data', (chunk) => { output += chunk; });
      child.stderr?.on('data', (chunk) => { output += chunk; });
      child.once('error', (error) => finish({ ok: false, message: `I couldn't close File Explorer windows: ${error.message}` }));
      child.once('close', () => {
        const match = output.match(/CLOSED:(\d+|ERROR)/);
        if (!match || match[1] === 'ERROR') {
          finish({ ok: false, message: `I couldn't close the File Explorer windows cleanly. Your desktop and taskbar are untouched — I never touch the explorer.exe process itself.` });
          return;
        }
        const count = Number(match[1]);
        finish({
          ok: true,
          message: count > 0
            ? `Closed ${count} File Explorer window${count === 1 ? '' : 's'}. Your taskbar and desktop are untouched.`
            : `No File Explorer windows were open to close.`
        });
      });
    });
  }

  async openPath(targetPath) {
    if (!targetPath) return { ok: false, message: 'That folder has not been assigned yet.' };
    try {
      if (!fs.existsSync(targetPath)) return { ok: false, message: `I can't find ${targetPath}. Update it in Settings.` };
      const stats = fs.statSync(targetPath);
      this.#launchPath(targetPath, stats);
      this.#recordRecentFile(targetPath);
      return { ok: true, message: `Opening ${path.basename(targetPath) || targetPath}.`, path: targetPath };
    } catch (error) {
      return { ok: false, message: `I couldn't open that location: ${error.message}` };
    }
  }

  #launchPath(targetPath, stats) {
    const isDirectory = stats.isDirectory();
    if (process.platform === 'win32' && isDirectory) {
      console.info(`[JARVIS] Opening Explorer for path: ${targetPath}`);
      try {
        const child = this.launchProcess('explorer.exe', [targetPath], {
          detached: true,
          stdio: 'ignore',
          shell: false,
          windowsHide: false
        });
        child.once('error', (error) => {
          console.error(`[JARVIS] Explorer launch failed for ${targetPath}: ${error.message}`);
        });
        child.unref();
        console.info(`[JARVIS] Explorer launch dispatched for path: ${targetPath}`);
      } catch (error) {
        console.error(`[JARVIS] Explorer launch threw for ${targetPath}: ${error.message}`);
        throw error;
      }
      return;
    }

    console.info(`[JARVIS] Opening path via Electron shell: ${targetPath}`);
    withTimeout(this.shell.openPath(targetPath), EXTERNAL_OPEN_TIMEOUT_MS, 'shell.openPath')
      .then((error) => {
        if (error) console.error(`[JARVIS] shell.openPath returned an error for ${targetPath}: ${error}`);
        else console.info(`[JARVIS] shell.openPath completed for ${targetPath}`);
      })
      .catch((error) => {
        console.error(`[JARVIS] shell.openPath failed for ${targetPath}: ${error.message}`);
      });
  }

  #recordRecentFile(targetPath) {
    try {
      if (!fs.statSync(targetPath).isFile()) return;
      const recent = (this.config.getSettings().recentFiles || [])
        .filter((item) => item.path !== targetPath)
        .slice(0, 9);
      recent.unshift({ name: path.basename(targetPath), path: targetPath, openedAt: new Date().toISOString() });
      this.config.updateSettings({ recentFiles: recent });
    } catch {}
  }

  // The apps JARVIS knows by name, and whether each one is on this PC: the
  // list Settings offers for Focus mode.
  async knownApplications() {
    const applications = this.config.getSettings().applications || {};
    return Promise.all(Object.entries(applications).map(async ([name, details]) => ({
      name, installed: await this.isInstalled(details.command)
    })));
  }

  // A program the user picked in Settings with the file dialog.
  async #openProgram({ label, path: file }) {
    if (!fs.existsSync(file)) return { ok: false, missing: true, message: `I couldn't find ${label} on this PC.` };
    try {
      const problem = await withTimeout(this.shell.openPath(file), EXTERNAL_OPEN_TIMEOUT_MS, 'shell.openPath');
      return problem
        ? { ok: false, message: `${label} wouldn't open.` }
        : { ok: true, message: `Opening ${label}.` };
    } catch {
      return { ok: false, message: `${label} wouldn't open.` };
    }
  }

  async openFocusMode() {
    const apps = cleanFocusApps(this.config.getSettings().focusApps);
    if (!apps.length) return { ok: false, message: "Focus mode doesn't have any apps yet. Pick your apps in Settings, under System." };
    const opened = [];
    const missing = [];
    const failed = [];
    for (const item of apps) {
      const action = typeof item === 'string' ? await this.openApplication(item) : await this.#openProgram(item);
      (action.ok ? opened : action.missing ? missing : failed).push(focusLabel(item));
    }
    const lines = [opened.length ? `Focus mode is on. I opened ${opened.join(', ')}.` : "Focus mode couldn't open any of your apps."];
    if (missing.length) lines.push(`I skipped ${missing.join(', ')} because I couldn't find ${missing.length === 1 ? 'it' : 'them'} on this PC.`);
    if (failed.length) lines.push(`I couldn't open ${failed.join(', ')}.`);
    return { ok: opened.length > 0, message: lines.join(' ') };
  }

  async listDirectory(directory) {
    const entries = await fs.promises.readdir(directory, { withFileTypes: true });
    const items = await Promise.all(entries
      .filter((entry) => !SKIP_DIRECTORIES.has(entry.name))
      .slice(0, 400)
      .map(async (entry) => {
        const fullPath = path.join(directory, entry.name);
        let stats;
        try { stats = await fs.promises.stat(fullPath); } catch {
          // Windows junctions such as Documents\My Music deny access and can
          // never be opened; showing them only produces dead folders.
          return null;
        }
        return fileInfo(fullPath, entry, stats);
      }));
    return items.filter(Boolean).sort((a, b) => {
      if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
  }

  // Is the file in the place that was named? "My downloads" is the real one,
  // not a folder of that name in an old backup, and the file sits right in it.
  // A workspace is everything inside it.
  #isIn(place, fullPath, workspaces, up = 0) {
    const same = (one, other) => path.relative(path.resolve(one), path.resolve(other)) === '';
    let folder = path.dirname(fullPath);
    for (let i = 0; i < up; i += 1) folder = path.dirname(folder);
    const key = places.folderKey(place);
    if (key) return same(folder, this.knownFolder(key));
    if (workspaces.has(place)) return isInside(workspaces.get(place), fullPath);
    return tidy(path.basename(folder)) === place;
  }

  async searchFiles(query, maxResults = 60) {
    const said = tidy(query);
    const wantsLatest = LATEST.test(said);
    // "latest-trip" may be a name, but "latest" in it is too common to look for.
    const cleaned = said.replace(/\b(?:latest|newest|most recent)\b/g, ' ').replace(/\s+/g, ' ').trim();
    // A name with an ending is a full file name, and means that one file.
    const fullName = hasFullName(said);
    // In "pagehash.txt" the ending says what KIND of file, so it is required of
    // every match and is not a word to look for: as a word, it matched every
    // .txt on the PC.
    const endings = new Set();
    const terms = wordsOf(cleaned).flatMap((word) => {
      if (!looksLikeAFile(word)) return word.split(/[^a-z0-9]+/);
      const ending = path.extname(word);
      endings.add(ending);
      return word.slice(0, -ending.length).split(/[^a-z0-9]+/);
    }).filter((term) => term && !SEARCH_FILLER.has(term));
    const settings = this.config.getSettings();
    const roots = settings.searchRoots || [];
    const projectTerms = new Set(Object.keys(settings.projects || {}).flatMap((name) => name.split(/[^a-z0-9]+/).filter(Boolean)));
    // Workspace-name words say WHERE to look, not what to find, so they are
    // set aside, unless that leaves nothing ("find invoices" with a workspace
    // called "invoices" still searches for invoices).
    const withoutProjectTerms = terms.filter((term) => !projectTerms.has(term));
    const contentTerms = withoutProjectTerms.length ? withoutProjectTerms : terms;
    const workspaces = new Map(Object.entries(settings.projects || {}).filter(([, folder]) => folder).map(([name, folder]) => [tidy(name), folder]));
    const ways = readings(said, [...workspaces.keys()]);
    // For a loose name these only decide whether a file may be changed.
    const numbers = said.match(/\d+/g) || [];
    const dotted = wordsOf(said).map((word) => word.split(/[\\/]/).pop()).filter((word) => /[^.]\.[^.]/.test(word));
    const realPlace = places.folderKey(placeIn(said));
    const says = (text, number) => new RegExp(`(?<!\\d)0*${number}(?!\\d)`).test(text);
    const doubtful = (fullPath) => {
      // Only what is below the folder he approved: a "2" in "D:\Work 2" says
      // nothing about which file "screenshot 2" is.
      const root = roots.filter((item) => isInside(item, fullPath)).sort((one, other) => path.resolve(other).length - path.resolve(one).length)[0];
      const below = tidy(root ? path.relative(root, fullPath) : path.basename(fullPath));
      const name = tidy(path.basename(fullPath));
      // "main.rs" is not in "domain.rs" or "main.rs.old".
      const whole = looksLikeAFile(name) ? [below, below.slice(0, -path.extname(name).length)] : [below];
      const saysWord = (word) => whole.some((text) => new RegExp(`(?<![\\p{L}\\p{N}.])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}.])`, 'u').test(text));
      if (dotted.some((word) => !saysWord(word)) || numbers.some((number) => !says(below, number))) return true;
      // A folder called "2" is not screenshot 2.
      const words = contentTerms.filter((term) => !/^\d+$/.test(term));
      if (words.length && !words.some((word) => name.includes(word))) return true;
      // "13/Invoice 12.pdf" is not invoice 13.
      const unsaid = (name.match(/\d+/g) || []).some((number) => !numbers.some((item) => Number(item) === Number(number)));
      if (unsaid && numbers.some((number) => !says(name, number))) return true;
      return Boolean(realPlace && !isInside(this.knownFolder(realPlace), fullPath));
    };
    const stems = new Set(ways.map(({ text }) => path.basename(text.replace(/\\/g, '/'), path.extname(text))));
    const results = [];
    // The right name with another ending, for when nothing has the right one.
    const otherEndings = [];
    const deadline = this.now() + SEARCH_TIME_LIMIT_MS;
    let stoppedEarly = false;
    // Only asked when there is still something left to check.
    const outOfTime = () => {
      if (this.now() > deadline) stoppedEarly = true;
      return stoppedEarly;
    };
    let more = false;
    let scannedFolders = 0;
    let scannedItems = 0;

    const scoreEntry = (entryName, fullPath, isFolder) => {
      const name = tidy(entryName);
      const haystack = tidy(fullPath);
      const isIn = (place, up) => this.#isIn(place, fullPath, workspaces, up);
      const rank = rankOf(ways, name, haystack, isIn);
      const asSaid = rankOf(ways.slice(0, 1), name, haystack, isIn) === 0;
      const exactName = asSaid || (fullName && rank >= 0);
      if (endings.size && !endings.has(path.extname(name)) && !exactName) {
        return { score: 0, contentNameMatches: 0, otherEnding: !isFolder && stems.has(path.parse(name).name) };
      }
      let score = fullName && exactName ? 10 : 0;
      let contentNameMatches = 0;
      for (const term of terms) {
        if (name === term) { score += 8; if (contentTerms.includes(term)) contentNameMatches += 1; }
        else if (name.startsWith(term)) { score += 5; if (contentTerms.includes(term)) contentNameMatches += 1; }
        else if (name.includes(term)) { score += 3; if (contentTerms.includes(term)) contentNameMatches += 1; }
        else if (haystack.includes(term)) score += 1;
      }
      if (cleaned && name.includes(cleaned)) score += 8;
      if (contentTerms.length && contentNameMatches === 0 && !exactName) return { score: 0, contentNameMatches: 0 };
      return { score, contentNameMatches, exactName, rank, asSaid, doubtful: !exactName && doubtful(fullPath) };
    };

    const walk = async (directory, depth = 0) => {
      if (depth > 10 || outOfTime()) return;
      let entries;
      try { entries = await fs.promises.readdir(directory, { withFileTypes: true }); }
      catch { return; }
      scannedFolders += 1;
      if (scannedFolders % 4 === 0) {
        this.emit('files:progress', {
          directory, scannedFolders, scannedItems, matches: results.length
        });
      }

      for (const entry of entries) {
        if (outOfTime()) return;
        if (entry.isDirectory() && SKIP_DIRECTORIES.has(entry.name)) continue;
        scannedItems += 1;
        const fullPath = path.join(directory, entry.name);
        const match = scoreEntry(entry.name, fullPath, entry.isDirectory());
        if (match.otherEnding && otherEndings.length < maxResults) {
          let stats;
          try { stats = await fs.promises.stat(fullPath); } catch {}
          otherEndings.push({ ...fileInfo(fullPath, entry, stats), score: 1, contentNameMatches: 1, exactName: false, asSaid: false });
        }
        if (match.score > 0) {
          let stats;
          try { stats = await fs.promises.stat(fullPath); } catch {}
          results.push({ ...fileInfo(fullPath, entry, stats), score: match.score, contentNameMatches: match.contentNameMatches, exactName: match.exactName, asSaid: match.asSaid, rank: match.rank, doubtful: match.doubtful });
          if (results.length > maxResults) more = true;
          results.sort((a, b) => b.score - a.score || new Date(b.modifiedAt || 0) - new Date(a.modifiedAt || 0));
          if (results.length > maxResults * 3) results.length = maxResults * 2;
          this.emit('files:match', { file: results[0], matches: results.length });
        }
        if (entry.isDirectory()) await walk(fullPath, depth + 1);
      }
    };

    this.emit('files:start', { query, roots });
    for (const root of roots) {
      if (outOfTime()) break;
      await walk(root);
    }

    // The closest reading that matched a real file settles it: only files that
    // fit that reading are "exact".
    const best = Math.min(...results.filter((item) => item.exactName).map((item) => item.rank));
    for (const item of results) {
      item.exactName = item.exactName && item.rank === best;
      if (item.exactName && fullName) item.score += 10;
    }
    results.sort((a, b) => {
      if (a.exactName !== b.exactName) return a.exactName ? -1 : 1;
      if (wantsLatest && a.modifiedAt && b.modifiedAt) {
        const dateDifference = new Date(b.modifiedAt) - new Date(a.modifiedAt);
        if (Math.abs(dateDifference) > 1000) return dateDifference;
      }
      return b.score - a.score || new Date(b.modifiedAt || 0) - new Date(a.modifiedAt || 0);
    });
    const useOthers = best === Infinity && otherEndings.length > 0;
    const finalResults = (useOthers ? [...otherEndings, ...results] : results).slice(0, maxResults);
    // Facts about the whole search, carried on the list (core/search-notes.js).
    Object.assign(finalResults, { stoppedEarly, fullName, wantsLatest, endingGiven: endings.size > 0, otherEnding: useOthers });
    this.emit('files:complete', { query, files: finalResults, scannedFolders, scannedItems });
    logSearch(this.log, { query, roots, found: finalResults.length, more, checked: scannedFolders, stoppedEarly });
    return finalResults;
  }

  async executePowerAction(action) {
    if (process.platform !== 'win32') return { ok: false, message: 'Power controls are enabled only in the Windows build.' };
    const args = action === 'restart' ? ['/r', '/t', '30'] : ['/s', '/t', '30'];
    try {
      const child = spawn('shutdown.exe', args, { detached: true, stdio: 'ignore', shell: false });
      child.unref();
      return { ok: true, message: `${action === 'restart' ? 'Restart' : 'Shutdown'} scheduled in 30 seconds.` };
    } catch (error) {
      return { ok: false, message: `Power command failed: ${error.message}` };
    }
  }
}

module.exports = { ToolService, normalizeProcessName, isProtectedProcess, SYSTEM_PROCESS_DENYLIST };
