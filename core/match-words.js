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

// How many of the request's key words appear in `text`. A word also counts
// when one is the start of the other ("calling" finds "call").
function matchScore(words, text) {
  const target = keyWords(text);
  return words.reduce((score, word) => score + (target.some((other) => other.startsWith(word) || word.startsWith(other)) ? 1 : 0), 0);
}

module.exports = { keyWords, matchScore };
