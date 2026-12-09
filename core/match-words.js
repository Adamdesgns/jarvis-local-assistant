// Words that say nothing about WHICH note or task someone means. Matching on
// them let "forget it" delete whatever note happened to contain "it", and
// "finish that another time" close an unrelated task.
const FILLER = new Set([
  'a', 'an', 'the', 'it', 'its', 'is', 'was', 'are', 'be', 'that', 'this', 'what', 'which', 'about', 'i', 'me', 'my',
  'you', 'your', 'said', 'say', 'to', 'of', 'and', 'or', 'on', 'in', 'at', 'for', 'with', 'do', 'please', 'one',
  'another', 'time', 'thing', 'note', 'task', 'whats', 'there', 'then', 'now', 'just', 'again', 'last'
]);

// The meaningful words of a request, lowercased, with punctuation dropped.
function keyWords(text) {
  return String(text || '').toLowerCase().replace(/['’]/g, '').split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word && !FILLER.has(word));
}

// Two words are the same word when they match exactly, or when one is the
// start of the other ("calling" finds "call"). The start-of rule needs at
// least three letters: with fewer, "b" was the start of "boat", so "forget
// about the boat" deleted "Plan B for the shop" for good (review, 2026-12-09).
function sameWord(a, b) {
  if (a === b) return true;
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  return shorter.length >= 3 && longer.startsWith(shorter);
}

// How many of the request's key words appear in `text`.
function matchScore(words, text) {
  const target = keyWords(text);
  return words.reduce((score, word) => score + (target.some((other) => sameWord(word, other)) ? 1 : 0), 0);
}

// How many of the request's key words appear in `text` exactly.
function exactMatches(words, text) {
  const target = new Set(keyWords(text));
  return words.filter((word) => target.has(word)).length;
}

module.exports = { keyWords, matchScore, exactMatches };
