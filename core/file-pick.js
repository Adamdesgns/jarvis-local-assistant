// JARVIS never reads a file the user did not pick. A tester asked for his
// "latest report", closed the list of guesses, and heard his medical history
// read aloud (0.20.5). A pick is one of two things: a click in the list, or
// saying the file's full name, ending included ("read budget.pdf").

// True when `text` contains the whole file name as its own words.
function namesFile(text, fileName) {
  const flat = (value) => String(value || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const name = flat(fileName);
  // No ending (or nothing before it) is too vague to count as a pick.
  if (!/[^.]\.[a-z0-9]+$/.test(name)) return false;
  const said = flat(text);
  for (let at = said.indexOf(name); at !== -1; at = said.indexOf(name, at + 1)) {
    const before = said[at - 1] || ' ';
    const after = said.slice(at + name.length);
    // "ical.pdf" is not named by "medical.pdf", nor "a.doc" by "a.docx".
    if (/[\s"'“”‘’\\/(:,]/.test(before) && !/^(?:[\p{L}\p{N}_-]|\.[\p{L}\p{N}])/u.test(after)) return true;
  }
  return false;
}

// True when `query` (what came after "read" or "summarize") IS the file's full
// name and nothing more: "read medical report.txt" does not ask for report.txt.
function asksForFile(query, fileName) {
  const flat = (value) => String(value || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const name = flat(fileName);
  if (!/[^.]\.[a-z0-9]+$/.test(name)) return false;
  const said = flat(query)
    .replace(/(?:[.!?,]+|\s+(?:please|for me))+$/, '')
    .replace(/^(?:(?:my|the|a|file|document|called|named)\s+)+/, '')
    .replace(/^["'“‘]+|["'”’]+$/g, '')
    .split(/[\\/]/).pop();
  return said === name;
}

const NOT_PICKED = 'The user has not picked this file, so it was not read. Do not describe its contents. Tell the user which file names you found and ask them to say "read" and the full name of the one they want.';

// The brain's tools for one request: read_file only opens a file the user's
// own message names. Without this the brain could search, guess and read.
function onlyPickedFiles(registry, userText) {
  return (registry || []).map((tool) => (tool.name !== 'read_file' ? tool : {
    ...tool,
    execute: async (args) => {
      const fileName = String((args && args.path) || '').split(/[\\/]/).pop();
      if (!namesFile(userText, fileName)) return { ok: false, error: NOT_PICKED };
      return tool.execute(args);
    }
  }));
}

module.exports = { namesFile, asksForFile, onlyPickedFiles };
