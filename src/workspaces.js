// Workspace names: the user's own list, edited in Settings. The router
// matches them as lowercase words in what you say ("open the garage
// workspace"), so names are stored trimmed and lowercase and shown in caps.
//
// Dual export like orb-voice.js: node:test requires it; the renderer loads it
// as a classic <script> and reads window.Workspaces.
(function () {
  const MAX_NAME = 40;
  // Names are matched against everything said, so a one- or two-letter name
  // ("a", "it") would claim nearly every sentence.
  const MIN_NAME = 3;
  // The developer's own project names, shipped as defaults before 0.20.5.
  const LEGACY_NAMES = ['anvil', 'the bench', 'adamscraft'];

  function cleanName(raw) {
    return String(raw || '').trim().replace(/\s+/g, ' ').toLowerCase();
  }

  function normalizeWorkspaceName(raw, existing) {
    const name = cleanName(raw);
    if (!name) return { ok: false, error: 'Type a name for the workspace first.' };
    if (name.length < MIN_NAME) return { ok: false, error: `Use at least ${MIN_NAME} letters for a workspace name.` };
    if (name.length > MAX_NAME) return { ok: false, error: `Keep workspace names under ${MAX_NAME} characters.` };
    // "general" is the built-in everyday context, always present.
    if (name === 'general') return { ok: false, error: 'GENERAL is built in. Pick another name.' };
    if (Object.prototype.hasOwnProperty.call(existing || {}, name)) return { ok: false, error: `${name.toUpperCase()} is already a workspace.` };
    return { ok: true, name };
  }

  // Last part of a folder path, for the short label under a workspace name.
  function folderLabel(folder) {
    const parts = String(folder || '').split(/[\\/]+/).filter(Boolean);
    return parts.length ? parts[parts.length - 1].toUpperCase() : 'NO FOLDER';
  }

  // Tidies a saved list (settings.json can be edited by hand, and backups come
  // from older versions): names trimmed and lowercased, "general" and blank
  // names dropped. When two names collide, the one with a folder wins.
  function cleanWorkspaces(projects) {
    const result = {};
    if (!projects || typeof projects !== 'object' || Array.isArray(projects)) return result;
    for (const [raw, folder] of Object.entries(projects)) {
      const name = cleanName(raw);
      // No length check here: MAX_NAME limits new names only, and an existing
      // long name (and its folder) must not vanish on load.
      if (!name || name === 'general') continue;
      const value = typeof folder === 'string' ? folder : '';
      if (!Object.prototype.hasOwnProperty.call(result, name) || (!result[name] && value)) result[name] = value;
    }
    return result;
  }

  // Removes the old built-in names from a pre-0.20.5 list, only where no
  // folder was assigned, and stops routines pointing at the ones removed.
  function dropLegacyWorkspaces(projects, routines) {
    const nextProjects = { ...(projects || {}) };
    const dropped = LEGACY_NAMES.filter((name) => Object.prototype.hasOwnProperty.call(nextProjects, name) && !nextProjects[name]);
    for (const name of dropped) delete nextProjects[name];
    const nextRoutines = { ...(routines || {}) };
    for (const [routineName, routine] of Object.entries(nextRoutines)) {
      if (Array.isArray(routine?.folders) && routine.folders.some((folder) => dropped.includes(folder))) {
        nextRoutines[routineName] = { ...routine, folders: routine.folders.filter((folder) => !dropped.includes(folder)) };
      }
    }
    return { projects: nextProjects, routines: nextRoutines };
  }

  // Which workspace a sentence names, or null. Whole words only ("homework"
  // is not "home"), longest name first ("home lab" beats "home").
  function matchWorkspace(text, names) {
    const lower = ` ${String(text || '').toLowerCase()} `;
    const sorted = [...(names || [])].filter(Boolean).sort((a, b) => b.length - a.length);
    for (const name of sorted) {
      const escaped = name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+');
      if (new RegExp(`(?:^|[^\\p{L}\\p{N}])${escaped}(?=$|[^\\p{L}\\p{N}])`, 'u').test(lower)) return name;
    }
    return null;
  }

  const api = { normalizeWorkspaceName, folderLabel, cleanWorkspaces, dropLegacyWorkspaces, matchWorkspace, LEGACY_NAMES, MAX_NAME, MIN_NAME };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.Workspaces = api;
})();
