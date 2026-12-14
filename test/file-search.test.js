const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { CommandRouter } = require('../core/router');
const { ToolService } = require('../core/tool-service');
const { DocumentService } = require('../core/document-service');
const { buildToolRegistry } = require('../core/tool-registry');

// A tester asked for "pageHash.txt" and got 60 other .txt files. Asked for
// "pageHash" he was told it wasn't there, with no word on whether the search
// had finished.

// `stopAfter`: the clock jumps past the limit after that many looks at it.
function desk(t, files, { stopAfter = Infinity } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-find-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const name of files) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (!name.endsWith('/')) fs.writeFileSync(file, 'warranty');
    else fs.mkdirSync(file, { recursive: true });
  }
  let looks = 0;
  const now = () => (looks++ > stopAfter ? 1e9 : 0);
  const logged = [];
  const log = { write: (event) => logged.push(event) };
  const config = { getSettings: () => ({ searchRoots: [root], projects: {}, routines: {}, applications: {} }) };
  const opened = [];
  const acted = [];
  const tools = new ToolService({ config, shell: {}, app: {}, log, now });
  tools.openPath = async (target) => { opened.push(path.basename(target)); return { ok: true }; };
  const documents = new DocumentService({ config, shell: {}, log, now });
  documents.canRecycle = () => ({ ok: true });
  documents.resolveLocation = () => root;
  for (const job of ['trashItem', 'moveItem', 'copyItem', 'renameItem']) {
    documents[job] = async (target) => { acted.push([job, path.basename(target)]); return { ok: true, message: 'Done.' }; };
  }
  const quiet = { list: () => [], search: () => [], summary: () => ({ open: 0, tasks: [] }) };
  const ai = { reply: async () => ({ ok: true, text: 'the brain', source: 'ollama' }) };
  const router = new CommandRouter({ config, tools, documents, ai, memory: quiet, tasks: quiet, log: { write: () => {} } });
  return { root, tools, documents, router, logged, opened, acted, names: async (query) => (await tools.searchFiles(query)).map((file) => file.name) };
}

const MANY = Array.from({ length: 70 }, (_, i) => `notes-${i}.txt`);

test('a full file name finds that file, not every file with the same ending', async (t) => {
  const d = desk(t, [...MANY, 'Scripts/pageHash.txt']);
  for (const ask of ['pageHash.txt', 'pagehash.txt', 'the file pageHash.txt', '"pageHash.txt"', '“pageHash.txt”', '`pageHash.txt`']) {
    assert.deepEqual(await d.names(ask), ['pageHash.txt'], ask);
  }
  const result = await d.router.handle('find pageHash.txt');
  assert.deepEqual(d.opened, ['pageHash.txt']);
  assert.equal(result.response, 'Found it. Opening pageHash.txt.');
});

test('a full file name that is not there finds nothing', async (t) => {
  const d = desk(t, MANY);
  assert.deepEqual(await d.names('pageHash.txt'), []);
  assert.equal((await d.router.handle('find pageHash.txt')).response, 'I couldn’t find “pageHash.txt” in your approved folders.');
});

test('the exact name beats names that only contain it', async (t) => {
  const d = desk(t, ['pageHash.txt', 'old pageHash.txt', 'pageHash 2.txt']);
  assert.equal((await d.names('pageHash.txt'))[0], 'pageHash.txt');
  await d.router.handle('find pageHash.txt');
  assert.deepEqual(d.opened, ['pageHash.txt']);
});

test('a name with spaces works, and so does one with no plain letters', async (t) => {
  const d = desk(t, [...MANY, 'Trip Report.txt', '日本.txt']);
  assert.deepEqual(await d.names('trip report.txt'), ['Trip Report.txt']);
  assert.deepEqual(await d.names('日本.txt'), ['日本.txt']);
});

test('asking for a kind of file still lists them all', async (t) => {
  const d = desk(t, ['a.txt', 'b.txt', 'c.pdf']);
  for (const ask of ['txt', '.txt', '*.txt', 'my .txt files']) {
    assert.deepEqual((await d.names(ask)).sort(), ['a.txt', 'b.txt'], ask);
  }
});

test('names that only look like files are still plain words', async (t) => {
  const d = desk(t, ['next.js notes.pdf', 'budget 3.5.xlsx']);
  assert.deepEqual(await d.names('next.js'), ['next.js notes.pdf']);
  assert.deepEqual(await d.names('budget 3.5'), ['budget 3.5.xlsx']);
});

test('a typed ending keeps deletes, moves and renames off the wrong file', async (t) => {
  const d = desk(t, ['report.docx']);
  for (const ask of ['delete report.pdf', 'move report.pdf to documents', 'copy report.pdf to documents', 'rename report.pdf to old.pdf', 'delete report.doc']) {
    assert.match((await d.router.handle(ask)).response, /couldn't find/, ask);
  }
  assert.deepEqual(d.acted, []);
});

test('the same name in two folders is still a question', async (t) => {
  const d = desk(t, ['a/report.pdf', 'b/report.pdf']);
  assert.match((await d.router.handle('delete report.pdf')).response, /not sure which file/);
  assert.deepEqual(d.acted, []);
});

test('a search that ran out of time says so', async (t) => {
  const nothing = desk(t, MANY, { stopAfter: 5 });
  assert.match((await nothing.router.handle('find pageHash')).response, /couldn’t find “pageHash” in your approved folders\. I ran out of time before checking every folder, so it could still be there\.$/);
  const some = desk(t, MANY, { stopAfter: 5 });
  assert.match((await some.router.handle('find notes')).response, /Choose the one you want\. I ran out of time before checking every folder, so there may be more\.$/);
  const read = desk(t, MANY, { stopAfter: 5 });
  assert.match((await read.router.handle('read notes')).response, /Which one should I read\? I ran out of time/);
});

test('a search that finished says nothing about time', async (t) => {
  const d = desk(t, ['a.txt', 'b.txt']);
  assert.equal((await d.tools.searchFiles('txt')).stoppedEarly, undefined);
  assert.doesNotMatch((await d.router.handle('find txt')).response, /ran out of time/);
});

test('the brain is told when the search ran out of time', async (t) => {
  const d = desk(t, MANY, { stopAfter: 5 });
  const tool = buildToolRegistry({ tools: d.tools }).find((item) => item.name === 'search_files');
  assert.match((await tool.execute({ query: 'notes' })).note, /ran out of time/);
  const none = desk(t, MANY, { stopAfter: 5 });
  const other = buildToolRegistry({ tools: none.tools }).find((item) => item.name === 'search_files');
  assert.match((await other.execute({ query: 'pageHash' })).note, /ran out of time.*Do not name any file/);
});

test('a search that stopped early never deletes or moves a guess', async (t) => {
  for (const ask of ['delete invoice', 'move invoice to documents', 'copy invoice to documents', 'rename invoice to bill']) {
    const d = desk(t, ['aaa invoice.txt', ...MANY], { stopAfter: 3 });
    const result = await d.router.handle(ask);
    assert.match(result.response, /ran out of time.*left everything alone/, ask);
    assert.equal(result.success, false);
    assert.deepEqual(d.acted, [], ask);
  }
});

test('a search that stopped early still acts on the exact name', async (t) => {
  const file = desk(t, ['aaa invoice.txt', ...MANY], { stopAfter: 3 });
  await file.router.handle('delete aaa invoice.txt');
  assert.deepEqual(file.acted, [['trashItem', 'aaa invoice.txt']]);
  const folder = desk(t, ['album/', ...MANY], { stopAfter: 3 });
  await folder.router.handle('move my album folder to documents');
  assert.deepEqual(folder.acted, [['moveItem', 'album']]);
});

test('every file search leaves one line in the activity log', async (t) => {
  const d = desk(t, ['Scripts/pageHash.txt']);
  await d.tools.searchFiles('pageHash');
  await d.tools.searchFiles('unicorns');
  assert.deepEqual(d.logged.map((item) => item.command), ['Searched for “pageHash”: 1 match in 2 folders', 'Searched for “unicorns”: 0 matches in 2 folders']);
  assert.equal(d.logged[0].response, `Looked in ${d.root}`);
  assert.equal(d.logged[0].source, 'files');
  const many = desk(t, MANY);
  await many.tools.searchFiles('notes');
  assert.match(many.logged[0].command, /more than 60 matches in 1 folder$/);
  const late = desk(t, MANY, { stopAfter: 5 });
  await late.tools.searchFiles('unicorns');
  assert.match(late.logged[0].command, /, stopped early$/);
});

test('searching inside documents says when it stopped, and is logged', async (t) => {
  const d = desk(t, MANY, { stopAfter: 5 });
  assert.match((await d.router.handle('search inside documents for warranty')).response, /I stopped before checking every document, so there may be more\.$/);
  assert.match(d.logged[0].command, /^Searched for “warranty”: \d+ matches in \d+ documents, stopped early$/);
});
