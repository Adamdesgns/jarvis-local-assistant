const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// A streamed reply arrives in chunks, and each chunk called setResponse with
// the text so far. setResponse also writes to THE TERMINAL, so one answer
// printed as dozens of ever-longer lines. The console should get the reply
// once: the finished text submitCommand returns.

const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer.js'), 'utf8');

function loadSetResponse() {
  const start = source.indexOf('function setResponse(');
  assert.notEqual(start, -1, 'setResponse must exist in renderer.js');
  const end = source.indexOf('\n}', start) + 2;
  const said = [];
  const heard = [];
  const shown = [];
  const sandbox = {
    $: () => ({ set textContent(value) { shown.push(value); } }),
    window: {},
    showOrbReply: () => {},
    terminal: { say: (text) => said.push(text), heard: (text) => heard.push(text) },
  };
  vm.createContext(sandbox);
  vm.runInContext(`${source.slice(start, end)}\nthis.setResponse = setResponse;`, sandbox);
  return { setResponse: sandbox.setResponse, said, heard, shown };
}

test('a streamed reply reaches the console as one line', () => {
  const { setResponse, said, heard, shown } = loadSetResponse();
  setResponse('› what is a flange');
  let buffer = '';
  for (const piece of ['A flange ', 'joins two ', 'pipes.']) {
    buffer += piece;
    setResponse(buffer, { terminal: false });
  }
  setResponse('A flange joins two pipes.');
  assert.deepEqual(heard, ['what is a flange']);
  assert.deepEqual(said, ['A flange joins two pipes.']);
  assert.equal(shown.at(-1), 'A flange joins two pipes.', 'the screen still updates on every chunk');
  assert.ok(shown.length >= 5);
});

test('the AI stream handler keeps its chunks out of the console', () => {
  const start = source.indexOf('window.jarvis.onAIStream(');
  assert.notEqual(start, -1);
  const body = source.slice(start, source.indexOf('onAIStreamReset', start));
  assert.match(body, /setResponse\(state\.streamBuffer, \{ terminal: false \}\)/);
});

// Review follow-up: a tool round resets the stream with a status line, which is
// screen chatter, not something he said.
test('the stream reset status stays out of the console', () => {
  const start = source.indexOf('window.jarvis.onAIStreamReset(');
  assert.notEqual(start, -1);
  const body = source.slice(start, start + 200);
  assert.match(body, /setResponse\('Working with local tools…', \{ terminal: false \}\)/);
});
