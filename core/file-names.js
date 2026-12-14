// Working out which file a request names.
//
// "Delete the file called my report.pdf" has a name in it with other words
// around it, and some of those words could be part of the name. So the request
// is read several ways, from the exact words to the loosest, and the first
// reading that matches a real file wins. Getting this wrong deletes the wrong
// file, so anything that can't be read this way is a question, not a guess.

const { looksLikeAFile } = require('./file-claims');
const { folderKey } = require('./known-folders');

const LATEST = /(?:^|\s)(?:latest|newest|most recent)(?=\s|$)/;
const LEAD = /^(called|named|the|my|our|a|an|this|that|just|only|file|folder|document|pdf|latest|newest|most recent)\s+(?=\S)/;
// Saying what it is. "File report.pdf" could as well be a name, so a file
// called that and one called "report.pdf" fit "the file report.pdf" equally,
// and neither wins.
const KIND = /^(?:file|folder|document|pdf)$/;
const TAIL = /\s+(?:file|folder|document|now|right now)$/;
const PLACE = /\s+(?:in|inside|from|on)\s+(?:the\s+|my\s+)?([^\\/]+?)(?:\s+folder)?$/;
// "main.rs", "project.v2", "app.001", but not "3.5", "10.30am" or "*.txt".
const FULL_NAME = /[^\s.*]\.(?:[a-z]\w{0,11}|\d{3})$/;

// The same name can be stored with curly quotes, two spaces, or accents saved
// another way. Both sides are tidied alike, so those never matter.
function tidy(value) {
  return String(value || '').normalize('NFC').toLowerCase()
    .replace(/["“”`]/g, '').replace(/[‘’]/g, "'")
    .replace(/(^|\s)'([^']+)'(?=\s|$)/g, '$1$2')
    .replace(/\s+/g, ' ').trim();
}

// Nobody says "underscore" out loud.
function spoken(text) {
  return text.replace(/[\s_-]+/g, ' ');
}

// The words of a request, without the brackets and commas around them.
function wordsOf(text) {
  return text.split(' ').map((word) => word.replace(/^[([]+|[)\],;:]+$/g, '')).filter(Boolean);
}

// "report.pdf from my downloads folder" -> ["report.pdf", "downloads"].
function splitPlace(said) {
  const bare = said.replace(TAIL, '');
  const place = bare.match(PLACE);
  return place ? [bare.slice(0, place.index).replace(TAIL, ''), place[1]] : [bare, ''];
}

// The place a request names, either way it can be said.
function placeIn(said) {
  return splitPlace(said)[1] || (said.match(/(?:^|\s)([^\\/\s]+)[\\/]/) || [])[1] || '';
}

// An ending we know counts anywhere. Any other dotted word only where a name
// ends: "dr.smith notes" and "amazon.com receipt" are not full names.
function hasFullName(text) {
  return wordsOf(text).some(looksLikeAFile) || FULL_NAME.test(wordsOf(splitPlace(text)[0]).pop() || '');
}

// Every way to read `said`, best first. `within` holds the places the file has
// to be in. `workspaces` are workspace names: they say where to look.
function readings(said, workspaces = []) {
  const list = [];
  const ways = [{ text: said, within: [] }];
  // "from downloads" and "now" come off the end before any word does in front.
  const bare = said.replace(TAIL, '');
  if (bare !== said) ways.push({ text: bare, within: [] });
  const [named, place] = splitPlace(said);
  if (place) ways.push({ text: named, within: [place] });
  const wrapped = said.match(/^\(([^()]+)\)$/);
  if (wrapped) ways.push({ text: wrapped[1], within: [] });
  let left = ways;
  while (left.length) {
    for (const way of left) {
      way.order ??= list.length;
      list.push(way);
    }
    left = left.flatMap(({ text, within, done, order }) => {
      if (done) return [];
      const lead = text.match(LEAD);
      // After "called", every word belongs to the name.
      if (lead) return [{ text: text.slice(lead[0].length), within, done: /^(?:called|named)$/.test(lead[1]), ...(order && KIND.test(lead[1]) ? { order } : {}) }];
      const workspace = workspaces.find((name) => text.startsWith(`${name} `));
      if (workspace) return [{ text: text.slice(workspace.length + 1), within: [...within, workspace] }];
      return [];
    });
  }
  return list;
}

// How well a file fits: 0 is the exact words, higher is looser, -1 is not it.
// `isIn` says whether the file, or the folder `up` levels above it, is in a place.
function rankOf(ways, name, fullPath, isIn = () => false) {
  const parts = fullPath.replace(/\\/g, '/').split('/').filter(Boolean);
  const fits = (text, same) => {
    if (!/[\\/]/.test(text)) return same(text) === same(name);
    // Whole folder names: "docs/a.pdf" is not in "old-docs".
    const asked = text.replace(/\\/g, '/').split('/').filter(Boolean);
    if (asked.length > parts.length || !asked.every((part, i) => same(part) === same(parts[parts.length - asked.length + i]))) return false;
    // "downloads/a.pdf" is the real Downloads, like "a.pdf from downloads".
    return asked.length < 2 || !folderKey(asked[0]) || isIn(asked[0], asked.length - 2);
  };
  for (const { text, within, order } of ways) {
    if (!text || !within.every((place) => isIn(place))) continue;
    if (fits(text, (value) => value)) return order * 2;
    if (fits(text, spoken)) return order * 2 + 1;
  }
  return -1;
}

module.exports = { LATEST, tidy, wordsOf, placeIn, hasFullName, readings, rankOf };
