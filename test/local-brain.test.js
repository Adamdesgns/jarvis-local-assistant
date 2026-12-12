const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { OllamaService, pickModel, explainOllamaError } = require('../core/ollama-service');
const { AIService } = require('../core/ai-service');

// A stand-in Ollama. `engine: false` is the tester's case: the program
// answers, but llama-server.exe is gone, so no model can run.
const ENGINE_GONE = "llama-server binary not found (checked: C:\\x). Run 'cmake -S llama/server --preset cpu && cmake --build --preset cpu' first";

function fakeOllama(t, { models = [], loaded = [], engine = true } = {}) {
  const calls = [];
  const installed = [...models];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const endpoint = String(url).replace(/^.*?(\/api\/.*)$/, '$1');
    const body = options?.body ? JSON.parse(options.body) : null;
    calls.push({ endpoint, body });
    const named = (list) => ({ ok: true, json: async () => ({ models: list.map((name) => ({ name })) }) });
    if (endpoint === '/api/tags') return named(installed);
    if (endpoint === '/api/ps') return named(loaded);
    if (endpoint === '/api/pull') {
      installed.push(body.model);
      return { ok: true, body: new Response('{"status":"success"}\n').body };
    }
    return engine ? { ok: true, json: async () => ({ done: true }) } : { ok: false, status: 500, json: async () => ({ error: ENGINE_GONE }) };
  });
  return calls;
}

function service(ollamaModel) {
  const settings = { ollamaModel, localNumCtx: 8192 };
  const events = [];
  const config = { getSettings: () => ({ ...settings }), updateSettings: (patch) => Object.assign(settings, patch) };
  return { settings, events, ollama: new OllamaService({ config, emit: (_channel, payload) => events.push(payload) }) };
}

test('the saved model is found with or without ":latest", and is never rewritten', async (t) => {
  fakeOllama(t, { models: ['qwen3:4b', 'gemma3:latest'], loaded: [] });
  const s = service('Gemma3');
  const status = await s.ollama.connect();
  assert.equal(status.model, 'gemma3:latest');
  assert.equal(status.missing, undefined);
  assert.equal(s.settings.ollamaModel, 'Gemma3', 'the setting is the user\'s own');
});

test('a model that is not downloaded is reported, not quietly swapped in Settings', async (t) => {
  const calls = fakeOllama(t, { models: ['nomic-embed-text', 'qwen3:4b'] });
  const s = service('qwen3:14b');
  const status = await s.ollama.connect();
  assert.equal(status.model, 'qwen3:4b');
  assert.equal(status.missing, 'qwen3:14b');
  assert.match(status.message, /qwen3:14b isn't downloaded yet, so JARVIS is using qwen3:4b/);
  assert.equal(s.settings.ollamaModel, 'qwen3:14b');
  assert.ok(!calls.some((call) => call.endpoint === '/api/pull'), 'nothing big is downloaded on its own');
});

test('the button downloads the missing model and proves it loads', async (t) => {
  const calls = fakeOllama(t, { models: ['qwen3:4b'] });
  const s = service('qwen3:14b');
  const status = await s.ollama.connect({ thorough: true });
  assert.equal(status.model, 'qwen3:14b');
  assert.equal(status.verified, true);
  const load = calls.find((call) => call.endpoint === '/api/generate');
  assert.equal(load.body.model, 'qwen3:14b');
  assert.equal(load.body.options.num_ctx, 8192, 'same memory size as a chat, so it loads once');
  assert.equal(load.body.prompt, undefined);
});

test('starting up looks, but does not load a model or claim it works', async (t) => {
  const calls = fakeOllama(t, { models: ['qwen3:8b'] });
  const status = await service('qwen3:8b').ollama.connect();
  assert.equal(status.ready, true);
  assert.equal(status.verified, false);
  assert.ok(!calls.some((call) => call.endpoint === '/api/generate'));
});

test('a model already in memory counts as working', async (t) => {
  fakeOllama(t, { models: ['qwen3:8b'], loaded: ['qwen3:8b'] });
  assert.equal((await service('qwen3:8b').ollama.connect()).verified, true);
});

test('a missing engine is an error, in words a person can use', async (t) => {
  fakeOllama(t, { models: ['qwen3:8b'], engine: false });
  const status = await service('qwen3:8b').ollama.connect({ thorough: true });
  assert.equal(status.state, 'error');
  assert.equal(status.ready, false);
  assert.match(status.message, /engine it uses to run models won't start.*Reinstalling Ollama/);
  assert.doesNotMatch(status.message, /cmake|llama-server|preset/);
});

test('two connects in a row both finish, the second with its own answer', async (t) => {
  fakeOllama(t, { models: ['qwen3:8b'] });
  const s = service('qwen3:8b');
  const [first, second] = await Promise.all([s.ollama.connect(), s.ollama.connect({ thorough: true })]);
  assert.equal(first.verified, false);
  assert.equal(second.verified, true);
});

test('a reply that fails turns the light red; one that works turns it green once', () => {
  const s = service('qwen3:8b');
  s.ollama.noteReply({ ok: false, model: 'qwen3:8b', error: new Error(ENGINE_GONE) });
  assert.equal(s.events.at(-1).state, 'error');
  s.ollama.noteReply({ ok: true, model: 'qwen3:8b' });
  s.ollama.noteReply({ ok: true, model: 'qwen3:8b' });
  assert.equal(s.events.length, 2);
  assert.equal(s.events.at(-1).verified, true);
  assert.ok(s.events.every((event) => event.quiet), 'the reply on the screen is not replaced');
});

test('a broken engine never reaches the user as build instructions', async (t) => {
  fakeOllama(t, { models: ['qwen3:8b'], engine: false });
  const heard = [];
  const ai = new AIService({ getSettings: () => ({ aiMode: 'local', ollamaModel: 'qwen3:8b' }), getSecret: () => '' }, [], { onLocalBrain: (note) => heard.push(note) });
  const result = await ai.reply('how far is the moon');
  assert.equal(result.ok, false);
  assert.equal(result.source, 'ollama', 'it was sent to Ollama, so the log says so');
  assert.doesNotMatch(result.text, /cmake/);
  assert.match(result.detail, /cmake/, 'the real error is kept for troubleshooting');
  assert.equal(heard[0].ok, false);
});

test('each kind of Ollama trouble gets its own plain answer', () => {
  const refused = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
  assert.match(explainOllamaError(refused), /isn't running/);
  assert.match(explainOllamaError(new Error('model requires more system memory (9 GiB) than is available')), /enough free memory/);
  assert.match(explainOllamaError(new Error("model 'x' not found"), 'x'), /doesn't have x installed/);
  assert.match(explainOllamaError(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' })), /took too long/);
  assert.match(explainOllamaError(new Error('something new')), /something new/);
});

test('picking a model: exact, stand-in, or nothing', () => {
  assert.deepEqual(pickModel([{ name: 'a:latest' }], 'A'), { name: 'a:latest', exact: true });
  assert.deepEqual(pickModel([{ name: 'x-embed' }, { name: 'b:1' }], 'a'), { name: 'b:1', exact: false });
  assert.deepEqual(pickModel([{ name: 'hf.co/me/a:q4' }], 'hf.co/me/a:q4'), { name: 'hf.co/me/a:q4', exact: true });
  assert.equal(pickModel([], 'a'), null);
});

test('Settings only goes green for a model that really loaded', () => {
  const renderer = fs.readFileSync(path.join(__dirname, '../src/renderer.js'), 'utf8');
  const body = renderer.slice(renderer.indexOf('function renderOllamaStatus'), renderer.indexOf('const MODEL_SIZES'));
  assert.match(body, /const color = verified \? '#61efb2'/);
  assert.match(body, /const verified = ready && Boolean\(status\.verified\)/);
});

// ---- Found in review. ----

test('a stand-in answering does not hide that the chosen model is missing', async (t) => {
  fakeOllama(t, { models: ['qwen3:4b'] });
  const s = service('qwen3:14b');
  await s.ollama.connect();
  s.ollama.noteReply({ ok: true, model: 'qwen3:4b' });
  assert.equal(s.ollama.last.missing, 'qwen3:14b');
  assert.notEqual(s.ollama.last.verified, true);
});

test('a reply during a download leaves the download showing', () => {
  const s = service('qwen3:8b');
  s.ollama.announce({ state: 'downloading', ready: false, percent: 40, message: 'x' });
  s.ollama.noteReply({ ok: true, model: 'qwen3:8b' });
  assert.equal(s.ollama.last.state, 'downloading');
});

test('a model that could not be downloaded leaves the working one working', async (t) => {
  fakeOllama(t, { models: ['qwen3:8b'] });
  const s = service('qwen3:8bb');
  s.ollama.pullModel = async () => { throw new Error('file does not exist'); };
  const status = await s.ollama.connect({ thorough: true });
  assert.equal(status.ready, true);
  assert.equal(status.model, 'qwen3:8b');
  assert.match(status.message, /could not be downloaded.*using qwen3:8b/);
});

test('running out of graphics memory is called that', () => {
  assert.match(explainOllamaError(new Error('error loading model: unable to allocate CUDA0 buffer')), /enough free memory/);
});

function chatting(t, answer) {
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (String(url).endsWith('/api/tags')) return { ok: true, json: async () => ({ models: [{ name: 'gemma3:4b' }] }) };
    const body = JSON.parse(options.body);
    sent.push(body);
    return answer(body);
  });
  return sent;
}
const says = (content) => ({ ok: true, body: (async function* b() { yield Buffer.from(`${JSON.stringify({ message: { content } })}\n`); }()) });
const toolList = [{ name: 'x', description: 'x', parameters: { type: 'object', properties: {} }, execute: async () => ({ ok: true }) }];

test('a model that cannot use tools still answers', async (t) => {
  const sent = chatting(t, (body) => (body.tools ? { ok: false, status: 400, json: async () => ({ error: 'registry.ollama.ai/library/gemma3:4b does not support tools' }) } : says('Hello.')));
  const ai = new AIService({ getSettings: () => ({ aiMode: 'local', ollamaModel: 'gemma3:4b' }), getSecret: () => '' }, toolList);
  const result = await ai.reply('hello there');
  assert.equal(result.text, 'Hello.');
  assert.equal(sent.length, 2);
});

test('one empty answer does not turn the light red', async (t) => {
  chatting(t, () => says(''));
  const heard = [];
  const ai = new AIService({ getSettings: () => ({ aiMode: 'local', ollamaModel: 'gemma3:4b' }), getSecret: () => '' }, [], { onLocalBrain: (note) => heard.push(note) });
  assert.equal((await ai.reply('hello there')).ok, false);
  assert.deepEqual(heard, []);
});
