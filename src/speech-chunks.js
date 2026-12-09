// Cutting long replies into pieces Kokoro can actually say.
//
// Kokoro renders at most ~510 phoneme tokens per call and silently drops the
// rest, so a reply past ~470 characters used to stop mid-sentence with a click
// while the text on screen carried on. Every reply is now cut at sentence ends
// into pieces well under that, and the pieces are spoken back to back.
//
// Dual export like orb-voice.js: node:test and core/voice-service.js require
// it; the renderer loads it as a classic <script> and reads window.SpeechChunks.
// splitForSpeech is pure and runs in both. joinWavs uses Buffer, so only the
// main process calls it.
(function () {
  // Characters, not tokens. Numbers and abbreviations expand when spoken
  // ("1863" -> "eighteen sixty-three"), so stay well under the ~470 where the
  // cut was heard rather than right up against it.
  const MAX_CHUNK = 300;
  // The first piece is kept short so the first sound comes quickly, but not
  // so short ("1.", "Sure!") that the next render cannot finish while it
  // plays: pack whole sentences up to this length.
  const FIRST_CHUNK = 120;
  // A piece with no letter or digit ("```", "---", "🎉") has nothing to say,
  // and an empty render was enough to switch Kokoro off for the session.
  const SAYABLE = /[\p{L}\p{N}]/u;

  // A sentence ends at . ! ? or … (plus any closing quote or bracket) followed
  // by whitespace, or at a line break. "3.5" and "4:12" are not sentence ends.
  const SENTENCE_BREAK = /(?<=[.!?…]["'”’)\]]*)\s+|\s*\n\s*/;
  const CLAUSE_BREAK = /(?<=[,;:—])\s+/;

  function hardSlices(word, max) {
    const out = [];
    for (let i = 0; i < word.length; i += max) out.push(word.slice(i, i + max));
    return out;
  }

  // Break one oversized sentence into pieces no longer than max: at commas and
  // the like first, then between words, and only as a last resort mid-word.
  function units(sentence, max) {
    if (sentence.length <= max) return [sentence];
    return sentence.split(CLAUSE_BREAK).filter(Boolean).flatMap((clause) => {
      if (clause.length <= max) return [clause];
      return clause.split(/\s+/).filter(Boolean).flatMap((word) => (word.length <= max ? [word] : hardSlices(word, max)));
    });
  }

  // Greedy: keep adding pieces to the current chunk while it still fits.
  function pack(pieces, max) {
    const chunks = [];
    let current = '';
    for (const piece of pieces) {
      if (!current) current = piece;
      else if (current.length + 1 + piece.length <= max) current += ` ${piece}`;
      else { chunks.push(current); current = piece; }
    }
    if (current) chunks.push(current);
    return chunks;
  }

  function splitForSpeech(text, max = MAX_CHUNK) {
    const sentences = String(text || '').split(SENTENCE_BREAK).map((s) => s.trim()).filter((s) => SAYABLE.test(s));
    const pieces = sentences.flatMap((sentence) => units(sentence, max)).filter((piece) => SAYABLE.test(piece));
    if (!pieces.length) return [];
    const all = pack(pieces, max);
    if (all.length === 1) return all;
    // A long reply: a short first chunk so the first sound arrives after one
    // quick render instead of a full 300 characters.
    let first = pieces[0];
    let next = 1;
    while (next < pieces.length && first.length + 1 + pieces[next].length <= FIRST_CHUNK) {
      first += ` ${pieces[next]}`;
      next += 1;
    }
    return [first, ...pack(pieces.slice(next), max)];
  }

  // ---- WAV stitching (main process only) ----

  function readWav(buffer) {
    if (!buffer || buffer.length < 12 || buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') {
      throw new Error('not a WAV file');
    }
    let fmt = null;
    let data = null;
    let offset = 12;
    while (offset + 8 <= buffer.length) {
      const id = buffer.toString('ascii', offset, offset + 4);
      const size = buffer.readUInt32LE(offset + 4);
      const body = buffer.subarray(offset + 8, Math.min(buffer.length, offset + 8 + size));
      if (id === 'fmt ') fmt = body;
      if (id === 'data') data = body;
      offset += 8 + size + (size % 2);
    }
    if (!fmt || !data) throw new Error('not a WAV file (no fmt or data chunk)');
    return { fmt, data };
  }

  // Concatenate WAVs of the same format into one. Mismatched formats are
  // refused: gluing 24 kHz onto 16 kHz would play as noise, not as speech.
  function joinWavs(buffers) {
    const parsed = buffers.map(readWav);
    if (parsed.length === 1) return buffers[0];
    const fmt = parsed[0].fmt;
    if (parsed.some((item) => !item.fmt.equals(fmt))) throw new Error('WAV format mismatch between chunks');
    const data = Buffer.concat(parsed.map((item) => item.data));
    const header = Buffer.alloc(12 + 8 + fmt.length + 8);
    header.write('RIFF', 0, 'ascii');
    header.writeUInt32LE(header.length - 8 + data.length, 4);
    header.write('WAVE', 8, 'ascii');
    header.write('fmt ', 12, 'ascii');
    header.writeUInt32LE(fmt.length, 16);
    fmt.copy(header, 20);
    const dataAt = 20 + fmt.length;
    header.write('data', dataAt, 'ascii');
    header.writeUInt32LE(data.length, dataAt + 4);
    return Buffer.concat([header, data]);
  }

  const api = { splitForSpeech, joinWavs, MAX_CHUNK };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.SpeechChunks = api;
})();
