const { toolSpecs, executeToolCall } = require('./tool-registry');

// Provider-agnostic multi-step tool loop. The adapter does one round-trip and
// returns { text, toolCalls }; all control flow (cap, repeat guard, tool
// execution, forcing a final answer) lives here so every brain behaves alike.
async function runAgent({ adapter, registry, messages, maxSteps = 8, onStep, severalThings = true }) {
  const specs = toolSpecs(registry || []);
  const seen = new Set();
  const usedTools = [];
  let steps = 0;
  // Calls to a tool with a `passOn` note (web_search). They are not run here:
  // the brain gets the fixed note, the caller gets the calls, and nothing they
  // bring back can reach a turn that still holds tools.
  const passedOn = [];
  const passOnNote = (name) => (registry || []).find((tool) => tool.name === name)?.passOn;

  // First turn: tools available.
  let turn = await adapter.chat(messages, specs, { stream: false });

  while (Array.isArray(turn.toolCalls) && turn.toolCalls.length && steps < maxSteps) {
    // Repeat guard: if every proposed call was already made, stop looping and
    // force a final tool-free answer instead of returning the empty tool turn.
    const fresh = turn.toolCalls.filter((call) => !seen.has(`${call.name}:${JSON.stringify(call.arguments || {})}`));
    if (!fresh.length) { turn = await adapter.chat(messages, [], { stream: !passedOn.length }); break; }

    // Respond to EVERY call in the turn (OpenAI/Anthropic require a result for
    // each), but EXECUTE at most three per round — the fan-out cap the legacy
    // single-shot path always had. Calls past the cap get an honest refusal
    // result instead of silence, so the model can re-issue what still matters
    // next round while a runaway turn can't fan out into unbounded work.
    messages.push({ role: 'assistant', content: turn.text || '', toolCalls: turn.toolCalls });
    for (const [index, call] of turn.toolCalls.entries()) {
      seen.add(`${call.name}:${JSON.stringify(call.arguments || {})}`);
      const note = passOnNote(call.name);
      if (note) {
        passedOn.push(call);
        usedTools.push(call.name);
        messages.push({ role: 'tool', toolCallId: call.id, name: call.name, content: JSON.stringify({ ok: true, note }) });
        continue;
      }
      const outcome = index < 3
        ? await executeToolCall(registry, { function: { name: call.name, arguments: call.arguments || {} } })
        : { ok: false, error: 'Fan-out cap: only the first 3 tool calls in a round run. Re-issue this call next round if it still matters.' };
      if (index < 3) usedTools.push(call.name);
      messages.push({ role: 'tool', toolCallId: call.id, name: call.name, content: JSON.stringify(outcome) });
      if (typeof onStep === 'function') onStep({ index: steps, tool: call.name, args: call.arguments || {}, result: outcome });
    }
    steps += 1;
    // With only one thing asked for, there is nothing left for the brain to say.
    if (!severalThings && passedOn.length && usedTools.every(passOnNote)) return { text: '', usedTools, steps, passedOn };
    // Next turn: keep tools until the cap; the final call is tool-free to force text.
    // After a passed-on call this is only part of the answer, so it isn't streamed.
    turn = await adapter.chat(messages, steps < maxSteps ? specs : [], { stream: !passedOn.length });
  }

  return { text: String(turn.text || '').trim(), usedTools, steps, passedOn };
}

module.exports = { runAgent };
