const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { CommandRouter } = require('../core/router');
const { ToolService } = require('../core/tool-service');
const { DocumentService } = require('../core/document-service');
const { AIService } = require('../core/ai-service');
const { namesFile, onlyPickedFiles } = require('../core/file-pick');

// JARVIS reads only what the user picked. A tester asked for a "latest
// report", closed the list, and heard a private document read aloud: the list
// was only a picture of the search, and the top guess was read no matter what.

function desk(t, files, { ai } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-pick-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const name of files) fs.writeFileSync(path.join(root, name), `inside ${name}`);
  const config = { getSettings: () => ({ searchRoots: [root], projects: {}, routines: {}, applications: {} }) };
  const brain = { asked: [], reply: async (text) => { brain.asked.push(text); return { ok: true, text: 'summary', source: 'test' }; }, ...ai };
  const tools = new ToolService({ config, shell: {}, app: {} });
  const documents = new DocumentService({ config, shell: {}, emit: () => {} });
  const read = [];
  const realRead = documents.readDocument.bind(documents);
  documents.readDocument = async (file, ...rest) => { read.push(path.basename(file)); return realRead(file, ...rest); };
  const quiet = { list: () => [], search: () => [], write: () => {}, summary: () => ({ open: 0, tasks: [] }) };
  const router = new CommandRouter({ config, tools, documents, ai: brain, memory: quiet, tasks: quiet, log: quiet });
  return { router, read, brain, root };
}

const FILES = ['Garden Report.txt', 'Lake Trip Report.txt', 'Budget.txt'];

for (const ask of ['Summarize my latest report', 'read the report', 'review garden report', "tell me what's in report", 'Summarize report']) {
  test(`"${ask}" shows a list and reads nothing`, async (t) => {
    const d = desk(t, FILES);
    const result = await d.router.handle(ask);
    assert.ok(result.pick && result.pick.id, 'a pick is offered');
    assert.equal(result.needsChoice, true);
    assert.ok(result.files.length >= 1);
    assert.match(result.response, /Which one should I read\?/);
    assert.deepEqual(d.read, [], 'no file was opened');
    assert.deepEqual(d.brain.asked, [], 'the brain heard nothing about any file');
  });
}

test('one match is still only a guess: it is listed, not read', async (t) => {
  const d = desk(t, ['Budget.txt']);
  const result = await d.router.handle('read budget');
  assert.equal(result.files.length, 1);
  assert.deepEqual(d.read, []);
});

test('closing the list reads nothing, says "Okay.", and the list is dead', async (t) => {
  const d = desk(t, FILES);
  const asked = await d.router.handle('Summarize my latest report');
  const closed = d.router.declinePick(asked.pick.id);
  assert.equal(closed.response, 'Okay.');
  const late = await d.router.readPickedFile(asked.pick.id, asked.files[0].path);
  assert.equal(late.success, false);
  assert.deepEqual(d.read, []);
  assert.deepEqual(d.brain.asked, []);
});

test('picking reads that file and only that file', async (t) => {
  const d = desk(t, FILES);
  const asked = await d.router.handle('Summarize my latest report');
  const choice = asked.files.find((file) => file.name === 'Lake Trip Report.txt');
  const result = await d.router.readPickedFile(asked.pick.id, choice.path);
  assert.deepEqual(d.read, ['Lake Trip Report.txt']);
  assert.equal(d.brain.asked.length, 1);
  assert.match(d.brain.asked[0], /inside Lake Trip Report/);
  assert.doesNotMatch(d.brain.asked[0], /Garden/);
  assert.equal(result.document.name, 'Lake Trip Report.txt');
});

test('a file that was not in the list cannot be read through it', async (t) => {
  const d = desk(t, FILES);
  const asked = await d.router.handle('Summarize my latest report');
  const result = await d.router.readPickedFile(asked.pick.id, path.join(d.root, 'Budget.txt'));
  assert.equal(result.success, false);
  assert.deepEqual(d.read, []);
});

test('no candidates: says so, and reads nothing', async (t) => {
  const d = desk(t, ['Budget.txt']);
  const result = await d.router.handle('Summarize my latest report');
  assert.match(result.response, /couldn't find a readable document/);
  assert.equal(result.pick, undefined);
  assert.deepEqual(d.read, []);
});

test('saying the whole file name is a pick', async (t) => {
  const d = desk(t, FILES);
  await d.router.handle('read Garden Report.txt');
  assert.deepEqual(d.read, ['Garden Report.txt']);
});

test('the phone and scheduled tasks never read a guess either', async (t) => {
  const d = desk(t, FILES);
  for (const stream of [{ remote: true }, { unattended: true }]) {
    const result = await d.router.handle('Summarize my latest report', 'general', stream);
    assert.equal(result.success, false);
    assert.equal(result.pick, undefined);
  }
  assert.deepEqual(d.read, []);
});

test('namesFile wants the whole name with its ending', () => {
  assert.equal(namesFile('read budget.pdf please', 'Budget.pdf'), true);
  assert.equal(namesFile('what does "my file.docx" say?', 'My File.docx'), true);
  assert.equal(namesFile('read C:\\Docs\\a.txt.', 'a.txt'), true);
  assert.equal(namesFile('summarize my latest report', 'report.pdf'), false);
  assert.equal(namesFile('read medical.pdf', 'ical.pdf'), false);
  assert.equal(namesFile('read plan.docx', 'plan.doc'), false);
  assert.equal(namesFile('read notes', 'notes'), false);
});

test("the brain's read_file refuses a file the user did not name", async () => {
  const opened = [];
  const registry = [
    { name: 'read_file', unattendedSafe: true, execute: async (args) => { opened.push(args.path); return { ok: true, text: 'x' }; } },
    { name: 'search_files', execute: async () => ({ ok: true }) }
  ];
  const [guarded, search] = onlyPickedFiles(registry, 'what did my last report say?');
  const refused = await guarded.execute({ path: 'C:\\Docs\\private history.pdf' });
  assert.equal(refused.ok, false);
  assert.deepEqual(opened, []);
  assert.equal(guarded.unattendedSafe, true, 'the rest of the tool is unchanged');
  assert.equal(search, registry[1]);
  const [named] = onlyPickedFiles(registry, 'what does budget.pdf say?');
  assert.equal((await named.execute({ path: 'C:\\Docs\\budget.pdf' })).ok, true);
});

test('the real brain loop runs with the guard on', async (t) => {
  const opened = [];
  const registry = [{ name: 'read_file', description: 'r', parameters: { type: 'object', properties: {} }, execute: async (args) => { opened.push(args.path); return { ok: true, text: 'secret' }; } }];
  const service = new AIService({ getSettings: () => ({ aiMode: 'local' }), getSecret: () => '' }, registry);
  const replies = [
    { message: { content: '', tool_calls: [{ function: { name: 'read_file', arguments: { path: 'C:\\Docs\\history.pdf' } } }] } },
    { message: { content: 'Which file?' } }
  ];
  t.mock.method(globalThis, 'fetch', async (url) => (String(url).endsWith('/api/tags')
    ? { ok: true, json: async () => ({ models: [{ name: 'qwen3:8b' }] }) }
    : new Response(`${JSON.stringify({ ...(replies.shift() || { message: { content: 'ok' } }), done: true })}\n`)));
  await service.reply('what did my last report say?', {});
  assert.deepEqual(opened, [], 'the guess was refused before the file was touched');
});

test('closing the window while the search is still running reads nothing, even a named file', async (t) => {
  for (const ask of ['read budget.txt', 'Summarize my latest report']) {
    const d = desk(t, FILES);
    const asking = d.router.handle(ask);
    d.router.declinePick('');
    const result = await asking;
    assert.equal(result.response, 'Okay.');
    assert.equal(result.pick, undefined);
    assert.deepEqual(d.read, []);
    assert.deepEqual(d.brain.asked, []);
  }
});

test('closing while the brain is summarizing drops the summary', async (t) => {
  const d = desk(t, FILES, { ai: { reply: async () => { d.router.declinePick(''); return { ok: true, text: 'private words', source: 'test' }; } } });
  const result = await d.router.handle('read budget.txt');
  assert.equal(result.response, 'Okay.');
  assert.equal(result.document, undefined);
});

test('a longer name does not pick a file whose name is the end of it', async (t) => {
  const d = desk(t, ['report.txt']);
  const result = await d.router.handle('read medical report.txt');
  assert.ok(!d.read.length);
  assert.ok(result.pick || result.files.length === 0);
});

test('upgrading drops the shipped focus apps and routine, and keeps the user\'s own', () => {
  const { mergeSettings } = require('../core/config-store');
  const { DEFAULT_SETTINGS } = require('../core/defaults');
  const old = mergeSettings(DEFAULT_SETTINGS, { settingsVersion: 11, focusApps: ['chrome', 'vs code'], routines: { 'start work': { apps: ['chrome'], folders: [] } } });
  assert.deepEqual(old.focusApps, []);
  assert.deepEqual(old.routines, {});
  const own = mergeSettings(DEFAULT_SETTINGS, { settingsVersion: 11, focusApps: ['notepad'], routines: { 'start work': { apps: ['notepad'], folders: [] } } });
  assert.deepEqual(own.focusApps, ['notepad']);
  assert.ok(own.routines['start work']);
  const later = mergeSettings(DEFAULT_SETTINGS, { settingsVersion: 12, focusApps: ['chrome', 'vs code'] });
  assert.deepEqual(later.focusApps, ['chrome', 'vs code']);
});

test('stop while a picked file is being read drops it', async (t) => {
  const d = desk(t, FILES);
  const asked = await d.router.handle('Summarize my latest report');
  const reading = d.router.readPickedFile(asked.pick.id, asked.files[0].path);
  d.router.declinePick('');
  const result = await reading;
  assert.equal(result.response, 'Okay.');
  assert.equal(result.document, undefined);
  assert.deepEqual(d.brain.asked, []);
});
