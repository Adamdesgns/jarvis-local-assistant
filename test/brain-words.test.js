const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { CommandRouter } = require('../core/router');
const { parse, asksForLocalList, answeredBy } = require('../src/brain-words');

// "local:", "ollama:" and "cloud:" let the user say who may answer.

function desk({ aiMode = 'local' } = {}) {
  const calls = [];
  const logged = [];
  const ai = {
    reply: async (text, context = {}) => { calls.push({ text, forceMode: context.forceMode }); return { ok: true, text: 'the brain', source: 'ollama' }; },
    answerFromDocuments: async (text) => { calls.push({ text }); return { ok: true, text: 'the brain', source: 'ollama', sources: [] }; },
    describeCameraFrame: async () => { calls.push({ text: 'camera' }); return { ok: true, text: 'a dog' }; }
  };
  const claude = { ask: async (text) => { calls.push({ text }); return { ok: true, text: 'claude' }; } };
  const quiet = { list: () => [], search: () => [], write: (event) => logged.push(event), summary: () => ({ open: 0, tasks: [] }), add: (item) => item };
  const config = { getSettings: () => ({ aiMode, searchRoots: [], projects: {}, routines: {}, applications: {}, claudeBridgeEnabled: true }) };
  const cameras = { listCameras: async () => [{ key: 'a', name: 'front door' }], getSnapshot: async () => ({ ok: true, jpegBase64: 'x' }) };
  const documents = { gatherPassages: async () => [{ name: 'a', text: 'b' }], findPlace: () => null, createTextFile: async () => ({ message: 'made' }) };
  const router = new CommandRouter({ config, tools: { searchFiles: async () => [], resolveApplication: () => null }, documents, ai, memory: quiet, tasks: quiet, log: quiet, cameras, claude });
  return { router, calls, logged };
}

test('the words are understood, typed or spoken', () => {
  for (const said of ['local: what time is it', 'Local, what time is it', 'local only what time is it', 'local core: what time is it', 'use local core to what time is it', 'Jarvis, local: what time is it', 'hey jarvis local core, what time is it']) {
    assert.deepEqual(parse(said), { brain: 'local', text: 'what time is it' }, said);
  }
  for (const said of ['ollama: tell me a joke', 'Ollama, tell me a joke', 'ask Ollama to tell me a joke', 'use ollama: tell me a joke']) {
    assert.deepEqual(parse(said), { brain: 'ollama', text: 'tell me a joke' }, said);
  }
  assert.deepEqual(parse('cloud: tell me a joke'), { brain: 'cloud', text: 'tell me a joke' });
  assert.deepEqual(parse('ask the cloud brain to tell me a joke'), { brain: 'cloud', text: 'tell me a joke' });
});

test('ordinary sentences are not orders about who answers', () => {
  for (const said of ['local weather please', 'cloud cover tomorrow', 'ollama is slow today', 'ask Claude about boats', 'find local files', 'what is the cloud']) {
    assert.deepEqual(parse(said), { brain: null, text: said }, said);
  }
});

for (const ask of ['local: how far is the moon', 'local: ask my documents about taxes', 'local: create a report called x about y', 'local: ask claude how far is the moon', "local: what's at the front door", 'local: rap battle me about trucks']) {
  test(`"${ask}" never reaches an AI`, async () => {
    const d = desk();
    const result = await d.router.handle(ask);
    assert.deepEqual(d.calls, []);
    assert.equal(result.success, false);
    assert.match(result.response, /Local Core can’t do that one by itself/);
  });
}

test('"local:" still does what Local Core can do', async () => {
  const d = desk();
  assert.match((await d.router.handle('local: what time is it')).response, /^It’s /);
  assert.deepEqual(d.calls, []);
});

test('"ollama:" skips Local Core, even for something it could answer', async () => {
  const d = desk({ aiMode: 'cloud' });
  await d.router.handle('ollama: what time is it');
  assert.deepEqual(d.calls, [{ text: 'what time is it', forceMode: 'local' }]);
  assert.equal(d.logged.at(-1).command, 'ollama: what time is it', 'the log keeps what was really said');
});

test('"cloud:" never overrides a Brain Mode of Local', async () => {
  const off = desk({ aiMode: 'local' });
  assert.match((await off.router.handle('cloud: tell me a joke')).response, /nothing goes to the cloud/);
  assert.deepEqual(off.calls, []);
  const on = desk({ aiMode: 'auto' });
  await on.router.handle('cloud: tell me a joke');
  assert.equal(on.calls[0].forceMode, 'cloud');
});

test('the safety check reads the request, not the word in front of it', async () => {
  const d = desk();
  const shutdown = await d.router.handle('local: shut down the computer');
  assert.ok(shutdown.approval, 'still asks first');
  const { classifyCommand } = require('../core/security');
  const blocked = ['format my hard drive', 'disable windows defender', 'steal passwords'].find((text) => classifyCommand(text).level === 'blocked');
  if (blocked) for (const word of ['local', 'ollama']) assert.equal((await d.router.handle(`${word}: ${blocked}`)).blocked, true);
  assert.deepEqual(d.calls, []);
});

test('asking what Local Core can do gets the list, short out loud', async () => {
  const d = desk();
  for (const ask of ['what can Local Core do', 'What can local core do?', 'list local core functions', 'local core commands']) {
    assert.ok(asksForLocalList(ask), ask);
    const result = await d.router.handle(ask);
    assert.match(result.response, /^Local Core does these by itself/);
    assert.ok(result.response.includes('\n• '), 'real line breaks');
    assert.ok(result.say.length < 80);
  }
  assert.deepEqual(d.calls, []);
});

test('the activity list says who really answered', () => {
  assert.equal(answeredBy({ source: 'ollama' }), 'Ollama');
  assert.equal(answeredBy({ source: 'documents', brain: 'ollama' }), 'Local Core · documents + Ollama');
  assert.equal(answeredBy({ source: 'anthropic' }), 'Claude (cloud)');
  assert.equal(answeredBy({ source: 'local-core' }), 'Local Core');
  assert.equal(answeredBy({}), 'Local Core');
  assert.equal(answeredBy({ source: 'tasks' }), 'Local Core · tasks');
});

test('"local: look at my screen" cannot slip out to the cloud', () => {
  const renderer = fs.readFileSync(path.join(__dirname, '../src/renderer.js'), 'utf8');
  assert.match(renderer, /if \(directed\.brain !== 'local' && looksLikeScreenView\(text\)\)/);
  assert.match(renderer, /BrainWords\.parse\(text, state\.settings\?\.assistantName\)/);
  const page = fs.readFileSync(path.join(__dirname, '../src/index.html'), 'utf8');
  assert.ok(page.indexOf('brain-words.js') < page.indexOf('src="renderer.js"'));
});

// ---- Found in review: ways "local:" could still have reached an AI. ----

test('"local:" is understood however it is said, and whatever the assistant is called', () => {
  for (const said of ['Max, local: look at my screen', 'Hey Max, local: look at my screen', 'Hey, Jarvis, local: look at my screen', 'Jarvis. Local: look at my screen',
    'Local. look at my screen', 'okay local: look at my screen', 'local - look at my screen', 'local; look at my screen', '"local: look at my screen"',
    'local：look at my screen', 'please local: look at my screen', 'Jarvis please local: look at my screen']) {
    assert.deepEqual(parse(said, 'Max'), { brain: 'local', text: 'look at my screen' }, said);
  }
  for (const said of ['use cloud storage for my photos', 'use cloud backup', 'local-first software', 'localize this']) assert.equal(parse(said).brain, null, said);
});

test('a name with odd characters in it cannot break the parser', () => {
  assert.equal(parse('J.A.R.V.I.S. (v2), local: hi', 'J.A.R.V.I.S. (v2)').brain, 'local');
  assert.equal(parse('local: hi', '(').brain, 'local');
});

test('"local:" never offers to read a file, so a click cannot leak it', async () => {
  const d = desk();
  d.router.tools.searchFiles = async () => [{ name: 'taxes.pdf', path: 'C:/x/taxes.pdf', type: 'file' }];
  d.router.documents.supports = () => true;
  d.router.documents.readDocument = async () => ({ name: 'taxes.pdf', text: 'private' });
  for (const ask of ['local: summarize my latest report', 'local: read taxes.pdf']) {
    const result = await d.router.handle(ask);
    assert.equal(result.pick, undefined);
    assert.equal(result.document, undefined, 'the refusal does not open as a document');
    assert.match(result.response, /^Local Core can’t do that/);
  }
  assert.equal(d.router.offer ?? null, null);
  assert.deepEqual(d.calls, []);
});

test('"local: defense mode" opens the board without asking an AI', async () => {
  const { DefenseService } = require('../core/defense-service');
  const asked = [];
  const make = () => new DefenseService({
    config: { getSettings: () => ({ license: { status: 'active' }, defense: {} }) },
    ai: { reply: async (text) => { asked.push(text); return { ok: true, text: 'read' }; } },
    emit: () => {}, log: { write: () => {} }, fetchImpl: async () => ({ ok: false }),
    timers: { setInterval: () => 0, clearInterval: () => {}, setTimeout: () => 0, clearTimeout: () => {} }
  });
  const d = desk();
  d.router.defense = make();
  await d.router.handle('local: defense mode');
  assert.deepEqual(asked, []);
  d.router.defense = make();
  await d.router.handle('defense mode');
  assert.equal(asked.length, 1, 'without the word it still gets its spoken read');
});

test('"ollama:" and "cloud:" still ask before shutting down', async () => {
  const d = desk({ aiMode: 'auto' });
  for (const ask of ['ollama: shut down the computer', 'cloud: restart my pc']) assert.ok((await d.router.handle(ask)).approval, ask);
  for (const ask of ['local: uninstall my antivirus', 'ollama: uninstall my antivirus', 'cloud: uninstall my antivirus']) assert.equal((await d.router.handle(ask)).blocked, true, ask);
  assert.deepEqual(d.calls, []);
});

test('what was said to "ollama:" is not handed to the cloud later', async (t) => {
  const { AIService } = require('../core/ai-service');
  const bodies = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (String(url).endsWith('/api/tags')) return { ok: true, json: async () => ({ models: [{ name: 'qwen3:8b' }] }) };
    bodies.push({ url: String(url), body: options.body });
    if (String(url).includes('11434')) return { ok: true, body: (async function* b() { yield Buffer.from('{"message":{"content":"ok"}}\n'); }()) };
    return { ok: true, json: async () => ({ content: [{ type: 'text', text: 'hi' }] }) };
  });
  const ai = new AIService({ getSettings: () => ({ aiMode: 'cloud', cloudProvider: 'anthropic', ollamaModel: 'qwen3:8b' }), getSecret: (name) => (name === 'anthropicKey' ? 'k' : '') }, []);
  const d = desk({ aiMode: 'cloud' });
  d.router.ai = ai;
  await d.router.handle('ollama: my balance is 4242');
  await d.router.handle('tell me a joke');
  const cloud = bodies.filter((item) => item.url.includes('anthropic'));
  assert.equal(cloud.length, 1);
  assert.ok(!cloud[0].body.includes('4242'));
});

test('cameras and the screen say which brain looked', async () => {
  const d = desk();
  await d.router.handle("what's at the front door");
  assert.equal(d.logged.at(-1).source, 'cameras');
  assert.equal(answeredBy({ source: 'cameras', brain: 'ollama-vision' }), 'Local Core · cameras + Ollama');
  assert.equal(answeredBy({ source: 'vision', brain: 'anthropic' }), 'Local Core · vision + Claude (cloud)');
});

test('the ways people really say it out loud', () => {
  for (const said of ['Local find my invoice', 'Local colon find my invoice', 'ask local core to find my invoice', 'use the local core to find my invoice', 'use local: find my invoice', 'Local! find my invoice', 'Local… find my invoice', 'Local—find my invoice',
    'Jarvis? Local: find my invoice', 'Jarvis. Jarvis. Local: find my invoice', 'Hello Jarvis, local: find my invoice', 'Alright Jarvis, local: find my invoice', 'so, um, local: find my invoice']) {
    assert.deepEqual(parse(said), { brain: 'local', text: 'find my invoice' }, said);
  }
  assert.equal(parse('local: hi', 'Local').brain, 'local', 'even if he is named Local');
  for (const said of ['local show times tonight', 'local moving companies', 'local search engines', 'so what is local honey', 'well water is cloudy', 'local colonial homes']) assert.equal(parse(said).brain, null, said);
});

test('a long line cannot hang the parser', () => {
  const started = Date.now();
  for (const said of [' '.repeat(20000) + 'x', 'hey '.repeat(8000), 'jarvis, '.repeat(5000) + 'x', 'local ' + '-'.repeat(20000)]) parse(said, 'Max');
  assert.ok(Date.now() - started < 1000, `${Date.now() - started} ms`);
});
