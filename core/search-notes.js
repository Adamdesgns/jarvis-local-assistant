// A file search has a time limit, so "nothing found" can mean "not found yet".
// A tester searched for a file that was there and was told it wasn't, with no
// way to see why. Every search now says when it stopped early, and leaves one
// line in the activity log.

// "latest" as a word of its own. In "latest-report.pdf" it is part of the name.
const LATEST = /(?:^|\s)(?:latest|newest|most recent)(?=\s|$)/;

// Searches return a plain list, with these facts riding along on it. They are
// lost by filter() or slice(), so read them from the list the search gave back.
//   stoppedEarly  not everything was checked
//   fullName      a whole file name was asked for, like "report.pdf"
//   otherEnding   nothing had that ending; these have the same name with another
function markStopped(files, stoppedEarly) {
  if (stoppedEarly) files.stoppedEarly = true;
  return files;
}

// Added to the end of an answer. Empty when everything was checked.
function stoppedNote(stoppedEarly, found, what = 'folder') {
  if (!stoppedEarly) return '';
  return ` I ${what === 'document' ? 'stopped' : 'ran out of time'} before checking every ${what}, so ${found ? 'there may be more' : 'it could still be there'}.`;
}

// Delete, move, copy and rename act at once, so they need the file that was
// asked for, not the closest thing found. After a full search, a full file
// name must match. After one that stopped early, the words must be the name
// exactly as said: anything looser may have a better match not yet reached.
function onlyAGuess(files) {
  if (!files.length) return false;
  if (files.stoppedEarly) return !files[0].asSaid;
  return Boolean(files.fullName) && !files[0].exactName;
}

// The activity list shows only `command`, so the facts go there.
function logSearch(log, { query, roots, found, more, checked, what = 'folder', stoppedEarly }) {
  const matches = `${more ? `more than ${found}` : found} ${found === 1 && !more ? 'match' : 'matches'}`;
  log?.write?.({
    type: 'file-search',
    command: `Searched for “${String(query || '').slice(0, 120)}”: ${matches} in ${checked} ${what}${checked === 1 ? '' : 's'}${stoppedEarly ? ', stopped early' : ''}`,
    response: roots.length ? `Looked in ${roots.join(', ')}` : 'No approved folders to look in.',
    source: 'files'
  });
}

module.exports = { LATEST, markStopped, stoppedNote, onlyAGuess, logSearch };
