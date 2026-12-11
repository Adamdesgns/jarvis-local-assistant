// "What's in my Downloads folder?" and "Where is my Downloads folder?" are
// questions about this PC, so Local Core answers them itself. They used to
// reach the brain, which had no way to list a folder and made files up.
//
// Returns { kind: 'list' | 'where', name } or null. The name is whatever was
// said; DocumentService.findPlace decides whether it is a real place, and the
// router carries on as normal when it is not ("what's in a margarita").
const LEAD = /^(?:(?:hey\s+)?jarvis[,\s]+)?(?:(?:can|could|would)\s+you\s+)?(?:(?:tell\s+me|identify)\s+|show\s+me\s+(?=where|what))?/i;

const WHERE = [
  /^where(?:'s|’s|\s+is|\s+are)\s+(.+?)(?:\s+(?:is|are))?(?:\s+(?:located|kept|stored))?$/i,
  /^where\s+(.+?)\s+(?:is|are)(?:\s+(?:located|kept|stored))?$/i,
  /^(?:what(?:'s|’s|\s+is)\s+)?(?:the\s+)?(?:path|location)\s+(?:to|of|for)\s+(.+)$/i,
  /^locate\s+(.+)$/i
];

const LIST = [
  /^(?:list|show)\s+(?:me\s+)?(?:(?:all|everything)\s+)?(?:(?:of\s+)?(?:the|my)\s+)?(?:(?:files|folders|items|contents|stuff)(?:\s+and\s+(?:files|folders))?\s+)?(?:in|inside|of|on)\s+(.+)$/i,
  /^(?:list\s+|show\s+(?:me\s+)?)?what(?:'s|’s|\s+is|\s+files\s+are|\s+files\s+do\s+i\s+have|\s+do\s+i\s+have)\s+(?:in|inside|on)\s+(.+)$/i,
  /^(?:list|show)\s+(?:me\s+)?(.+)$/i
];

function parseFolderRequest(text) {
  const asked = String(text || '').trim().replace(LEAD, '');
  for (const [kind, shapes] of [['where', WHERE], ['list', LIST]]) {
    for (const shape of shapes) {
      const match = asked.match(shape);
      if (match) return { kind, name: match[1].trim() };
    }
  }
  return null;
}

// "search_files photos": the brain's own name for its search tool, which a
// tester was told to type. It means "find files called photos".
function parseSearchRequest(text) {
  const match = String(text || '').trim().match(/^search[_\s]files(?:\s+for)?\s*[:,]?\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

module.exports = { parseFolderRequest, parseSearchRequest };
