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
// `downloads/` and `desktop/` at the top are the real ones.
function desk(t, files, { stopAfter = Infinity } = {}) {
  const made = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-find-'));
  t.after(() => fs.rmSync(made, { recursive: true, force: true }));
  // Numbers and names above the approved folder must never count as said.
  const root = path.join(made, 'work 2 13 walmart.com');
  fs.mkdirSync(root);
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
  const config = { getSettings: () => ({ searchRoots: [root], projects: { anvil: path.join(root, 'anvil') }, routines: {}, applications: {} }) };
  const opened = [];
  const acted = [];
  const where = [];
  const tools = new ToolService({ config, shell: {}, app: {}, log, now, knownFolder: (key) => path.join(root, key) });
  tools.openPath = async (target) => { opened.push(path.basename(target)); return { ok: true }; };
  const documents = new DocumentService({ config, shell: {}, log, now });
  documents.canRecycle = () => ({ ok: true });
  documents.resolveLocation = () => root;
  for (const job of ['trashItem', 'moveItem', 'copyItem', 'renameItem']) {
    documents[job] = async (target) => { acted.push([job, path.basename(target)]); where.push(path.relative(root, target).replace(/\\/g, '/')); return { ok: true, message: 'Done.' }; };
  }
  const quiet = { list: () => [], search: () => [], summary: () => ({ open: 0, tasks: [] }) };
  const ai = { reply: async () => ({ ok: true, text: 'the brain', source: 'ollama' }) };
  const router = new CommandRouter({ config, tools, documents, ai, memory: quiet, tasks: quiet, log: { write: () => {} } });
  return { root, tools, documents, router, logged, opened, acted, where, names: async (query) => (await tools.searchFiles(query)).map((file) => file.name) };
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
  assert.match((await d.router.handle('delete report.pdf')).response, /More than one file could be/);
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
  assert.equal((await d.tools.searchFiles('txt')).stoppedEarly, false);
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
  await folder.router.handle('move album to documents');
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

// [files, request, what may be acted on]. An empty answer means "ask, or say it
// isn't there". Every one of these once picked a wrong file, or could have.
const ACTS = [
  [['my report.pdf', 'report.pdf'], 'delete my report.pdf', 'my report.pdf'],
  [['my report.pdf', 'report.pdf'], 'move my report.pdf to documents', 'my report.pdf'],
  [['the plan.docx', 'plan.docx'], 'rename the plan.docx to x.docx', 'the plan.docx'],
  [['document final.pdf', 'final.pdf'], 'delete document final.pdf', 'document final.pdf'],
  [['report.pdf'], 'delete my report.pdf', 'report.pdf'],
  [['latest report.pdf', 'report.pdf'], 'delete latest report.pdf', 'latest report.pdf'],
  [['latest-report.pdf', 'old-report.pdf'], 'rename latest-report.pdf to x.pdf', 'latest-report.pdf'],
  [['old-docs/report.pdf', 'other/report.pdf'], 'delete docs/report.pdf', ''],
  [['web/report.pdf', 'other/report.pdf'], 'delete b/report.pdf', ''],
  [['docs/report.pdf', 'other/report.pdf'], 'delete docs/report.pdf', 'docs/report.pdf'],
  [['budget.xlsx', 'budget plan.docx'], 'delete budget plan.xlsx', ''],
  [['trip photos.pdf', 'trip report.docx'], 'delete trip report.pdf', ''],
  [['data.pdf'], 'delete a.pdf', ''],
  [['readme.txt'], 'delete me.txt', ''],
  [['report.docx'], "delete 'report.pdf'", ''],
  [['report.docx'], 'delete ‘report.pdf’', ''],
  [['report.docx'], 'delete (report.pdf)', ''],
  [['notes.txt'], 'delete notes.bak', ''],
  [['main.py'], 'delete main.rs', ''],
  [['next.jsx'], 'delete next.js', ''],
  [['notes.bak', 'notes.txt'], 'delete notes.bak', 'notes.bak'],
  [["boys' trip.txt", 'trip.txt'], "delete boys' trip.txt", "boys' trip.txt"],
  [['report (1).pdf', 'report.pdf'], 'delete report (1).pdf', 'report (1).pdf'],
  [['tax 2024/', 'tax 2024.pdf'], 'delete tax 2024', ''],
  // Words after the name.
  [['budget.xlsx', 'budget plan.docx'], 'delete budget plan.xlsx from downloads', ''],
  [['budget.xlsx', 'budget plan.docx'], 'delete budget plan.xlsx now', ''],
  [['anvil/old.pdf', 'x/old.txt', 'web/n.pdf'], 'delete web/old.pdf in downloads', ''],
  [['docs/report.pdf'], 'delete report.pdf from downloads', ''],
  [['docs/report.pdf', 'web/report.pdf'], 'delete report.pdf from my docs folder', 'docs/report.pdf'],
  [['report.pdf', 'old report.pdf'], 'delete report.pdf now', 'report.pdf'],
  // Words before it that may belong to it.
  [['my report.pdf', 'report.pdf'], 'delete the file called my report.pdf', 'my report.pdf'],
  [['my report.pdf', 'report.pdf'], 'delete the file named "my report.pdf"', 'my report.pdf'],
  [['report.pdf'], 'delete the file called my report.pdf', ''],
  [['document plan.txt', 'plan.txt'], 'delete the document plan.txt', ''],
  [['file report.pdf', 'report.pdf'], 'move the file report.pdf to documents', ''],
  [['document plan.txt'], 'delete the document plan.txt', 'document plan.txt'],
  [['report.pdf', 'other.pdf'], 'delete the pdf called report.pdf', 'report.pdf'],
  [['report.pdf'], 'delete that report.pdf', 'report.pdf'],
  [['project.v2/', 'project.txt'], 'move the folder project.v2 to documents', 'project.v2'],
  // A workspace name says where to look.
  [['anvil/report.pdf', 'web/report.pdf'], 'delete anvil report.pdf', 'anvil/report.pdf'],
  [['web/report.pdf'], 'delete anvil report.pdf', ''],
  // The same name, stored a little differently.
  [['Adam’s notes.txt', 'notes.txt'], "delete Adam's notes.txt", 'Adam’s notes.txt'],
  [['re\u0301sume\u0301.pdf'], 'delete r\u00e9sum\u00e9.pdf', 're\u0301sume\u0301.pdf'],
  [['trip  report.txt'], 'delete trip report.txt', 'trip  report.txt'],
  [['Shot at 5.30\u202fPM.png'], 'delete Shot at 5.30 PM.png', 'Shot at 5.30\u202fPM.png'],
  [["'draft' notes.txt"], "delete 'draft' notes.txt", "'draft' notes.txt"],
  [['trip_report.pdf', 'report.pdf'], 'delete trip report.pdf', 'trip_report.pdf'],
  [['trip_report.pdf', 'trip-report.pdf'], 'delete trip report.pdf', ''],
  [['app.txt'], 'delete app.properties', ''],
  [['app.txt'], 'delete app.001', ''],
  // "My downloads" is the real one, and the file sits right in it.
  [['backup/downloads/report.pdf', 'downloads/other.txt'], 'delete report.pdf from my downloads folder', ''],
  [['backup/downloads/report.pdf', 'downloads/report.pdf'], 'move report.pdf from downloads to documents', 'downloads/report.pdf'],
  [['backup/downloads/tax return.pdf'], 'delete tax return from my downloads', ''],
  [['desktop/projects/site/index.html'], 'delete index.html from my desktop', ''],
  [['desktop/index.html', 'desktop/projects/site/index.html'], 'delete index.html from my desktop', 'desktop/index.html'],
  [['docs/old/report.pdf'], 'delete report.pdf from docs', ''],
  [['backup/downloads/report.pdf'], 'delete downloads/report.pdf', ''],
  [['backup/downloads/report.pdf'], 'delete my downloads/report.pdf', ''],
  [['backup/downloads/report.pdf', 'downloads/report.pdf'], 'move downloads/report.pdf to documents', 'downloads/report.pdf'],
  [['desktop/projects/desktop/a.txt'], 'delete desktop\\a.txt', ''],
  [['downloads/2024/a.txt', 'backup/downloads/2024/a.txt'], 'delete downloads/2024/a.txt', 'downloads/2024/a.txt'],
  [['backup/downloads/taxes.pdf'], 'move downloads/taxes to documents', ''],
  // Words after a name whose ending we don't know.
  [['main.py'], 'delete main.rs permanently', ''],
  [['notes.txt'], 'delete notes.bak for good', ''],
  [['amazon.com receipt.pdf'], 'delete walmart.com receipt', ''],
  [['dr.smith notes.docx'], 'delete dr.jones notes', ''],
  [['x/report.pdf', 'y/report.pdf', 'file report.pdf'], 'move the file report.pdf to documents', ''],
  // A different character, or a number he didn't say.
  [['x\u00b2.pdf'], 'delete x2.pdf', ''],
  [['draft.pdf'], 'delete _draft.pdf', ''],
  [['Invoice 12.pdf'], 'delete invoice 13', ''],
  [['Invoice 12.pdf'], 'delete invoice 12', 'Invoice 12.pdf'],
  [['Screenshot 1.png'], 'move screenshot 2 to documents', ''],
  [['app.log'], 'delete app.log.1', ''],
  // The same name in two places is a question, unless he said which.
  [['web/report.pdf', 'docs/report.pdf'], 'move report.pdf to documents', ''],
  [['web/report.pdf', 'docs/report.pdf'], 'copy report.pdf to documents', ''],
  [['web/report.pdf', 'docs/report.pdf'], 'rename report.pdf to x.pdf', ''],
  [['web/report.pdf', 'docs/report.pdf'], 'delete report.pdf', ''],
  [['web/report.pdf', 'docs/report.pdf'], 'move web/report.pdf to documents', 'web/report.pdf'],
  [['web/report.pdf', 'docs/report.pdf'], 'move report.pdf from the docs folder to documents', 'docs/report.pdf'],
  // Part of a longer name.
  [['domain.rs'], 'delete main.rs permanently', ''],
  [['main.rs.old'], 'delete main.rs permanently', ''],
  [['oldnotes.bak'], 'delete notes.bak for good', ''],
  // The number is only in a folder's name, and the file has another one.
  [['13/Invoice 12.pdf'], 'delete invoice 13', ''],
  [['2/Screenshot 1.png'], 'move screenshot 2 to documents', ''],
  [['2/cat.png'], 'move screenshot 2 to documents', ''],
  [['trips 2024/invoice.pdf'], 'delete invoice', 'trips 2024/invoice.pdf'],
  [['Invoice 007.pdf'], 'delete invoice 7', 'Invoice 007.pdf'],
  // A dot doesn't make it a full name.
  [['amazon.com receipt.pdf'], 'delete amazon.com receipt', 'amazon.com receipt.pdf'],
  [['dr.smith notes.docx'], 'delete dr.smith notes', 'dr.smith notes.docx'],
  [['meeting 10.30am.txt'], 'delete meeting 10.30am', 'meeting 10.30am.txt'],
  [['plan v1.2b.pdf'], 'move plan v1.2b to documents', 'plan v1.2b.pdf']
];
for (const [files, ask, wanted] of ACTS) {
  test(`"${ask}" with ${files.join(' and ')}: ${wanted || 'nothing is touched'}`, async (t) => {
    const d = desk(t, files);
    const result = await d.router.handle(ask);
    assert.deepEqual(d.where, wanted ? [wanted.replace(/\/$/, '')] : [], result.response);
    if (!wanted) assert.equal(result.success, false);
  });
}

test('after an early stop, only the name exactly as written is acted on', async (t) => {
  const late = async (files, ask) => {
    const d = desk(t, [...files, ...MANY], { stopAfter: 3 });
    const result = await d.router.handle(ask);
    return { acted: d.acted.map((item) => item[1]), says: result.response };
  };
  assert.deepEqual((await late(['a/report.pdf'], 'move latest report.pdf to documents')).acted, []);
  assert.deepEqual((await late(['invoice/'], 'delete the invoice file')).acted, []);
  assert.deepEqual((await late(['Möller/'], 'move Müller folder to documents')).acted, []);
  assert.deepEqual((await late(['Makefile'], 'delete Makefile')).acted, ['Makefile']);
  assert.deepEqual((await late(['my report.pdf'], 'delete my report.pdf')).acted, ['my report.pdf']);
});

test('the right name with another ending is offered, never opened', async (t) => {
  for (const [file, ask] of [['budget.xlsx', 'find budget.xls'], ['photo.jpeg', 'find photo.jpg'], ['index.html', 'open index.htm']]) {
    const d = desk(t, [file]);
    const result = await d.router.handle(ask);
    assert.match(result.response, /couldn’t find .* found that name with a different ending/, ask);
    assert.deepEqual(result.files.map((item) => item.name), [file]);
    assert.deepEqual(d.opened, []);
  }
  const d = desk(t, ['notes.docx']);
  assert.match((await d.router.handle('read notes.doc')).response, /Which one should I read/);
});

test('quotes around a missing file name do not bring every .txt back', async (t) => {
  const d = desk(t, MANY);
  assert.deepEqual(await d.names("'pageHash.txt'"), []);
});

test('"latest" still means the newest', async (t) => {
  const d = desk(t, ['report a.pdf', 'report b.pdf']);
  const old = new Date(Date.now() - 1e8);
  fs.utimesSync(path.join(d.root, 'report b.pdf'), old, old);
  await d.router.handle('find latest report');
  assert.deepEqual(d.opened, ['report a.pdf']);
});

test('opening a file after an early stop says so too', async (t) => {
  const d = desk(t, ['aaa invoice.txt', ...MANY], { stopAfter: 3 });
  assert.match((await d.router.handle('find invoice')).response, /^Found it\. Opening aaa invoice\.txt\. I ran out of time/);
  const none = desk(t, MANY, { stopAfter: 3 });
  assert.match((await none.router.handle('open unicorns')).response, /couldn’t find a file.*it could still be there/);
});

test('a phone is told about an early stop as well', async (t) => {
  const d = desk(t, ['aaa budget.txt', ...MANY], { stopAfter: 3 });
  assert.match((await d.router.handle('read budget', 'general', { remote: true })).response, /ran out of time/);
});

test('the document limit is mentioned only when a document was left out', async (t) => {
  const full = Array.from({ length: 160 }, (_, i) => `doc-${String(i).padStart(3, '0')}.txt`);
  const all = desk(t, [...full, 'zz.jpg', 'zzz/']);
  assert.equal((await all.documents.searchContents('unicorn')).stoppedEarly, undefined);
  const over = desk(t, [...full, 'zz.txt']);
  assert.equal((await over.documents.searchContents('unicorn')).stoppedEarly, true);
  assert.match((await over.router.handle('ask my documents about unicorn')).response, /stopped before checking every document, so it could still be there/);
});

test('a document search with no letters to look for is still logged', async (t) => {
  const d = desk(t, ['a.txt']);
  await d.documents.searchContents('日本');
  assert.equal(d.logged.length, 1);
});

test('a near miss is shown, not opened as if it were the file', async (t) => {
  const d = desk(t, ['budget.xlsx', 'budget plan.docx']);
  assert.match((await d.router.handle('find budget plan.xlsx')).response, /Choose the one you want/);
  const e = desk(t, ['budget.xlsx', 'budget notes.xls']);
  const result = await e.router.handle('find budget.xls');
  assert.equal(result.files[0].name, 'budget.xlsx');
  assert.deepEqual([...d.opened, ...e.opened], []);
  const there = desk(t, ['Scripts/pageHash.txt', 'other/pageHash.txt']);
  await there.router.handle('find pageHash.txt in scripts');
  assert.deepEqual(there.opened, ['pageHash.txt']);
});

test('a workspace with no folder set does not mean the folder JARVIS runs in', async (t) => {
  const d = desk(t, ['web/report.pdf']);
  d.tools.config = { getSettings: () => ({ searchRoots: [d.root], projects: { anvil: '' } }) };
  const before = process.cwd();
  process.chdir(d.root);
  t.after(() => process.chdir(before));
  const files = await d.tools.searchFiles('report.pdf from anvil');
  process.chdir(before);
  assert.ok(files.every((file) => !file.exactName));
});
