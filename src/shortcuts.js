// Quick Commands and Focus mode apps: the user's own two lists, edited in
// Settings > System. Until 0.20.6 both were built in and pointed at the
// developer's own PC (a tester's "Focus mode" tried to open an app he had
// never installed).
//
// Dual export like workspaces.js: node:test and core/ require it; the renderer
// loads it as a classic <script> and reads window.Shortcuts.
(function () {
  const MAX_COMMANDS = 24;
  const MAX_LABEL = 40;
  const MAX_COMMAND = 200;
  const MAX_FOCUS_APPS = 12;

  const DEFAULT_QUICK_COMMANDS = [
    { label: 'START BRIEFING', command: 'Morning briefing' },
    { label: 'VIEW MY SCREEN', command: 'Look at my screen' },
    { label: 'OPEN CHROME', command: 'Open Chrome' },
    { label: 'SHOW TASKS', command: 'Show my tasks' },
    { label: 'ENTER FOCUS MODE', command: 'Activate focus mode' },
    { label: 'READ LATEST REPORT', command: 'Summarize my latest report' },
    { label: 'ORGANIZE DOWNLOADS', command: 'Organize my Downloads' }
  ];

  function tidy(value) {
    return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  }

  function defaultQuickCommands() {
    return DEFAULT_QUICK_COMMANDS.map((item) => ({ ...item }));
  }

  // One button, checked as the user types it in Settings.
  function normalizeQuickCommand(label, command) {
    const name = tidy(label);
    const says = tidy(command);
    if (!name) return { ok: false, error: 'Type a name for the button first.' };
    if (!says) return { ok: false, error: 'Type what the button should say.' };
    if (name.length > MAX_LABEL) return { ok: false, error: `Keep button names under ${MAX_LABEL} characters.` };
    if (says.length > MAX_COMMAND) return { ok: false, error: `Keep commands under ${MAX_COMMAND} characters.` };
    return { ok: true, item: { label: name, command: says } };
  }

  // A saved list, tidied. No list at all (an install from before 0.20.6) gets
  // the defaults; an EMPTY list is the user's choice and stays empty.
  function cleanQuickCommands(list) {
    if (!Array.isArray(list)) return defaultQuickCommands();
    const result = [];
    for (const entry of list) {
      const checked = normalizeQuickCommand(entry && entry.label, entry && entry.command);
      if (checked.ok) result.push(checked.item);
    }
    return result.slice(0, MAX_COMMANDS);
  }

  // The button shows its first word small and the rest large.
  function splitLabel(label) {
    const [first, ...rest] = tidy(label).toUpperCase().split(' ');
    return rest.length ? { small: first, large: rest.join(' ') } : { small: '', large: first };
  }

  // A focus app is either the name of an app JARVIS already knows ("chrome")
  // or a program the user picked with the file dialog: { label, path }.
  function cleanFocusApps(list) {
    if (!Array.isArray(list)) return [];
    const result = [];
    const seen = new Set();
    for (const entry of list) {
      let item = null;
      if (typeof entry === 'string' && tidy(entry)) item = tidy(entry).toLowerCase();
      else if (entry && typeof entry.path === 'string' && /\.exe$/i.test(entry.path.trim())) {
        const file = entry.path.trim();
        item = { label: tidy(entry.label) || file.split(/[\\/]/).pop().replace(/\.exe$/i, ''), path: file };
      }
      if (!item) continue;
      const key = focusKey(item);
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(item);
    }
    return result.slice(0, MAX_FOCUS_APPS);
  }

  function focusKey(item) {
    return typeof item === 'string' ? `name:${item}` : `path:${String(item.path).toLowerCase()}`;
  }

  function focusLabel(item) {
    return typeof item === 'string' ? item : item.label;
  }

  // A program path only counts when the user chose it in the file dialog or it
  // was saved before. Anything else asking JARVIS to launch an .exe (a script
  // in the window, an imported backup) is dropped.
  function trustedFocusApps(list, previous, pickedPaths) {
    const known = new Set([
      ...cleanFocusApps(previous).filter((item) => typeof item !== 'string').map((item) => item.path.toLowerCase()),
      ...[...(pickedPaths || [])].map((file) => String(file).toLowerCase())
    ]);
    return cleanFocusApps(list).filter((item) => typeof item === 'string' || known.has(item.path.toLowerCase()));
  }

  function moveItem(list, index, step) {
    const next = [...list];
    const target = index + step;
    if (index < 0 || index >= next.length || target < 0 || target >= next.length) return next;
    [next[index], next[target]] = [next[target], next[index]];
    return next;
  }

  const api = {
    defaultQuickCommands, normalizeQuickCommand, cleanQuickCommands, splitLabel,
    cleanFocusApps, focusKey, focusLabel, trustedFocusApps, moveItem, MAX_COMMANDS, MAX_FOCUS_APPS
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.Shortcuts = api;
})();
