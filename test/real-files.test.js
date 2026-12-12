const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { CommandRouter } = require('../core/router');
const { ToolService } = require('../core/tool-service');
const { DocumentService } = require('../core/document-service');
const { AIService } = require('../core/ai-service');
const { buildToolRegistry } = require('../core/tool-registry');
const { parseFolderRequest, parseSearchRequest } = require('../core/folder-requests');
const { checkedAnswer, UNSURE } = require('../core/file-claims');

// A tester moved his Downloads folder. JARVIS named the Windows default, then
// made up files that were never on his PC.

function desk(t, { files = [], approveReal = true, approveOld = false, ai } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-real-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const home = path.join(base, 'home');
  const old = path.join(home, 'Downloads');
  const real = path.join(base, 'bigdrive', 'My Stuff');
  fs.mkdirSync(old, { recursive: true });
  fs.mkdirSync(real, { recursive: true });
  t.mock.method(os, 'homedir', () => home);
  files.forEach((name, i) => {
    const file = path.join(real, name);
    fs.writeFileSync(file, name);
    const when = new Date(Date.now() - i * 60000);
    fs.utimesSync(file, when, when);
  });
  const searchRoots = [...(approveOld ? [old] : []), ...(approveReal ? [real] : [])];
  const config = { getSettings: () => ({ searchRoots, projects: {}, routines: {}, applications: {} }) };
  const tools = new ToolService({ config, shell: {}, app: {} });
  const documents = new DocumentService({ config, shell: {}, emit: () => {}, knownFolder: (key) => (key === 'downloads' ? real : path.join(home, key)) });
  const logged = [];
  const quiet = { list: () => [], search: () => [], write: (event) => logged.push(event), summary: () => ({ open: 0, tasks: [] }) };
  const asked = [];
  const brain = ai || { reply: async (text, context) => { asked.push({ text, context }); return { ok: true, text: 'the brain', source: 'ollama' }; } };
  const router = new CommandRouter({ config, tools, documents, ai: brain, memory: quiet, tasks: quiet, log: quiet });
  return { router, documents, tools, config, quiet, asked, logged, real, old };
}

for (const ask of [
  'where is my downloads folder', 'Where are my downloads?', 'identify where my downloads folder is located',
  'Can you tell me where my downloads folder is', 'what is the location of my downloads folder', 'Locate my Downloads folder',
  'Jarvis, where is the downloads folder located?'
]) {
  test(`"${ask}" gives the real place, with no brain`, async (t) => {
    const d = desk(t);
    const result = await d.router.handle(ask);
    assert.ok(result.response.includes(d.real), result.response);
    assert.ok(!result.response.includes(d.old));
    assert.equal(d.asked.length, 0);
  });
}

for (const ask of [
  "list what's in my downloads folder", "what's in my downloads folder?", 'list my downloads', 'show me the files in my Downloads folder',
  "tell me what's in my downloads folder", 'What files are in my downloads folder', 'list all the files in downloads', 'list the contents of my downloads folder'
]) {
  test(`"${ask}" lists what is really there, newest first, with no brain`, async (t) => {
    const d = desk(t, { files: ['new.pdf', 'older.zip'] });
    const result = await d.router.handle(ask);
    assert.match(result.response, /^Your Downloads folder has 2 files\. .*\nNewest files:\n• new\.pdf\n• older\.zip$/);
    assert.equal(result.browse, d.real);
    assert.match(result.say, /The newest is new\.pdf\.$/);
    assert.equal(d.asked.length, 0);
  });
}

test('a moved Downloads that is not approved says so, and is not listed', async (t) => {
  // The stale default folder is still approved: listing that instead would
  // be a wrong answer that looks right.
  const d = desk(t, { files: ['secret.pdf'], approveReal: false, approveOld: true });
  const result = await d.router.handle("what's in my downloads folder");
  assert.equal(result.success, false);
  assert.ok(result.response.includes(d.real));
  assert.match(result.response, /isn’t one of the folders I’m allowed to use/);
  assert.ok(!result.response.includes('secret.pdf'));
  assert.equal(result.browse, undefined);
  assert.match((await d.router.handle('organize my downloads')).response, /isn't one of the folders I'm allowed to use/);
  assert.match((await d.router.handle('where is my downloads folder')).response, /not allowed to look inside it yet/);
});

test('a full path outside the approved folders is never listed', async (t) => {
  const d = desk(t, { files: ['a.txt'] });
  const result = await d.router.handle(`list ${path.join(d.real, '..')}`);
  assert.equal(result.success, false);
  await assert.rejects(d.documents.listFolder(path.join(d.real, '..')), /outside your approved folders/);
});

test('an empty folder is empty', async (t) => {
  const d = desk(t);
  assert.match((await d.router.handle('list my downloads folder')).response, /^Your Downloads folder is empty\./);
});

test('a note still lands in an approved Documents when the real one is not approved', async (t) => {
  const d = desk(t);
  const docs = path.join(d.old, '..', 'Documents');
  fs.mkdirSync(docs);
  d.config.getSettings = () => ({ searchRoots: [docs], projects: {} });
  const real = new DocumentService({ config: d.config, shell: {}, knownFolder: () => path.join(d.real, 'elsewhere') });
  assert.equal(path.dirname((await real.createTextFile('documents', 'x', 'y')).path), docs);
});

test('"search_files photos" searches for real, and opens nothing', async (t) => {
  const d = desk(t, { files: ['lake photos.zip'] });
  const result = await d.router.handle('search_files photos');
  assert.deepEqual(result.files.map((file) => file.name), ['lake photos.zip']);
  assert.equal(result.openedFile, undefined);
  const none = await d.router.handle('search_files unicorns');
  assert.match(none.response, /couldn’t find “unicorns”/);
  assert.equal(d.asked.length, 0);
});

test('questions that only look like folder questions still reach the brain', async (t) => {
  const d = desk(t, { files: ['a.txt'] });
  for (const ask of ["what's in a margarita", 'where is Mississippi', 'list five dinner ideas', 'show me how to tie a bowline', "what's on TV tonight"]) {
    await d.router.handle(ask);
  }
  assert.equal(d.asked.length, 5);
});

test('the folder words do not steal tasks or notes', () => {
  assert.equal(parseFolderRequest('remind me to list my downloads'), null);
  assert.equal(parseSearchRequest('search for photos'), null);
});

// ---- The made-up files themselves ----

const told = (content) => [{ role: 'system', content: 'You are JARVIS.' }, { role: 'user', content }];
const found = (...names) => ({ role: 'tool', content: JSON.stringify({ ok: true, files: names.map((name) => ({ name, path: `D:\\x\\${name}` })) }) });

test("the tester's two made-up answers are caught", () => {
  const photos = 'I found 3 files matching your search: `vacation_photos.zip`, `family_reunion.jpg`, and `dog_pics.png`. Would you like me to read any of them?';
  assert.equal(checkedAnswer({ answer: photos, userText: 'search_files photos', messages: told('search_files photos'), usedTools: [] }), UNSURE);
  const hash = 'I found a file named `pageHash.txt` in your downloads folder. Which one would you like me to read?';
  const ask = "what's in my downloads folder";
  assert.equal(checkedAnswer({ answer: hash, userText: ask, messages: [...told(ask), { role: 'tool', content: '{"ok":true,"files":[]}' }], usedTools: ['search_files'] }), UNSURE);
});

test('a path the model made up is not proof, even when the failed read repeats it', () => {
  const messages = [...told('read the file about taxes'),
    { role: 'assistant', content: 'I found taxes.pdf', toolCalls: [{ name: 'read_file' }] },
    { role: 'tool', content: '{"ok":false,"error":"ENOENT: no such file, stat taxes.pdf"}' }];
  assert.equal(checkedAnswer({ answer: 'I found taxes.pdf in your Documents.', userText: 'read the file about taxes', messages, usedTools: ['read_file'] }), UNSURE);
});

test('real names pass, spaces, capitals and all', () => {
  const ask = 'find my trip files';
  const messages = [...told(ask), found('Lake Trip Report.txt', 'photo.JPG')];
  for (const answer of ['I found `Lake Trip Report.txt` and photo.jpg.', 'There are two: Lake Trip Report.txt, photo.JPG.', 'I found "D:\\x\\photo.JPG".']) {
    assert.equal(checkedAnswer({ answer, userText: ask, messages, usedTools: ['search_files'] }), answer);
  }
});

test('one made-up name among real ones is still caught', () => {
  const messages = [...told('find photos'), found('photo.jpg')];
  assert.equal(checkedAnswer({ answer: 'I found photo.jpg and beach.jpg.', userText: 'find photos', messages, usedTools: ['search_files'] }), UNSURE);
});

test('ordinary talk about files is left alone', () => {
  const ok = (userText, answer, usedTools = [], extra = []) => assert.equal(checkedAnswer({ answer, userText, messages: [...told(userText), ...extra], usedTools }), answer);
  ok('how do I make a web page file', 'Create a file called `index.html` in your folder. There are three parts.');
  ok('what is Node.js', 'Node.js runs JavaScript outside a browser. You have probably used it.');
  ok('what does budget.xlsx mean in my documents', 'There is a workbook named budget.xlsx.');
  ok('find photos', 'I found photo.jpg. You could rename it to lake-2026.jpg.', ['search_files'], [found('photo.jpg')]);
  ok('what files can you read', 'I can read PDF, Word and Excel files.');
  ok('find photos', 'I found nothing in your folders.', ['search_files']);
});

// The whole way through: a stand-in Ollama that lies.
function lyingOllama(t, replies) {
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (String(url).endsWith('/api/tags')) return { ok: true, json: async () => ({ models: [{ name: 'qwen3:8b' }] }) };
    sent.push(JSON.parse(options.body));
    const message = replies[Math.min(sent.length - 1, replies.length - 1)];
    return { ok: true, body: (async function* body() { yield Buffer.from(`${JSON.stringify({ message })}\n`); }()) };
  });
  return sent;
}

test('a lie from the model never reaches the user, the screen, or the next question', async (t) => {
  const d = desk(t);
  const config = { getSettings: () => ({ ...d.config.getSettings(), aiMode: 'local', ollamaModel: 'qwen3:8b' }), getSecret: () => '' };
  const ai = new AIService(config, buildToolRegistry({ tools: d.tools, tasks: d.quiet, memory: d.quiet, config, documents: d.documents }));
  const lie = { content: 'I found 2 files: beach.jpg and dog.png.' };
  const search = { content: '', tool_calls: [{ function: { name: 'search_files', arguments: { query: 'photos' } } }] };
  const sent = lyingOllama(t, [search, lie]);
  const chunks = [];
  const result = await ai.reply('look for my photos', { onChunk: (piece) => chunks.push(piece) });
  assert.equal(result.text, UNSURE);
  assert.deepEqual(chunks, [], 'nothing flashed on the screen');
  assert.ok(sent[0].messages[0].content.includes('qwen3:8b'), 'the model is told its own name');
  await ai.reply('thanks', {});
  assert.ok(!JSON.stringify(sent.at(-1).messages).includes('beach.jpg'), 'the lie is not in the history');
});

test('the brain can list a folder, and only an approved one', async (t) => {
  const d = desk(t, { files: ['a.txt'] });
  const list = buildToolRegistry({ tools: d.tools, tasks: d.quiet, memory: d.quiet, config: d.config, documents: d.documents }).find((tool) => tool.name === 'list_folder');
  assert.equal(list.unattendedSafe, true);
  assert.deepEqual((await list.execute({ folder: 'downloads' })).files, ['a.txt']);
  assert.equal((await list.execute({ folder: os.tmpdir() })).ok, false);
  assert.equal((await list.execute({ folder: 'pictures' })).ok, false);
  assert.equal((await list.execute({ folder: 'nonsense' })).ok, false);
});

// ---- Found in review: good answers it threw away, and lies it let by. ----

const check = (userText, answer, { tools = [], extra = [] } = {}) => checkedAnswer({ answer, userText, messages: [...told(userText), ...extra], usedTools: tools });
const searched = (...names) => ({ tools: ['search_files'], extra: [found(...names)] });
const readIt = (content) => ({ tools: ['read_file'], extra: [{ role: 'tool', name: 'read_file', content: JSON.stringify({ ok: true, content }) }] });

for (const [ask, answer, how] of [
  ['find my budget', 'I found budget.pdf in your Documents. Say "read budget.pdf" and I will read it.', searched('budget.pdf')],
  ['find my taxes file', 'I looked for taxes.pdf and found nothing in your folders.', searched()],
  ['find my resume', 'I could not find resume.docx.', searched()],
  ['find my packing list', 'I found nothing like that. Want me to make packing-list.txt?', searched()],
  ['find my photos', 'I found "beach.jpg, dog.png".', searched('beach.jpg', 'dog.png')],
  ['explain main.py in my documents', 'It imports utils.py and includes a retry loop.', readIt('import utils')],
  ['what is the node_modules folder', 'It holds packages. There is a package.json next to it.'],
  ['what files does a chrome extension need', 'There is one required file: manifest.json. It contains the settings.'],
  ['which library reads PDFs', 'There is PDF.js, which matches what you need.'],
  ['best framework for a photo gallery site', 'Next.js includes image tools.'],
  ['where does Minecraft save its log files', 'There is a file called latest.log in the logs folder.'],
  ['what is an html file', 'A web page. A site usually contains index.html.'],
  ['how do I make my website file', 'Create index.html in your folder. There are three parts.'],
  ['find a manual for my files', 'Here is one: https://example.com/manual.pdf', {}],
  ['how can I organize my files', 'I found three ways to organize files.']
]) {
  test(`good answer kept: "${answer}"`, () => assert.equal(check(ask, answer, how), answer));
}

test('a follow-up about files already found is kept', () => {
  const messages = [{ role: 'user', content: 'list them' }, { role: 'assistant', content: 'a.pdf and b.pdf and c.txt' }, { role: 'user', content: 'which of those files are PDFs' }];
  const answer = 'I found two PDF files: a.pdf and b.pdf.';
  assert.equal(checkedAnswer({ answer, userText: 'which of those files are PDFs', messages, usedTools: [] }), answer);
});

for (const [ask, answer, how] of [
  ['find photos', 'Results:\n1. beach.jpg\n2. dog.png', searched()],
  ['find photos', 'Your photos: beach.jpg, dog.png', searched()],
  ['find photos', '- beach.jpg\n- dog.png', searched()],
  ['find photos', "There's a photo called beach.jpg", searched()],
  ['find photos', "Here's what I see: beach.jpg", searched()],
  ['find photos', 'You’ve got beach.jpg', searched()],
  ['find photos', 'I could not find dog.png, but there is beach.jpg', searched()],
  ['make a list of my photos', 'I found beach.jpg and dog.png'],
  ['create a list of the files in my downloads folder', '- beach.jpg\n- dog.png'],
  ['how can I see my newest pictures', 'I found beach.jpg for you.'],
  ['do I have any invoices', 'You have 2 invoices: a.pdf and b.pdf'],
  ['find my drawings', 'I found plan.dwg and setup.bat', searched()],
  ['find jpg', 'a.jpg', searched('data.jpg')]
]) {
  test(`made-up answer caught: "${ask}" → "${answer.replace(/\n/g, ' / ')}"`, () => assert.equal(check(ask, answer, how), UNSURE));
}

test('a very long answer does not freeze the app', () => {
  const started = Date.now();
  check('find my files', `I found ${'a'.repeat(60000)}`, searched());
  check('find my files', `I found ${'a.'.repeat(30000)}`, searched());
  assert.ok(Date.now() - started < 1000, `${Date.now() - started} ms`);
});

test('once a file tool has run, nothing is shown until it is checked', async (t) => {
  const d = desk(t);
  const config = { getSettings: () => ({ ...d.config.getSettings(), aiMode: 'local', ollamaModel: 'qwen3:8b' }), getSecret: () => '' };
  const ai = new AIService(config, buildToolRegistry({ tools: d.tools, tasks: d.quiet, memory: d.quiet, config, documents: d.documents }));
  lyingOllama(t, [{ content: '', tool_calls: [{ function: { name: 'search_files', arguments: { query: 'acme' } } }] }, { content: 'I found acme_2023.pdf' }]);
  const chunks = [];
  const result = await ai.reply('anything from acme?', { onChunk: (piece) => chunks.push(piece) });
  assert.equal(result.text, UNSURE);
  assert.deepEqual(chunks, []);
});

test('a second folder that happens to be called Downloads is never mistaken for the real one', async (t) => {
  const d = desk(t, { approveReal: false });
  const backup = path.join(d.real, '..', 'Backup', 'Downloads');
  fs.mkdirSync(backup, { recursive: true });
  d.config.getSettings = () => ({ searchRoots: [backup], projects: {} });
  assert.ok((await d.router.handle('where is my downloads folder')).response.includes(d.real));
  const listed = await d.router.handle("what's in my downloads folder");
  assert.equal(listed.success, false);
  assert.equal(listed.browse, undefined);
});

test('a link inside an approved folder does not open the folder it points at', async (t) => {
  const d = desk(t);
  const outside = path.join(d.real, '..', 'Private');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'x');
  fs.symlinkSync(outside, path.join(d.real, 'link'), 'junction');
  await assert.rejects(d.documents.listFolder(path.join(d.real, 'link')), /outside your approved folders/);
});

test('a path counts as approved in any mix of capitals', { skip: process.platform !== 'win32' }, (t) => {
  const d = desk(t);
  assert.equal(d.documents.isAllowed(d.real.toUpperCase()), true);
  assert.equal(d.documents.isAllowed(`${d.real.toUpperCase()}2`), false);
});

test('names that only look like folders are left alone', async (t) => {
  const d = desk(t);
  d.config.getSettings = () => ({ searchRoots: [d.real], projects: { tasks: d.real }, routines: {}, applications: {} });
  assert.equal(d.documents.findPlace('tasks'), null, '"show my tasks" is about tasks');
  assert.ok(d.documents.findPlace('my tasks folder'));
  assert.equal(d.documents.findPlace('constructor folder'), null);
  assert.equal(d.documents.findPlace('/help'), null);
});

test('a new install never approves a whole drive', () => {
  const { approvedByDefault } = require('../core/known-folders');
  assert.deepEqual(approvedByDefault((key) => (key === 'downloads' ? path.parse(process.cwd()).root : path.join(process.cwd(), key))), [path.join(process.cwd(), 'documents'), path.join(process.cwd(), 'desktop')]);
});

test('a Downloads that was not moved can be another folder the user approved', async (t) => {
  const d = desk(t);
  const mine = path.join(d.real, 'Downloads');
  fs.mkdirSync(mine);
  const config = { getSettings: () => ({ searchRoots: [mine], projects: {} }) };
  const documents = new DocumentService({ config, shell: {}, knownFolder: () => d.old });
  assert.equal(documents.findPlace('my downloads folder').path, mine);
});

test('a night job marked "local:" is not sent to an AI', async () => {
  const { NightShiftService } = require('../core/night-shift');
  const asked = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-night-'));
  const make = (prompt) => new NightShiftService({
    userDataPath: dir, documents: { createTextFileAt: async () => ({ path: 'x.md' }) },
    config: { getSettings: () => ({ nightShiftEnabled: true, nightShiftFolder: dir }) },
    ai: { reply: async (text) => { asked.push(text); return { ok: true, text: 'draft' }; } }
  }).runJob({ name: 'x', action: { prompt } }, { late: true });
  assert.match((await make('local: draft a letter')).text, /not sent to an AI/);
  assert.deepEqual(asked, []);
  await make('draft a letter');
  assert.equal(asked.length, 1, 'the job really runs without the word');
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---- Found in the second review. ----

for (const [ask, answer, how] of [
  ['my desktop is frozen', 'Restart explorer.exe from Task Manager.'],
  ['my downloads folder will not open', 'Run sfc.exe as administrator.'],
  ['rename the report in my downloads', 'Say "rename report.docx to report-final.docx" and I will do it.', { tools: ['list_folder'], extra: [found('report.docx')] }],
  ['create a batch file to clean my desktop', 'Save as clean.bat, then double-click clean.bat.'],
  ['give me a good name for my photo file', 'How about sunset-lake.jpg?'],
  ['find my taxes', 'I was unable to locate taxes.pdf.', searched()],
  ['read my list file', 'I found two files listed: budget.xlsx and plan.docx.', readIt('Files:\nbudget.xlsx\nplan.docx')]
]) {
  test(`good answer kept: "${answer}"`, () => assert.equal(check(ask, answer, how), answer));
}

for (const [ask, answer, how] of [
  ['do I have any pdfs', 'Yes, you have taxes.pdf and invoice.pdf.'],
  ['what files do I have', 'taxes.pdf and invoice.pdf'],
  ['find budget', 'I did not find an exact match, the closest is budget_old.xlsx', searched()],
  ['find budget', 'No exact match: budget_old.xlsx is closest', searched()]
]) {
  test(`made-up answer caught: "${ask}" → "${answer}"`, () => assert.equal(check(ask, answer, how), UNSURE));
}

test('counting files it already listed is fine', () => {
  const answer = 'I found 3 files.';
  const messages = [{ role: 'assistant', content: 'There are a.pdf, b.pdf and c.pdf' }, { role: 'user', content: 'how many files did you find in my folder' }];
  assert.equal(checkedAnswer({ answer, userText: 'how many files did you find in my folder', messages, usedTools: [] }), answer);
});

test('approving a whole drive does not make every word mean that drive', (t) => {
  const d = desk(t);
  const drive = path.parse(d.real).root;
  d.config.getSettings = () => ({ searchRoots: [drive], projects: {} });
  for (const word of ['life', 'day', 'garage']) assert.equal(d.documents.resolveLocation(word), '', word);
});

test('a file behind a link is not read', async (t) => {
  const d = desk(t);
  const outside = path.join(d.real, '..', 'Private');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'x');
  fs.symlinkSync(outside, path.join(d.real, 'link'), 'junction');
  await assert.rejects(d.documents.readDocument(path.join(d.real, 'link', 'secret.txt')), /outside your approved folders/);
});

for (const [real, made] of [['notes.docx', 'notes.doc'], ['archive.tar.gz', 'archive.tar'], ['page.html', 'page.htm']]) {
  test(`${real} is no proof of ${made}`, () => assert.equal(check('find it', `I found ${made}.`, { tools: ['search_files'], extra: [found(real)] }), UNSURE));
}
test('a real name at the end of a sentence still counts', () => {
  const how = { tools: ['search_files'], extra: [found('notes.docx')] };
  assert.equal(check('find it', 'I found notes.docx.', how), 'I found notes.docx.');
});
