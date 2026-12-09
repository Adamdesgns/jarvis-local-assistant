const test = require('node:test');
const assert = require('node:assert/strict');
const { splitForSpeech, joinWavs, MAX_CHUNK } = require('../src/speech-chunks');

// Kokoro renders at most ~510 phoneme tokens per call and silently drops the
// rest: a tester heard JARVIS stop mid-Gettysburg at ~471 characters, with a
// click, while the text on screen carried on.
const GETTYSBURG = 'Four score and seven years ago our fathers brought forth on this continent, a new nation, conceived in Liberty, and dedicated to the proposition that all men are created equal. Now we are engaged in a great civil war, testing whether that nation, or any nation so conceived and so dedicated, can long endure. We are met on a great battle-field of that war. We have come to dedicate a portion of that field, as a final resting place for those who here gave their lives that that nation might live. It is altogether fitting and proper that we should do this. But, in a larger sense, we can not dedicate, we can not consecrate, we can not hallow this ground. The brave men, living and dead, who struggled here, have consecrated it, far above our poor power to add or detract.';

test('short replies stay one chunk', () => {
  assert.deepEqual(splitForSpeech('Systems online.'), ['Systems online.']);
  assert.deepEqual(splitForSpeech('It is 4:12. Anything else?'), ['It is 4:12. Anything else?']);
});

test('nothing to say gives no chunks', () => {
  assert.deepEqual(splitForSpeech(''), []);
  assert.deepEqual(splitForSpeech('   '), []);
  assert.deepEqual(splitForSpeech(null), []);
});

test('a long reply is cut under the limit and loses no words', () => {
  const chunks = splitForSpeech(GETTYSBURG);
  assert.ok(chunks.length > 2);
  for (const chunk of chunks) assert.ok(chunk.length <= MAX_CHUNK, `${chunk.length} chars: ${chunk}`);
  assert.equal(chunks.join(' '), GETTYSBURG);
});

test('the first chunk is one sentence so he starts talking fast', () => {
  const chunks = splitForSpeech(GETTYSBURG);
  assert.equal(chunks[0], 'Four score and seven years ago our fathers brought forth on this continent, a new nation, conceived in Liberty, and dedicated to the proposition that all men are created equal.');
});

test('cuts land on sentence ends when they can', () => {
  for (const chunk of splitForSpeech(GETTYSBURG)) assert.match(chunk, /[.!?]$/);
});

test('one giant sentence with no full stop still gets cut, at commas then spaces', () => {
  const run = Array.from({ length: 60 }, (_, i) => `item ${i}`).join(', ');
  const chunks = splitForSpeech(run);
  assert.ok(chunks.length > 1);
  for (const chunk of chunks) assert.ok(chunk.length <= MAX_CHUNK);
  assert.equal(chunks.join(' '), run);

  const noPunctuation = 'word '.repeat(200).trim();
  const plain = splitForSpeech(noPunctuation);
  for (const chunk of plain) assert.ok(chunk.length <= MAX_CHUNK);
  assert.equal(plain.join(' '), noPunctuation);
});

test('a single word longer than the limit is hard-cut rather than dropped', () => {
  const blob = 'x'.repeat(MAX_CHUNK * 2 + 5);
  const chunks = splitForSpeech(blob);
  for (const chunk of chunks) assert.ok(chunk.length <= MAX_CHUNK);
  assert.equal(chunks.join(''), blob);
});

test('line breaks and list items count as sentence ends', () => {
  const list = `Here is the list.\n${Array.from({ length: 30 }, (_, i) => `- Step ${i} does a thing`).join('\n')}`;
  const chunks = splitForSpeech(list);
  for (const chunk of chunks) assert.ok(chunk.length <= MAX_CHUNK);
  assert.ok(chunks.join(' ').includes('Step 29 does a thing'));
});

// ---- joinWavs: the phone gets one WAV, so long replies are stitched ----

// Same layout transformers.js encodeWAV writes: 44-byte header, mono 32-bit float.
function wav(samples, rate = 24000) {
  const buffer = Buffer.alloc(44 + samples.length * 4);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + samples.length * 4, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(3, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(rate, 24);
  buffer.writeUInt32LE(rate * 4, 28);
  buffer.writeUInt16LE(4, 32);
  buffer.writeUInt16LE(32, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(samples.length * 4, 40);
  samples.forEach((value, i) => buffer.writeFloatLE(value, 44 + i * 4));
  return buffer;
}

function samplesOf(buffer) {
  const size = buffer.readUInt32LE(40);
  return Array.from({ length: size / 4 }, (_, i) => buffer.readFloatLE(44 + i * 4));
}

test('joinWavs stitches the audio in order with correct sizes', () => {
  const joined = joinWavs([wav([0.5, -0.5]), wav([0.25]), wav([-0.25, 0.125, 0])]);
  assert.equal(joined.toString('ascii', 0, 4), 'RIFF');
  assert.equal(joined.readUInt32LE(4), joined.length - 8);
  assert.equal(joined.readUInt32LE(40), 6 * 4);
  assert.deepEqual(samplesOf(joined), [0.5, -0.5, 0.25, -0.25, 0.125, 0]);
  assert.equal(joined.readUInt32LE(24), 24000);
});

test('joinWavs of one file returns that file', () => {
  const one = wav([0.1, 0.2]);
  assert.deepEqual(joinWavs([one]), one);
});

test('joinWavs refuses files that do not match, rather than making noise', () => {
  assert.throws(() => joinWavs([wav([0.1], 24000), wav([0.1], 16000)]), /format/);
  assert.throws(() => joinWavs([Buffer.from('not a wav at all, honest')]), /WAV/);
});

// Review findings, 0.20.4.
test('pieces with nothing to say (code fences, rules, emoji) are dropped', () => {
  const reply = '```\nconst x = 1;\n```\n---\nDone. That fixed it.';
  const chunks = splitForSpeech(reply);
  for (const chunk of chunks) assert.match(chunk, /[\p{L}\p{N}]/u);
  assert.ok(chunks.join(' ').includes('Done. That fixed it.'));
  assert.deepEqual(splitForSpeech('*** --- 🎉'), []);
});

test('a numbered list does not start with a one-word piece', () => {
  const list = Array.from({ length: 12 }, (_, i) => `${i + 1}. Step ${i + 1} is to tighten the next bolt on the flange.`).join(' ');
  const [first] = splitForSpeech(list);
  assert.ok(first.length >= 40, `first piece was only "${first}"`);
  assert.ok(first.length <= 120);
});
