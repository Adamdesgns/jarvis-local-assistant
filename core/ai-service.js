const { toolSpecs, executeToolCall } = require('./tool-registry');
const { onlyPickedFiles } = require('./file-pick');
const { runAgent } = require('./agent-loop');
const { aboutFiles, isFileTool, checkedAnswer, checkedWebAnswer } = require('./file-claims');
const { maySee } = require('./kept-from');
const { WEB_SEARCH_TOOL, USE_WEB, NO_WEB, NO_WEB_LOCAL, NO_WEB_MODEL, maySearchWeb, severalThings, leftOver, searchWords, searchWeb, webMessages, plainWebAnswer, sourcesUnder } = require('./web-search');
const { pickModel, explainOllamaError } = require('./ollama-service');
const { normalizeOllama, normalizeAnthropic, anthropicTools, OpenAIResponsesSession } = require('./brain-adapters');

// Unattended runs (scheduled tasks firing with nobody watching) get an
// allowlisted tool registry, not a denylisted one: a tool is only offered
// when it explicitly carries unattendedSafe: true (set in tool-registry.js
// on the genuinely read/append-only tools — add_task, list_open_tasks,
// remember_note, search_memory, search_files, read_file,
// get_current_datetime, look_at_camera). A new actuating tool added to the
// registry later (like open_application) is denied unattended by default
// until someone explicitly marks it unattendedSafe: true.

// The local brain's speed knobs, in ONE place. Both /api/chat call sites in
// this file used to hardcode their own options object and had already drifted
// apart (num_ctx 4096 in one, 8192 in the other) — same shape of bug as the
// installer version string. Everything reads from settings so a user can tune
// it without a rebuild. Exported for tests.
function localTuning(settings = {}) {
  const ctx = Number(settings.localNumCtx);
  return {
    keep_alive: settings.localKeepAlive || '30m',
    // Ollama treats `think` as opt-in per request; only reasoning models read
    // it, and a non-reasoning model ignores it rather than erroring.
    think: settings.localThinking === true,
    options: {
      temperature: 0.35,
      num_ctx: Number.isFinite(ctx) && ctx > 0 ? ctx : 8192
    }
  };
}

// Folds one parsed NDJSON chunk from Ollama's streaming chat API into an
// accumulator of { content, toolCalls }. Exported for tests.
function accumulateStreamChunk(state, chunk) {
  const message = chunk?.message || {};
  if (typeof message.content === 'string' && message.content) state.content += message.content;
  if (Array.isArray(message.tool_calls)) state.toolCalls.push(...message.tool_calls);
  return state;
}

// The brain did the web part and said nothing about the rest. This says only
// what the tools report: what was saved or opened, and what never worked.
const DONE = {
  add_task: (result) => `Added “${result.task?.title}” to your tasks.`,
  remember_note: (result) => `Saved a note: “${result.saved}”.`,
  open_application: (result) => result.message || 'Opened it.'
};
const NOT_DONE = {
  add_task: 'Adding a task didn’t work.',
  remember_note: 'Saving a note didn’t work.',
  open_application: 'Opening an app didn’t work.'
};
// A reply that only says it doesn't know or couldn't find something.
const NOT_FOUND = /^\W*(?:(?:sorry|unfortunately|hmm|well)\W+)?(?:i\s+(?:couldn['’]?t|could not|can['’]?t|cannot|wasn['’]?t able to|was unable to|don['’]?t|do not)\s+(?:find|locate|see|know|have|determine|confirm|access|get|tell)|(?:there\s+is|there['’]s|i\s+have)\s+no\s+(?:information|info|data|record|mention|details?)|(?:that|this)\s+(?:information|info)\s+(?:is|isn['’]?t)\s+(?:not\s+)?(?:available|specified))[^\n]*$/i;

function whatWasDone(messages, text, query) {
  const lines = [];
  const failed = new Set();
  for (const message of messages) {
    if (message.role !== 'tool' || message.name === WEB_SEARCH_TOOL.name) continue;
    let result = null;
    try { result = JSON.parse(message.content); } catch {}
    if (!DONE[message.name]) continue;
    if (result?.ok) { lines.push(DONE[message.name](result)); failed.delete(message.name); }
    else failed.add(message.name);
  }
  for (const name of failed) lines.push(NOT_DONE[name]);
  if (!lines.length && query && leftOver(text, query)) lines.push('I only answered the web part of that. Ask me for the rest by itself.');
  return lines.join(' ');
}

class AIService {
  // onLocalBrain hears how each Ollama answer went ({ ok, model, error }), so
  // Settings can show what is really true about the local brain.
  constructor(config, registry = null, { onLocalBrain } = {}) {
    this.config = config;
    this.registry = registry;
    this.onLocalBrain = onLocalBrain || (() => {});
    // Rolling conversation history per project so follow-up questions work.
    this.sessions = new Map();
  }

  #history(project) {
    const key = String(project || 'general').toLowerCase();
    if (!this.sessions.has(key)) this.sessions.set(key, []);
    return this.sessions.get(key);
  }

  #remember(context, userText, assistantText) {
    // Untrusted content (a document being summarized) must never enter
    // history — the NEXT ordinary request would carry it straight back into
    // a fully-tooled conversation. Centralized here so every path obeys.
    if (context && context.untrustedContent === true) return;
    const history = this.#history(context && context.project);
    // Said to "ollama:", or answered by Ollama with that still in view: it
    // must not go along with a later question to the cloud.
    const kept = context?.keepLocal || (context?.reader === 'ollama' && history.some((item) => item.keptFrom));
    const tag = kept ? { keptFrom: 'cloud' } : {};
    history.push({ role: 'user', content: userText, ...tag }, { role: 'assistant', content: assistantText, ...tag });
    while (history.length > 12) history.shift();
  }

  // The part of the conversation this brain may see.
  #historyFor(context) {
    return this.#history(context.project).filter((item) => maySee(item, context.reader)).map(({ role, content }) => ({ role, content }));
  }

  resetSession(project) {
    this.sessions.delete(String(project || 'general').toLowerCase());
  }

  // The agentic loop's registry, filtered by run context. Untrusted content
  // (document text a user only asked to have summarized) gets ZERO tools —
  // not a subset, because unattendedSafe is not untrusted-safe: remember_note
  // is append-only and still the perfect prompt-poisoning vector. Unattended
  // runs (scheduled tasks, nobody watching) get the unattendedSafe allowlist.
  //
  // read_file only opens a file the user's own message names (file-pick.js):
  // the brain may search, but it may not guess which file to read.
  #registryFor(context, text = '') {
    if (context.untrustedContent === true) return [];
    const asker = { reader: context.reader, keepLocal: context.keepLocal === true };
    // A brain named with "ollama:" or "cloud:" skipped Local Core, and with it
    // the safe reader. It doesn't get to open files.
    const tools = (this.registry || []).filter((tool) => !(context.noFileReading === true && tool.name === 'read_file'));
    const registry = onlyPickedFiles(tools.map((tool) => ({ ...tool, execute: (args) => tool.execute(args, asker) })), text);
    if (context.unattended === true) return registry.filter((tool) => tool.unattendedSafe === true);
    return maySearchWeb(this.config.getSettings(), context) ? [...registry, WEB_SEARCH_TOOL] : registry;
  }

  // Cloud calls report their token usage to whoever is paying attention —
  // today that's the night shift's spend cap (context.onUsage). Both
  // providers use the same usage field names on the wire. Ollama is local
  // and free, so it never reports.
  #reportUsage(context, payload) {
    if (typeof context?.onUsage !== 'function' || !payload?.usage) return;
    try {
      context.onUsage({
        inputTokens: Number(payload.usage.input_tokens) || 0,
        outputTokens: Number(payload.usage.output_tokens) || 0
      });
    } catch {
      // A broken meter must never take the reply down.
    }
  }

  cancel() {
    this.cancelledByUser = true;
    try { this.activeController?.abort(); } catch {}
    this.activeController = null;
  }

  prompt(settings, context = {}) {
    const seen = (items, most) => (items || []).filter((item) => maySee(item, context.reader)).slice(0, most);
    const memories = seen(context.memories, 4).map((item) => `- ${item.text}`).join('\n') || '- None';
    const tasks = seen(context.tasks, 10).map((item) => `- ${item.title} [${item.project}]`).join('\n') || '- None';
    return [
      `You are ${settings.assistantName || 'JARVIS'}, ${settings.profileName || 'the user'}'s private desktop assistant, running locally on his PC.`,
      settings.personality,
      context.model ? `The AI model answering right now is ${context.model}, running on this PC through Ollama. If asked which model you are, say exactly that.` : '',
      context.project && context.project !== 'general' ? `He is currently working on the ${context.project} project.` : '',
      'How to think and answer:',
      '- Lead with the answer or outcome in your first sentence. Supporting detail comes after, and only if it changes what he would do next.',
      '- Short, plain, complete sentences that can be understood while working with your hands. No filler, no theatrics, no jargon left unexplained.',
      '- Be honest. If you are unsure or a tool did not confirm something, say so plainly. Never invent file names, numbers, or results.',
      // A tester asked a local 4b model for its knowledge cutoff and got "2026":
      // it read today's date off the clock tool and took that as its cutoff.
      '- Today\'s date (from your tools) is not your knowledge cutoff. Your training data ends earlier, and you do not know exactly when. If asked, say that, and say recent events may be missing.',
      '- Never claim a computer action happened unless a tool result in this conversation confirms it. Report failures as failures, not maybes.',
      '- Prefer checking over guessing: use your tools to look at the real task list, notes, or files before describing them.',
      maySearchWeb(settings, context) ? USE_WEB : context.keepLocal ? NO_WEB_LOCAL : context.webSearch === 'not this time' ? NO_WEB : '',
      '- Files: name a file or folder only if a tool returned it to you in this conversation. Use list_folder to see what is in a folder and search_files to find a file by name. If a tool returned nothing, say you found nothing.',
      '- Do what the request implies without asking permission for reversible steps. Ask a question only when genuinely blocked on a choice only he can make.',
      '- File work he asks for happens directly: moving, copying, renaming and organizing inside his approved folders need no confirmation. You hold no file-mutation tools yourself, though — for phrasings that need one, tell him the exact command to say, like "move <file> to <folder>" or "delete <file>", and JARVIS carries it out.',
      '- "Delete" means the Windows Recycle Bin, and JARVIS refuses it when the bin cannot hold the item. Permanently erasing files is not something you can do. Sending, buying, and power controls remain outside your tools.',
      '- Match effort to the question: simple question, one-sentence answer.',
      '- Casual greetings and "how are you" are small talk: answer naturally in one short sentence, and do not ask what needs doing unless he asks for help.',
      `Saved notes that may be relevant:\n${memories}`,
      `Open tasks:\n${tasks}`
    ].filter(Boolean).join('\n');
  }

  // Which cloud provider should answer: the user's preference when its key is
  // saved, otherwise whichever key exists. Null means no cloud is configured.
  cloudProvider() {
    const preferred = this.config.getSettings().cloudProvider || 'anthropic';
    const hasAnthropic = Boolean(this.config.getSecret('anthropicKey'));
    const hasOpenAI = Boolean(this.config.getSecret('openaiKey'));
    if (preferred === 'anthropic' && hasAnthropic) return 'anthropic';
    if (preferred === 'openai' && hasOpenAI) return 'openai';
    if (hasAnthropic) return 'anthropic';
    if (hasOpenAI) return 'openai';
    return null;
  }

  hasCloudKey() {
    return this.cloudProvider() !== null;
  }

  async cloudReply(text, context = {}) {
    const provider = this.cloudProvider();
    if (provider === 'anthropic') return this.anthropicReply(text, context);
    if (provider === 'openai') return this.openaiReply(text, context);
    throw new Error('No Cloud Brain key is saved. Add a Claude or OpenAI key in Settings.');
  }

  async openaiReply(text, context = {}) {
    const settings = this.config.getSettings();
    const apiKey = this.config.getSecret('openaiKey');
    if (!apiKey) throw new Error('OpenAI Cloud Brain needs an API key in Settings.');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 60000);
    try {
      const response = await fetch('https://api.openai.com/v1/responses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          model: settings.openaiModel || 'gpt-5-mini',
          instructions: context.systemOverride || this.prompt(settings, context),
          input: text,
          max_output_tokens: 600,
          store: false
        }),
        signal: controller.signal
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload?.error?.message || `OpenAI returned ${response.status}.`);
      this.#reportUsage(context, payload);
      const output = payload.output_text || (payload.output || [])
        .flatMap((item) => item.content || [])
        .find((item) => item.type === 'output_text')?.text;
      if (!String(output || '').trim()) throw new Error('OpenAI returned no text.');
      this.#remember(context, text, String(output).trim());
      return { ok: true, source: 'openai', text: String(output).trim() };
    } finally {
      clearTimeout(timeout);
    }
  }

  async anthropicReply(text, context = {}) {
    const settings = this.config.getSettings();
    const apiKey = this.config.getSecret('anthropicKey');
    if (!apiKey) throw new Error('Claude Cloud Brain needs an API key in Settings.');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 60000);
    try {
      const response = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01'
        },
        body: JSON.stringify({
          model: settings.anthropicModel || 'claude-sonnet-5',
          max_tokens: 800,
          system: context.systemOverride || this.prompt(settings, context),
          messages: context.systemOverride
            ? [{ role: 'user', content: text }]
            : [...this.#historyFor(context), { role: 'user', content: text }]
        }),
        signal: controller.signal
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload?.error?.message || `Claude returned ${response.status}.`);
      this.#reportUsage(context, payload);
      const output = (payload.content || [])
        .filter((item) => item.type === 'text')
        .map((item) => item.text)
        .join('')
        .trim();
      if (!output) throw new Error('Claude returned no text.');
      this.#remember(context, text, output);
      return { ok: true, source: 'anthropic', text: output };
    } finally {
      clearTimeout(timeout);
    }
  }

  async localReply(text, context = {}) {
    context = { ...context, reader: 'ollama' };
    const settings = this.config.getSettings();
    const baseUrl = 'http://127.0.0.1:11434';
    const controller = new AbortController();
    this.activeController = controller;
    this.cancelledByUser = false;
    const timeout = setTimeout(() => controller.abort(), 120000);
    try {
      const tagsResponse = await fetch(`${baseUrl}/api/tags`, { signal: controller.signal });
      if (!tagsResponse.ok) throw new Error(`Ollama connection returned ${tagsResponse.status}.`);
      const tags = await tagsResponse.json();
      const installed = tags.models || [];
      const picked = pickModel(installed, settings.ollamaModel || 'qwen3:8b');
      if (!picked) throw new Error('Ollama is running, but it has no model installed.');
      const model = picked.name;
      const grounded = Boolean(context.systemOverride);
      const messages = [
        { role: 'system', content: context.systemOverride || this.prompt(settings, context) },
        ...(grounded ? [] : this.#historyFor(context)),
        { role: 'user', content: text }
      ];
      const onChunk = typeof context.onChunk === 'function' ? context.onChunk : null;
      const chat = async (withTools) => {
        const response = await fetch(`${baseUrl}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model, stream: true, messages,
            ...(withTools && this.registry ? { tools: toolSpecs(this.#registryFor(context, text)) } : {}),
            ...localTuning(settings)
          }),
          signal: controller.signal
        });
        if (!response.ok) {
          let detail = '';
          try { detail = (await response.json())?.error; } catch {}
          throw new Error(detail || `Local model returned ${response.status}.`);
        }
        const state = { content: '', toolCalls: [] };
        let buffered = '';
        let insideThink = false;
        const handleLine = (line) => {
          if (!line) return;
          let parsed;
          try { parsed = JSON.parse(line); } catch { return; }
          const before = state.content.length;
          accumulateStreamChunk(state, parsed);
          if (onChunk && state.content.length > before) {
            // Do not stream the model's <think> scratchpad to the screen.
            const addition = state.content.slice(before);
            if (addition.includes('<think>')) insideThink = true;
            if (!insideThink) onChunk(addition);
            if (addition.includes('</think>')) insideThink = false;
          }
        };
        for await (const piece of response.body) {
          buffered += Buffer.from(piece).toString('utf8');
          let index;
          while ((index = buffered.indexOf('\n')) >= 0) {
            handleLine(buffered.slice(0, index).trim());
            buffered = buffered.slice(index + 1);
          }
        }
        // A final chunk without a trailing newline must still count.
        handleLine(buffered.trim());
        return { content: state.content, tool_calls: state.toolCalls };
      };

      // Grounded document answers run once with no tools and no history write.
      let message = await chat(!grounded);
      let usedTools = [];
      for (let round = 0; !grounded && round < 2 && Array.isArray(message.tool_calls) && message.tool_calls.length; round += 1) {
        messages.push({ role: 'assistant', content: message.content || '', tool_calls: message.tool_calls });
        for (const call of message.tool_calls.slice(0, 3)) {
          const outcome = await executeToolCall(this.#registryFor(context, text), call);
          usedTools.push(call.function?.name);
          messages.push({ role: 'tool', content: JSON.stringify(outcome) });
        }
        // Partial text from the tool-deciding round is superseded.
        context.onReset?.();
        message = await chat(round === 0);
      }
      const output = String(message.content || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
      if (!output) throw new Error('The local model returned no text.');
      if (!grounded) this.#remember(context, text, output);
      return { ok: true, source: 'ollama', text: output, usedTools };
    } finally {
      clearTimeout(timeout);
    }
  }

  async testCloud(provider) {
    const settings = this.config.getSettings();
    const which = provider || this.cloudProvider();
    try {
      const result = which === 'openai'
        ? await this.openaiReply('Reply with exactly: Cloud Brain connected.')
        : await this.anthropicReply('Reply with exactly: Cloud Brain connected.');
      const model = which === 'openai' ? settings.openaiModel : settings.anthropicModel;
      return { ok: true, message: result.text, model, provider: which };
    } catch (error) {
      return { ok: false, message: error.name === 'AbortError' ? 'The Cloud Brain connection timed out.' : error.message, provider: which };
    }
  }

  // Answer a question using only the supplied document passages, and require
  // the model to cite them by [number]. Sources are labeled with filename and
  // page/section so citations point back to a real spot in a real file.
  async answerFromDocuments(question, passages, context = {}) {
    const settings = this.config.getSettings();
    const cite = (p, i) => `[${i + 1}] ${p.name}${p.page ? `, page ${p.page}` : p.section ? `, section ${p.section}` : ''}`;
    const sourcesBlock = passages.map((p, i) => `${cite(p, i)}\n${p.text}`).join('\n\n');
    const systemOverride = [
      `You are ${settings.assistantName || 'JARVIS'}, answering a question strictly from the document passages below.`,
      'Rules:',
      '- Use only the passages. If they do not contain the answer, say so plainly — do not use outside knowledge.',
      '- Cite every claim with its source number in square brackets, like [1] or [2].',
      '- Keep the answer short and spoken-plain. Lead with the answer.',
      '',
      `PASSAGES:\n${sourcesBlock}`
    ].join('\n');
    const groundedContext = { ...context, systemOverride, onChunk: context.onChunk, onReset: context.onReset };
    const mode = settings.aiMode || 'local';
    let result;
    if (mode !== 'local' && this.hasCloudKey()) {
      try { result = await this.cloudReply(question, groundedContext); }
      catch (cloudError) {
        try { result = await this.localReply(question, groundedContext); }
        catch (localError) { return { ok: false, source: 'local-core', text: `Could not answer from your documents. ${cloudError.message} / ${localError.message}` }; }
      }
    } else {
      try { result = await this.localReply(question, groundedContext); }
      catch (error) { return { ok: false, source: 'local-core', text: `Could not answer from your documents. ${explainOllamaError(error)}` }; }
    }
    return { ...result, sources: passages.map((p, i) => ({ n: i + 1, name: p.name, path: p.path, page: p.page, section: p.section })) };
  }

  // Describe an image with a vision-capable cloud model. base64 defaults to
  // PNG (screenshots); camera frames pass context.mimeType = 'image/jpeg'
  // and context.subject to replace the screenshot framing.
  async describeImage(base64, question, context = {}) {
    const provider = this.cloudProvider();
    const settings = this.config.getSettings();
    const mimeType = context.mimeType || 'image/png';
    const framing = context.subject || "You are looking at a screenshot of the user's screen.";
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 60000);
    const instruction = `${this.prompt(settings, context)}\n\n${framing} ${question}`;
    try {
      if (provider === 'anthropic') {
        const response = await fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-api-key': this.config.getSecret('anthropicKey'), 'anthropic-version': '2023-06-01' },
          body: JSON.stringify({
            model: settings.anthropicModel || 'claude-sonnet-5',
            max_tokens: 700,
            messages: [{ role: 'user', content: [
              { type: 'image', source: { type: 'base64', media_type: mimeType, data: base64 } },
              { type: 'text', text: instruction }
            ] }]
          }),
          signal: controller.signal
        });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload?.error?.message || `Claude returned ${response.status}.`);
        const text = (payload.content || []).filter((i) => i.type === 'text').map((i) => i.text).join('').trim();
        if (!text) throw new Error('Claude returned no description.');
        return { ok: true, source: 'anthropic', text };
      }
      if (provider === 'openai') {
        const response = await fetch('https://api.openai.com/v1/responses', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.config.getSecret('openaiKey')}` },
          body: JSON.stringify({
            model: settings.openaiModel || 'gpt-5-mini',
            input: [{ role: 'user', content: [
              { type: 'input_text', text: instruction },
              { type: 'input_image', image_url: `data:${mimeType};base64,${base64}` }
            ] }],
            max_output_tokens: 700,
            store: false
          }),
          signal: controller.signal
        });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload?.error?.message || `OpenAI returned ${response.status}.`);
        const text = payload.output_text || (payload.output || []).flatMap((i) => i.content || []).find((i) => i.type === 'output_text')?.text;
        if (!String(text || '').trim()) throw new Error('OpenAI returned no description.');
        return { ok: true, source: 'openai', text: String(text).trim() };
      }
      throw new Error('No Cloud Brain key is saved for vision.');
    } finally {
      clearTimeout(timeout);
    }
  }

  // Describe a camera frame. Local vision model first — frames only leave
  // this computer when the user explicitly turned on cloud camera analysis.
  async describeCameraFrame(jpegBase64, subject) {
    const settings = this.config.getSettings();
    const question = 'In one short sentence, describe who or what is visible and anything notable (people, vehicles, packages, animals). If nothing is happening, say so plainly.';
    const framing = `You are looking at a still frame from the security camera called "${subject}".`;
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 25000);
      try {
        const response = await fetch(`${settings.ollamaUrl || 'http://127.0.0.1:11434'}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: settings.cameraVisionModel || 'gemma3:4b',
            stream: false,
            messages: [{ role: 'user', content: `${framing} ${question}`, images: [jpegBase64] }]
          }),
          signal: controller.signal
        });
        const payload = await response.json();
        if (!response.ok) throw new Error(payload?.error || `Ollama returned ${response.status}.`);
        const text = String(payload?.message?.content || '').trim();
        if (!text) throw new Error('The local vision model returned no description.');
        return { ok: true, source: 'ollama-vision', text };
      } finally {
        clearTimeout(timeout);
      }
    } catch (localError) {
      if (settings.cameraCloudVision === true && this.hasCloudKey()) {
        try {
          return await this.describeImage(jpegBase64, question, { mimeType: 'image/jpeg', subject: framing });
        } catch (cloudError) {
          return { ok: false, text: '', detail: `${localError.message} / ${cloudError.message}` };
        }
      }
      return { ok: false, text: '', detail: localError.message };
    }
  }

  // ---- Agentic reply: one multi-step loop, three provider adapters. ----

  #initialMessages(text, context) {
    const settings = this.config.getSettings();
    return [
      { role: 'system', content: context.systemOverride || this.prompt(settings, context) },
      ...(context.systemOverride ? [] : this.#historyFor(context)),
      { role: 'user', content: String(text) }
    ];
  }

  // Names only files the tools really returned (file-claims.js). A document
  // being summarized may mention any file it likes: its text is right there.
  #checked(answer, text, messages, usedTools, context) {
    if (context.untrustedContent === true) return answer;
    return checkedAnswer({ answer, userText: text, messages, usedTools });
  }

  async #ollamaAgent(text, context) {
    context = { ...context, reader: 'ollama' };
    const settings = this.config.getSettings();
    let model = '';
    const baseUrl = 'http://127.0.0.1:11434';
    const controller = new AbortController();
    this.activeController = controller;
    this.cancelledByUser = false;
    const timeout = setTimeout(() => controller.abort(), 120000);
    try {
      const tagsResponse = await fetch(`${baseUrl}/api/tags`, { signal: controller.signal });
      if (!tagsResponse.ok) throw new Error(`Ollama connection returned ${tagsResponse.status}.`);
      const tags = await tagsResponse.json();
      const installed = tags.models || [];
      const picked = pickModel(installed, settings.ollamaModel || 'qwen3:8b');
      if (!picked) throw new Error('Ollama is running, but it has no model installed.');
      model = picked.name;
      // An answer about files is checked before it is shown, so it isn't
      // streamed: a made-up name must not flash past on the screen either.
      const unchecked = { ...context, onChunk: undefined };
      const held = (sent) => !context.untrustedContent && (aboutFiles(text) || sent.some((m) => m.role === 'tool' && isFileTool(m.name)));
      const adapter = { chat: (sent, specs, opts) => this.#ollamaChat(model, sent, specs, opts, controller, held(sent) ? unchecked : context) };
      const messages = this.#initialMessages(text, { ...context, model });
      const { text: raw, usedTools, passedOn } = await runAgent({ adapter, registry: this.#registryFor(context, text), messages, onStep: context.onStep, severalThings: severalThings(text) });
      if (passedOn.length) {
        // Whatever else he asked for in the same message goes first.
        const query = searchWords(passedOn.map((call) => call.arguments?.query), text);
        const nothing = !raw || /^\W*NONE\b/.test(raw) || /^\W*none\W*$/i.test(raw);
        // Beside a web answer, "I couldn't find that" from the brain that never
        // saw the results is the wrong half of a contradiction ("I couldn't
        // find a date" over a web answer giving it). What it really did, like
        // a saved task, is still said.
        // Not when it looked something up itself: "I don't see any tasks due
        // today" is a real answer to the other half of the message.
        const gaveUp = Boolean(query) && NOT_FOUND.test(raw) && usedTools.every((name) => name === WEB_SEARCH_TOOL.name);
        const rest = nothing || gaveUp ? whatWasDone(messages, text, query) : this.#checked(raw, text, messages, usedTools, context);
        if (!query && !rest) return await this.#ollamaAgent(text, { ...context, webSearch: 'not this time' });
        const web = query ? await this.#webAnswer(text, query, context, model, controller) : { ok: true, text: 'I didn’t search the web. Ask for that part again in one short sentence.' };
        this.#remember(context, text, [rest, web.noted].filter(Boolean).join('\n\n') || web.text);
        this.onLocalBrain({ ok: true, model });
        return {
          ok: web.ok, source: 'ollama', usedTools, model,
          text: [rest, web.text].filter(Boolean).join('\n\n'),
          ...(web.say ? { say: [rest, web.say].filter(Boolean).join('\n\n') } : {})
        };
      }
      if (!raw) throw Object.assign(new Error('The local model returned no text.'), { empty: true });
      const answer = this.#checked(raw, text, messages, usedTools, context);
      if (!context.systemOverride) this.#remember(context, text, answer);
      this.onLocalBrain({ ok: true, model });
      return { ok: true, source: 'ollama', text: answer, usedTools, model };
    } catch (error) {
      // One blank answer doesn't mean the brain is broken.
      if (!this.cancelledByUser && !error.empty) this.onLocalBrain({ ok: false, model, error });
      error.model = model;
      throw error;
    } finally { clearTimeout(timeout); }
  }

  // The part of a request that needs the web (core/web-search.js). The results
  // are read by a request with no tools, notes or conversation. They are not
  // remembered either: the next question would put them back beside the tools.
  // `noted` is what is remembered instead.
  async #webAnswer(text, query, context, model, controller) {
    const settings = this.config.getSettings();
    context.onStep?.({ index: 0, tool: WEB_SEARCH_TOOL.name, args: { query } });
    const found = await searchWeb(query, { address: settings.webSearchAddress, signal: controller.signal });
    if (!found.ok) return { ok: false, text: `${found.message} I was looking up “${query}”.`, noted: `(The web search for “${query}” didn't work.)` };
    const noted = `(Answered from a web search for “${query}”.)`;
    if (!found.results.length) return { ok: true, text: `I searched the web for “${query}” and found nothing.`, noted };
    const messages = webMessages({ question: text, query, results: found.results, name: settings.assistantName });
    // Checked before it is shown, so it isn't streamed.
    const turn = await this.#ollamaChat(model, messages, [], { stream: true }, controller, { ...context, onChunk: undefined, onReset: undefined });
    const raw = String(turn.text || '').trim();
    // A list of page titles is no answer, and it gets read out loud.
    const plain = plainWebAnswer(raw, found.results);
    const answer = plain ? checkedWebAnswer(plain, text)
      : raw ? 'The search found pages, but no clear answer in them. They’re listed below.'
        : 'The AI model came back with no answer, but here is what the search found.';
    return { ok: Boolean(raw), text: sourcesUnder(answer, query, found.results), say: answer, noted };
  }

  async #ollamaChat(model, messages, specs, opts, controller, context) {
    const wire = messages.map((m) => {
      if (m.role === 'assistant' && Array.isArray(m.toolCalls)) {
        return { role: 'assistant', content: m.content || '', tool_calls: m.toolCalls.map((c) => ({ function: { name: c.name, arguments: c.arguments || {} } })) };
      }
      if (m.role === 'tool') return { role: 'tool', content: m.content };
      return { role: m.role, content: m.content };
    });
    const response = await fetch('http://127.0.0.1:11434/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, stream: true, messages: wire, ...(specs && specs.length ? { tools: specs } : {}), ...localTuning(this.config.getSettings()) }),
      signal: controller.signal
    });
    if (!response.ok) {
      let detail = '';
      try { detail = (await response.json())?.error; } catch {}
      // Some models can talk but not use tools. Talking is better than nothing.
      if (specs?.length && /does not support tools/i.test(detail || '')) return this.#ollamaChat(model, messages.map((m) => (m.role === 'system' ? { ...m, content: m.content.replace(USE_WEB, NO_WEB_MODEL) } : m)), [], opts, controller, context);
      throw new Error(detail || `Local model returned ${response.status}.`);
    }
    const streaming = Boolean(opts && opts.stream && typeof context.onChunk === 'function');
    if (streaming) context.onReset?.();
    const state = { content: '', toolCalls: [] };
    let buffered = '';
    let insideThink = false;
    const handleLine = (line) => {
      if (!line) return;
      let parsed;
      try { parsed = JSON.parse(line); } catch { return; }
      const before = state.content.length;
      accumulateStreamChunk(state, parsed);
      if (streaming && state.content.length > before) {
        const addition = state.content.slice(before);
        if (addition.includes('<think>')) insideThink = true;
        if (!insideThink) context.onChunk(addition);
        if (addition.includes('</think>')) insideThink = false;
      }
    };
    for await (const piece of response.body) {
      buffered += Buffer.from(piece).toString('utf8');
      let index;
      while ((index = buffered.indexOf('\n')) >= 0) { handleLine(buffered.slice(0, index).trim()); buffered = buffered.slice(index + 1); }
    }
    handleLine(buffered.trim());
    return normalizeOllama({ content: state.content.replace(/<think>[\s\S]*?<\/think>/g, ''), tool_calls: state.toolCalls });
  }

  async #openaiAgent(text, context) {
    const settings = this.config.getSettings();
    const apiKey = this.config.getSecret('openaiKey');
    if (!apiKey) throw new Error('OpenAI Cloud Brain needs an API key in Settings.');
    // One stateless-but-replayable session per request: gpt-5.6 models reason
    // by default and chat/completions refuses tools+reasoning, so the agent
    // speaks /v1/responses and replays reasoning items between tool rounds.
    const session = new OpenAIResponsesSession();
    const adapter = { chat: (messages, specs) => this.#openaiChat(settings, apiKey, session, messages, specs, context) };
    const messages = this.#initialMessages(text, context);
    const { text: raw, usedTools } = await runAgent({ adapter, registry: this.#registryFor(context, text), messages, onStep: context.onStep });
    if (!raw) throw new Error('OpenAI returned no text.');
    const answer = this.#checked(raw, text, messages, usedTools, context);
    if (!context.systemOverride) this.#remember(context, text, answer);
    return { ok: true, source: 'openai', text: answer, usedTools };
  }

  async #openaiChat(settings, apiKey, session, messages, specs, context = {}) {
    const controller = new AbortController();
    // Reasoning models think before they answer; give them more room than chat did.
    const timeout = setTimeout(() => controller.abort(), 120000);
    try {
      const response = await fetch('https://api.openai.com/v1/responses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify(session.buildRequest(messages, specs, { model: settings.openaiModel || 'gpt-5-mini' })),
        signal: controller.signal
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload?.error?.message || `OpenAI returned ${response.status}.`);
      this.#reportUsage(context, payload);
      return session.absorb(payload);
    } finally { clearTimeout(timeout); }
  }

  async #anthropicAgent(text, context) {
    const settings = this.config.getSettings();
    const apiKey = this.config.getSecret('anthropicKey');
    if (!apiKey) throw new Error('Claude Cloud Brain needs an API key in Settings.');
    const adapter = { chat: (messages, specs) => this.#anthropicChat(settings, apiKey, messages, specs, context) };
    const messages = this.#initialMessages(text, context);
    const { text: raw, usedTools } = await runAgent({ adapter, registry: this.#registryFor(context, text), messages, onStep: context.onStep });
    if (!raw) throw new Error('Claude returned no text.');
    const answer = this.#checked(raw, text, messages, usedTools, context);
    if (!context.systemOverride) this.#remember(context, text, answer);
    return { ok: true, source: 'anthropic', text: answer, usedTools };
  }

  async #anthropicChat(settings, apiKey, messages, specs, context = {}) {
    const system = messages.find((m) => m.role === 'system')?.content || '';
    const convo = [];
    for (const m of messages.filter((item) => item.role !== 'system')) {
      if (m.role === 'tool') {
        // Claude needs every tool_result for one turn in a single user message.
        const block = { type: 'tool_result', tool_use_id: m.toolCallId || `tu_${m.name}`, content: m.content };
        const last = convo[convo.length - 1];
        if (last && last._toolResults) last.content.push(block);
        else convo.push({ role: 'user', content: [block], _toolResults: true });
      } else if (m.role === 'assistant' && Array.isArray(m.toolCalls)) {
        const blocks = [];
        if (m.content) blocks.push({ type: 'text', text: m.content });
        for (const c of m.toolCalls) blocks.push({ type: 'tool_use', id: c.id || `tu_${c.name}`, name: c.name, input: c.arguments || {} });
        convo.push({ role: 'assistant', content: blocks });
      } else {
        convo.push({ role: m.role, content: m.content });
      }
    }
    convo.forEach((item) => delete item._toolResults);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 60000);
    try {
      const response = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: settings.anthropicModel || 'claude-sonnet-5', max_tokens: 1024, system, messages: convo, ...(specs && specs.length ? { tools: anthropicTools(specs) } : {}) }),
        signal: controller.signal
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload?.error?.message || `Claude returned ${response.status}.`);
      this.#reportUsage(context, payload);
      return normalizeAnthropic(payload.content, payload.stop_reason);
    } finally { clearTimeout(timeout); }
  }

  async reply(text, context = {}) {
    const settings = this.config.getSettings();
    // forceMode lets the night shift pin a job to the free local model no
    // matter what aiMode says — cloud never runs unattended by accident.
    // "ollama: ..." and "cloud: ..." (src/brain-words.js) pin it the same way.
    const mode = context.forceMode || settings.aiMode || 'local';
    const cloudAgent = async () => {
      const provider = this.cloudProvider();
      // Whatever the caller said, this is the cloud asking.
      const asCloud = { ...context, reader: 'cloud' };
      if (provider === 'anthropic') return this.#anthropicAgent(text, asCloud);
      if (provider === 'openai') return this.#openaiAgent(text, asCloud);
      throw new Error('No Cloud Brain key is saved. Add a Claude or OpenAI key in Settings.');
    };
    if (mode === 'cloud') {
      try { return await cloudAgent(); }
      catch (error) {
        return { ok: false, source: 'cloud-core', text: `Cloud Brain could not respond. ${error.message}`, detail: error.message };
      }
    }
    if (mode === 'auto' && this.hasCloudKey()) {
      try { return await cloudAgent(); }
      catch (cloudError) {
        try {
          const local = await this.#ollamaAgent(text, context);
          return { ...local, detail: `Cloud unavailable; used Ollama. ${cloudError.message}` };
        } catch (localError) {
          return { ok: false, source: 'ollama', text: 'Neither Cloud Brain nor Ollama could respond.', detail: `${cloudError.message} / ${localError.message}` };
        }
      }
    }
    try { return await this.#ollamaAgent(text, context); }
    catch (error) {
      if (this.cancelledByUser) return { ok: true, source: 'ollama', text: 'Stopped.', cancelled: true };
      return { ok: false, source: 'ollama', text: explainOllamaError(error, error.model), detail: error.message };
    }
  }
}

module.exports = { AIService, accumulateStreamChunk, localTuning };
