// Who should answer? Start a request with one of these and JARVIS keeps it
// there:
//   "local: ..."   Local Core only. Never reaches Ollama or the cloud.
//   "ollama: ..."  Straight to Ollama, skipping Local Core.
//   "cloud: ..."   Straight to the Cloud Brain, if Brain Mode allows it.
//
// Speech-to-text punctuates as it likes, and a "local:" that isn't recognized
// goes to an AI. So this is generous about what counts.
//
// Dual export like workspaces.js: node:test and the router require it; the
// renderer loads it as a classic <script> and reads window.BrainWords.
(function () {
  const JUNK = '[\\s"\'“”‘’,.!?…:：;–—-]';

  // What comes before the word: "Hey Jarvis," (or whatever he is called),
  // "okay so", "please", an opening quote.
  function leadFor(name) {
    const called = String(name || '').trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const words = ['hey', 'hi', 'hello', 'yo', 'okay', 'ok', 'alright', 'all right', 'so', 'um', 'uh', 'well', 'please', 'jarvis', called].filter(Boolean).join('|');
    return new RegExp(`^(?:${JUNK}*(?:${words})(?=${JUNK}))*${JUNK}*`, 'i');
  }
  const OPENING = new RegExp(`^${JUNK}*`);

  // After the word: ":", or anything speech-to-text might put in its place.
  const SEP = '(?:\\s*(?:[:：,.;!?…]+|[-–—]+(?=\\s)|—|\\bcolon\\b)\\s*)';
  // "Local find my invoice": nobody says the colon out loud.
  const LOCAL_JOB = '(?:find\\b|(?:list|show|open|where|what|remind|remember|search|move|copy|rename|delete|read)(?:[\'’]s)?\\s+(?:my|the|me|that|is|are|for|in)\\b)';
  const rule = (...shapes) => new RegExp(`^(?:${shapes.join('|')})(.+)$`, 'is');
  const RULES = [
    ['local', rule(`(?:(?:ask|use)\\s+(?:the\\s+)?)?local\\s+(?:core|only)(?:\\s+only)?(?:\\s+to\\b)?(?:${SEP}|\\s+)`, `(?:use\\s+)?local${SEP}`, `local\\s+(?=${LOCAL_JOB})`)],
    ['ollama', rule(`ask\\s+ollama(?:\\s+to\\b)?(?:${SEP}|\\s+)`, `use\\s+ollama(?:\\s+to\\s+|${SEP})`, `ollama${SEP}`)],
    ['cloud', rule(`ask\\s+(?:the\\s+)?cloud(?:\\s+brain)?(?:\\s+to\\b)?(?:${SEP}|\\s+)`, `use\\s+(?:the\\s+)?cloud(?:\\s+brain)?(?:\\s+to\\s+|${SEP})`, `cloud${SEP}`)]
  ];
  const ASKS_FOR_LIST = /^(?:(?:what|which)\s+(?:things\s+)?(?:can|does|will)\s+(?:the\s+)?local\s+core\s+(?:do|handle)|(?:list|show)(?:\s+me)?(?:\s+the)?\s+local\s+core(?:\s+(?:functions|commands))?|(?:what\s+are\s+)?(?:the\s+)?local\s+core\s+(?:functions|commands|help|list))$/i;

  function asksForLocalList(text, name) {
    return ASKS_FOR_LIST.test(String(text || '').trim().replace(leadFor(name), '').replace(/[?.!]+$/, ''));
  }

  function parse(text, name) {
    const said = String(text || '').trim();
    if (asksForLocalList(said, name)) return { brain: null, text: said };
    // Both ways, in case he has been named one of these words.
    for (const bare of [said.replace(OPENING, ''), said.replace(leadFor(name), '')]) {
      for (const [brain, shape] of RULES) {
        const match = bare.match(shape);
        if (match) return { brain, text: (/^["'“‘]/.test(said) ? match[1].replace(/["'”’]+$/, '') : match[1]).trim() };
      }
    }
    return { brain: null, text: said };
  }

  // Who answered, for the activity lists. Everything that is not a brain is
  // Local Core, with the part of it that did the work.
  const BRAINS = { ollama: 'Ollama', 'ollama-vision': 'Ollama', anthropic: 'Claude (cloud)', openai: 'OpenAI (cloud)', 'cloud-core': 'Cloud Brain', claude: 'Claude Code' };
  function answeredBy(item) {
    const { source, brain } = item || {};
    if (brain && BRAINS[brain] && brain !== source) return `Local Core · ${source} + ${BRAINS[brain]}`;
    if (BRAINS[source]) return BRAINS[source];
    return !source || source === 'local-core' || source === 'local' ? 'Local Core' : `Local Core · ${source}`;
  }

  const api = { parse, asksForLocalList, answeredBy };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.BrainWords = api;
})();
