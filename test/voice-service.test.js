const test = require('node:test');
const assert = require('node:assert/strict');
const { cacheKeyFor, isAudioUsable, shouldFallback, speakableText } = require('../core/voice-service');

// The rule these tests exist to protect: a render that reports success but
// contains no sound must be rejected. On this GPU every fp16 dtype does exactly
// that — tens of thousands of NaN samples followed by pure zeros, correct
// length, no error raised. Nobody on this project can hear the output, so this
// arithmetic is the only thing standing between a broken model and an assistant
// that silently stops talking.
test('isAudioUsable rejects the silent-render failure mode', () => {
  // Real speech from Kokoro measures peak 0.69-0.92, RMS 0.073-0.119.
  assert.equal(isAudioUsable({ peak: 0.746, rms: 0.0775, nan: 0, samples: 261600 }), true);

  // The fp16 failure exactly as observed: NaN prefix, then zeros.
  assert.equal(isAudioUsable({ peak: 0, rms: 0, nan: 65529, samples: 261600 }), false);

  // A single NaN is disqualifying — it means the render went wrong, and NaN
  // reaching an audio device is not something to gamble on.
  assert.equal(isAudioUsable({ peak: 0.8, rms: 0.09, nan: 1, samples: 261600 }), false);

  // Digital silence with no NaN at all: still nothing to play.
  assert.equal(isAudioUsable({ peak: 0, rms: 0, nan: 0, samples: 261600 }), false);

  // Audible but far below real speech — a barely-there render is a failure too.
  assert.equal(isAudioUsable({ peak: 0.04, rms: 0.004, nan: 0, samples: 261600 }), false);

  // An empty buffer is not "valid because nothing was wrong with it".
  assert.equal(isAudioUsable({ peak: 0, rms: 0, nan: 0, samples: 0 }), false);
  assert.equal(isAudioUsable(null), false);
  assert.equal(isAudioUsable(undefined), false);
});

test('shouldFallback keeps JARVIS talking whenever Kokoro cannot be trusted', () => {
  const healthy = { engine: 'kokoro', workerReady: true, modelReady: true, lastError: '' };
  assert.equal(shouldFallback(healthy), false);

  // The model takes a moment to load at launch; that is a fallback, not a bug.
  assert.equal(shouldFallback({ ...healthy, modelReady: false }), true);
  assert.equal(shouldFallback({ ...healthy, workerReady: false }), true);

  // A previous failure keeps him on the system voice rather than retrying into
  // silence on every reply.
  assert.equal(shouldFallback({ ...healthy, lastError: 'voice synthesis timed out' }), true);

  // The user explicitly choosing Windows voices must win.
  assert.equal(shouldFallback({ ...healthy, engine: 'system' }), true);

  // Called with nothing at all, fall back — never assume a working model.
  assert.equal(shouldFallback(), true);
  assert.equal(shouldFallback({}), true);
});

test('cacheKeyFor treats the same line in a different voice as a different sound', () => {
  const line = 'All systems are online and at your service.';
  assert.notEqual(cacheKeyFor('bm_daniel', line), cacheKeyFor('am_michael', line));

  // Whitespace and case differences are the same spoken line — cache once.
  assert.equal(cacheKeyFor('bm_daniel', line), cacheKeyFor('bm_daniel', `  ${line.toUpperCase()}  `));
  assert.equal(cacheKeyFor('bm_daniel', 'a  b'), cacheKeyFor('bm_daniel', 'a b'));

  assert.notEqual(cacheKeyFor('bm_daniel', 'Good evening.'), cacheKeyFor('bm_daniel', 'Good morning.'));

  // Must be safe as a filename: it is used directly as one.
  assert.match(cacheKeyFor('bm_daniel', line), /^[a-z0-9_]+-[a-f0-9]{16}$/);
});

test('speakableText strips markdown that would otherwise be read aloud', () => {
  assert.equal(speakableText('**All** systems are *online*.'), 'All systems are online .');
  assert.equal(speakableText('See [the report](https://example.com/x) now.'), 'See the report now.');
  assert.equal(speakableText('  spread   out  '), 'spread out');
  assert.equal(speakableText(''), '');
  assert.equal(speakableText(null), '');
  assert.equal(speakableText(undefined), '');
});

// ---- The cache cap: the folder used to grow forever ----
const { cacheFilesToDelete, VoiceService } = require('../core/voice-service');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('cacheFilesToDelete removes least-recently-used WAVs until under the cap', () => {
  const entries = [
    { name: 'greeting.wav', size: 40, mtimeMs: 900 },
    { name: 'old-reply.wav', size: 40, mtimeMs: 100 },
    { name: 'mid-reply.wav', size: 40, mtimeMs: 500 },
    { name: 'notes.txt', size: 999, mtimeMs: 1 }
  ];
  assert.deepEqual(cacheFilesToDelete(entries, 200), []);
  assert.deepEqual(cacheFilesToDelete(entries, 80), ['old-reply.wav']);
  assert.deepEqual(cacheFilesToDelete(entries, 40), ['old-reply.wav', 'mid-reply.wav']);
  // Never touches files that are not ours.
  assert.ok(!cacheFilesToDelete(entries, 0).includes('notes.txt'));
  assert.deepEqual(cacheFilesToDelete([], 10), []);
});

test('pruneCache deletes from disk and never throws on a missing folder', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-cache-'));
  try {
    const service = new VoiceService({ cacheDir: dir });
    fs.writeFileSync(path.join(dir, 'a.wav'), Buffer.alloc(100));
    fs.writeFileSync(path.join(dir, 'b.wav'), Buffer.alloc(100));
    const old = new Date(Date.now() - 60000);
    fs.utimesSync(path.join(dir, 'a.wav'), old, old);
    assert.equal(service.pruneCache(150), 1);
    assert.deepEqual(fs.readdirSync(dir), ['b.wav']);

    const gone = new VoiceService({ cacheDir: path.join(dir, 'does-not-exist') });
    assert.equal(gone.pruneCache(1), 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// A fake worker: answers each render with a tiny real WAV and records what
// it was asked to say, so the long-reply path runs without a GPU.
function fakeService(dir, rendered) {
  const service = new VoiceService({
    cacheDir: dir,
    getSettings: () => ({ kokoroVoice: 'bm_daniel' })
  });
  service.workerReady = true;
  service.modelReady = true;
  service.window = {
    isDestroyed: () => false,
    webContents: {
      send: (_kind, { id, text }) => {
        rendered.push(text);
        const samples = Buffer.alloc(8);
        samples.writeFloatLE(0.5, 0);
        samples.writeFloatLE(-0.5, 4);
        const header = Buffer.alloc(44);
        header.write('RIFF', 0, 'ascii'); header.writeUInt32LE(36 + 8, 4); header.write('WAVE', 8, 'ascii');
        header.write('fmt ', 12, 'ascii'); header.writeUInt32LE(16, 16); header.writeUInt16LE(3, 20);
        header.writeUInt16LE(1, 22); header.writeUInt32LE(24000, 24); header.writeUInt32LE(96000, 28);
        header.writeUInt16LE(4, 32); header.writeUInt16LE(32, 34); header.write('data', 36, 'ascii');
        header.writeUInt32LE(8, 40);
        const entry = service.pending.get(id);
        service.pending.delete(id);
        clearTimeout(entry.timer);
        entry.resolve({ ok: true, wav: Buffer.concat([header, samples]), stats: { peak: 0.5, rms: 0.5, nan: 0, samples: 2 }, ms: 1 });
      }
    }
  };
  return service;
}

test('a long reply is rendered in pieces and comes back as one complete WAV', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-long-'));
  try {
    const rendered = [];
    const service = fakeService(dir, rendered);
    const long = Array.from({ length: 12 }, (_, i) => `This is sentence number ${i} of a long answer that keeps going.`).join(' ');
    const result = await service.synthesize(long);
    assert.equal(result.ok, true);
    assert.ok(rendered.length > 1, 'more than one render');
    for (const text of rendered) assert.ok(text.length <= 300);
    assert.equal(rendered.join(' '), long, 'every word was rendered');
    assert.equal(result.wav.readUInt32LE(40), rendered.length * 8, 'all the audio is in the one WAV');

    // A short line is still one render.
    rendered.length = 0;
    await service.synthesize('Systems online.');
    assert.deepEqual(rendered, ['Systems online.']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
