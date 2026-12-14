// A file search has a time limit, so "nothing found" can mean "not found yet".
// A tester searched for a file that was there and was told it wasn't, with no
// way to see why. Every search now says when it stopped early, and leaves one
// line in the activity log.

// Searches return a plain list. `stoppedEarly` rides along on it, and is lost
// by filter() or slice(), so read it from the list the search gave back.
function markStopped(files, stoppedEarly) {
  if (stoppedEarly) files.stoppedEarly = true;
  return files;
}

// Added to the end of an answer. Empty when everything was checked.
function stoppedNote(stoppedEarly, found, what = 'folder') {
  if (!stoppedEarly) return '';
  return ` I ${what === 'document' ? 'stopped' : 'ran out of time'} before checking every ${what}, so ${found ? 'there may be more' : 'it could still be there'}.`;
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

module.exports = { markStopped, stoppedNote, logSearch };
