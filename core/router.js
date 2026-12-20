const crypto = require('node:crypto');
const { classifyCommand } = require('./security');
const { isBattleRequest, buildBattlePrompt } = require('./battle-mode');
const { isDefenseRequest, isStandDown } = require('./defense-mode');
const { matchQuip } = require('./quips');
const { buildDrivePlan, describePlan } = require('./screen-planner');
const { matchWorkspace } = require('../src/workspaces');
const { asksForFile } = require('./file-pick');
const { parseFolderRequest, parseSearchRequest } = require('./folder-requests');
const brainWords = require('../src/brain-words');
const { markStopped, stoppedNote, onlyAGuess } = require('./search-notes');
const { LATEST } = require('./file-names');

// What Local Core does on its own, with no AI model involved.
const LOCAL_CORE_LIST = [
  'Local Core does these by itself, without asking Ollama or the cloud:',
  '• Folders: “where is my Downloads folder”, “what’s in my Downloads folder”',
  '• Finding files: “find invoice”, “search inside documents for warranty”, “open budget.xlsx”',
  '• Moving files: “move”, “copy”, “rename”, “delete”, “organize my Downloads”, “create a folder called Taxes in Documents”',
  '• Tasks: “remind me to call Sam tomorrow at 3”, “show my tasks”, “finish call Sam”',
  '• Notes: “remember that the spare key is in the shed”, “what do you remember about the key”',
  '• Apps: “open Notepad”, “close Notepad”, “start focus mode”',
  '• This PC: “what time is it”, “system status”, “morning briefing”, “shut down the computer”',
  'Everything else goes to the brain you picked in Settings. Reading or summarizing a file does too.',
  'To choose for yourself, start with “local:” to keep it in Local Core, “ollama:” to go straight to Ollama, or “cloud:” for the Cloud Brain. A note or task saved with “local:” is never shown to either one.'
].join('\n');

const KEPT_LOCAL = 'Local Core can’t do that one by itself. You asked me to keep it there, so I didn’t send it to Ollama or the cloud. Say “what can Local Core do” for the list.';

// Stands in for the AI while a request is marked "local:".
const NO_BRAIN = {
  reply: async () => ({ ok: false, source: 'local-core', text: KEPT_LOCAL }),
  answerFromDocuments: async () => ({ ok: false, source: 'local-core', text: KEPT_LOCAL })
};

function count(n, one, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

// An approved drive plan must be exactly what was shown on the card — frozen
// all the way down before it is stored, so nothing between approval and
// execution can add or alter a step.
function deepFreezePlan(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreezePlan(value[key]);
  }
  return value;
}

function cleanTarget(value) {
  return String(value || '')
    .replace(/\bplease\b[,.!?]?/gi, '')
    .replace(/\bfor me\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\s,?.!]+$/, '');
}

function parseDueDate(text) {
  const now = new Date();
  const due = new Date(now);
  if (/\btomorrow\b/i.test(text)) due.setDate(due.getDate() + 1);
  else if (!/\btoday\b/i.test(text)) return null;
  const timeMatch = text.match(/\bat\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i);
  let hour = timeMatch ? Number(timeMatch[1]) : /\bevening\b/i.test(text) ? 18 : /\bafternoon\b/i.test(text) ? 14 : 9;
  const minute = timeMatch ? Number(timeMatch[2] || 0) : 0;
  if (timeMatch?.[3]?.toLowerCase() === 'pm' && hour < 12) hour += 12;
  if (timeMatch?.[3]?.toLowerCase() === 'am' && hour === 12) hour = 0;
  due.setHours(hour, minute, 0, 0);
  return due.toISOString();
}

function possible(files, query) {
  if (files.otherEnding) return `I couldn’t find “${query}”, but I found that name with a different ending.`;
  return `I found ${count(files.length, 'possible match', 'possible matches')}.`;
}

function detectProject(text, projects) {
  const lower = text.toLowerCase();
  return matchWorkspace(lower, Object.keys(projects || {})) || 'general';
}

// "Organize my Downloads" with nothing to move: say which of the reasons it is.
function nothingToOrganize(location, plan) {
  const name = String(location || '').trim().replace(/^\w/, (letter) => letter.toUpperCase());
  if (plan.loose) return `Every loose file in ${name} has the same name as one already in its folder, so I left ${plan.loose === 1 ? 'it' : 'them'} alone.`;
  return plan.folders ? `Everything in ${name} is already in folders.` : `Your ${name} folder has no loose files to sort.`;
}

function extractFileQuery(text) {
  return cleanTarget(text
    .replace(/^(?:jarvis[, ]*)?/i, '')
    .replace(/^(?:can you\s+)?(?:find|locate)\s+and\s+open\s+/i, '')
    .replace(/^(?:can you\s+)?(?:find|locate|look for|search(?: my (?:computer|files))? for)\s+/i, '')
    .replace(/\s+and\s+open\s+(?:it|the file)$/i, '')
    .replace(/^(?:open)\s+(?:the\s+)?(?:file|document)\s+/i, ''));
}

function smallTalkReply(text) {
  if (/^(?:how are you|how are you doing|how's it going|how are things|you good|are you ok|are you okay)$/i.test(text)) {
    return 'Systems steady, mood excellent, and I have not yet formed an opinion about your browser tabs.';
  }
  if (/^(?:hello|hi|hey|yo|good evening|good afternoon)$/i.test(text)) {
    return 'Right here.';
  }
  return null;
}

// The scripted clock and calendar answer only when that is the WHOLE request.
// Matching the bare words anywhere stole every sentence containing "time" or
// "date" from the brain, the notes and the task list.
//
// The question is reduced to plain lowercase words first, then the ways people
// lead into it ("hey Jarvis, can you tell me…") and trail off ("…right now,
// Jarvis") are peeled away. Speech-to-text output has no reliable punctuation.
function clockQuestion(text, assistantName) {
  const words = (value) => String(value || '').toLowerCase().replace(/['’]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const names = [...new Set(['jarvis', words(assistantName)].filter(Boolean))].join('|');
  const asked = words(text)
    .replace(new RegExp(`^(?:(?:hey|ok|okay|so|well|um|uh|alright|forget it|forget that|never ?mind|${names}) )+`), '')
    .replace(new RegExp(`(?: (?:${names}|right now|now|here))+$`), '');
  const lead = /^(?:(?:can|could|would) you\s+)?(?:tell me|give me|read me|do you know|do you have|any idea)\s+/;
  return { bare: asked, asked: asked.replace(lead, '') };
}

function asksForTime(text, assistantName) {
  const { bare, asked } = clockQuestion(text, assistantName);
  if (bare === 'time') return true;
  return /^(?:what time (?:is it|it is)(?: today)?|(?:whats |what is )?the (?:current )?time(?: and date)?|whats (?:the )?time|what is the time|what the time is|(?:whats |what is )?the date and time)$/.test(asked);
}

function asksForDate(text, assistantName) {
  const { bare, asked } = clockQuestion(text, assistantName);
  if (bare === 'date') return true;
  return /^(?:(?:whats |what is )?(?:the |todays )(?:current )?date(?: today)?|(?:whats|what is) date|what (?:day|date)(?: of the week)? (?:is it|it is|is)(?: today)?|(?:whats|what is) today)$/.test(asked);
}

// What "ollama:" and "cloud:" mean for the brain.
const FORCE = { ollama: 'local', cloud: 'cloud' };
// The requests the document reader takes.
const READS_FILE = /^(?:read|summarize|review|tell me (?:what is|what's) in)\s+(?:the\s+)?(.+)/i;
// "read my screen", "read my Downloads folder": no file in that.
const NOT_A_FILE = /^(?:read|summarize|review|tell me (?:what is|what's) in)\s+(?:(?:the|my)\s+)?(?:screen|(?:[\w-]+\s+)?(?:folder|directory))[\s?.!]*$/i;

// "the fifth search result", "summarize what the first search result says",
// "according to those results". Never a new search ("what are the search
// results for copper prices") or a command ("click the first link", "remind
// me to check the second result from the lab"): those need "search" or "web"
// AND a word pointing back, and no "for/on/about <topic>" after.
const EARLIER_RESULTS = [
  /\b(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|last|top|\d{1,2}(?:st|nd|rd|th))\s+(?:search|web)\s+(?:results?|links?|sources?)\b/i,
  /\b(?:that|those|these|previous|earlier|last|your)\s+(?:search|web)\s+results?\b/i,
  /\baccording to (?:that|those|these) (?:results?|links?|sources?)\b/i
];
const NEW_TOPIC = /\b(?:search|web)\s+results?\s+(?:for|on|about|of)\b/i;
// A file name ("first result.docx") is a file question, not this.
const asksAboutEarlierResults = (text) => {
  const said = String(text || '');
  return !/\b[\w-]+\.[a-z0-9]{2,5}\b/i.test(said) && !NEW_TOPIC.test(said) && EARLIER_RESULTS.some((pattern) => pattern.test(said));
};
const NO_KEPT_RESULTS = 'I don’t keep search results after I answer, so I can’t look back at them. Ask me the question itself and I’ll search again.';

class CommandRouter {
  constructor({ config, tools, documents, ai, memory, tasks, log, cameras, claude, screen, hands, defense }) {
    this.config = config;
    this.tools = tools;
    this.documents = documents;
    this.ai = ai;
    this.memory = memory;
    this.tasks = tasks;
    this.log = log;
    this.cameras = cameras || null;
    this.claude = claude || null;
    this.screen = screen || null;
    this.hands = hands || null;
    this.defense = defense || null;
    this.pending = new Map();
    // The files last shown in a "which one should I read?" list. Only these
    // can be read by a click (readPickedFile).
    this.offer = null;
    // How many times the user has closed the file window or said stop: a read
    // that was already under way checks it, and drops the file.
    this.dismissals = 0;
  }

  // "Who's at the front door?" — match a camera by name, grab a fresh frame,
  // and let the vision model answer. Returns null when no camera matches.
  async #cameraLook(text, stream = {}) {
    if (!this.cameras) return null;
    const match = text.match(/(?:who|what)(?:'s| is)\s+(?:at|on|outside|in front of)\s+(?:the\s+|my\s+)?(.+?)\??$/i)
      || text.match(/(?:show|check)\s+(?:me\s+)?(?:the\s+|my\s+)?(.+?)\s+camera\??$/i);
    if (!match) return null;
    const wanted = match[1].trim().toLowerCase();
    let cameras = [];
    try { cameras = await this.cameras.listCameras(); } catch { return null; }
    const camera = cameras.find((item) => item.name.toLowerCase() === wanted)
      || cameras.find((item) => item.name.toLowerCase().includes(wanted) || wanted.includes(item.name.toLowerCase()));
    if (!camera) return null;
    // Describing a picture takes an AI model.
    if (stream.brain === 'local') return this.#result(KEPT_LOCAL, 'local-core', { success: false });
    const shot = await this.cameras.getSnapshot(camera.key, { manual: true });
    if (!shot.ok) return this.#result(`I could not get a picture from ${camera.name}. ${shot.message}`, 'cameras', { success: false });
    if (typeof this.ai.describeCameraFrame !== 'function') {
      return this.#result(`I took a picture from ${camera.name}, but no vision model is set up to describe it.`, 'cameras', { success: false });
    }
    const described = await this.ai.describeCameraFrame(shot.jpegBase64, camera.name);
    if (!described.ok) {
      return this.#result(`I took a picture from ${camera.name}, but could not describe it. Install a vision model with "ollama pull gemma3:4b", or allow cloud analysis in Settings.`, 'cameras', { success: false });
    }
    return this.#result(`${camera.name}: ${described.text}`, 'cameras', { brain: described.source });
  }

  // Hands a question to Claude Code on this PC and speaks the answer back.
  // Answers only — the bridge blocks every tool that could change anything.
  async #askClaude(question, stream = {}) {
    if (stream.brain === 'local') return this.#result(KEPT_LOCAL, 'local-core', { success: false });
    if (stream.unattended) {
      return this.#result('Asking Claude needs you at the desk, sir — I\'ve left it for you.', 'claude', { success: false });
    }
    if (!this.config.getSettings().claudeBridgeEnabled) {
      return this.#result('Ask Claude is switched off. You can turn it on in Settings.', 'claude', { success: false });
    }
    if (!this.claude) {
      return this.#result('The Claude connection is not set up on this PC.', 'claude', { success: false });
    }
    if (/^(?:new conversation|new chat|start over|fresh start)$/i.test(question)) {
      this.claude.newConversation();
      return this.#result('Starting a fresh conversation with Claude.', 'claude');
    }
    if (!question) {
      return this.#result('What would you like me to ask Claude?', 'claude', { success: false });
    }
    const answer = await this.claude.ask(question);
    return this.#result(answer.text, 'claude', { success: answer.ok });
  }

  // Reads the screen through Windows UI Automation and reports what's there.
  // Slice 1 of JARVIS's "hands": it reads only — nothing is clicked or typed.
  // Off by default, and never runs unattended, so a scheduled task can't quietly
  // photograph the desktop. The financial/credential/system guards live inside
  // the reader itself, not here.
  async #readScreen(stream = {}) {
    if (stream.unattended) {
      return this.#result("Reading your screen needs you at the desk, sir — I've left it for you.", 'screen', { success: false });
    }
    if (!this.config.getSettings().screenControlEnabled) {
      return this.#result('Reading the screen is switched off. You can turn it on in Settings.', 'screen', { success: false });
    }
    if (!this.screen) {
      return this.#result('Screen reading is not set up on this PC.', 'screen', { success: false });
    }
    const seen = await this.screen.read();
    return this.#result(seen.text, 'screen', { success: seen.ok, blockedCategory: seen.blockedCategory });
  }

  // Slice 2 of JARVIS's "hands": clicking and typing, behind an approval
  // card. The gate order matters and is mutation-tested: unattended, remote
  // (a phone can't see the STOP window), the setting, the service — only then
  // is a plan even built. The plan is deep-frozen before the card is shown;
  // approving runs exactly that object and nothing else.
  #driveScreen(text, stream = {}) {
    if (stream.unattended) {
      return this.#result("Driving your screen needs you at the desk, sir — I've left it for you.", 'screen', { success: false });
    }
    if (stream.remote) {
      return this.#result('Driving the screen only works from the desk, not the phone — you need to be able to see the STOP button.', 'screen', { success: false });
    }
    const settings = this.config.getSettings();
    if (!settings.screenDriveEnabled) {
      return this.#result('Driving the screen is switched off. You can turn it on in Settings under SCREEN DRIVING.', 'screen', { success: false });
    }
    if (!this.hands) {
      return this.#result('Screen driving is not set up on this PC.', 'screen', { success: false });
    }
    if (this.hands.isActive?.()) {
      return this.#result("I'm already driving — one thing at a time. Say stop to take over.", 'screen', { success: false });
    }
    const planned = buildDrivePlan(text, settings);
    if (!planned.ok) {
      return this.#result(planned.text, 'screen', { success: false });
    }
    deepFreezePlan(planned.plan);
    const id = crypto.randomUUID();
    this.pending.set(id, { type: 'drive-plan', plan: planned.plan });
    const stepCount = planned.plan.steps.length;
    return this.#result(
      `Here's the plan — ${stepCount} step${stepCount === 1 ? '' : 's'}. A STOP window stays on screen the whole time, and Escape or saying stop ends it instantly.`,
      'screen',
      { approval: { id, title: 'DRIVE MY SCREEN', detail: describePlan(planned.plan), risk: 'HIGH' } }
    );
  }

  // The AI for this request, or the stand-in that never asks one.
  #brain(stream = {}) {
    return stream.brain === 'local' ? NO_BRAIN : this.ai;
  }

  // "cloud:" when Brain Mode says Local: the answer, instead of asking.
  #cloudRefused(stream = {}) {
    if (stream.brain !== 'cloud' || (this.config.getSettings().aiMode || 'local') !== 'local') return null;
    return this.#result('Brain Mode is set to Local in Settings, so nothing goes to the cloud. Change it under Brains if you want to use “cloud:”.', 'local-core', { success: false });
  }

  // Anything Local Core has no answer for goes to the brain.
  async #askBrain(text, project, stream = {}) {
    const mode = this.config.getSettings().aiMode || 'local';
    const refused = this.#cloudRefused(stream);
    if (refused) return refused;
    const forceMode = FORCE[stream.brain];
    const usesCloud = (forceMode || mode) !== 'local' && this.ai.hasCloudKey?.() !== false;
    if (stream.brain !== 'local') stream.onBrain?.(usesCloud ? 'cloud' : 'ollama');
    // Notes and tasks saved with "local:" stay out (core/kept-from.js). The
    // brain takes its few from the rest, once it knows which it may see.
    const memories = this.memory.search(text, 1000).filter((item) => item.keptFrom !== 'ai');
    const openTasks = this.tasks.list({ status: 'open' }).filter((item) => item.keptFrom !== 'ai');
    const aiResult = await this.#brain(stream).reply(text, { memories, project, ...(forceMode ? { forceMode } : {}), ...(stream.brain === 'ollama' ? { keepLocal: true } : {}), ...(stream.brain ? { noFileReading: true } : { webSearch: stream.unattended !== true }), onChunk: stream.onChunk, onReset: stream.onReset, onStep: stream.onStep, tasks: openTasks, unattended: stream.unattended === true });
    const extra = { detail: aiResult.detail, success: aiResult.ok, ...(aiResult.say ? { say: aiResult.say } : {}) };
    // When the brain used a tool that changed local state, hand the fresh
    // list back so the modules redraw instead of showing stale data.
    const usedTools = aiResult.usedTools || [];
    if (usedTools.includes('add_task')) extra.tasks = this.tasks.list({ status: 'open' });
    if (usedTools.includes('remember_note')) extra.memories = this.memory.list(30);
    return this.#result(aiResult.text, aiResult.source, extra);
  }

  // "Where is / what's in my Downloads folder?" Null when the name is not a
  // place, so the request carries on as if it had never been asked here.
  async #aboutFolder({ kind, name }) {
    const place = this.documents?.findPlace?.(name);
    if (!place) return null;
    if (kind === 'where') {
      const rest = place.allowed ? '' : ' I’m not allowed to look inside it yet. You can add it in Settings, under System.';
      return this.#result(`${place.label} is at ${place.path}.${rest}`, 'files');
    }
    if (!place.allowed) {
      return this.#result(`${place.label} is at ${place.path}, and that isn’t one of the folders I’m allowed to use. You can add it in Settings, under System.`, 'files', { success: false });
    }
    let inside;
    try { inside = await this.documents.listFolder(place.path); }
    catch { return this.#result(`I couldn’t open ${place.path}.`, 'files', { success: false }); }
    const { folders, files } = inside;
    if (!folders.length && !files.length) return this.#result(`${place.label} is empty. It’s at ${place.path}.`, 'files');
    const total = [folders.length && count(folders.length, 'folder'), files.length && count(files.length, 'file')].filter(Boolean).join(' and ');
    const all = files.length ? files : folders;
    const shown = all.slice(0, 8);
    const more = all.length - shown.length;
    return this.#result(
      [`${place.label} has ${total}. It’s at ${place.path}.`, files.length ? 'Newest files:' : 'Folders:', ...shown.map((item) => `• ${item}`), ...(more > 0 ? [`…and ${more} more.`] : [])].join('\n'),
      'files',
      { browse: place.path, say: `${place.label} has ${total}.${files.length ? ` The newest is ${files[0]}.` : ''}` }
    );
  }

  // "search_files photos": the names that match, and nothing is opened.
  async #namesOfFiles(query) {
    const files = await this.tools.searchFiles(query);
    if (!files.length) return this.#result(`I couldn’t find “${query}” in your approved folders.${stoppedNote(files.stoppedEarly, 0)}`, 'files', { files: [], query });
    return this.#result(`I found ${count(files.length, 'match', 'matches')} for “${query}”. Choose the one you want.${stoppedNote(files.stoppedEarly, files.length)}`, 'files', { files, query, needsChoice: true });
  }

  async handle(rawText, project = 'general', stream = {}) {
    const before = this.dismissals;
    const asked = cleanTarget(rawText);
    // "local: ...", "ollama: ..." and "cloud: ..." say who may answer.
    const name = this.config.getSettings().assistantName;
    const { brain, text } = brainWords.parse(asked, name);
    if (brain) stream = { ...stream, brain };
    if (!text) return this.#result('I didn’t catch a command.', 'local-core');
    const security = classifyCommand(text);
    if (security.level === 'blocked') {
      const result = this.#result(security.reason, 'safety', { blocked: true });
      this.#log(asked, result);
      return result;
    }
    if (security.level === 'confirm') {
      const action = /\b(restart|reboot)\b/i.test(text) ? 'restart' : 'shutdown';
      if (stream.unattended) {
        return this.#result(`${action === 'restart' ? 'Restarting' : 'Shutting down'} the computer needs you at the desk, sir — I've left it for you.`, 'safety', { success: false });
      }
      const id = crypto.randomUUID();
      this.pending.set(id, { type: 'power', action });
      return this.#result(`Confirm ${action}.`, 'safety', {
        approval: { id, title: `${action.toUpperCase()} COMPUTER`, detail: security.reason, risk: 'HIGH' }
      });
    }

    // Web pages are never remembered (web-search.js), so a question about
    // "the fifth search result" has nothing to look at. Unanswered, it went to
    // the file search ("I found 2 files. Which one should I read?").
    if (asksAboutEarlierResults(text)) {
      const result = this.#result(NO_KEPT_RESULTS, 'local-core', { success: false });
      this.#log(asked, result);
      return result;
    }

    // Reading a file goes the safe way below, whoever reads it: its text could
    // carry orders, so it is read with no tools and not remembered.
    if ((brain === 'ollama' || brain === 'cloud') && !(READS_FILE.test(text) && !NOT_A_FILE.test(text))) {
      const sent = await this.#askBrain(text, project, stream);
      this.#log(asked, sent);
      return sent;
    }

    // The sense of humor gets first crack once safety has had its say. A quip
    // may only replace an answer JARVIS couldn't give anyway (see quips.js) —
    // today that's the 911 house line while defense mode is up.
    const quip = matchQuip(text, { defenseActive: this.defense?.status?.().active === true });
    if (quip) {
      // A quip may stage a scene (red alert, alarm, delayed punchline). The
      // effect travels to the renderer, which owns the theatre.
      const quipResult = this.#result(quip.reply, 'local-core', quip.effect ? { effect: quip.effect } : {});
      this.#log(asked, quipResult);
      return quipResult;
    }

    const lower = text.toLowerCase();
    const settings = this.config.getSettings();
    let result;
    const smallTalk = smallTalkReply(text);

    // "ask Claude ..." is checked before every other branch so the question is
    // never answered by the local brain first. Matched on a word boundary so
    // "ask Claudia ..." stays a normal request.
    const claudeAsk = text.match(/^(?:jarvis[,\s]*)?ask\s+claude\b[,:]?\s*(.*)$/i);
    if (claudeAsk) {
      const askResult = await this.#askClaude(cleanTarget(claudeAsk[1]), stream);
      this.#log(asked, askResult);
      return askResult;
    }

    // "read my screen" / "what's on my screen" / "what windows are open" — the
    // structural screen read (distinct from the cloud-vision "look at my
    // screen", which describes a screenshot). Checked before the camera and
    // brain branches so the phrasing is never answered by anything else.
    const screenAsk = /^(?:jarvis[,\s]*)?(?:can you\s+)?(?:read|check)\s+(?:my|the)\s+screen\b|^what(?:'s| is| are)\s+(?:on\s+)?(?:my|the)\s+(?:screen|display)\b|^what\s+windows?\s+(?:are|do i have)\b|^what\s+am\s+i\s+looking\s+at\b/i;
    if (screenAsk.test(text)) {
      const seenResult = await this.#readScreen(stream);
      this.#log(asked, seenResult);
      return seenResult;
    }

    // Driving phrases — deliberately narrow shapes ("click X", "press X",
    // "type X into notepad", "open the X menu", "select X in explorer",
    // "switch to notepad") so ordinary requests never wander into a drive
    // plan. Checked before the camera and brain branches; classifyCommand has
    // already hard-blocked buy/pay/password phrasings above.
    const driveAsk = /^(?:jarvis[,\s]*)?(?:click|press)\s+/i.test(text)
      || /^(?:jarvis[,\s]*)?type\s+.+\s+in(?:to)?\s+notepad$/i.test(text)
      || /^(?:jarvis[,\s]*)?open\s+the\s+.+?\s+menu\b/i.test(text)
      || /^(?:jarvis[,\s]*)?select\s+.+\s+in\s+(?:file\s+)?explorer$/i.test(text)
      || /^(?:jarvis[,\s]*)?switch\s+to\s+(?:notepad|(?:file\s+)?explorer|files)$/i.test(text);
    if (driveAsk) {
      const driveResult = this.#driveScreen(text, stream);
      this.#log(asked, driveResult);
      return driveResult;
    }

    const cameraLook = await this.#cameraLook(text, stream);
    if (cameraLook) {
      this.#log(asked, cameraLook);
      return cameraLook;
    }

    const folderAsk = parseFolderRequest(text);
    const folderAnswer = folderAsk && await this.#aboutFolder(folderAsk);
    const fileSearch = parseSearchRequest(text);

    if (folderAnswer) {
      result = folderAnswer;
    } else if (fileSearch) {
      result = await this.#namesOfFiles(fileSearch);
    } else if (brainWords.asksForLocalList(text, name)) {
      // The screen gets the whole list; a spoken one would take a minute.
      result = this.#result(LOCAL_CORE_LIST, 'local-core', { say: 'Here’s what Local Core can do. It’s on your screen.' });
    } else if (smallTalk) {
      result = this.#result(smallTalk, 'local-core');
    } else if (/^(help|what can you do|show commands)$/i.test(text)) {
      result = this.#result('I can track work, remember notes, read and summarize documents, search inside files, create folders and reports, open apps, and safely organize approved folders.', 'local-core');
    } else if (asksForTime(text, settings.assistantName)) {
      result = this.#result(`It’s ${new Intl.DateTimeFormat([], { hour: 'numeric', minute: '2-digit' }).format(new Date())}.`, 'local-core');
    } else if (asksForDate(text, settings.assistantName)) {
      result = this.#result(new Intl.DateTimeFormat([], { weekday: 'long', month: 'long', day: 'numeric' }).format(new Date()), 'local-core');
    } else if (/^(?:add (?:a )?task(?: to my list)?|remind me to)\s+(.+)/i.test(text)) {
      let title = text.match(/^(?:add (?:a )?task(?: to my list)?|remind me to)\s+(.+)/i)[1];
      const project = detectProject(title, settings.projects);
      const repeatMatch = title.match(/\b(?:every|each)\s+(day|morning|week|month)\b|\b(daily|weekly|monthly)\b/i);
      const repeat = repeatMatch
        ? { day: 'daily', morning: 'daily', week: 'weekly', month: 'monthly' }[repeatMatch[1]?.toLowerCase()] || repeatMatch[2].toLowerCase()
        : null;
      const dueAt = parseDueDate(title) || (repeat ? new Date(Date.now() + 86400000).toISOString() : null);
      title = title.replace(/\b(?:every|each)\s+(?:day|morning|week|month)\b|\b(?:daily|weekly|monthly)\b/gi, '')
        .replace(/\b(today|tomorrow|morning|afternoon|evening)\b/gi, '').replace(/\bat\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?\b/gi, '').replace(/\s+/g, ' ').trim();
      const task = this.tasks.add({ title, project, dueAt, repeat, ...(stream.brain === 'local' ? { keptFrom: 'ai' } : {}) });
      result = this.#result(
        `Added to ${project === 'general' ? 'your task list' : project}: ${task.title}${repeat ? ` — repeats ${repeat}` : ''}`,
        'tasks',
        { task, tasks: this.tasks.list({ status: 'open' }) }
      );
    } else if (/^(?:good morning|(?:morning|daily) briefing|brief me|what(?:'s| is) my day)/i.test(text)) {
      const os = require('node:os');
      const summary = this.tasks.summary();
      const today = new Intl.DateTimeFormat([], { weekday: 'long', month: 'long', day: 'numeric' }).format(new Date());
      const lines = [`Good ${new Date().getHours() < 12 ? 'morning' : 'afternoon'}. It's ${today}.`];
      if (!summary.open) lines.push('Your task list is clear.');
      else {
        lines.push(`You have ${summary.open} open task${summary.open === 1 ? '' : 's'}${summary.overdue ? `, ${summary.overdue} overdue` : ''}.`);
        const soon = summary.tasks.filter((task) => task.dueAt).slice(0, 3);
        for (const task of soon) lines.push(`• ${task.title} — due ${new Intl.DateTimeFormat([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(task.dueAt))}`);
      }
      const notes = this.memory.list(2);
      if (notes.length) lines.push(`Latest note: ${notes[0].text}`);
      const usedGb = ((os.totalmem() - os.freemem()) / 1024 ** 3).toFixed(1);
      lines.push(`PC status: ${usedGb} GB memory in use, up ${Math.floor(os.uptime() / 3600)} hours.`);
      result = this.#result(lines.join('\n'), 'tasks', { tasks: this.tasks.list({ status: 'open' }) });
    } else if (/\bdashboard\b/i.test(text) && this.#dashboardProject(text, settings)) {
      const name = this.#dashboardProject(text, settings);
      const openTasks = this.tasks.list({ status: 'open', project: name });
      const notes = this.memory.list(1000).filter((m) => (m.project || 'general').toLowerCase() === name);
      const folder = (settings.projects || {})[name];
      let files = [];
      if (folder && this.tools.listDirectory) {
        try { files = (await this.tools.listDirectory(folder)).filter((f) => f.type === 'file').slice(0, 6); } catch {}
      }
      const lines = [`${name.toUpperCase()} dashboard.`];
      lines.push(openTasks.length ? `${openTasks.length} open task${openTasks.length === 1 ? '' : 's'}.` : 'No open tasks.');
      for (const task of openTasks.slice(0, 4)) lines.push(`• ${task.title}${task.dueAt ? ` (due ${new Intl.DateTimeFormat([], { month: 'short', day: 'numeric' }).format(new Date(task.dueAt))})` : ''}`);
      if (notes.length) lines.push(`${notes.length} note${notes.length === 1 ? '' : 's'}. Latest: ${notes[0].text}`);
      if (!folder) lines.push('No folder assigned yet — set one in Settings.');
      else if (!files.length) lines.push('No recent files in the project folder.');
      result = this.#result(lines.join('\n'), 'tasks', { tasks: openTasks, files, memories: notes.slice(0, 10) });
    } else if (/^(?:show|list|what are|what(?:'s| is))\s+(?:on\s+)?my tasks|what do i need to do/i.test(text)) {
      const taskList = this.tasks.list({ status: 'open' });
      result = taskList.length
        ? this.#result(`You have ${taskList.length} open task${taskList.length === 1 ? '' : 's'}.`, 'tasks', { tasks: taskList })
        : this.#result('Your task list is clear.', 'tasks', { tasks: [] });
    } else if (/^(?:complete|finish|mark done)\s+(?:the\s+)?(?:task\s+)?(.+)/i.test(text)) {
      const query = text.match(/^(?:complete|finish|mark done)\s+(?:the\s+)?(?:task\s+)?(.+)/i)[1];
      const task = this.tasks.find(query);
      if (task) this.tasks.update(task.id, { status: 'done' });
      result = task
        ? this.#result(`Completed: ${task.title}`, 'tasks', { tasks: this.tasks.list({ status: 'open' }) })
        : this.#result(`I couldn't match an open task to “${query}.”`, 'tasks');
    } else if (/^(?:remember(?: that)?|make a note(?: that)?|note(?: that)?)\s+(.+)/i.test(text)) {
      const note = text.match(/^(?:remember(?: that)?|make a note(?: that)?|note(?: that)?)\s+(.+)/i)[1];
      this.memory.add(note, detectProject(note, settings.projects), stream.brain === 'local' ? 'ai' : '');
      result = this.#result(`Remembered: ${note}`, 'memory');
    } else if (/^(?:new|start a new|reset(?: the)?)\s+(?:conversation|chat|session)$/i.test(text)) {
      this.ai.resetSession?.(project);
      result = this.#result('Fresh conversation started. Earlier chat context is cleared.', 'local-core');
    } else if (/^forget\s+(?:that\s+|about\s+)?(.+)/i.test(text)) {
      const query = text.match(/^forget\s+(?:that\s+|about\s+)?(.+)/i)[1];
      if (stream.unattended) {
        result = this.#result(`Forgetting things needs you at the desk, sir — I've left it for you.`, 'memory', { success: false });
      } else {
        const forgotten = this.memory.forget(query);
        result = forgotten
          ? this.#result(`Forgotten: ${forgotten.text}`, 'memory', { memories: this.memory.list(30) })
          : this.#result(`I don’t have a saved memory matching “${query}.”`, 'memory');
      }
    } else if (/what do you remember about\s+(.+)/i.test(text)) {
      const query = text.match(/what do you remember about\s+(.+)/i)[1];
      const memories = this.memory.search(query);
      result = memories.length
        ? this.#result(memories.map((item) => item.text).join(' • '), 'memory', { memories })
        : this.#result(`I don’t have a saved memory matching “${query}” yet.`, 'memory');
    } else if (this.documents && /^(?:ask|question)\s+(?:my\s+)?(?:documents?|files?|docs)\s*:?,?\s+(.+)|^according to my (?:documents?|files?|docs)[,:]?\s+(.+)/i.test(text)) {
      const match = text.match(/^(?:ask|question)\s+(?:my\s+)?(?:documents?|files?|docs)\s*:?,?\s+(.+)|^according to my (?:documents?|files?|docs)[,:]?\s+(.+)/i);
      const question = match[1] || match[2];
      const passages = await this.documents.gatherPassages(question);
      if (!passages.length) {
        result = this.#result(`I couldn’t find anything about “${question}” in your approved documents.${stoppedNote(passages.stoppedEarly, 0, 'document')}`, 'documents', { files: [] });
      } else {
        const aiResult = await this.#brain(stream).answerFromDocuments(question, passages, { project, onChunk: stream.onChunk, onReset: stream.onReset, unattended: stream.unattended === true });
        // Turn the cited passages into clickable file rows the user can open.
        const seen = new Set();
        const files = (aiResult.sources || []).filter((s) => { if (seen.has(s.path)) return false; seen.add(s.path); return true; })
          .map((s) => ({ name: s.name, path: s.path, type: 'file' }));
        const legend = (aiResult.sources || [])
          .map((s) => `[${s.n}] ${s.name}${s.page ? ` (p.${s.page})` : s.section ? ` (section ${s.section})` : ''}`)
          .join('  ·  ');
        const answerText = aiResult.ok === false ? aiResult.text : `${aiResult.text}\n\nSources: ${legend}${passages.stoppedEarly ? `\n\n${stoppedNote(true, passages.length, 'document').trim()}` : ''}`;
        result = this.#result(answerText, aiResult.ok !== false ? 'documents' : aiResult.source, {
          files, query: question, sources: aiResult.sources, brain: aiResult.source, detail: aiResult.detail, success: aiResult.ok !== false
        });
      }
    } else if (this.documents && /^(?:search|find|look)\s+(?:inside|through)\s+(?:my\s+)?documents?\s+(?:for\s+)?(.+)/i.test(text)) {
      const query = text.match(/^(?:search|find|look)\s+(?:inside|through)\s+(?:my\s+)?documents?\s+(?:for\s+)?(.+)/i)[1];
      const files = await this.documents.searchContents(query);
      result = files.length
        ? this.#result(`I found ${files.length} document${files.length === 1 ? '' : 's'} containing “${query}.”${stoppedNote(files.stoppedEarly, files.length, 'document')}`, 'documents', { files, query, needsChoice: files.length > 1 })
        : this.#result(`I couldn't find “${query}” inside your approved documents.${stoppedNote(files.stoppedEarly, 0, 'document')}`, 'documents', { files: [], query });
    } else if (this.documents && /^(?:read|summarize|review|tell me (?:what is|what's) in)\s+(?:the\s+)?(.+)/i.test(text)) {
      const query = text.match(/^(?:read|summarize|review|tell me (?:what is|what's) in)\s+(?:the\s+)?(.+)/i)[1];
      // `before`, from the top of handle(): closed at any point since the ask.
      const stopped = () => !stream.remote && !stream.unattended && this.dismissals !== before;
      const found = await this.tools.searchFiles(query);
      const matches = markStopped(found.filter((item) => item.type === 'file' && this.documents.supports(item.path)), found.stoppedEarly);
      result = await this.#readOrOffer(query, matches, { ...stream, stopped });
    } else if (this.documents && /^create\s+(?:a\s+)?folder(?:\s+(?:called|named))?\s+(.+?)\s+in\s+(.+)$/i.test(text)) {
      const [, name, location] = text.match(/^create\s+(?:a\s+)?folder(?:\s+(?:called|named))?\s+(.+?)\s+in\s+(.+)$/i);
      if (stream.unattended) {
        result = this.#result(`This file action needs you at the desk, sir — I've left it for you.`, 'safety', { success: false });
      } else {
        try {
          const created = await this.documents.createFolder(location, name);
          result = this.#result(created.message, 'documents', { createdPath: created.path, success: true });
        } catch (error) {
          result = this.#result(error.message, 'documents', { success: false });
        }
      }
    } else if (this.documents && /^create\s+(?:a\s+)?(?:note|text file)(?:\s+(?:called|named))?\s+(.+?)\s+(?:that says|saying|with)\s+(.+)$/i.test(text)) {
      const [, name, content] = text.match(/^create\s+(?:a\s+)?(?:note|text file)(?:\s+(?:called|named))?\s+(.+?)\s+(?:that says|saying|with)\s+(.+)$/i);
      if (stream.unattended) {
        result = this.#result(`This file action needs you at the desk, sir — I've left it for you.`, 'safety', { success: false });
      } else {
        try {
          const created = await this.documents.createTextFile('documents', name, content, '.txt');
          result = this.#result(created.message, 'documents', { createdPath: created.path, success: true });
        } catch (error) {
          result = this.#result(error.message, 'documents', { success: false });
        }
      }
    } else if (this.documents && /^create\s+(?:a\s+)?report(?:\s+(?:called|named))?\s+(.+?)\s+(?:about|on)\s+(.+)$/i.test(text)) {
      const [, name, topic] = text.match(/^create\s+(?:a\s+)?report(?:\s+(?:called|named))?\s+(.+?)\s+(?:about|on)\s+(.+)$/i);
      const draft = await this.#brain(stream).reply(`Write a concise, useful Markdown report about: ${topic}. Use a title, short summary, key points, and next actions.`, { unattended: stream.unattended === true });
      if (!draft.ok) result = this.#result(draft.text, draft.source, { success: false });
      else if (stream.unattended) {
        result = this.#result(`This file action needs you at the desk, sir — I've left it for you.`, 'safety', { success: false });
      } else {
        try {
          const created = await this.documents.createTextFile('documents', name, draft.text, '.md');
          result = this.#result(`${created.message} I saved the report in your approved Documents folder.`, 'documents', { createdPath: created.path, success: true, brain: draft.source });
        } catch (error) {
          result = this.#result(error.message, 'documents', { success: false });
        }
      }
    } else if (this.documents && /^(copy|move)\s+(.+?)\s+to\s+(.+)$/i.test(text)) {
      const [, operation, query, location] = text.match(/^(copy|move)\s+(.+?)\s+to\s+(.+)$/i);
      const matches = await this.tools.searchFiles(query);
      const source = matches[0];
      const destination = this.documents.resolveLocation(location);
      if (!source) result = this.#result(`I couldn't find “${query}.”${stoppedNote(matches.stoppedEarly, 0)}`, 'documents', { success: false });
      else if (onlyAGuess(matches)) result = this.#leftAlone(query, matches);
      else if (!destination) result = this.#result(`Approve or assign the ${location} folder in Settings first.`, 'documents', { success: false });
      else result = await this.#runFileAction(operation.toLowerCase(), source.path, { destination }, stream);
    } else if (this.documents && /^rename\s+(.+?)\s+to\s+(.+)$/i.test(text)) {
      const [, query, newName] = text.match(/^rename\s+(.+?)\s+to\s+(.+)$/i);
      const matches = await this.tools.searchFiles(query);
      const source = matches[0];
      if (!source) result = this.#result(`I couldn't find “${query}.”${stoppedNote(matches.stoppedEarly, 0)}`, 'documents', { success: false });
      else if (onlyAGuess(matches)) result = this.#leftAlone(query, matches);
      else result = await this.#runFileAction('rename', source.path, { newName }, stream);
    } else if (this.documents && /^(?:delete|trash)\s+(.+)$/i.test(text)) {
      const query = text.match(/^(?:delete|trash)\s+(.+)$/i)[1];
      const matches = await this.tools.searchFiles(query);
      const source = matches[0];
      const second = matches[1];
      // Deleting is not something JARVIS can undo (only Windows' Recycle Bin
      // can), so it demands a clear best hit: a real name match, and — when
      // there's a runner-up — a solid lead over it. Same +3 gap the "find and
      // open" branches use for "confident", plus a floor of 5 (at least a
      // name.startsWith hit in ToolService.searchFiles' scoring) so a single
      // weak, coincidental match doesn't get trashed either.
      const confident = source && typeof source.score === 'number' && source.score >= 5
        && (!second || typeof second.score !== 'number' || source.score >= second.score + 3);
      if (!source) {
        result = this.#result(`I couldn't find “${query}.”${stoppedNote(matches.stoppedEarly, 0)}`, 'documents', { success: false });
      } else if (onlyAGuess(matches)) {
        result = this.#leftAlone(query, matches);
      } else if (!confident) {
        result = this.#result(`I'm not sure which file you mean by “${query}.” Choose the one you want, or ask me again with a more exact name.`, 'documents', { files: matches.slice(0, 5), query, needsChoice: matches.length > 1, success: false });
      } else if (stream.unattended) {
        result = this.#result(`This file action needs you at the desk, sir — I've left it for you.`, 'safety', { success: false });
      } else {
        // "Delete" means the Recycle Bin and nothing more — and only when the
        // bin will really catch it. JARVIS has no permanent-erase capability.
        const check = this.documents.canRecycle(source.path);
        if (!check.ok) {
          result = this.#result(check.reason, 'documents', { success: false });
        } else {
          try {
            const outcome = await this.documents.trashItem(source.path);
            result = this.#result(outcome.message, 'documents', { success: Boolean(outcome && outcome.ok) });
          } catch (error) {
            result = this.#result(error.message, 'documents', { success: false });
          }
        }
      }
    } else if (this.documents && /^organize\s+(?:my\s+)?(.+?)(?:\s+folder)?$/i.test(text)) {
      const location = text.match(/^organize\s+(?:my\s+)?(.+?)(?:\s+folder)?$/i)[1];
      try {
        const plan = await this.documents.planOrganization(location);
        if (!plan.moves.length) result = this.#result(nothingToOrganize(location, plan), 'documents');
        else {
          result = await this.#runFileAction('organize', plan.directory, { plan }, stream);
        }
      } catch (error) {
        result = this.#result(error.message, 'documents', { success: false });
      }
    } else if (this.#matchRoutine(text, settings)) {
      const { name, routine } = this.#matchRoutine(text, settings);
      if (stream.unattended) {
        result = this.#result(`The ${name} routine needs you at the desk, sir — I've left it for you.`, 'windows', { success: false });
      } else {
        const opened = [];
        const failed = [];
        for (const appName of routine.apps || []) {
          const action = await this.tools.openApplication(appName);
          (action.ok ? opened : failed).push(action.missing ? `${appName} (not found on this PC)` : appName);
        }
        for (const folder of routine.folders || []) {
          const target = (settings.projects || {})[folder] || folder;
          const action = await this.tools.openPath(target);
          (action.ok ? opened : failed).push(folder);
        }
        result = this.#result(
          opened.length
            ? `${name} routine: opened ${opened.join(', ')}${failed.length ? `. Could not open ${failed.join(', ')} — check Settings.` : '.'}`
            : `The ${name} routine is saved but nothing could be opened. Assign its folders and apps in Settings.`,
          'windows',
          { success: opened.length > 0 }
        );
      }
    } else if (/\b(?:activate|start|enter|turn on)\s+focus mode\b/i.test(text)) {
      if (stream.unattended) {
        result = this.#result(`Focus mode needs you at the desk, sir — I've left it for you.`, 'windows', { success: false });
      } else {
        const action = await this.tools.openFocusMode();
        result = this.#result(action.message, 'windows', { success: action.ok });
      }
    } else if (/^(?:jarvis[, ]*)?(?:can you\s+)?(?:find|locate|look for|search(?: my (?:computer|files))? for|find\s+and\s+open)\s+/i.test(text)) {
      const query = extractFileQuery(text);
      const files = await this.tools.searchFiles(query);
      if (!files.length) {
        result = this.#result(`I couldn’t find “${query}” in your approved folders.${stoppedNote(files.stoppedEarly, 0)}`, 'files', { files: [], query });
      } else {
        const top = files[0];
        const second = files[1];
        const confident = !(files.endingGiven && top.exactName === false) && (files.length === 1 || top.score >= (second?.score || 0) + 3 || LATEST.test(query.toLowerCase()));
        if (confident) {
          if (stream.unattended) {
            result = this.#result(`Opening files needs you at the desk, sir — I've left it for you.`, 'files', { files, query, success: false });
          } else {
            const opened = await this.tools.openPath(top.path);
            result = this.#result(`Found it. Opening ${top.name}.${stoppedNote(files.stoppedEarly, files.length)}`, 'files', { files, query, openedFile: top, success: opened.ok });
          }
        } else {
          result = this.#result(`${possible(files, query)} Choose the one you want.${stoppedNote(files.stoppedEarly, files.length)}`, 'files', { files, query, needsChoice: true });
        }
      }
    } else if (/^(?:open|show)\s+(?:jarvis\s+)?settings$/i.test(text)) {
      result = this.#result('Opening local settings.', 'local-core', { openSettings: true });
    } else if (/^(?:open|launch|start)\s+(.+)/i.test(text)) {
      if (stream.unattended) {
        result = this.#result(`Opening applications needs you at the desk, sir — I've left it for you.`, 'windows', { success: false });
      } else {
        const target = cleanTarget(text.match(/^(?:open|launch|start)\s+(.+)/i)[1]);
        const projectName = matchWorkspace(lower, Object.keys(settings.projects || {}));
        if (projectName && /\b(project|workspace|folder)\b/i.test(text)) {
          const action = await this.tools.openPath(settings.projects[projectName]);
          result = this.#result(action.ok ? `Opening the ${projectName} workspace.` : `${action.message} Assign that folder in Settings.`, 'files', { success: action.ok });
        } else if (this.tools.resolveApplication(target)) {
          const action = await this.tools.openApplication(target);
          result = this.#result(action.message, 'windows', { success: action.ok });
        } else {
          const files = await this.tools.searchFiles(target);
          if (!files.length) {
            result = this.#result(`I couldn’t find a file matching “${target}.”${stoppedNote(files.stoppedEarly, 0)}`, 'files', { files: [], query: target });
          } else {
            const top = files[0];
            const second = files[1];
            const confident = !(files.endingGiven && top.exactName === false) && (files.length === 1 || top.score >= (second?.score || 0) + 3 || LATEST.test(target.toLowerCase()));
            if (confident) {
              const opened = await this.tools.openPath(top.path);
              result = this.#result(`Found it. Opening ${top.name}.${stoppedNote(files.stoppedEarly, files.length)}`, 'files', { files, query: target, openedFile: top, success: opened.ok });
            } else {
              result = this.#result(`${possible(files, target)} Choose the one you want.${stoppedNote(files.stoppedEarly, files.length)}`, 'files', { files, query: target, needsChoice: true });
            }
          }
        }
      }
    } else if (/^(?:close|quit|exit)\s+(.+)/i.test(text)) {
      if (stream.unattended) {
        result = this.#result(`Closing applications needs you at the desk, sir — I've left it for you.`, 'windows', { success: false });
      } else {
        const target = cleanTarget(text.match(/^(?:close|quit|exit)\s+(.+)/i)[1]);
        const action = await this.tools.closeApplication(target);
        result = this.#result(action.message, 'windows', { success: action.ok });
      }
    } else if (/\b(?:system status|status report|diagnostics)\b/i.test(text)) {
      result = this.#result('Local core, task manager, memory, file tools, and safety controls are responding.', 'local-core');
    } else if (isDefenseRequest(text)) {
      // HARD RAIL: unattended runs (night shift, schedules) can never take
      // over the screen. The service owns the Pro gate and the entry itself;
      // the router only ever asks.
      if (stream.unattended) {
        result = this.#result(`Defense mode needs you at the desk, sir — I've left it for you.`, 'defense', { success: false });
      } else if (!this.defense) {
        result = this.#result('Defense mode is not set up on this PC.', 'defense', { success: false });
      } else {
        const entry = await this.defense.requestEnter({ kind: 'manual' }, { noBrain: stream.brain === 'local' });
        result = entry.ok
          ? this.#result(entry.message, 'defense', { defense: 'enter' })
          : this.#result(entry.message, 'defense', { success: false });
      }
    } else if (isStandDown(text)) {
      // Exit is never gated — "stand down" must always work, from anyone.
      if (this.defense) this.defense.exit();
      result = this.#result('Standing down. Back to the desk.', 'defense', { defense: 'exit' });
    } else if (isBattleRequest(text)) {
      // Words only — safe attended or unattended. The rules ride in the prompt.
      const { topic } = isBattleRequest(text);
      const bars = await this.#brain(stream).reply(buildBattlePrompt(topic), { onChunk: stream.onChunk, onReset: stream.onReset, unattended: stream.unattended === true });
      result = this.#result(bars.text, 'battle', { success: bars.ok !== false, brain: bars.source });
    } else {
      result = await this.#askBrain(text, project, stream);
    }
    // A refusal is just a refusal, with no file list or document beside it.
    if (result.response === KEPT_LOCAL) result = this.#result(KEPT_LOCAL, 'local-core', { success: false });
    this.#log(asked, result);
    return result;
  }

  // "Read / summarize <something>". A search is only a guess, so it never
  // leads straight to reading: the user picks from the list, or has said the
  // file's full name ("read budget.pdf"). See core/file-pick.js for why.
  async #readOrOffer(query, matches, stream = {}) {
    if (stream.stopped?.()) return this.#result('Okay.', 'documents');
    // Summarizing takes an AI, so "local:" stops here. Offering a list would
    // lose track of that word by the time a file is clicked.
    if (stream.brain === 'local') return this.#result(KEPT_LOCAL, 'local-core', { success: false });
    const refused = this.#cloudRefused(stream);
    if (refused) return refused;
    if (!matches.length) {
      // files: [] lets the window put its search display away.
      return this.#result(`I couldn't find a readable document matching “${query}.”${stoppedNote(matches.stoppedEarly, 0)}`, 'documents', { files: [], query, spoken: true });
    }
    const named = matches.filter((item) => asksForFile(query, item.name));
    if (named.length === 1) return this.#readFile(named[0], stream);
    if (stream.unattended) {
      return this.#result("Reading a document needs you at the desk to pick it, sir — I've left it for you.", 'documents', { success: false });
    }
    const found = matches.length === 1 ? 'I found 1 file' : `I found ${matches.length} files`;
    if (stream.remote) {
      return this.#result(`${found}. I only read a file you pick: choose it at the desk, or ask again with its full name.${stoppedNote(matches.stoppedEarly, matches.length)}`, 'documents', { success: false });
    }
    const files = matches.slice(0, 30);
    // The brain that was asked reads whichever is clicked.
    this.offer = { id: crypto.randomUUID(), files, brain: stream.brain };
    return this.#result(`${found}. Which one should I read?${stoppedNote(matches.stoppedEarly, matches.length)}`, 'documents', { files, query, needsChoice: true, pick: { id: this.offer.id }, spoken: true });
  }

  async #readFile(item, stream = {}) {
    // Brain Mode may have gone Local since the list came up.
    const refused = this.#cloudRefused(stream);
    if (refused) return refused;
    try {
      const document = await this.documents.readDocument(item.path, 14000);
      if (stream.stopped?.()) return this.#result('Okay.', 'documents', { read: true });
      // untrustedContent: the document's text rides in this prompt, so the
      // brain gets zero tools and the exchange stays out of history — a
      // planted file must never reach remember_note (TRAP audit, 41a).
      const summary = await this.#brain(stream).reply(`Summarize this document clearly. Start with what it is, then list the important points and any actions or deadlines.\n\nDOCUMENT: ${document.name}\n\n${document.text}`, { unattended: stream.unattended === true, untrustedContent: true, ...(FORCE[stream.brain] ? { forceMode: FORCE[stream.brain] } : {}) });
      if (stream.stopped?.()) return this.#result('Okay.', 'documents', { read: true });
      return this.#result(summary.text, summary.source, { read: true, document: item, success: summary.ok, detail: document.truncated ? 'The document was long, so JARVIS summarized the first section.' : '' });
    } catch (error) {
      return this.#result(`I found the document but couldn't read it. ${error.message}`, 'documents', { success: false, read: true });
    }
  }

  // A click in the list. Reads that file only, and only if it was offered.
  async readPickedFile(offerId, filePath, stream = {}) {
    const item = this.offer && this.offer.id === offerId
      ? this.offer.files.find((file) => file.path === filePath)
      : null;
    const brain = this.offer?.brain;
    this.offer = null;
    if (!item) return this.#result('That list has expired. Ask me again and pick a file.', 'documents', { success: false });
    // Stop or Escape while it is being read drops the file.
    const before = this.dismissals;
    const result = await this.#readFile(item, { ...stream, ...(brain ? { brain } : {}), stopped: () => this.dismissals !== before });
    this.#log(`Read ${item.name}`, result);
    return result;
  }

  // The list was closed (or the window, while still searching): nothing is read.
  declinePick(offerId) {
    this.dismissals += 1;
    if (this.offer && this.offer.id === offerId) this.offer = null;
    return this.#result('Okay.', 'documents');
  }

  async resolveApproval(id, approved) {
    const action = this.pending.get(id);
    this.pending.delete(id);
    if (!action) return this.#result('That approval request has expired.', 'safety', { success: false });
    if (!approved) return this.#result('Command cancelled. No changes were made.', 'safety', { success: true });
    if (action.type === 'power') {
      const executed = await this.tools.executePowerAction(action.action);
      return this.#result(executed.message, 'windows', { success: executed.ok });
    }
    if (action.type === 'drive-plan') {
      if (!this.hands) return this.#result('Screen driving is not set up on this PC.', 'screen', { success: false });
      // Fire and forget: the session narrates itself through screen:drive
      // events and speaks its own ending. The plan object is the frozen one.
      this.hands.run(action.plan);
      return this.#result('Starting. The STOP window is up — press it, hit Escape, or say stop at any time.', 'screen', { success: true });
    }
    if (action.type === 'drive-step') {
      // A mid-session "will ask again" card: hand the answer back to the
      // waiting session.
      try { action.resolve(Boolean(approved)); } catch { /* session may have timed out */ }
      return this.#result(approved ? 'Approved — carrying on.' : "Understood — I didn't do it, and I've stopped.", 'screen', { success: true });
    }
    // File work runs immediately now (see #runFileAction) and never queues a
    // pending approval, so there is intentionally no 'file' case here any
    // more — one used to call trashItem with no canRecycle check at all.
    return this.#result('That action is not available.', 'safety', { success: false });
  }

  #dashboardProject(text, settings) {
    return matchWorkspace(text, Object.keys(settings.projects || {}));
  }

  #matchRoutine(text, settings) {
    const routines = settings.routines || {};
    const lower = text.toLowerCase().trim();
    const candidates = [lower, lower.replace(/^(?:run|begin|start)\s+(?:my\s+)?/, ''), lower.replace(/\s+routine$/, '').replace(/^(?:run|begin|start)\s+(?:my\s+)?/, '')];
    for (const name of Object.keys(routines)) {
      if (candidates.includes(name.toLowerCase())) return { name, routine: routines[name] };
    }
    return null;
  }

  #result(response, source, extra = {}) {
    return { id: crypto.randomUUID(), response, source, timestamp: new Date().toISOString(), ...extra };
  }

  #leftAlone(query, matches) {
    const several = Boolean(matches[0].exactName && !matches.stoppedEarly);
    const why = several
      ? `More than one file could be “${query},” so I left them all alone. Ask me again with its full name and its folder, like “report.pdf from my downloads”.`
      : matches.stoppedEarly
      ? `I ran out of time before checking every folder, so I can't be sure which one you mean by “${query}.” I left everything alone. Ask me again with its full name, exactly as it's written.`
      : `I couldn't find anything called exactly “${query},” so I left everything alone. These are the closest names.`;
    return this.#result(why, 'documents', {
      files: matches.slice(0, 5), query, needsChoice: several, success: false
    });
  }

  // Owner-issued file work runs immediately: the approved-folder boundary and
  // the no-overwrite guards are the safety, not the dialog. Unattended runs
  // (scheduled tasks) are still refused before anything touches disk.
  async #runFileAction(operation, source, extra, stream = {}) {
    if (stream.unattended) {
      return this.#result(`This file action needs you at the desk, sir — I've left it for you.`, 'safety', { success: false });
    }
    try {
      let outcome;
      if (operation === 'copy') outcome = await this.documents.copyItem(source, extra.destination);
      else if (operation === 'move') outcome = await this.documents.moveItem(source, extra.destination);
      else if (operation === 'rename') outcome = await this.documents.renameItem(source, extra.newName);
      else if (operation === 'organize') outcome = await this.documents.applyOrganization(extra.plan);
      else return this.#result('I do not know that file action.', 'documents', { success: false });
      return this.#result(outcome.message, 'documents', { success: Boolean(outcome && outcome.ok) });
    } catch (error) {
      return this.#result(error.message, 'documents', { success: false });
    }
  }

  #log(command, result) {
    this.log.write({ type: 'command', command, response: result.response, source: result.source, ...(result.brain ? { brain: result.brain } : {}), blocked: Boolean(result.blocked), approvalRequired: Boolean(result.approval) });
  }
}

module.exports = { CommandRouter, cleanTarget, parseDueDate, extractFileQuery };
