// Workspace names: the user's own list, edited in Settings. The router
// matches them as lowercase words in what you say ("open the garage
// workspace"), so names are stored trimmed and lowercase and shown in caps.
//
// Dual export like orb-voice.js: node:test requires it; the renderer loads it
// as a classic <script> and reads window.Workspaces.
(function () {
  const MAX_NAME = 40;

  function normalizeWorkspaceName(raw, existing) {
    const name = String(raw || '').trim().replace(/\s+/g, ' ').toLowerCase();
    if (!name) return { ok: false, error: 'Type a name for the workspace first.' };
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

  const api = { normalizeWorkspaceName, folderLabel, MAX_NAME };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.Workspaces = api;
})();
