const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { CommandRouter } = require('../core/router');
const { MemoryStore } = require('../core/memory-store');
const { TaskStore } = require('../core/task-store');

// The clock and calendar are scripted so they answer instantly. They used to
// match the bare words "time" and "date" ANYWHERE, so "as of the date of your
// knowledge cutoff, who was president?" got today's date, and "remember that
// the due date is Friday" never saved the note.
function makeRouter(settings = {}) {
  const asked = [];
  const notes = [];
  const added = [];
  const router = new CommandRouter({
    config: { getSettings: () => ({ projects: {}, ...settings }) },
    tools: {},
    ai: { reply: async (text) => { asked.push(text); return { ok: true, source: 'ollama', text: 'from the model' }; } },
    memory: { search: () => [], list: () => [], add: (text) => { notes.push(text); return { text }; } },
    tasks: { list: () => [], add: (task) => { added.push(task); return task; } },
    log: { write: () => {} }
  });
  return { router, asked, notes, added };
}

const CLOCK = [
  'time', 'What time is it?', 'what time is it right now', "what's the time", 'what’s the time', 'what is the time',
  "what's the current time", 'tell me the time', 'tell me what time it is', 'can you tell me the time please',
  'do you have the time', 'do you know what time it is', 'Jarvis, what time is it?', 'hey jarvis what time is it',
  'What time is it, Jarvis?', 'hey, what time is it', 'okay jarvis, what time is it', 'so what time is it',
  'Jarvis. What time is it?', 'whats the time', 'give me the time', 'read me the time', 'what time is it here',
  'any idea what time it is', "what's the date and time", 'forget it, what time is it'
];
const CALENDAR = [
  'date', "what's the date", 'what is the date today', "what's today's date", 'what’s today’s date', "today's date",
  'what date is it', 'what day is it', 'What day is it today?', 'what day is today', 'what day of the week is it',
  'tell me the date', 'tell me what day it is', 'Jarvis, what day is it?',
  'what is todays date', "what's today", "forget that. What's the date today?"
];

for (const phrase of CLOCK) {
  test(`clock answers "${phrase}"`, async () => {
    const { router, asked } = makeRouter();
    const result = await router.handle(phrase);
    assert.match(result.response, /^It’s /);
    assert.equal(result.source, 'local-core');
    assert.deepEqual(asked, []);
  });
}

for (const phrase of CALENDAR) {
  test(`calendar answers "${phrase}"`, async () => {
    const { router, asked } = makeRouter();
    const result = await router.handle(phrase);
    assert.match(result.response, /day\b/);
    assert.equal(result.source, 'local-core');
    assert.deepEqual(asked, []);
  });
}

for (const phrase of [
  'as of the date of your knowledge cutoff, who was the president of the united states',
  'what was the first time humans landed on the moon',
  'is this software up to date',
  'explain time zones',
  'what is the time complexity of quicksort',
  'what is the date of the battle of hastings',
  'what time is it in Tokyo',
  'do you have time today'
]) {
  test(`the brain answers "${phrase}"`, async () => {
    const { router, asked } = makeRouter();
    const result = await router.handle(phrase);
    assert.equal(result.source, 'ollama');
    assert.deepEqual(asked, [phrase]);
  });
}

test('a note that mentions a date is saved, not answered with the calendar', async () => {
  const { router, notes } = makeRouter();
  await router.handle('remember that the due date is Friday');
  assert.deepEqual(notes, ['the due date is Friday']);
});

test('a reminder that mentions time is added, not answered with the clock', async () => {
  const { router, added } = makeRouter();
  await router.handle('remind me to turn in my time sheet');
  assert.equal(added[0].title, 'turn in my time sheet');
});

test('the clock answers to a renamed assistant', async () => {
  for (const phrase of ['Friday, what time is it?', 'what time is it, Friday']) {
    const { router, asked } = makeRouter({ assistantName: 'Friday' });
    const result = await router.handle(phrase);
    assert.match(result.response, /^It’s /);
    assert.deepEqual(asked, []);
  }
});

// "forget" deletes for good and "finish" closes a task, and both took the best
// match however weak: sharing "is" or "the" was enough.
function withStores(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-clock-'));
  try { run(new MemoryStore(dir), new TaskStore(dir)); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('forget never deletes a note that only shares filler words', () => withStores((memory) => {
  memory.add('gate code is 4471 at the shop');
  for (const query of ['it', 'the time', 'it, what is that', 'what I said about the weather']) {
    assert.equal(memory.forget(query), null, query);
  }
  assert.equal(memory.list().length, 1);
  assert.equal(memory.forget('what I said about the gate code').text, 'gate code is 4471 at the shop');
}));

test('finishing never closes a task that shares no real word', () => withStores((_memory, tasks) => {
  tasks.add({ title: 'Call the bank' });
  for (const query of ['that another time', 'the report', 'it']) assert.equal(tasks.find(query), null, query);
  assert.equal(tasks.find('calling the bank').title, 'Call the bank');
}));

// Review, 2026-12-09: a one-letter word counted as the start of any word, so
// "forget about the boat" deleted "Plan B for the shop" for good, and
// "finish the boat" closed a "Plan B" task.
test('a one- or two-letter word only matches itself, never as the start of another', () => withStores((memory, tasks) => {
  memory.add('Plan B for the shop');
  memory.add('C drive is full');
  assert.equal(memory.forget('forget about the boat'), null);
  assert.equal(memory.forget('the car keys'), null);
  assert.equal(memory.list().length, 2);
  tasks.add({ title: 'Plan B' });
  assert.equal(tasks.find('the boat'), null);
  assert.equal(tasks.find('plan b').title, 'Plan B');
  assert.equal(memory.forget('plan b').text, 'Plan B for the shop');
}));

// Review, 2026-12-09: forget deletes for good, so a word that only STARTS
// another is not enough on its own: "forget the car" must not delete
// "Card for mom". One exact key word in common is required.
test('forget needs at least one exact key word, not only a shared start', () => withStores((memory) => {
  memory.add('Card for mom');
  memory.add('call mom about sunday');
  assert.equal(memory.forget('the car'), null);
  assert.equal(memory.list().length, 2);
  assert.equal(memory.forget('what I said about calling mom').text, 'call mom about sunday');
}));

test('the brain is told the clock is not its knowledge cutoff', () => {
  const { AIService } = require('../core/ai-service');
  const prompt = AIService.prototype.prompt.call({}, { assistantName: 'JARVIS' }, {});
  assert.match(prompt, /not your knowledge cutoff/);
});
