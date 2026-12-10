const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { CommandRouter } = require('../core/router');
const { DocumentService } = require('../core/document-service');

function setup(t, { approved = true } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-organize-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const folder = path.join(base, 'Downloads');
  fs.mkdirSync(folder);
  const config = { getSettings: () => ({ searchRoots: approved ? [folder] : [], projects: {}, routines: {}, applications: {} }) };
  const quiet = { list: () => [], search: () => [], write: () => {}, summary: () => ({ open: 0, tasks: [] }) };
  const documents = new DocumentService({ config, shell: {}, emit: () => {} });
  const router = new CommandRouter({ config, tools: {}, documents, ai: {}, memory: quiet, tasks: quiet, log: quiet });
  return { folder, ask: async () => (await router.handle('Organize my Downloads')).response };
}

test('an empty folder has nothing to sort', async (t) => {
  const { ask } = setup(t);
  assert.equal(await ask(), 'Your Downloads folder has no loose files to sort.');
});

test('a folder with only folders is already sorted, Windows\' own hidden file or not', async (t) => {
  const { folder, ask } = setup(t);
  fs.mkdirSync(path.join(folder, 'Images'));
  fs.writeFileSync(path.join(folder, 'desktop.ini'), '');
  assert.equal(await ask(), 'Everything in Downloads is already in folders.');
});

test('a file left alone because its name is taken is not called organized', async (t) => {
  const { folder, ask } = setup(t);
  fs.mkdirSync(path.join(folder, 'Documents'));
  fs.writeFileSync(path.join(folder, 'a.txt'), '1');
  fs.writeFileSync(path.join(folder, 'Documents', 'a.txt'), '2');
  assert.match(await ask(), /same name as one already in its folder/);
});

test('loose files are still sorted', async (t) => {
  const { folder, ask } = setup(t);
  fs.writeFileSync(path.join(folder, 'a.txt'), '1');
  assert.match(await ask(), /Organized 1 file/);
});

test('a folder that is not approved, or not there, says which', async (t) => {
  const { ask } = setup(t, { approved: false });
  const home = t.mock.method(os, 'homedir', () => path.join(os.tmpdir(), 'jarvis-no-such-home'));
  assert.equal(await ask(), "I couldn't find your Downloads folder on this PC.");
  home.mock.restore();
  const real = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-home-'));
  t.after(() => fs.rmSync(real, { recursive: true, force: true }));
  fs.mkdirSync(path.join(real, 'Downloads'));
  t.mock.method(os, 'homedir', () => real);
  assert.match(await ask(), /Downloads isn't one of the folders I'm allowed to use\. Add it in Settings/);
});

test('the briefing does not mention a calendar', async () => {
  const quiet = { list: () => [], search: () => [], write: () => {}, summary: () => ({ open: 0, tasks: [] }) };
  const router = new CommandRouter({ config: { getSettings: () => ({ projects: {}, routines: {}, applications: {} }) }, tools: {}, documents: null, ai: {}, memory: quiet, tasks: quiet, log: quiet });
  const { response } = await router.handle('Morning briefing');
  assert.match(response, /PC status/);
  assert.doesNotMatch(response, /calendar/i);
});
