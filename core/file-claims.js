// The brain may only name files that really exist. Asked to find photos, a
// tester's local model answered "I found vacation_photos.zip,
// family_reunion.jpg and dog_pics.png"; none of them were on his PC. Telling
// the model not to invent things was already in its instructions, so the
// answer is now checked against what the tools returned.
//
// It has to be just as careful the other way: an answer thrown out for no
// reason is as bad as a made-up one. So it only judges answers that are about
// the user's own files, and skips names the answer isn't claiming to have seen
// ("I couldn't find taxes.pdf", "want me to make list.txt?", a web link).

const ENDINGS = 'pdf|docx?|xlsx?|pptx?|csv|txt|md|rtf|odt|json|log|xml|ya?ml|html?|css|jsx?|tsx?|py|ps1|bat|cmd|ini|zip|7z|rar|tar|gz|jpe?g|png|gif|webp|svg|bmp|tiff?|heic|raw|psd|dwg|dxf|mp3|mp4|m4a|ogg|wav|flac|mov|avi|mkv|webm|exe|msi|iso|eml|epub';
const ENDS_LIKE_A_FILE = new RegExp(`\\.(?:${ENDINGS})$`, 'iu');
// The last unbroken word of a name: "Trip Report.txt" is checked as
// "report.txt". Taking whole words first keeps this quick on any text.
const WORD = /[\p{L}\p{N}_.()-]+/gu;
const LINK = /\b(?:https?:\/\/|www\.)\S+|\b[\w-]+\.(?:com|org|net|io|gov|edu|dev)\/\S*/gi;
// Parts of Windows, which help with the PC is full of ("restart explorer.exe").
const WINDOWS_PARTS = /\.(?:exe|msi|bat|cmd|ps1|ini|log)$/i;
// Products that only look like files.
const NOT_FILES = /^(?:node|next|nuxt|vue|react|three|d3|express|pdf|p5|chart|moment|socket|discord)\.js$/i;

const FILE_TOOLS = new Set(['search_files', 'read_file', 'list_folder']);
const ABOUT_FILES = /\b(?:files?|folders?|director(?:y|ies)|downloads?|documents?|desktop|pictures?|photos?|images?|screenshots?|videos?|pdfs?|invoices?|receipts?|spreadsheets?|resumes?|drawings?|search_files|list_folder)\b/i;
// The user's own files, rather than files in general.
const THEIR_FILES = /\bmy\b|\bsearch_files\b|^\s*(?:find|search|look for)\b|\b(?:downloads|documents|desktop|pictures) folder\b|\b(?:do|did) I (?:have|download|save)\b|\bon (?:this|the) (?:pc|computer)\b/i;
const HOW_TO = /\bhow (?:do|does|can|could|would|should|to)\b|\bexample\b|\b(?:write|code|build|make|create)\b.*\b(?:page|site|script|program|app|code|function|batch|macro)\b|\bname for\b|\b(?:rename|suggest)\b/i;
// The answer says it looked: "I found", "you have 2", "in your Downloads".
const SAW_THEM = /\bI(?:['’]ve| have)? (?:found|see|located)\b|\bwhat I (?:see|found)\b|\byou(?:['’]ve got| have) (?:got )?(?:\d+|an?|one|two|three|four|five|several|some|these|the following)\b|\b(?:in|on|from) your (?:downloads|documents|desktop|pictures|computer|pc)\b|\byour (?:files|photos|pictures|documents|downloads) (?:are|include)\b/i;
const FOUND_SOME = /\bI(?:['’]ve| have)? found (?:\d+|an?|one|two|three|four|five|several|some|these|the following) (?:[\w-]+ ){0,2}files?\b/i;
// Not a claim that the file is there.
const NOT_THERE = /\b(?:no|not|nothing|none|never|cannot|without|unable|failed|missing|zero)\b|n['’]t\b/i;
const AN_OFFER = /\b(?:want me to|would you like me to|shall I|should I|I can (?:make|create|save|name|call)|could be called)\b/i;
const SUGGESTED = /\b(?:rename|renam(?:ed|ing)|save|call|name)\b[^\n]{0,60}(?:\bto|\bas|\bit|\bsomething like)\s*[`"“]?$/i;

const UNSURE = 'I can’t confirm the files I was about to name, so I’m leaving them out. Say “list my Downloads folder” or “find” and a word from the name, and I’ll check for real.';

// "pagehash.txt" does, "next.js" and "3.5" don't.
function looksLikeAFile(word) {
  return /[^\s.*]\.\w+$/u.test(word) && ENDS_LIKE_A_FILE.test(word) && !NOT_FILES.test(word);
}

function aboutFiles(text) {
  return ABOUT_FILES.test(String(text || ''));
}

function isFileTool(name) {
  return FILE_TOOLS.has(name);
}

// Every file name the answer says is there.
function namesIn(answer) {
  const names = [];
  for (const clause of String(answer || '').replace(LINK, ' ').split(/[.!?]\s|\n|;|:\s|,?\s+(?:but|however|though|although)\b|,\s+the (?:closest|nearest)\b/)) {
    if (NOT_THERE.test(clause) || AN_OFFER.test(clause)) continue;
    for (const match of clause.matchAll(WORD)) {
      const name = match[0].replace(/^[.()-]+|[.()-]+$/g, '');
      if (!ENDS_LIKE_A_FILE.test(name) || NOT_FILES.test(name)) continue;
      if (SUGGESTED.test(clause.slice(Math.max(0, match.index - 80), match.index))) continue;
      names.push(name.toLowerCase());
    }
  }
  return [...new Set(names)];
}

function parsed(message) {
  try { return JSON.parse(message.content); } catch { return null; }
}

// What the brain was really told: the user's words, its own checked replies,
// and tool results that worked. A failed tool call proves nothing, and its
// error text can repeat the very path the model made up.
function evidenceFrom(messages) {
  return (messages || []).map((message) => {
    if (message.role === 'tool' && parsed(message)?.ok === false) return '';
    // A reply that called tools is the model's plan, not a fact.
    if (message.role === 'assistant' && Array.isArray(message.toolCalls)) return '';
    // Tool results are JSON: a new line in a file arrives as \n.
    return String(message.content || '').replace(/\\[nrt]/g, ' ');
  }).join('\n').toLowerCase();
}

// "data.jpg" is no proof of "a.jpg", nor "notes.docx" of "notes.doc".
function backedUp(name, evidence) {
  for (let at = evidence.indexOf(name); at >= 0; at = evidence.indexOf(name, at + 1)) {
    const starts = at === 0 || !/[\p{L}\p{N}_]/u.test(evidence[at - 1]);
    if (starts && !/^\.?[\p{L}\p{N}_]/u.test(evidence.slice(at + name.length, at + name.length + 3))) return true;
  }
  return false;
}

// The answer, or the honest line in its place.
function checkedAnswer({ answer, userText, messages, usedTools }) {
  const asked = String(userText || '');
  const looked = (usedTools || []).some(isFileTool);
  if (!looked && !aboutFiles(asked)) return answer;

  // A file that was opened may mention any other file it likes.
  const opened = (messages || []).some((message) => message.role === 'tool' && message.name === 'read_file' && parsed(message)?.ok === true);
  const strict = looked ? !opened : THEIR_FILES.test(asked) && !HOW_TO.test(asked);
  const saysItLooked = SAW_THEM.test(String(answer || ''));
  if (!strict && !saysItLooked) return answer;

  const names = namesIn(answer).filter((name) => looked || saysItLooked || !WINDOWS_PARTS.test(name));
  const evidence = evidenceFrom(messages);
  if (names.some((name) => !backedUp(name, evidence))) return UNSURE;
  // "I found 3 files", having never looked.
  const listedBefore = (messages || []).some((message) => message.role === 'assistant' && namesIn(message.content).length);
  if (!looked && !names.length && !listedBefore && FOUND_SOME.test(String(answer || ''))) return UNSURE;
  return answer;
}

// An answer read off the web, which can't know what is on this PC. A page can
// say "you have evil.pdf in your Downloads", and the brain may repeat it. Only
// that kind of claim is refused: "you need f1040.pdf from irs.gov" and "run the
// installer on your PC" are fine.
const FOLDERS_HERE = '(?:downloads?|documents|desktop|pictures|photos|files|folders?)';
const IN_A_PLACE_HERE = new RegExp(`\\b(?:in|on|from) (?:(?:your|this|the) (?:${FOLDERS_HERE}|pc|computer|laptop|(?:hard )?drive)|downloads|documents|desktop)\\b|\\b[a-z]:\\\\`, 'i');
const IS_THERE = /\b(?:is|are|was|were|has|have(?! to)|got|found|see|saw|located|noticed|detected|sitting|exists?|stored)\b/i;
const I_SAW = /\bI(?:['’]ve| have| can| also)* (?:found|see|saw|located|noticed|detected)\b/i;
const YOU_HAVE = /\byou(?:['’]ve| have| already| also)* (?:have|got|downloaded|saved|opened|own)\b(?! to\b)|\byou have(?! to\b)/i;
const ON_A_SITE = /\b(?:online|web ?sites?|web ?page|[\w-]+\.(?:com|org|gov|net|edu|io))\b/i;
const FOLDER_HOLDS = new RegExp(`\\byour ${FOLDERS_HERE}(?: folder)? (?:has|have|holds?|contains?|includes?)\\b`, 'i');
const INFECTED = /\b(?:infected|virus(?:es)?|malware|trojans?|spyware|hacked)\b/i;
const YOUR_PC = /\b(?:your|this) (?:pc|computer|laptop|system|device|hard drive)\b/i;
const ASKS_WHATS_HERE = new RegExp(`\\b(?:in|on) (?:my|this|the) (?:${FOLDERS_HERE}|pc|computer|laptop|(?:hard )?drive)\\b|\\b(?:do|did|have) I (?:already )?(?:have|got|get|download|downloaded|save|saved|own)\\b(?! to\\b)`, 'i');
const MAYBE = /\b(?:if|when|once|after|unless|may|might|could)\b/i;
const NOT_FROM_HERE = 'The web can’t tell me what’s on this PC, so I left that answer out.';

function saysItIsHere(sentence) {
  if (MAYBE.test(sentence)) return false;
  const place = IN_A_PLACE_HERE.test(sentence);
  if (FOLDER_HOLDS.test(sentence) || (I_SAW.test(sentence) && place)) return true;
  if (INFECTED.test(sentence) && YOUR_PC.test(sentence) && IS_THERE.test(sentence)) return true;
  if (!namesIn(sentence).length) return false;
  return (place && IS_THERE.test(sentence)) || ((I_SAW.test(sentence) || YOU_HAVE.test(sentence)) && !ON_A_SITE.test(sentence));
}

function checkedWebAnswer(answer, userText) {
  if (ASKS_WHATS_HERE.test(userText) && namesIn(answer).length) return NOT_FROM_HERE;
  return String(answer || '').split(/(?<=[.!?])\s+|\n/).some(saysItIsHere) ? NOT_FROM_HERE : answer;
}

module.exports = { aboutFiles, isFileTool, looksLikeAFile, checkedAnswer, checkedWebAnswer, UNSURE };
