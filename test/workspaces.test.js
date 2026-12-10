const test = require('node:test');
const assert = require('node:assert/strict');
const { DEFAULT_SETTINGS } = require('../core/defaults');
const { mergeSettings } = require('../core/config-store');
const { normalizeWorkspaceName } = require('../src/workspaces');

// A tester renamed and added workspaces in settings.json and watched them
// revert: the public build shipped the developer's own three project names as
// defaults and merged them back in on every launch, and the Settings screen
// had exactly those three slots hardcoded.

test('a fresh install has no workspaces and the default routine opens no folder', () => {
  assert.deepEqual(DEFAULT_SETTINGS.projects, {});
  for (const routine of Object.values(DEFAULT_SETTINGS.routines || {})) {
    assert.deepEqual(routine.folders || [], []);
  }
  const fresh = mergeSettings(DEFAULT_SETTINGS, undefined);
  assert.deepEqual(fresh.projects, {});
});

test('workspaces the user saved are kept exactly: no names come back', () => {
  const saved = { settingsVersion: DEFAULT_SETTINGS.settingsVersion, projects: { garage: 'C:\\Garage', 'home lab': '' } };
  const merged = mergeSettings(DEFAULT_SETTINGS, saved);
  assert.deepEqual(merged.projects, { garage: 'C:\\Garage', 'home lab': '' });
});

test('upgrading drops the old built-in names only when no folder was assigned', () => {
  const old = {
    settingsVersion: 10,
    projects: { anvil: '', 'the bench': 'D:\\Bench', adamscraft: '', garage: 'C:\\Garage' },
    routines: { 'start work': { apps: ['notepad'], folders: ['anvil'] } }
  };
  const merged = mergeSettings(DEFAULT_SETTINGS, old);
  assert.deepEqual(merged.projects, { 'the bench': 'D:\\Bench', garage: 'C:\\Garage' });
  // The routine no longer points at a workspace that is gone.
  assert.deepEqual(merged.routines['start work'].folders, []);
  assert.deepEqual(merged.routines['start work'].apps, ['notepad']);
});

test('upgrading keeps a built-in name the user gave a folder, and its routine', () => {
  const old = {
    settingsVersion: 10,
    projects: { anvil: 'C:\\Anvil', 'the bench': '', adamscraft: '' },
    routines: { 'start work': { apps: ['chrome'], folders: ['anvil'] } }
  };
  const merged = mergeSettings(DEFAULT_SETTINGS, old);
  assert.deepEqual(merged.projects, { anvil: 'C:\\Anvil' });
  assert.deepEqual(merged.routines['start work'].folders, ['anvil']);
});

test('normalizeWorkspaceName: trimmed, lowercase, no blanks, no repeats, not "general"', () => {
  assert.deepEqual(normalizeWorkspaceName('  My Shop  ', {}), { ok: true, name: 'my shop' });
  assert.deepEqual(normalizeWorkspaceName('Garage   Two', {}), { ok: true, name: 'garage two' });
  assert.equal(normalizeWorkspaceName('   ', {}).ok, false);
  assert.equal(normalizeWorkspaceName('Garage', { garage: '' }).ok, false);
  assert.equal(normalizeWorkspaceName('GENERAL', {}).ok, false);
  assert.equal(normalizeWorkspaceName('x'.repeat(41), {}).ok, false);
  assert.match(normalizeWorkspaceName('Garage', { garage: '' }).error, /already/);
});

test('folderLabel shows just the last folder name, for Windows and / paths', () => {
  const { folderLabel } = require('../src/workspaces');
  assert.equal(folderLabel(String.raw`C:\Users\Tony\Documents\Garage`), 'GARAGE');
  assert.equal(folderLabel('D:\\HomeLab\\'), 'HOMELAB');
  assert.equal(folderLabel('/home/tony/recipes'), 'RECIPES');
  assert.equal(folderLabel(''), 'NO FOLDER');
});

test('matchWorkspace: whole words, longest name first', () => {
  const { matchWorkspace } = require('../src/workspaces');
  assert.equal(matchWorkspace('open the home lab workspace', ['home', 'home lab']), 'home lab');
  assert.equal(matchWorkspace('finish my homework', ['home']), null);
  assert.equal(matchWorkspace('Garage notes', ['garage']), 'garage');
  assert.equal(matchWorkspace('c++ notes', ['c++']), 'c++');
  assert.equal(matchWorkspace('the home   lab', ['home lab']), 'home lab');
  assert.equal(matchWorkspace('nothing here', ['garage']), null);
});

test('workspace names need at least 3 characters', () => {
  const { normalizeWorkspaceName } = require('../src/workspaces');
  assert.equal(normalizeWorkspaceName('it', {}).ok, false);
  assert.equal(normalizeWorkspaceName('lab', {}).ok, true);
});

test('cleanWorkspaces tidies a hand-edited list; the name with a folder wins', () => {
  const { cleanWorkspaces } = require('../src/workspaces');
  assert.deepEqual(cleanWorkspaces({ ' Garage ': '', garage: 'C:/g', General: 'x', '': 'y', 'My   Shop': '' }), { garage: 'C:/g', 'my shop': '' });
  assert.deepEqual(cleanWorkspaces(null), {});
  assert.deepEqual(cleanWorkspaces(['a']), {});
});

test('dropLegacyWorkspaces keeps assigned names and trims routines', () => {
  const { dropLegacyWorkspaces } = require('../src/workspaces');
  const out = dropLegacyWorkspaces({ anvil: '', 'the bench': 'D:/bench', garage: '' }, { 'start work': { apps: ['chrome'], folders: ['anvil', 'garage'] } });
  assert.deepEqual(out.projects, { 'the bench': 'D:/bench', garage: '' });
  assert.deepEqual(out.routines['start work'].folders, ['garage']);
});

test('settings load tidies hand-edited workspace names', () => {
  const { mergeSettings } = require('../core/config-store');
  const { DEFAULT_SETTINGS } = require('../core/defaults');
  const s = mergeSettings(DEFAULT_SETTINGS, { settingsVersion: 11, projects: { home: '', 'Home Lab': 'D:\lab' } });
  assert.deepEqual(s.projects, { home: '', 'home lab': 'D:\lab' });
});

test('settings load keeps long names and points routines at tidied names', () => {
  const long = 'x'.repeat(45);
  const s = mergeSettings(DEFAULT_SETTINGS, { settingsVersion: 11, projects: { [long]: 'C:/x', 'Home Lab': 'D:/lab' }, routines: { morning: { apps: [], folders: ['Home Lab', 'C:/other'] } } });
  assert.equal(s.projects[long], 'C:/x');
  assert.deepEqual(s.routines.morning.folders, ['home lab', 'C:/other']);
});
