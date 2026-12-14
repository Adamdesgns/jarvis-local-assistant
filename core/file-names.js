// Working out which file a request names.
//
// "Delete the file called my report.pdf" has a name in it with other words
// around it, and some of those words could be part of the name. So the request
// is read several ways, from the exact words to the loosest, and the first
// reading that matches a real file wins. Getting this wrong deletes the wrong
// file, so anything that can't be read this way is a question, not a guess.

const LATEST = /(?:^|\s)(?:latest|newest|most recent)(?=\s|$)/;
const LEAD = /^(called|named|the|my|our|a|an|this|that|file|folder|document|latest|newest|most recent)\s+(?=\S)/;
const TAIL = /\s+(?:file|folder|document|now|right now)$/;
const PLACE = /\s+(?:in|inside|from|on)\s+(?:the\s+|my\s+)?([^\\/]+?)(?:\s+folder)?$/;
// "report.pdf", "main.rs", "app.001", but not "3.5" or "*.txt".
const FULL_NAME = /[^\s.*]\.(?:(?=\w*[a-z])\w{1,12}|\d{3})$/;

// The same name can be stored with curly quotes, two spaces, or accents saved
// another way. Both sides are tidied alike, so those never matter.
function tidy(value) {
  return String(value || '').normalize('NFKC').toLowerCase()
    .replace(/["“”`]/g, '').replace(/[‘’]/g, "'")
    .replace(/(^|\s)'([^']+)'(?=\s|$)/g, '$1$2')
    .replace(/\s+/g, ' ').trim();
}

// Nobody says "underscore" out loud.
function spoken(text) {
  return text.replace(/[\s_-]+/g, ' ').trim();
}

// The words of a request, without the brackets and commas around them.
function wordsOf(text) {
  return text.split(' ').map((word) => word.replace(/^[([]+|[)\],;:]+$/g, '')).filter(Boolean);
}

function hasFullName(text) {
  return wordsOf(text).some((word) => FULL_NAME.test(word));
}

// Every way to read `said`, best first. `within` holds folder words the file's
// folder must have. `places` are workspace names: they say where to look.
function readings(said, places = new Set()) {
  const list = [];
  const ways = [{ text: said, within: [] }];
  // "from downloads" and "now" come off the end before any word does in front.
  const bare = said.replace(TAIL, '');
  if (bare !== said) ways.push({ text: bare, within: [] });
  const place = bare.match(PLACE);
  if (place) ways.push({ text: bare.slice(0, place.index).replace(TAIL, ''), within: [place[1]] });
  const wrapped = said.match(/^\(([^()]+)\)$/);
  if (wrapped) ways.push({ text: wrapped[1], within: [] });
  let left = ways;
  while (left.length) {
    list.push(...left);
    left = left.flatMap(({ text, within, done }) => {
      if (done) return [];
      const lead = text.match(LEAD);
      // After "called", every word belongs to the name.
      if (lead) return [{ text: text.slice(lead[0].length), within, done: /^(?:called|named)$/.test(lead[1]) }];
      const first = text.split(' ', 1)[0];
      if (places.has(first) && text.length > first.length) return [{ text: text.slice(first.length + 1), within: [...within, first] }];
      return [];
    });
  }
  return list;
}

// How well a file fits: 0 is the exact words, higher is looser, -1 is not it.
function rankOf(ways, name, fullPath) {
  const parts = fullPath.replace(/\\/g, '/').split('/').filter(Boolean);
  const folders = parts.slice(0, -1);
  const fits = (text, same) => {
    if (!/[\\/]/.test(text)) return same(text) === same(name);
    // Whole folder names: "docs/a.pdf" is not in "old-docs".
    const asked = text.replace(/\\/g, '/').split('/').filter(Boolean);
    return asked.length <= parts.length && asked.every((part, i) => same(part) === same(parts[parts.length - asked.length + i]));
  };
  const inPlace = (within) => within.every((word) => folders.some((folder) => folder === word));
  for (const [index, { text, within }] of ways.entries()) {
    if (!text || !inPlace(within)) continue;
    if (fits(text, (value) => value)) return index * 2;
    if (fits(text, spoken)) return index * 2 + 1;
  }
  return -1;
}

module.exports = { LATEST, tidy, wordsOf, hasFullName, readings, rankOf };
