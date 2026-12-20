// Last-resort safety net: anything that escapes every try/catch in this
// window is reported to the main-process crash log instead of vanishing.
// Guarded like the exports below: node:test requires this file without a window.
if (typeof window !== 'undefined') {
  window.addEventListener('error', (event) => {
    window.jarvis.reportError({
      source: 'main-window',
      message: event.message,
      stack: event.error ? event.error.stack : `${event.filename}:${event.lineno}:${event.colno}`
    });
  });
  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason;
    window.jarvis.reportError({
      source: 'main-window',
      name: reason && reason.name,
      message: (reason && reason.message) || String(reason),
      stack: reason && reason.stack
    });
  });
}

const $ = (id) => document.getElementById(id);
const RESET_LAYOUT = {
  tasks: { x: 74, y: 8, w: 24, h: 58 }, performance: { x: 2, y: 8, w: 22, h: 44 },
  memory: { x: 2, y: 54, w: 24, h: 36 }, activity: { x: 74, y: 62, w: 24, h: 32 },
  'quick-commands': { x: 2, y: 54, w: 22, h: 38 }, projects: { x: 74, y: 8, w: 24, h: 38 },
  'file-explorer': { x: 12, y: 6, w: 76, h: 78 }, 'document-viewer': { x: 18, y: 5, w: 64, h: 76 },
  cameras: { x: 26, y: 8, w: 46, h: 60 }, 'night-shift': { x: 38, y: 8, w: 24, h: 42 },
  terminal: { x: 28, y: 46, w: 44, h: 46 }, browser: { x: 22, y: 8, w: 56, h: 72 }
};
const state = {
  settings: {},
  tasks: [],
  memories: [],
  activity: [],
  hiddenModules: [],
  layout: {},
  editing: false,
  activeProject: 'general',
  taskFilter: 'open',
  recording: null,
  pendingApproval: '',
  voiceStatus: {},
  ollamaStatus: {},
  cloudConfigured: false,
  anthropicConfigured: false,
  updateUrl: '',
  currentDirectory: '',
  searchResults: [],
  searchTemporary: false,
  searchActive: false,
  saveTimer: null,
  schedules: [],
  // The "which one should I read?" list on screen, waiting for a click.
  pick: null,
  // The user closed the file window while a search was still running.
  searchDismissed: false
};

function showToast(message, duration = 3200) {
  const toast = $('toast');
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => toast.classList.remove('show'), duration);
}

// Voice errors used to collapse into one "not ready — install it" line, so a
// buyer whose voice WAS installed (all diagnostics green) got told to install
// it while the real cause — a crashed engine, a failed decode, a timeout —
// was thrown away. Only say "install" when it genuinely isn't installed;
// otherwise show the actual reason so it can be reported and fixed.
function friendlyError(error, voiceStatus = (typeof state !== 'undefined' ? state.voiceStatus : undefined)) {
  const message = String(error?.message || error || 'Something went wrong.');
  if (/openai|api key|cloud brain|quota|billing/i.test(message)) return message;
  if (/local voice|transcription|python|whisper/i.test(message)) {
    const notInstalled = /install local voice/i.test(message) || voiceStatus?.installed === false;
    if (notInstalled) return 'Local voice is not installed yet. Open Settings and select Install Local Voice.';
    const detail = message.replace(/^Error:\s*/i, '').replace(/[.\s]+$/, '').slice(0, 220);
    return `Local voice hit a problem: ${detail}. If it keeps happening, open Voice Diagnostics and select Repair Voice.`;
  }
  if (/ollama|fetch failed|ECONNREFUSED/i.test(message)) return 'Ollama is offline. Your tasks and file tools still work normally.';
  if (/permission|microphone|media/i.test(message)) return 'Windows is not allowing microphone access. Check Microphone Privacy settings.';
  return 'That command did not finish. Try it again or check Settings.';
}

// --- Voice interrupt --------------------------------------------------
// A deliberately small, strict set of phrases that mean "stop talking right
// now." Matched against the WHOLE utterance (after stripping a leading
// "Jarvis"/"Hey Jarvis" address) so a real command that merely contains the
// word "stop" — "stop the timer" — still reaches the brain normally.
const INTERRUPT_PHRASES = ['stop', 'shut up', 'quiet', 'nevermind', 'never mind', 'cancel that'];

function isInterrupt(transcript, assistantName) {
  const normalized = String(transcript || '')
    .toLowerCase()
    .replace(/[.,!?]+/g, '')
    .trim();
  if (!normalized) return false;
  // The wake word is normally consumed before recording starts, but if the
  // user still addresses him by name ("Max, stop") strip it before matching.
  // 'jarvis' stays as an alternative alongside the chosen name — the master
  // build and whisper's own spellings of "Jarvis" both keep working. The name
  // is regex-escaped: a buyer can legally name him "C++".
  const name = String(assistantName ?? state?.settings?.assistantName ?? 'jarvis')
    .toLowerCase().trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const address = new RegExp(`^(?:hey\\s+)?(?:jarvis${name && name !== 'jarvis' ? `|${name}` : ''})[, ]*`);
  const withoutAddress = normalized.replace(address, '').trim();
  return INTERRUPT_PHRASES.includes(withoutAddress || normalized);
}

function setCoreState(coreState, kicker) {
  const labels = { ready: 'READY', listening: 'LISTENING', processing: 'PROCESSING', speaking: 'RESPONDING', error: 'ATTENTION', exploding: 'SEARCHING', driving: 'HANDS ON SCREEN' };
  $('core-state').textContent = labels[coreState] || coreState.toUpperCase();
  $('core-kicker').textContent = kicker || (coreState === 'ready' ? 'AWAITING DIRECTIVE' : 'LOCAL NEURAL PATH ACTIVE');
  document.body.classList.toggle('listening', coreState === 'listening');
  document.body.classList.toggle('recording', coreState === 'listening');
  window.jarvisHologram?.setState(coreState);
  window.JarvisCommandCenter?.setJarvisState?.(coreState);
  window.JarvisDefense?.setOrbState?.(coreState);
  window.jarvis.setUIState(coreState, kicker || labels[coreState]);
}

function setResponse(message, { terminal: toTerminal = true } = {}) {
  $('jarvis-response').textContent = message;
  window.JarvisCommandCenter?.setResponse?.(message);
  showOrbReply(message);
  // A streamed reply calls this once per chunk with the text so far; the
  // console gets the finished reply once, when submitCommand returns it.
  if (!toTerminal) return;
  // Everything JARVIS says also scrolls past in the console. Lines that start
  // with "› " are the echo of what you just asked, not his answer.
  const text = String(message || '');
  if (text.startsWith('› ')) terminal.heard(text.slice(2));
  else terminal.say(text);
}

// With the command bar closed there is nowhere for JARVIS's words to land, so
// they surface under the orb for a few seconds and then fade. Nothing but him
// on screen, and you still see what he said.
let orbReplyTimer = null;
let orbReplyFade = null;
function showOrbReply(message) {
  const reply = $('orb-reply');
  if (!reply) return;
  clearTimeout(orbReplyTimer);
  clearTimeout(orbReplyFade);
  reply.classList.remove('fading');
  if (!message || !state.hiddenModules.includes('command')) {
    reply.hidden = true;
    return;
  }
  reply.textContent = message;
  reply.hidden = false;
  orbReplyTimer = setTimeout(() => {
    reply.classList.add('fading');
    orbReplyFade = setTimeout(() => {
      reply.hidden = true;
      reply.classList.remove('fading');
    }, 700);
  }, 9000);
}

function showDocumentOutput(title, content) {
  $('document-title').textContent = String(title || 'DOCUMENT SUMMARY').toUpperCase();
  $('document-output').textContent = String(content || 'No document content was returned.');
  state.hiddenModules = state.hiddenModules.filter((item) => item !== 'document-viewer');
  renderModuleVisibility();
  scheduleLayoutSave();
  window.JarvisCommandCenter?.showDocument?.(title, content);
}

// The button acts on the model in the box, so once the box is changed it
// stops describing the old one.
let connectLabel = 'CONNECT / REPAIR OLLAMA';
function labelConnectButton() {
  const { missing, model } = state.ollamaStatus || {};
  const plain = (name) => String(name || '').trim().toLowerCase().replace(/:latest$/, '');
  const typed = plain($('setting-ollama-model').value);
  const button = $('connect-ollama');
  const changed = !button.disabled && Boolean(missing || model) && typed && typed !== plain(missing || model);
  button.textContent = changed ? 'USE THIS MODEL' : connectLabel;
}

function renderOllamaStatus(status = {}) {
  state.ollamaStatus = status;
  const ready = Boolean(status.ready);
  // Green means a model really loaded. Ollama answering the door isn't proof:
  // it does that even when it can't run anything.
  const verified = ready && Boolean(status.verified);
  $('ollama-title').textContent = verified ? 'LOCAL BRAIN ONLINE'
    : ready ? 'OLLAMA IS RUNNING'
      : status.state === 'error' ? 'LOCAL BRAIN NOT WORKING'
        : status.state === 'testing' ? 'TESTING LOCAL BRAIN'
          : String(status.state || 'CONNECTING').replace(/-/g, ' ').toUpperCase();
  $('ollama-detail').textContent = status.message || 'No API key or credits required.';
  const color = verified ? '#61efb2' : status.state === 'error' ? '#ff766d' : '#ffb21f';
  $('ollama-light').style.background = color;
  $('ollama-light').style.boxShadow = `0 0 8px ${color}`;
  const busy = ['connecting', 'starting', 'downloading', 'testing'].includes(status.state);
  $('connect-ollama').disabled = busy;
  connectLabel = status.state === 'downloading' && status.percent !== null && status.percent !== undefined
    ? `DOWNLOADING LOCAL BRAIN — ${status.percent}%`
    : status.state === 'testing' ? 'TESTING…'
      : busy ? 'CONNECTING…'
        : verified ? 'OLLAMA CONNECTED'
          : status.missing ? `DOWNLOAD ${status.missing.toUpperCase()}`
            : ready ? 'TEST LOCAL BRAIN' : 'CONNECT / REPAIR OLLAMA';
  labelConnectButton();
  // What a reply just proved belongs in Settings only: the reply itself is on
  // the screen.
  if (status.quiet || !status.message) return;
  const line = verified ? 'Ollama is connected. Open-ended local conversation is ready.'
    : ready && !status.missing ? `Ollama is running with ${status.model}.` : status.message;
  // Steps on the way (a download counting up) stay out of the console.
  setResponse(line, { terminal: !busy });
}

// The choices under MODEL SIZE: three suggestions, whatever else is already
// in Ollama, and typing a name by hand.
const MODEL_SIZES = [
  ['qwen3:4b', 'SMALL · FASTEST · ~3 GB'],
  ['qwen3:8b', 'BALANCED · RECOMMENDED · ~5 GB'],
  ['qwen3:14b', 'ADVANCED · NEEDS 10+ GB']
];

function renderModelChoices(installed = null) {
  const select = $('setting-ollama-preset');
  const have = new Set((installed || []).map((name) => name.toLowerCase()));
  const option = (value, label) => { const item = document.createElement('option'); item.value = value; item.textContent = label; return item; };
  select.replaceChildren(
    ...MODEL_SIZES.map(([name, label]) => option(name, !installed ? label : `${label} · ${have.has(name) ? 'INSTALLED' : 'NOT DOWNLOADED'}`)),
    ...(installed || []).filter((name) => !MODEL_SIZES.some(([size]) => size === name.toLowerCase())).map((name) => option(name, `${name.toUpperCase()} · INSTALLED`)),
    option('custom', 'CUSTOM MODEL NAME')
  );
  syncModelChoice();
}

function syncModelChoice() {
  const select = $('setting-ollama-preset');
  const typed = $('setting-ollama-model').value.trim().toLowerCase();
  const match = [...select.options].find((item) => item.value.toLowerCase() === typed || item.value.toLowerCase() === `${typed}:latest`);
  select.value = match ? match.value : 'custom';
  labelConnectButton();
}

async function refreshModelChoices() {
  try { renderModelChoices(await window.jarvis.ollamaModels()); } catch { /* the suggestions are still there */ }
}

async function connectOllama(options = {}) {
  renderOllamaStatus({ state: 'connecting', ready: false, message: 'Connecting to the local brain…' });
  try {
    // Every step, the last one included, arrives as an ollama:status event.
    await window.jarvis.connectOllama(options);
    if (options.model) state.settings.ollamaModel = options.model;
    refreshModelChoices();
  } catch (error) {
    renderOllamaStatus({ state: 'error', ready: false, message: friendlyError(error) });
  }
}

function renderCloudStatus(configured, message = '') {
  state.cloudConfigured = Boolean(configured);
  const color = configured ? '#61efb2' : '#ffb21f';
  $('cloud-light').style.background = color;
  $('cloud-light').style.boxShadow = `0 0 8px ${color}`;
  $('cloud-title').textContent = configured ? 'CLOUD BRAIN CONNECTED' : 'NOT CONNECTED';
  $('cloud-detail').textContent = message || (configured
    ? 'OpenAI API key is encrypted and ready.'
    : 'Recommended for slower GPUs. Uses separate prepaid API credits.');
  $('remove-openai').disabled = !configured;
}

function renderClaudeStatus(configured, message = '') {
  state.anthropicConfigured = Boolean(configured);
  const color = configured ? '#61efb2' : '#ffb21f';
  $('claude-light').style.background = color;
  $('claude-light').style.boxShadow = `0 0 8px ${color}`;
  $('claude-title').textContent = configured ? 'CLAUDE BRAIN CONNECTED' : 'NOT CONNECTED';
  $('claude-detail').textContent = message || (configured
    ? 'Anthropic API key is encrypted and ready.'
    : "Anthropic's Claude models. Uses separate prepaid API credits.");
  $('remove-anthropic').disabled = !configured;
}

async function connectAnthropic() {
  const key = $('setting-anthropic-key').value.trim();
  if (!key) return showToast('Paste your Anthropic API key first.');
  $('connect-anthropic').disabled = true;
  $('connect-anthropic').textContent = 'TESTING…';
  renderClaudeStatus(false, 'Testing Claude Cloud Brain…');
  try {
    // Keep the folder list being edited: the saved copy coming back would
    // otherwise replace it before SAVE SETTINGS.
    const searchRoots = state.settings.searchRoots;
    state.settings = { ...(await window.jarvis.saveSettings({
      aiMode: $('setting-ai-mode').value,
      anthropicModel: $('setting-anthropic-model').value,
      cloudProvider: 'anthropic'
    })), searchRoots };
    $('setting-cloud-provider').value = 'anthropic';
    const result = await window.jarvis.saveAnthropicKey(key);
    $('setting-anthropic-key').value = '';
    renderClaudeStatus(result.ok, result.message);
    showToast(result.ok ? 'Claude Brain connected.' : result.message, 5500);
  } catch (error) {
    renderClaudeStatus(false, friendlyError(error));
  } finally {
    $('connect-anthropic').disabled = false;
    $('connect-anthropic').textContent = 'SAVE KEY & TEST';
  }
}

async function connectOpenAI() {
  const key = $('setting-openai-key').value.trim();
  if (!key) return showToast('Paste your OpenAI API key first.');
  $('connect-openai').disabled = true;
  $('connect-openai').textContent = 'TESTING…';
  renderCloudStatus(false, 'Testing OpenAI Cloud Brain…');
  try {
    const searchRoots = state.settings.searchRoots;
    state.settings = { ...(await window.jarvis.saveSettings({
      aiMode: $('setting-ai-mode').value,
      openaiModel: $('setting-openai-model').value
    })), searchRoots };
    const result = await window.jarvis.saveOpenAIKey(key);
    $('setting-openai-key').value = '';
    renderCloudStatus(result.ok, result.message);
    showToast(result.ok ? 'Cloud Brain connected.' : result.message, 5500);
  } catch (error) {
    renderCloudStatus(false, friendlyError(error));
  } finally {
    $('connect-openai').disabled = false;
    $('connect-openai').textContent = 'SAVE KEY & TEST';
  }
}

// ---------- Licensing ----------
// Gone. JARVIS is completely free (2026-07-26) — every build reports an
// active licence (core/edition.js), the FEATURES tab is static HTML, and the
// dormant gate machinery lives entirely in the main process.

function selectVoice() {
  const voices = speechSynthesis.getVoices();
  // A voice the user picked in Settings always wins.
  if (state.settings.voiceName) {
    const chosen = voices.find((voice) => voice.name === state.settings.voiceName);
    if (chosen) return chosen;
  }
  // Auto: chase the JARVIS feel — a British male voice first, then any British,
  // then a known male voice, then any English voice at all.
  const britishMale = ['Ryan', 'George', 'Daniel'];
  return voices.find((voice) => voice.lang === 'en-GB' && britishMale.some((name) => voice.name.includes(name)))
    || voices.find((voice) => britishMale.some((name) => voice.name.includes(name)))
    || voices.find((voice) => voice.lang === 'en-GB')
    || voices.find((voice) => ['Guy', 'David', 'Mark'].some((name) => voice.name.includes(name)))
    || voices.find((voice) => voice.lang.startsWith('en'))
    || null;
}

// The Kokoro voice list comes from the model's own metadata rather than a
// hardcoded table here, so the picker can never drift out of step with what the
// model actually contains. Grades are shown because they are genuinely useful
// context — though Adam picked bm_daniel, the lowest-graded of the candidates,
// by ear, which is the right way to choose a voice.
async function populateKokoroVoices() {
  const select = $('setting-kokoro-voice');
  if (!select) return;
  const result = await window.jarvis.ttsVoices().catch(() => ({ ok: false, voices: [] }));
  const chosen = state.settings.kokoroVoice || 'bm_daniel';

  if (!result.ok || !result.voices.length) {
    // The model loads asynchronously at launch, so an empty list here is a
    // "not yet", not a failure. Keep the saved voice selectable meanwhile.
    select.replaceChildren(new Option(`${chosen.toUpperCase()} · LOADING VOICE MODEL…`, chosen));
    select.value = chosen;
    return;
  }

  const british = (voice) => /gb/i.test(voice.language || '');
  const sorted = result.voices
    .filter((voice) => /^(a|b)[mf]_/.test(voice.id))
    .sort((a, b) => (british(b) - british(a)) || String(a.id).localeCompare(String(b.id)));

  select.replaceChildren(...sorted.map((voice) => new Option(
    `${voice.id.toUpperCase()} · ${british(voice) ? 'BRITISH' : 'AMERICAN'} ${String(voice.gender || '').toUpperCase()} · ${voice.grade || '?'}`,
    voice.id
  )));
  select.value = chosen;
}

function populateVoiceSelect() {
  const select = $('setting-voice-name');
  if (!select) return;
  const voices = speechSynthesis.getVoices().filter((voice) => voice.lang.toLowerCase().startsWith('en'));
  const rank = (voice) => (voice.lang === 'en-GB' ? 0 : 10) + (/Ryan|George|Daniel|Guy|David|Mark/i.test(voice.name) ? 0 : 2);
  voices.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  select.replaceChildren();
  const auto = document.createElement('option');
  auto.value = ''; auto.textContent = 'AUTO · BRITISH IF AVAILABLE';
  select.appendChild(auto);
  for (const voice of voices) {
    const option = document.createElement('option');
    option.value = voice.name;
    option.textContent = `${voice.name} · ${voice.lang}${voice.lang === 'en-GB' ? ' · UK' : ''}`;
    select.appendChild(option);
  }
  select.value = state.settings.voiceName || '';
}

const AUDITION_LINE = 'Good evening. All systems are online and at your service.';

// Auditions must go through whichever engine is actually selected, or the
// button demonstrates a voice JARVIS will never use.
function auditionVoice() {
  stopCurrentSpeech();
  speechSynthesis?.cancel();

  const kokoroVoice = $('setting-kokoro-voice')?.value;
  if (state.settings.ttsEngine !== 'system' && kokoroVoice) {
    window.jarvis.speak(AUDITION_LINE, kokoroVoice).then((result) => {
      if (!result?.ok) return auditionSystemVoice();
      const audio = new Audio(URL.createObjectURL(new Blob([result.wav], { type: 'audio/wav' })));
      audio.volume = .92;
      currentSpeech = audio;
      audio.onended = () => { URL.revokeObjectURL(audio.src); if (currentSpeech === audio) currentSpeech = null; };
      audio.play().catch(auditionSystemVoice);
    }).catch(auditionSystemVoice);
    return;
  }
  auditionSystemVoice();
}

function auditionSystemVoice() {
  if (!('speechSynthesis' in window)) return;
  const name = $('setting-voice-name').value;
  const voice = name ? speechSynthesis.getVoices().find((item) => item.name === name) : selectVoice();
  speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(AUDITION_LINE);
  if (voice) utterance.voice = voice;
  utterance.rate = .98; utterance.pitch = .88; utterance.volume = .92;
  speechSynthesis.speak(utterance);
}

// --- Speech resilience -------------------------------------------------
// Chromium can silently drop an in-flight SpeechSynthesisUtterance into a
// paused state — speaking stays true, paused flips true, and neither onend
// nor onerror ever fires — when JARVIS loses focus or is fully occluded by
// another window (observed here: File Explorer covering the app). This is
// NOT the same thing backgroundThrottling:false already guards against (that
// flag only governs JS timer/animation throttling); it happens at the audio/
// occlusion layer instead, so it needs its own recovery path. A single
// resume() before speak() (the pre-existing line below) only helps an
// utterance that was ALREADY stuck from a previous call — it does nothing
// for one that gets paused mid-playback, which is the realistic case here.
// A short watchdog that keeps nudging resume() for as long as an utterance
// is outstanding fixes that: resume() is a harmless no-op when nothing is
// paused, and reliably un-sticks the engine when something is.
let speechWatchdog = null;

// Pure decision function, unit-tested in test/speech-resilience.test.js.
// Given a snapshot of speechSynthesis's tri-state (speaking/paused/pending),
// decide whether it's worth calling resume() right now: only when there is
// an utterance actually in flight (speaking or queued) AND the engine has
// reported itself paused. Calling resume() with nothing queued or nothing
// paused is harmless, but skipping it keeps the watchdog from doing pointless
// work every tick.
function shouldAttemptResume(synthState) {
  if (!synthState) return false;
  const { speaking, paused, pending } = synthState;
  return Boolean(paused && (speaking || pending));
}

function stopSpeechWatchdog() {
  if (speechWatchdog) {
    clearInterval(speechWatchdog);
    speechWatchdog = null;
  }
}

function startSpeechWatchdog() {
  stopSpeechWatchdog();
  speechWatchdog = setInterval(() => {
    if (!('speechSynthesis' in window)) return stopSpeechWatchdog();
    const synthState = {
      speaking: speechSynthesis.speaking,
      paused: speechSynthesis.paused,
      pending: speechSynthesis.pending
    };
    if (shouldAttemptResume(synthState)) {
      speechSynthesis.resume();
    } else if (!synthState.speaking && !synthState.pending) {
      // Utterance finished (or was cancelled) without the interval getting
      // cleared by onend/onerror — stop polling rather than run forever.
      stopSpeechWatchdog();
    }
  }, 300);
}

// A short two-tone chime marking the moment JARVIS's hands go on (rising) and
// off (falling) the screen — audible even if you aren't looking at the orb or
// the STOP window. Synthesized so there is no audio asset to ship.
let driveAudioContext = null;
function playDriveCue(kind) {
  try {
    driveAudioContext = driveAudioContext || new (window.AudioContext || window.webkitAudioContext)();
    const context = driveAudioContext;
    const tones = kind === 'start' ? [523, 784] : [784, 523];
    tones.forEach((frequency, index) => {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      const at = context.currentTime + index * 0.14;
      oscillator.frequency.value = frequency;
      oscillator.type = 'sine';
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(0.18, at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.13);
      oscillator.connect(gain).connect(context.destination);
      oscillator.start(at);
      oscillator.stop(at + 0.15);
    });
  } catch { /* a missing chime must never break a session */ }
}

// ---------- Staged quips: the self-destruct scene ----------
// A quip may stage a scene instead of just saying a line (core/quips.js).
// Self-destruct: the whole room goes red, a two-tone klaxon runs for four
// seconds, and only then does he admit he's kidding. Everything here is
// synthesized or CSS — no asset ships, and every failure path still ends in
// the punchline being said, because the gag failing silently is worse than
// no gag at all.
let alarmContext = null;
let alarmStop = null;

function startAlarm(seconds) {
  try {
    alarmContext = alarmContext || new (window.AudioContext || window.webkitAudioContext)();
    const context = alarmContext;
    const gain = context.createGain();
    gain.gain.value = 0.14;
    gain.connect(context.destination);
    const oscillator = context.createOscillator();
    oscillator.type = 'square';
    const start = context.currentTime;
    // Alternating two-tone klaxon: 620 Hz / 440 Hz, swapping every 0.4s.
    for (let step = 0; step * 0.4 < seconds; step += 1) {
      oscillator.frequency.setValueAtTime(step % 2 ? 440 : 620, start + step * 0.4);
    }
    oscillator.connect(gain);
    oscillator.start(start);
    oscillator.stop(start + seconds);
    return () => { try { oscillator.stop(); } catch {} };
  } catch {
    return () => {};
  }
}

function runSelfDestruct(effect) {
  const seconds = Math.max(0.5, Number(effect?.ms || 8000) / 1000);
  const pauseMs = Math.max(0, Number(effect?.pauseMs) || 0);
  const punchline = String(effect?.punchline || '');
  if (alarmStop) alarmStop();
  document.body.classList.add('self-destruct');
  alarmStop = startAlarm(seconds);
  setTimeout(() => {
    // The room drops back to normal the instant the alarm cuts, and then
    // NOTHING happens for a beat. That silence is the comic timing — a
    // written laugh was tried here first and the voice engine simply read it
    // aloud (see core/quips.js), so the pause does the work instead.
    document.body.classList.remove('self-destruct');
    if (alarmStop) { alarmStop(); alarmStop = null; }
    if (!punchline) { setCoreState('ready'); return; }
    // Every failure path above still reaches this line — a gag that dies
    // silently is worse than no gag at all (Adam, 2026-07-27).
    setTimeout(() => { setResponse(punchline); speak(punchline); }, pauseMs);
  }, seconds * 1000);
}

// JARVIS's voice, in two tiers. Kokoro (rendered on the GPU by the hidden
// voice worker) is the real voice; the Windows SAPI voice below is the net it
// falls into whenever Kokoro cannot be trusted — model still loading, no GPU,
// synthesis failed, or a render that came back containing no actual sound.
//
// Nothing here ever chooses silence: every failure path ends in speech.
let currentSpeech = null;
// Long replies play as a run of short pieces. Each new speak() or a barge-in
// bumps speechRun, which tells a run still in progress to stop where it is;
// finishCurrentPiece releases the piece that was playing so it does not wait
// forever for an "ended" that pause() never fires.
let speechRun = 0;
let finishCurrentPiece = null;

function stopCurrentSpeech() {
  speechRun += 1;
  if (currentSpeech) {
    currentSpeech.pause();
    URL.revokeObjectURL(currentSpeech.src);
    currentSpeech = null;
  }
  if (finishCurrentPiece) { finishCurrentPiece(false); finishCurrentPiece = null; }
  endSpeechVisuals();
}

// ---------- He comes alive ----------
// His own voice drives the orb — the same RMS curve the microphone path uses,
// so he moves to his voice exactly the way he moves to yours — and his words
// caption live under the sphere while he speaks. The math lives in
// orb-voice.js; this block owns only the WebAudio plumbing and the caption
// element. Rule one: the visuals must never cost him his voice — if the
// audio context won't run, he speaks unadorned.
let speechAudioContext = null;
let speechVisualFrame = 0;

function orbCaption(text) {
  const reply = $('orb-reply');
  if (!reply) return;
  clearTimeout(orbReplyTimer);
  clearTimeout(orbReplyFade);
  reply.classList.remove('fading');
  reply.textContent = text;
  reply.hidden = !text;
}

function endSpeechVisuals(fullText) {
  cancelAnimationFrame(speechVisualFrame);
  speechVisualFrame = 0;
  window.jarvisHologram?.setAudioLevel(0);
  window.JarvisDefense?.setOrbAudioLevel?.(0);
  window.jarvis?.setUIAudio?.(0);
  const reply = $('orb-reply');
  if (!reply || reply.hidden) return;
  if (fullText) reply.textContent = fullText;
  // With the command bar hidden the words linger the usual nine seconds;
  // with it visible the response dock already holds them, so fade sooner.
  orbReplyTimer = setTimeout(() => {
    reply.classList.add('fading');
    orbReplyFade = setTimeout(() => {
      reply.hidden = true;
      reply.classList.remove('fading');
    }, 700);
  }, state.hiddenModules.includes('command') ? 9000 : 2200);
}

async function startSpeechVisuals(audio, message) {
  try {
    const context = speechAudioContext || (speechAudioContext = new AudioContext());
    if (context.state !== 'running') await context.resume();
    // A media element can only ever be wired into WebAudio once, and a wired
    // element plays THROUGH the context — so if the context isn't actually
    // running, wiring it would silence him. Skip the visuals instead.
    if (context.state !== 'running' || currentSpeech !== audio) return;
    const source = context.createMediaElementSource(audio);
    const analyser = context.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
    analyser.connect(context.destination);
    const samples = new Uint8Array(analyser.fftSize);
    const tick = () => {
      if (currentSpeech !== audio || audio.ended) return;
      analyser.getByteTimeDomainData(samples);
      const level = window.OrbVoice.levelFromSamples(samples);
      window.jarvisHologram?.setAudioLevel(level);
      window.JarvisDefense?.setOrbAudioLevel?.(level);
      window.jarvis?.setUIAudio?.(level);
      if (audio.duration > 0) orbCaption(window.OrbVoice.captionSlice(message, audio.currentTime / audio.duration));
      speechVisualFrame = requestAnimationFrame(tick);
    };
    speechVisualFrame = requestAnimationFrame(tick);
  } catch (error) {
    console.warn(`[JARVIS] Voice visuals unavailable: ${error?.message || error}`);
  }
}

function speak(message) {
  if (!state.settings.voiceEnabled || !message) {
    if (!state.searchActive) setCoreState('ready');
    return;
  }
  stopCurrentSpeech();
  // A reply that fell back to the system voice must not talk over this one.
  speechSynthesis?.cancel();
  stopSpeechWatchdog();
  // Captions build word by word from silence — clear any full reply that
  // setResponse just parked under the orb so the words arrive as he says them.
  orbCaption('');
  speakWithKokoro(message).catch((error) => {
    console.warn(`[JARVIS] Kokoro voice unavailable, using the system voice: ${error?.message || error}`);
    speakWithSystemVoice(message);
  });
}

// Kokoro says at most ~470 characters per render and drops the rest, so the
// reply is cut at sentence ends (speech-chunks.js) and the pieces play back to
// back. The next piece renders while the current one plays, so there is no
// wait between them; the first piece is a single sentence so he starts fast.
async function speakWithKokoro(message) {
  const run = speechRun;
  const pieces = window.SpeechChunks ? window.SpeechChunks.splitForSpeech(message) : [message];
  if (!pieces.length) { if (!state.searchActive) setCoreState('ready'); return; }
  const render = (text) => window.jarvis.speak(text).catch(() => null);

  let next = render(pieces[0]);
  for (let i = 0; i < pieces.length; i += 1) {
    const result = await next;
    if (run !== speechRun) return;
    // { ok:false } is routine (the model takes a moment to load on launch).
    // Whatever is still unsaid goes to the system voice instead.
    if (!result?.ok) {
      endSpeechVisuals();
      speakWithSystemVoice(i === 0 ? message : pieces.slice(i).join(' '));
      return;
    }
    next = i + 1 < pieces.length ? render(pieces[i + 1]) : null;
    const isLast = i === pieces.length - 1;
    const played = await playSpeechPiece(result.wav, pieces[i], isLast ? message : null, i === 0);
    if (run !== speechRun) return;
    if (!played) {
      endSpeechVisuals();
      speakWithSystemVoice(pieces.slice(i).join(' '));
      return;
    }
  }
}

// Plays one piece. Resolves true when it finished, false if it could not play
// or was stopped. fullMessage is set only on the last piece: that is when the
// caption settles on the whole reply and the core goes back to ready.
function playSpeechPiece(wav, text, fullMessage, isFirst) {
  return new Promise((resolve) => {
    const blob = new Blob([wav], { type: 'audio/wav' });
    const audio = new Audio(URL.createObjectURL(blob));
    audio.volume = .92;
    currentSpeech = audio;
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      if (finishCurrentPiece === finish) finishCurrentPiece = null;
      if (currentSpeech === audio) { URL.revokeObjectURL(audio.src); currentSpeech = null; }
      resolve(ok);
    };
    finishCurrentPiece = finish;

    audio.onplay = () => {
      if (isFirst) setCoreState('speaking', 'LOCAL VOICE RESPONSE');
      startSpeechVisuals(audio, text);
    };
    audio.onended = () => {
      if (fullMessage) {
        endSpeechVisuals(fullMessage);
        if (!state.searchActive) setCoreState('ready');
      } else {
        // Between pieces: let the orb settle instead of holding mid-pulse.
        window.jarvisHologram?.setAudioLevel(0);
        window.JarvisDefense?.setOrbAudioLevel?.(0);
        window.jarvis?.setUIAudio?.(0);
      }
      finish(true);
    };
    audio.onerror = () => finish(false);
    audio.play().catch(() => finish(false));
  });
}

function speakWithSystemVoice(message, retry = false) {
  if (!state.settings.voiceEnabled || !message || !('speechSynthesis' in window)) {
    if (!state.searchActive) setCoreState('ready');
    return;
  }
  const voices = speechSynthesis.getVoices();
  if (!voices.length && !retry) {
    const retrySpeak = () => speakWithSystemVoice(message, true);
    speechSynthesis.addEventListener?.('voiceschanged', retrySpeak, { once: true });
    setTimeout(retrySpeak, 500);
    return;
  }
  speechSynthesis.cancel();
  speechSynthesis.resume?.();
  stopSpeechWatchdog();
  const utterance = new SpeechSynthesisUtterance(message.replace(/[*#•]/g, ' '));
  utterance.voice = selectVoice();
  utterance.rate = .98;
  utterance.pitch = .88;
  utterance.volume = .92;
  utterance.onstart = () => setCoreState('speaking', 'LOCAL VOICE RESPONSE');
  // The system voice reports real word timings — captions ride them. No
  // amplitude data exists on this path, so the orb keeps its speaking
  // animation without the per-syllable pulse.
  utterance.onboundary = (event) => {
    if (event.name && event.name !== 'word') return;
    orbCaption(window.OrbVoice.boundarySlice(utterance.text, event.charIndex));
  };
  utterance.onend = () => { stopSpeechWatchdog(); endSpeechVisuals(utterance.text); if (!state.searchActive) setCoreState('ready'); };
  utterance.onerror = (event) => {
    stopSpeechWatchdog();
    endSpeechVisuals();
    const reason = event.error || 'unknown speech error';
    console.warn(`[JARVIS] Spoken reply failed: ${reason}`);
    // "canceled"/"interrupted" are expected — speak() itself calls cancel()
    // before every utterance, and interruptJarvis() cancels on demand. Only
    // surface genuinely unexpected failures so a real regression is visible
    // instead of silent, without spamming a toast on every normal reply.
    if (reason !== 'canceled' && reason !== 'interrupted') {
      showToast(`Voice reply failed: ${reason}`, 4200);
    }
    if (!state.searchActive) setCoreState('ready');
  };
  speechSynthesis.speak(utterance);
  // Started (or queued as pending) immediately, before onstart necessarily
  // fires — the stuck-paused state can happen before onstart too, so the
  // watchdog needs to be live from here, not from inside onstart.
  startSpeechWatchdog();
}

// Full stop: abort whatever the brain is doing AND kill the voice — either
// one alone leaves him still talking (or still "thinking" after you've cut
// him off), which is the whole complaint this exists to fix.
function interruptJarvis() {
  window.jarvis.cancelAI();
  if (state.pick) closeFileExplorer({ silent: true });
  // A file being fetched to read is dropped too.
  else window.jarvis.files.pick('', '').catch(() => {});
  // Both voices have to be cut: killing only one leaves him still talking.
  stopCurrentSpeech();
  if ('speechSynthesis' in window) speechSynthesis.cancel();
  stopSpeechWatchdog();
  document.body.classList.remove('busy');
  if (!state.searchActive) setCoreState('ready');
}

function moduleElement(name) {
  return document.querySelector(`[data-module="${name}"]`);
}

function applyModuleLayout(name) {
  const module = moduleElement(name);
  const layout = state.layout[name];
  if (!module || !layout) return;
  module.style.left = `${layout.x}%`;
  module.style.top = `${layout.y}%`;
  module.style.width = `${layout.w}%`;
  module.style.height = `${layout.h}%`;
  module.style.zIndex = String(layout.z || 1);
  const maxButton = module.querySelector('[data-maximize]');
  if (maxButton) {
    const maximized = Boolean(layout.restore);
    maxButton.textContent = maximized ? '❐' : '⛶';
    maxButton.title = maximized ? 'Restore size' : 'Maximize';
  }
}

async function renderNightShift() {
  try {
    const status = await window.jarvis.nightShiftStatus();
    $('nightshift-done').textContent = String(status.doneCount);
    const list = $('nightshift-jobs');
    list.replaceChildren();
    for (const job of status.jobs) {
      const row = document.createElement('div');
      row.className = 'nightshift-job';
      const name = document.createElement('b');
      name.textContent = job.name;
      const meta = document.createElement('span');
      const outcome = job.lastResult ? (job.lastResult.ok ? '✓ last run ok' : '✗ last run failed') : 'not run yet';
      meta.textContent = `${job.time || '—'} nightly · ${outcome}${job.enabled ? '' : ' · off'}`;
      row.append(name, meta);
      list.append(row);
    }
    $('nightshift-hint').hidden = status.enabled && status.jobs.length > 0;
    $('nightshift-hint').textContent = status.enabled
      ? (status.jobs.length ? '' : 'No night jobs yet — they appear here once created.')
      : 'Switch the night shift on in Settings to start.';
  } catch {
    // The module quietly keeps its last state if the status call fails.
  }
}

function renderModuleVisibility() {
  document.querySelectorAll('[data-module]').forEach((module) => {
    const hidden = state.hiddenModules.includes(module.dataset.module);
    if (!module.classList.contains('spotlight')) module.classList.toggle('hidden-module', hidden);
    applyModuleLayout(module.dataset.module);
  });
  document.querySelectorAll('[data-toggle-module]').forEach((button) => {
    const enabled = !state.hiddenModules.includes(button.dataset.toggleModule);
    button.classList.toggle('enabled', enabled);
    button.querySelector('i').textContent = enabled ? '✓' : '';
  });
  terminal.sync();
}

// ── THE TERMINAL (stage 1) ──────────────────────────────────────────────
// A console view onto JARVIS: what you asked, what he answered, what he did,
// and what the night shift got up to. Typing here goes down exactly the same
// pipeline as the command bar — there is NO raw shell in stage 1, and the
// model still never gets one. Stage 2 adds user-typed Windows commands.
const terminal = (() => {
  let log = null;
  let rain = null;
  let view = null;
  let shell = null;
  let ready = false;
  let seenActivity = null; // null until the first render, so boot isn't replayed

  function el() { return document.querySelector('[data-module="terminal"]'); }

  function init() {
    if (ready) return;
    if (!window.JarvisTerminal || !window.JarvisTerminalUI) return;
    const canvas = $('terminal-rain');
    const list = $('terminal-log');
    if (!canvas || !list) return;
    log = window.JarvisTerminal.createLog();
    rain = window.JarvisTerminalUI.createRain(canvas);
    view = window.JarvisTerminalUI.createView(list);
    ready = true;
    push('system', 'JARVIS console · talk to him in plain English, or type a Windows command');
    applyAccent();
    primeCwd();
  }

  function push(stream, text) {
    if (!ready || !text) return;
    log.push(stream, text);
    if (isVisible()) view.render(log.lines());
  }

  function isVisible() {
    const node = el();
    return Boolean(node) && !node.classList.contains('hidden-module');
  }

  // The console wears the orb's colourway — gold sphere, gold rain.
  function applyAccent() {
    if (!ready) return;
    const hex = window.JarvisTerminal.accentFor(state.settings.orbColor);
    el()?.style.setProperty('--term-accent', hex);
    rain.setAccent(hex);
  }

  function motionAllowsRain() {
    if (state.settings.motionMode === 'reduced') return false;
    return !window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  }

  // Rain burns frames, so it only runs while the module is actually on screen.
  function sync() {
    if (!ready) return;
    if (isVisible()) {
      view.render(log.lines());
      rain.setLevel(isFull() ? 'bold' : 'normal');
      if (motionAllowsRain()) rain.start(); else rain.stop();
    } else {
      rain.stop();
    }
  }

  function isFull() {
    return document.body.classList.contains('terminal-full');
  }

  // Fullscreen: the console stops being a panel and becomes the machine.
  // Always reachable and always escapable — Esc and the header button both
  // exit, and the module's own header stays on screen carrying them.
  function setFull(on) {
    const wanted = Boolean(on);
    if (wanted === isFull()) return;
    if (wanted) {
      if (!isVisible()) toggleModule('terminal', true);
      document.body.classList.add('terminal-full');
      push('system', 'Fullscreen console. Press Esc to come back.');
    } else {
      document.body.classList.remove('terminal-full');
    }
    const button = $('terminal-full');
    if (button) {
      button.textContent = wanted ? 'EXIT' : 'FULL';
      button.title = wanted ? 'Back to the desk (Esc)' : 'Take over the whole screen (Esc to exit)';
    }
    // The canvas just changed size by a lot; re-measure before the next frame.
    rain?.resize();
    sync();
  }

  // Activity arrives newest-first and gets re-fetched whole, so diff it rather
  // than replaying twenty rows every refresh.
  function noteActivity(items) {
    if (!ready || !Array.isArray(items)) return;
    const key = (item) => `${item.timestamp || ''}|${item.command || item.type || ''}`;
    if (seenActivity === null) { seenActivity = new Set(items.map(key)); return; }
    for (const item of items.slice().reverse()) {
      const k = key(item);
      if (seenActivity.has(k)) continue;
      seenActivity.add(k);
      push('activity', `${item.command || item.type} · ${window.BrainWords.answeredBy(item)}`);
    }
  }

  // Stage 2's command runner. Built lazily: terminal-session.js is a separate
  // <script>, and the interrupt/speech tests require() renderer.js in plain
  // Node where none of this exists.
  function ensureShell() {
    if (shell) return shell;
    if (typeof window === 'undefined' || !window.JarvisTerminalSession || !window.jarvis) return null;
    shell = window.JarvisTerminalSession.createConsoleRunner({
      classify: (command) => window.jarvis.classifyTerminalCommand(command),
      run: (command, cwd, approved) => window.jarvis.runTerminalCommand(command, cwd, approved),
      // The same red CONFIRMATION REQUIRED card every other dangerous action
      // uses. One card to learn, answered locally — see askApproval().
      confirm: (card) => askApproval(card),
      emit: (stream, text) => push(stream, text),
      cwd: '',
    });
    return shell;
  }

  // Where the console thinks it is. The main process decides where it actually
  // runs, so this is a starting point, not a permission.
  async function primeCwd() {
    const runner = ensureShell();
    if (!runner) return;
    try {
      const info = await window.jarvis.terminalCwd();
      if (info && info.cwd) {
        runner.setCwd(info.cwd);
        push('system', `Working in ${info.cwd}`);
      } else {
        push('system', 'No approved folders yet, so commands have nowhere safe to run. Add one in Settings → FILES.');
      }
    } catch {
      // The console still talks to JARVIS in English without this.
    }
  }

  function submit(text) {
    const value = String(text || '').trim();
    if (!value) return;
    $('terminal-input').value = '';
    // Shell or English? terminal-log.js owns that decision and the list is
    // deliberately narrow — "move the invoices" and "type hello into notepad"
    // are things JARVIS genuinely does, and stealing those words for cmd would
    // break the assistant to gain a shell nobody asked for.
    if (window.JarvisTerminal.looksLikeShell(value)) {
      const runner = ensureShell();
      // The runner echoes the 'you' line itself, like executeCommand does.
      if (runner) { runner.submit(value); return; }
    }
    // executeCommand echoes the 'you' line itself, so every route into
    // JARVIS — command bar, voice, or here — shows up in the console once.
    executeCommand(value);
  }

  return {
    init,
    sync,
    submit,
    noteActivity,
    applyAccent,
    isFull,
    setFull,
    toggleFull: () => setFull(!isFull()),
    say: (text) => push('jarvis', text),
    heard: (text) => push('you', text),
    note: (text) => push('system', text),
    night: (text) => push('night', text),
    clear: () => { if (ready) { log.clear(); view.reset(); push('system', 'Console cleared.'); } },
  };
})();
// defense-ui.js loads before this file and needs to drop the fullscreen
// console when the board comes up; this is the only seam it uses. Guarded
// because interrupt/speech tests require() this file in plain Node.
if (typeof window !== 'undefined') window.jarvisTerminal = terminal;

function scheduleLayoutSave() {
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(async () => {
    try {
      state.settings = await window.jarvis.saveSettings({ hiddenModules: state.hiddenModules, moduleLayout: state.layout });
    } catch {}
  }, 350);
}

function toggleModule(name, visible) {
  const currentlyHidden = state.hiddenModules.includes(name);
  const shouldShow = visible ?? currentlyHidden;
  if (shouldShow) state.hiddenModules = state.hiddenModules.filter((item) => item !== name);
  else if (!currentlyHidden) state.hiddenModules.push(name);
  // The command bar is docked, not a floating panel — it never gets placed
  // by the layout engine, it just shows or hides.
  if (shouldShow && state.engine && name !== 'command') {
    const rect = state.layout[name] || RESET_LAYOUT[name] || { x: 30, y: 12, w: 32, h: 44 };
    // A maximized module (it carries a restore rect) covers the whole
    // workspace — counting it would shove every newly shown module into a
    // corner and persist the damage. It doesn't count as "occupying" space.
    const visible = Object.entries(state.layout).filter(([key, value]) => key !== name && !state.hiddenModules.includes(key) && !value.restore).map(([, value]) => value);
    const covered = visible.reduce((sum, other) => sum + window.JarvisLayout.overlapArea(rect, other), 0);
    if (!state.layout[name] || covered > rect.w * rect.h * 0.6) state.engine.place(name, { w: rect.w, h: rect.h });
  }
  renderModuleVisibility();
  scheduleLayoutSave();
  if (name === 'file-explorer' && shouldShow) showFileRoots();
  if (name === 'browser') syncBrowserAudio();
  // Closing the console while it owns the screen would leave a black window
  // with every other module hidden — come back to the desk first.
  if (name === 'terminal' && !shouldShow) terminal.setFull(false);
}

// A hidden or collapsed browser module keeps its pages fully alive
// (display:none neither pauses nor mutes a webview), so mute the guests
// whenever no pixels of them are on screen and unmute on reveal.
function syncBrowserAudio() {
  const module = moduleElement('browser');
  const silencedNow = state.hiddenModules.includes('browser') || Boolean(module?.classList.contains('collapsed'));
  window.JarvisBrowser?.setSilenced(silencedNow);
}

function bindModuleLayout() {
  state.engine = window.JarvisLayout.createEngine({
    layer: $('module-layer'),
    layout: state.layout,
    apply: applyModuleLayout,
    save: scheduleLayoutSave
  });
  document.querySelectorAll('.module').forEach((module) => state.engine.attach(module));
}

function formatDate(value) {
  if (!value) return 'NO DUE DATE';
  return new Date(value).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function renderTasks(tasks = state.tasks) {
  state.tasks = tasks;
  const list = $('task-list');
  list.replaceChildren();
  const openCount = state.tasks.filter((task) => task.status === 'open').length;
  $('task-count').textContent = `${openCount} OPEN`;
  const endOfToday = new Date(); endOfToday.setHours(23, 59, 59, 999);
  const visible = (state.taskFilter === 'all' ? state.tasks : state.tasks.filter((task) => task.status === 'open'))
    .filter((task) => state.taskFilter !== 'today' || (task.dueAt && new Date(task.dueAt) <= endOfToday))
    .filter((task) => state.taskFilter !== 'project' || task.project === state.activeProject)
    .sort((a, b) => ({ high: 0, normal: 1, low: 2 }[a.priority || 'normal']) - ({ high: 0, normal: 1, low: 2 }[b.priority || 'normal']));
  if (!visible.length) {
    list.innerHTML = '<div class="empty-state">NOTHING PENDING.<br>YOUR HEAD IS CLEAR.</div>';
    return;
  }
  for (const task of visible) {
    const row = document.createElement('div');
    row.className = `task-item ${task.status === 'done' ? 'done' : ''}`;
    const check = document.createElement('button');
    check.className = 'task-check';
    check.title = task.status === 'done' ? 'Reopen task' : 'Complete task';
    check.addEventListener('click', async () => {
      await window.jarvis.tasks.update(task.id, { status: task.status === 'done' ? 'open' : 'done' });
      renderTasks(await window.jarvis.tasks.list());
    });
    const copy = document.createElement('div');
    copy.className = 'task-copy';
    const title = document.createElement('b'); title.textContent = task.title;
    title.title = 'Click to edit';
    title.addEventListener('click', () => {
      const input = document.createElement('input');
      input.className = 'task-edit';
      input.value = task.title;
      title.replaceWith(input);
      input.focus();
      const commit = async () => {
        const value = input.value.trim();
        if (value && value !== task.title) await window.jarvis.tasks.update(task.id, { title: value });
        renderTasks(await window.jarvis.tasks.list());
      };
      input.addEventListener('keydown', (event) => { if (event.key === 'Enter') input.blur(); if (event.key === 'Escape') { input.value = task.title; input.blur(); } });
      input.addEventListener('blur', commit);
    });
    const priority = document.createElement('button');
    priority.className = `task-priority ${task.priority || 'normal'}`;
    priority.textContent = (task.priority || 'normal').toUpperCase();
    priority.title = 'Click to change priority';
    priority.addEventListener('click', async () => {
      const next = { low: 'normal', normal: 'high', high: 'low' }[task.priority || 'normal'];
      await window.jarvis.tasks.update(task.id, { priority: next });
      renderTasks(await window.jarvis.tasks.list());
    });
    const meta = document.createElement('span'); meta.textContent = `${task.project} · ${formatDate(task.dueAt)}${task.repeat ? ` · repeats ${task.repeat}` : ''}`;
    copy.append(title, priority, meta);
    const remove = document.createElement('button'); remove.className = 'task-delete'; remove.textContent = '×';
    remove.addEventListener('click', async () => { await window.jarvis.tasks.remove(task.id); renderTasks(await window.jarvis.tasks.list()); });
    row.append(check, copy, remove);
    list.append(row);
  }
}

function renderMemories(memories = state.memories) {
  state.memories = memories;
  const list = $('memory-list');
  list.replaceChildren();
  const filter = ($('memory-search')?.value || '').trim().toLowerCase();
  const visible = filter
    ? memories.filter((memory) => memory.text.toLowerCase().includes(filter))
    : memories;
  if (!visible.length) { list.innerHTML = `<div class="empty-state">${filter ? 'NO MATCHING MEMORIES' : 'NO SAVED MEMORIES'}</div>`; return; }
  for (const memory of visible.slice(0, 30)) {
    const row = document.createElement('div'); row.className = 'memory-item';
    const text = document.createElement('b'); text.textContent = memory.text;
    text.title = 'Click to edit';
    text.addEventListener('click', () => {
      const input = document.createElement('input');
      input.className = 'task-edit';
      input.value = memory.text;
      text.replaceWith(input);
      input.focus();
      const commit = async () => {
        const value = input.value.trim();
        if (value && value !== memory.text) await window.jarvis.memories.update(memory.id, value);
        renderMemories(await window.jarvis.memories.list());
      };
      input.addEventListener('keydown', (event) => { if (event.key === 'Enter') input.blur(); if (event.key === 'Escape') { input.value = memory.text; input.blur(); } });
      input.addEventListener('blur', commit);
    });
    const forget = document.createElement('button');
    forget.className = 'task-delete';
    forget.textContent = '×';
    forget.title = 'Forget this memory';
    forget.addEventListener('click', async () => {
      await window.jarvis.memories.remove(memory.id);
      renderMemories(await window.jarvis.memories.list());
    });
    const meta = document.createElement('span'); meta.textContent = `${memory.project || 'general'} · ${new Date(memory.createdAt).toLocaleDateString()}`;
    row.append(text, forget, meta); list.append(row);
  }
}

function renderActivity(items = state.activity) {
  state.activity = items;
  terminal.noteActivity(items);
  const list = $('activity-list'); list.replaceChildren();
  if (!items.length) { list.innerHTML = '<div class="empty-state">NO COMMANDS LOGGED</div>'; return; }
  for (const item of items.slice(0, 20)) {
    const row = document.createElement('div'); row.className = 'activity-item';
    const title = document.createElement('b'); title.textContent = item.command || item.type;
    const meta = document.createElement('span'); meta.textContent = `${window.BrainWords.answeredBy(item)} · ${new Date(item.timestamp).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
    row.append(title, meta); list.append(row);
  }
}

function renderTelemetry(data) {
  $('cpu-value').textContent = data.cpu;
  $('ram-value').textContent = data.memory;
  $('cpu-meter').style.setProperty('--value', data.cpu);
  $('ram-meter').style.setProperty('--value', data.memory);
  $('gpu-value').textContent = data.gpu || '—';
  $('ram-detail').textContent = `${data.memoryUsedGb} / ${data.memoryTotalGb} GB`;
  const hours = Math.floor((data.uptime || 0) / 3600);
  $('uptime-value').textContent = `${hours} HOURS`;
}

function formatBytes(bytes) {
  if (!bytes) return '—';
  const units = ['B', 'KB', 'MB', 'GB'];
  const index = Math.min(3, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** index).toFixed(index > 1 ? 1 : 0)} ${units[index]}`;
}

function buildFileRow(file, matching = false, onPick = null) {
    const row = document.createElement('button'); row.className = `file-row ${matching ? 'match' : ''}`;
    const name = document.createElement('div'); name.className = 'file-name';
    const icon = document.createElement('i'); icon.textContent = file.type === 'folder' ? '▱' : '◇';
    const copy = document.createElement('div');
    const title = document.createElement('b'); title.textContent = file.name;
    const path = document.createElement('small'); path.textContent = file.path;
    copy.append(title, path); name.append(icon, copy);
    const modified = document.createElement('span'); modified.textContent = file.modifiedAt ? new Date(file.modifiedAt).toLocaleDateString() : '—';
    const size = document.createElement('span'); size.textContent = file.type === 'folder' ? 'FOLDER' : formatBytes(file.size);
    row.append(name, modified, size);
    row.addEventListener('click', async () => {
      if (onPick) return onPick(file);
      if (file.type === 'folder' && !matching) await browseDirectory(file.path);
      else {
        const result = await window.jarvis.files.open(file.path);
        showToast(result.ok ? `Opening ${file.name}` : result.message);
      }
    });
  return row;
}

function renderFileRows(files, matching = false, onPick = null) {
  const list = $('file-browser-list'); list.replaceChildren();
  if (!files.length) { list.innerHTML = '<div class="empty-state">NO FILES TO DISPLAY</div>'; return; }
  for (const file of files) list.append(buildFileRow(file, matching, onPick));
}

function folderEntry(folder) {
  return { name: folder.split(/[\\/]/).filter(Boolean).pop() || folder, path: folder, type: 'folder', modifiedAt: null, size: 0 };
}

// Whichever view was asked for last wins, even if an older one loads slower.
let fileView = 0;

async function showFileRoots() {
  const view = ++fileView;
  try {
    const home = await window.jarvis.files.home();
    if (view !== fileView) return;
    state.currentDirectory = '';
    $('file-breadcrumb').textContent = 'APPROVED LOCATIONS';
    $('file-pin').textContent = '☆';
    const list = $('file-browser-list'); list.replaceChildren();
    const section = (label) => {
      const heading = document.createElement('div');
      heading.className = 'file-section';
      heading.textContent = label;
      list.append(heading);
    };
    if (home.pinned.length) {
      section('★ PINNED FOLDERS');
      for (const folder of home.pinned) list.append(buildFileRow(folderEntry(folder)));
    }
    section('APPROVED LOCATIONS');
    for (const root of home.roots) list.append(buildFileRow(folderEntry(root)));
    if (home.recent.length) {
      section('RECENT FILES');
      for (const item of home.recent) list.append(buildFileRow({ name: item.name, path: item.path, type: 'file', modifiedAt: item.openedAt, size: 0 }));
    }
  } catch (error) { showToast(friendlyError(error)); }
}

async function browseDirectory(directory) {
  const view = ++fileView;
  try {
    state.currentDirectory = directory;
    $('file-breadcrumb').textContent = directory;
    $('scan-label').textContent = 'BROWSING LOCAL FILES';
    $('scan-path').textContent = directory;
    $('file-pin').textContent = (state.settings.pinnedFolders || []).includes(directory) ? '★' : '☆';
    $('file-watch').classList.toggle('active', (state.settings.watchedFolders || []).some((entry) => entry.path === directory));
    const items = await window.jarvis.files.list(directory);
    if (view === fileView) renderFileRows(items);
  } catch (error) { showToast(friendlyError(error)); }
}

function startSearchExperience(query = 'local files') {
  state.searchActive = true;
  state.searchResults = [];
  state.searchTemporary = state.hiddenModules.includes('file-explorer');
  const explorer = moduleElement('file-explorer');
  explorer.classList.remove('hidden-module', 'collapsed');
  explorer.classList.add('spotlight');
  // Inline z from the stored layout beats the .spotlight class rule, so a
  // maximized module would otherwise hide the whole search performance.
  state.engine?.bringToFront('file-explorer');
  applyModuleLayout('file-explorer');
  document.body.classList.add('searching');
  setCoreState('exploding', 'DISASSEMBLING CORE · FILE SEARCH');
  $('scan-label').textContent = 'DEPLOYING FILE EXPLORER';
  $('scan-path').textContent = query;
  $('scan-counter').textContent = 'INITIALIZING';
  renderFileRows([]);
  window.jarvis.restoreMain();
}

function finishSearchExperience(force = false, instant = false) {
  const explorer = moduleElement('file-explorer');
  explorer.classList.remove('spotlight');
  document.body.classList.remove('searching');
  document.body.classList.add('reforming');
  state.searchActive = false;
  window.jarvisHologram?.setState('ready');
  setTimeout(() => document.body.classList.remove('reforming'), 900);
  if (state.searchTemporary || force) {
    // Unless a new search has opened it again by then.
    // And unless it has been opened to stay since.
    const hide = () => { if (!state.searchActive && (force || state.hiddenModules.includes('file-explorer'))) explorer.classList.add('hidden-module'); };
    if (instant) hide();
    else setTimeout(hide, state.settings.motionMode === 'reduced' ? 50 : 650);
  }
  setCoreState('ready', 'CORE REFORMED');
}

// The same, later: not if a pick list has come up in the meantime.
function finishSearchUnlessPicking() {
  if (!state.pick) finishSearchExperience();
}

// Closes the file window for good, however it was opened: ×, Escape, REFORM
// CORE, or clicking away from a list. Until 0.20.6 × and − did nothing when a
// command had opened it: the search spotlight overrode the hidden flag.
// Closing a "which one should I read?" list reads nothing, and neither does
// closing while the search is still running.
function closeFileExplorer({ instant = true, silent = false } = {}) {
  const explorer = moduleElement('file-explorer');
  const declined = state.pick;
  const searching = state.searchActive && document.body.classList.contains('busy');
  state.pick = null;
  state.searchDismissed = true;
  explorer.classList.remove('collapsed');
  // A list that goes away by itself (a new command) leaves a window the user
  // keeps open alone.
  if (!silent && !state.hiddenModules.includes('file-explorer')) {
    state.hiddenModules.push('file-explorer');
    scheduleLayoutSave();
  }
  finishSearchExperience(!silent, instant);
  if (silent && !state.searchTemporary) showFileRoots();
  renderModuleVisibility();
  window.JarvisCommandCenter?.hidePicks?.();
  if (declined) declinePick(declined.id, silent);
  else if (searching) declinePick('', true);
}

function declinePick(id, silent = false) {
  window.jarvis.files.pick(id, '').catch(() => {});
  if (silent) return;
  setResponse('Okay.');
  speak('Okay.');
}

// "Which one should I read?": the list waits. Nothing has been read yet.
function showPickList(result) {
  state.pick = { id: result.pick.id };
  if (!state.searchActive) startSearchExperience(result.query);
  renderFileRows(result.files, true, readPickedFile);
  $('scan-label').textContent = 'PICK A FILE TO READ';
  $('scan-path').textContent = 'Nothing is read until you choose one.';
  $('scan-counter').textContent = `${result.files.length} ${result.files.length === 1 ? 'FILE' : 'FILES'}`;
  window.JarvisCommandCenter?.showPicks?.(result.files, readPickedFile, () => closeFileExplorer());
}

async function readPickedFile(file) {
  const pick = state.pick;
  if (!pick) return;
  state.pick = null;
  window.JarvisCommandCenter?.hidePicks?.();
  finishSearchExperience();
  // Left open (it was already open before the search): back to the folders,
  // so no old list sits there looking clickable.
  if (!state.searchTemporary) showFileRoots();
  state.streamBuffer = '';
  document.body.classList.add('busy');
  setCoreState('processing', 'READING YOUR FILE');
  setResponse(`› ${file.name}`);
  try {
    const result = await window.jarvis.files.pick(pick.id, file.path);
    setResponse(result.response);
    if (result.document) showDocumentOutput(result.document.name, result.response);
    speak(result.response);
    state.activity = await window.jarvis.recentActivity(20); renderActivity(state.activity);
  } catch (error) {
    const message = friendlyError(error); setResponse(message); showToast(message); setCoreState('error', 'COULD NOT READ THAT FILE');
  } finally {
    document.body.classList.remove('busy');
    state.streamBuffer = '';
  }
}

// The wake phrase is whatever he's named right now — never a hardcoded
// product name. wakePhrase() is display caps; assistantName() is as typed.
function assistantName() {
  return String(state.settings?.assistantName || 'JARVIS').trim() || 'JARVIS';
}

function wakePhrase() {
  return `HEY ${assistantName().toUpperCase()}`;
}

// Static HTML can't know the name, so every baked-in "Hey Jarvis" string is
// stamped here instead. Runs at boot and again whenever settings change —
// renaming him updates the whole UI without a restart.
function applyWakeCopy() {
  const name = assistantName();
  $('scan-path').textContent = `Say “Hey ${name}, find…”`;
  $('command-input').placeholder = `Type a command or say “Hey ${name}”…`;
  const cc = document.getElementById('cc-command-input');
  if (cc) cc.placeholder = `TYPE A COMMAND OR SAY “${wakePhrase()}”`;
  const installNote = $('voice-install-note');
  if (installNote) installNote.textContent = `This installs the “Hey ${name}” wake word and offline speech recognition directly on this PC.`;
  const wakeLabel = $('setting-wake-label');
  if (wakeLabel) wakeLabel.textContent = wakePhrase();
  const testButton = $('diag-test-wake');
  if (testButton && !diagnostics.wakeTimer) testButton.textContent = `TEST “${wakePhrase()}”`;
}

function renderVoiceStatus(status) {
  state.voiceStatus = status || {};
  const installed = Boolean(status?.installed);
  const running = Boolean(status?.running);
  const setupFailed = Boolean(status?.setupFailed);
  // A failed setup never shows green, even if the old engine came back up.
  const wake = Boolean(status?.wakeReady) && !setupFailed;
  $('voice-dot').style.background = wake ? '#61efb2' : running ? '#ffb21f' : '#ff665c';
  $('voice-status').textContent = setupFailed ? 'VOICE SETUP FAILED · SEE SETTINGS' : wake ? `SAY “${wakePhrase()}” · LOCAL VOICE READY` : running ? 'PUSH-TO-TALK READY · WAKE WORD STARTING' : 'LOCAL VOICE NEEDS SETUP';
  $('local-voice-light').style.background = wake ? '#61efb2' : installed ? '#ffb21f' : '#ff665c';
  $('local-voice-title').textContent = wake ? `${wakePhrase()} IS ACTIVE` : installed ? 'LOCAL VOICE INSTALLED' : 'LOCAL VOICE NOT INSTALLED';
  $('local-voice-detail').textContent = status?.message || 'No API key or credits required.';
}

async function startRecording(trigger = 'manual') {
  if (state.recording) return stopRecording();
  if (!state.voiceStatus.installed || !state.voiceStatus.running) {
    setResponse('Local voice needs one-time installation. No credits are required.');
    openSettings();
    return;
  }
  try {
    // He stops talking the moment you start — and that has to cut the Kokoro
    // audio too, or he keeps speaking straight into the open microphone.
    stopCurrentSpeech();
    speechSynthesis?.cancel();
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    const preferred = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'];
    const mimeType = preferred.find((type) => MediaRecorder.isTypeSupported(type)) || '';
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    const context = new AudioContext();
    const analyser = context.createAnalyser(); analyser.fftSize = 512;
    context.createMediaStreamSource(stream).connect(analyser);
    const samples = new Uint8Array(analyser.fftSize);
    const chunks = [];
    const started = performance.now();
    let heardSpeech = false;
    let lastSpeech = started;
    recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
    recorder.onstop = async () => {
      cancelAnimationFrame(state.recording?.monitor || 0);
      stream.getTracks().forEach((track) => track.stop());
      await context.close();
      const blob = new Blob(chunks, { type: recorder.mimeType || mimeType || 'audio/webm' });
      state.recording = null;
      window.jarvisHologram?.setAudioLevel(0);
      window.JarvisDefense?.setOrbAudioLevel?.(0);
      window.jarvis?.setUIAudio?.(0);
      if (blob.size < 800) { setCoreState('ready'); return; }
      setCoreState('processing', 'LOCAL SPEECH RECOGNITION');
      try {
        const transcript = await window.jarvis.transcribe(new Uint8Array(await blob.arrayBuffer()), blob.type);
        // Checked BEFORE the transcript ever reaches the brain — otherwise "stop"
        // just becomes another command queued behind the one being interrupted.
        if (transcript && isInterrupt(transcript)) { interruptJarvis(); setResponse('Standing by.'); }
        else if (transcript) executeCommand(transcript);
        else { setResponse('I didn’t catch that. Try once more.'); setCoreState('ready'); }
      } catch (error) {
        const message = friendlyError(error); setResponse(message); showToast(message); setCoreState('error', 'LOCAL VOICE NEEDS ATTENTION');
      }
    };
    function monitor() {
      if (!state.recording) return;
      analyser.getByteTimeDomainData(samples);
      let total = 0;
      for (const sample of samples) { const value = (sample - 128) / 128; total += value * value; }
      const rms = Math.sqrt(total / samples.length);
      window.jarvisHologram?.setAudioLevel(Math.min(1, rms * 9));
      window.JarvisDefense?.setOrbAudioLevel?.(Math.min(1, rms * 9));
      window.jarvis?.setUIAudio?.(Math.min(1, rms * 9));
      if (rms > .027) { heardSpeech = true; lastSpeech = performance.now(); }
      const elapsed = performance.now() - started;
      if ((heardSpeech && elapsed > 900 && performance.now() - lastSpeech > 1350) || elapsed > 15000) return stopRecording();
      state.recording.monitor = requestAnimationFrame(monitor);
    }
    state.recording = { recorder, stream, monitor: 0 };
    recorder.start(250);
    setCoreState('listening', trigger === 'wake' ? `${wakePhrase()} DETECTED` : 'LISTENING LOCALLY');
    monitor();
  } catch (error) {
    const message = friendlyError(error); setResponse(message); showToast(message); setCoreState('error');
  }
}

function stopRecording() {
  if (state.recording?.recorder?.state === 'recording') state.recording.recorder.stop();
}

function applyUpdateInfo(info = {}) {
  state.updateUrl = info.url || '';
  const light = $('update-light');
  const title = $('update-title');
  const detail = $('update-detail');
  const download = $('download-update');
  if (info.updateAvailable) {
    if (light) { light.style.background = '#ffb21f'; light.style.boxShadow = '0 0 8px #ffb21f'; }
    if (title) title.textContent = `UPDATE AVAILABLE · ${info.latest}`;
    if (detail) detail.textContent = `You have ${info.current}. Version ${info.latest} is ready.`;
    if (download) download.hidden = false;
    showToast(`JARVIS ${info.latest} is available. Open Settings to download.`, 6000);
  } else {
    if (light) { light.style.background = '#61efb2'; light.style.boxShadow = '0 0 8px #61efb2'; }
    if (title) title.textContent = `JARVIS ${info.current || ''}`.trim();
    if (detail) detail.textContent = info.latest ? 'You are on the latest version.' : 'Free local assistant.';
    if (download) download.hidden = true;
  }
}

function pushTimeline(label) {
  const strip = $('action-timeline');
  const item = document.createElement('span');
  item.className = 'timeline-item';
  item.textContent = label;
  strip.prepend(item);
  while (strip.children.length > 4) strip.lastChild.remove();
  setTimeout(() => item.classList.add('fade'), 20);
  setTimeout(() => { if (item.parentNode) item.remove(); }, 12000);
}

// Add a show/hide eye toggle to every password field (camera sign-ins and
// API keys) so you can verify what you typed. Runs once at startup; wraps each
// input in a flex row with the toggle beside it.
const PW_EYE_SHOW = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 5C7 5 3 9.5 2 12c1 2.5 5 7 10 7s9-4.5 10-7c-1-2.5-5-7-10-7Zm0 11a4 4 0 1 1 0-8 4 4 0 0 1 0 8Zm0-2a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z"/></svg>';
const PW_EYE_HIDE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M2 4.3 3.3 3 21 20.7 19.7 22l-3.3-3.2A11.8 11.8 0 0 1 12 19C7 19 3 14.5 2 12a13 13 0 0 1 3.6-4.8L2 4.3Zm7.1 7.1 3.5 3.5a2 2 0 0 1-3.5-3.5ZM12 7c5 0 9 4.5 10 7a13.2 13.2 0 0 1-2.2 3.1l-2.9-2.9A4 4 0 0 0 12 8h-.4L9.5 5.9A11.7 11.7 0 0 1 12 7Z"/></svg>';

function initPasswordReveals() {
  document.querySelectorAll('input[type="password"]').forEach((input) => {
    if (input.closest('.pw-field')) return;
    const wrap = document.createElement('span');
    wrap.className = 'pw-field';
    input.parentNode.insertBefore(wrap, input);
    wrap.appendChild(input);
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'pw-toggle';
    toggle.setAttribute('aria-label', 'Show password');
    toggle.innerHTML = PW_EYE_SHOW;
    toggle.addEventListener('click', () => {
      const nowHidden = input.type === 'text';
      input.type = nowHidden ? 'password' : 'text';
      toggle.innerHTML = nowHidden ? PW_EYE_SHOW : PW_EYE_HIDE;
      toggle.setAttribute('aria-label', nowHidden ? 'Show password' : 'Hide password');
    });
    wrap.appendChild(toggle);
  });
}

let commandCenterReady = false;
// How much of JARVIS shows through the windows. One attribute on <body>;
// tokens.css re-points --surface-glass and --surface-bar off it.
function applyGlass(level) {
  document.body.dataset.glass = window.JarvisGlass
    ? window.JarvisGlass.normalizeGlass(level)
    : 'glass';
}

function applySkin(name) {
  const { dataSkin, pauseCanvas } = window.JarvisSkins.resolveSkin(name);
  document.body.dataset.skin = dataSkin;
  // Pause the amber canvas sphere when it isn't the visible skin.
  window.jarvisHologram?.setPaused?.(pauseCanvas);
  // Keep the floating orb's colour in sync with the active skin.
  window.jarvis.setSkin?.(dataSkin);
  if (dataSkin === 'command-center') {
    if (!commandCenterReady && window.JarvisCommandCenter) { window.JarvisCommandCenter.init(); commandCenterReady = true; }
    window.JarvisCommandCenter?.activate?.();
    window.JarvisCommandCenter?.setJarvisState?.('ready');
  }
}

function fillHourSelect(select) {
  if (select.options.length) return;
  for (let hour = 0; hour < 24; hour += 1) {
    const option = document.createElement('option');
    option.value = String(hour);
    const clock = hour % 12 === 0 ? 12 : hour % 12;
    option.textContent = `${clock} ${hour < 12 ? 'AM' : 'PM'}`;
    select.appendChild(option);
  }
}

// Defense mode settings: county picker fed live from the NWS, plus the RSS
// feed list. Feeds are edited on a working copy and saved with the form.
const US_STATES = ['AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'DC', 'FL', 'GA', 'HI', 'ID', 'IL', 'IN', 'IA', 'KS', 'KY', 'LA', 'ME', 'MD', 'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ', 'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI', 'SC', 'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY'];

async function fillDefenseCounties(stateCode, selectedZone) {
  const county = $('setting-defense-county');
  if (!stateCode) {
    county.replaceChildren(new Option('CHOOSE A STATE FIRST', ''));
    return;
  }
  county.replaceChildren(new Option('LOADING COUNTIES…', ''));
  const result = await window.jarvis.defense.zones(stateCode);
  if (!result.ok) {
    county.replaceChildren(new Option('COULD NOT LOAD — CHECK THE INTERNET', ''));
    return;
  }
  county.replaceChildren(new Option('CHOOSE A COUNTY', ''));
  for (const zone of result.zones) {
    const option = new Option(zone.name.toUpperCase(), zone.id);
    option.dataset.name = `${zone.name} County`;
    county.append(option);
  }
  if (selectedZone) county.value = selectedZone;
}

function renderDefenseFeeds() {
  const list = $('defense-feed-list');
  list.replaceChildren();
  for (const url of state.defenseFeeds || []) {
    const row = document.createElement('div');
    row.className = 'defense-feed-row';
    const label = document.createElement('span');
    label.textContent = url;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = 'REMOVE';
    remove.addEventListener('click', () => {
      state.defenseFeeds = state.defenseFeeds.filter((item) => item !== url);
      renderDefenseFeeds();
    });
    row.append(label, remove);
    list.append(row);
  }
}

function populateDefenseSettings() {
  const defense = state.settings.defense || {};
  const stateSelect = $('setting-defense-state');
  if (stateSelect.options.length <= 1) {
    for (const code of US_STATES) stateSelect.append(new Option(code, code));
  }
  stateSelect.value = defense.countyState || '';
  fillDefenseCounties(defense.countyState, defense.countyZone);
  $('setting-defense-weather').checked = defense.autoWeather === true;
  $('setting-defense-camera').checked = defense.autoCamera === true;
  state.defenseFeeds = [...(defense.rssFeeds || [])];
  renderDefenseFeeds();
}

function showAutonomyCard(card) {
  const holder = $('autonomy-cards');
  if (!holder) return;
  const item = document.createElement('div');
  item.className = 'autonomy-card';
  const text = document.createElement('div');
  const title = document.createElement('b');
  title.textContent = card.title || 'JARVIS NOTICED';
  const body = document.createElement('span');
  body.textContent = card.body || '';
  text.append(title, body);
  if (card.jpegBase64) {
    const photo = document.createElement('img');
    photo.src = `data:image/jpeg;base64,${card.jpegBase64}`;
    photo.alt = 'Camera picture';
    item.appendChild(photo);
  }
  item.appendChild(text);
  item.addEventListener('click', () => item.remove());
  holder.prepend(item);
  while (holder.children.length > 3) holder.lastChild.remove();
  setTimeout(() => { if (item.parentNode) item.remove(); }, 30000);
}

function looksLikeScreenView(command) {
  return /\b(?:look at|what(?:'s| is) on|read|check|see|analyze|describe)\s+(?:my|the)\s+screen\b|\bwhat am i (?:looking at|seeing)\b|\btake a (?:screenshot|screen shot)\b/i.test(command);
}

async function describeScreen(question) {
  setCoreState('processing', 'VIEWING SCREEN');
  pushTimeline('Looking at your screen');
  try {
    const result = await window.jarvis.describeScreen(question);
    setResponse(result.message);
    pushTimeline(result.ok ? 'Answered from the screen' : 'Could not read the screen');
    if (result.ok) speak(result.message); else showToast(result.message, 6000);
    state.activity = await window.jarvis.recentActivity(20); renderActivity(state.activity);
  } catch (error) {
    setResponse(friendlyError(error));
  } finally {
    setCoreState('ready');
  }
}

function looksLikeFileSearch(command) {
  const text = command.trim();
  return /^search[_ ]files\b/i.test(text)
    || /^(?:jarvis[, ]*)?(?:can you\s+)?(?:find|locate|look for|search(?: my (?:computer|files))? for|find\s+and\s+open)\s+/i.test(text)
    || /^(?:search|find|look)\s+(?:inside|through)\s+(?:my\s+)?documents?/i.test(text)
    || /^open\s+.*\b(latest|newest|file|document|report|proposal|instructions|manual|pdf|docx|xlsx)\b/i.test(text);
}

async function executeCommand(command) {
  const text = String(command || '').trim();
  if (!text) return;
  $('command-input').value = '';
  // Screen vision is captured in the main process, never through the router.
  // "local:" goes to the router, which refuses. "ollama:" and "cloud:" are
  // turned away there: they would describe a screen they were never shown.
  const directed = window.BrainWords.parse(text, state.settings?.assistantName);
  if (directed.brain !== 'local' && looksLikeScreenView(text)) { setResponse(`› ${text}`); return describeScreen(text); }
  state.streamBuffer = '';
  // A new request leaves an unanswered list behind: nothing from it is read.
  if (state.pick) closeFileExplorer({ silent: true });
  state.searchDismissed = false;
  document.body.classList.add('busy');
  if (looksLikeFileSearch(directed.text) && !['ollama', 'cloud'].includes(directed.brain)) startSearchExperience(directed.text);
  else setCoreState('processing', 'WORKING ON IT');
  setResponse(`› ${text}`);
  try {
    const result = await window.jarvis.submitCommand(text, state.activeProject);
    setResponse(result.response);
    if (result.tasks) renderTasks(result.tasks);
    if (result.memories || result.source === 'memory') renderMemories(await window.jarvis.memories.list());
    if (result.openSettings) openSettings();
    if (result.document) showDocumentOutput(result.document.name, result.response);
    if (result.approval) showApproval(result.approval);
    // Nothing in this answer needs the search display: put it away. Left up, it
    // also keeps him from speaking.
    if (state.searchActive && !result.files && !result.pick && !result.read) finishSearchUnlessPicking();
    if (result.browse) { toggleModule('file-explorer', true); browseDirectory(result.browse); }
    if (result.pick) {
      // Closed while the search was still running? Then the answer is no.
      if (state.searchDismissed) { declinePick(result.pick.id); return; }
      showPickList(result);
    } else if (result.read) {
      // A file was read by its full name: put the search away.
      if (state.searchActive) {
        finishSearchExperience();
        if (!state.searchTemporary) showFileRoots();
      }
    } else if (result.files && !state.pick) {
      state.searchResults = result.files;
      renderFileRows(result.files, true);
      if (result.openedFile) {
        $('scan-label').textContent = 'MATCH FOUND · OPENING FILE';
        $('scan-path').textContent = result.openedFile.path;
        setTimeout(finishSearchUnlessPicking, state.settings.motionMode === 'cinematic' ? 1700 : 500);
      } else if (result.needsChoice) {
        $('scan-label').textContent = result.files.length === 1 ? 'ONE MATCH · SELECT IT TO OPEN' : 'MULTIPLE MATCHES · SELECT ONE';
        $('scan-path').textContent = result.query;
      } else if (!result.files.length) {
        $('scan-label').textContent = 'NO MATCH FOUND';
        $('scan-path').textContent = result.query;
        setTimeout(finishSearchUnlessPicking, 1800);
      }
    }
    state.activity = await window.jarvis.recentActivity(20); renderActivity(state.activity);
    // Safety net: any command can change tasks through the brain's tools, so
    // reconcile the list from the store even if the result did not carry it.
    if (!result.tasks) renderTasks(await window.jarvis.tasks.list());
    // Defense entries speak their own situation read from the defense:enter
    // event — speaking the short ack here would cancel it mid-sentence.
    if (result.defense === 'enter') { /* the read has the floor */ }
    else if (!result.approval && !state.searchActive) speak(result.say || result.response);
    else if (!result.approval && (result.openedFile || result.spoken)) speak(result.response);
    // A staged quip runs after he says his opening line — the alarm and the
    // red alert play over it, and the punchline lands when the noise stops.
    if (result.effect?.kind === 'self-destruct') runSelfDestruct(result.effect);
  } catch (error) {
    const message = friendlyError(error); setResponse(message); showToast(message); setCoreState('error', 'LOCAL COMMAND FAILED');
    if (state.searchActive) setTimeout(finishSearchUnlessPicking, 1200);
  } finally {
    document.body.classList.remove('busy');
    state.streamBuffer = '';
  }
}

// Arbitrates the confirm card between the router (which answers over IPC with
// an approval id) and THE TERMINAL's console (which answers locally, because
// the renderer classified the command and the renderer runs it — there is no
// router-side id to post). Logic lives in terminal-session.js so the ordering
// is testable; see createCardGate there for why order matters.
const NULL_GATE = { ask: () => Promise.resolve(false), claim: () => null, dismiss: () => {}, isPending: () => false };
let approvalGate = null;
function cardGate() {
  if (approvalGate) return approvalGate;
  if (typeof window === 'undefined' || !window.JarvisTerminalSession) return NULL_GATE;
  approvalGate = window.JarvisTerminalSession.createCardGate();
  return approvalGate;
}

function showApproval(approval) {
  // A router card arriving over a console card would otherwise leave the
  // console's promise pending forever. Dismissing means no, so nothing runs.
  cardGate().dismiss();
  state.pendingApproval = approval.id;
  $('approval-title').textContent = approval.title;
  $('approval-detail').textContent = approval.detail;
  $('approval-modal').showModal();
}

// The same red CONFIRMATION REQUIRED card, answered locally.
function askApproval(card) {
  const answer = cardGate().ask();
  state.pendingApproval = '';
  $('approval-title').textContent = card.title;
  $('approval-detail').textContent = card.detail;
  $('approval-modal').showModal();
  return answer;
}

async function resolveApproval(approved) {
  // Claim BEFORE close(): close() fires the dialog's 'close' handler
  // synchronously, and that handler treats an unclaimed card as a dismissal —
  // so claiming afterwards would turn every CONFIRM into a silent cancel.
  const claimed = cardGate().claim();
  $('approval-modal').close();
  if (claimed) {
    claimed(Boolean(approved));
    return;
  }
  const approvalId = state.pendingApproval;
  try {
    const result = await window.jarvis.resolveApproval(approvalId, approved);
    setResponse(result.response);
    speak(result.response);
  } catch (error) {
    const message = friendlyError(error);
    setResponse(message);
    showToast(message);
  } finally {
    if (state.pendingApproval === approvalId) state.pendingApproval = '';
  }
}

function renderSearchRoots() {
  const list = $('search-root-list'); list.replaceChildren();
  for (const [index, root] of (state.settings.searchRoots || []).entries()) {
    const row = document.createElement('div'); row.className = 'search-root';
    const label = document.createElement('span'); label.textContent = root;
    const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = '×';
    remove.addEventListener('click', () => { state.settings.searchRoots.splice(index, 1); renderSearchRoots(); });
    row.append(label, remove); list.append(row);
  }
}

async function refreshMobileSection() {
  const status = await window.jarvis.mobile.status();
  const note = $('mobile-status');
  note.textContent = status.running ? `Serving at http://${status.address}:${status.port}/` : (status.reason || 'Off.');
  const devices = await window.jarvis.mobile.devices();
  const list = $('mobile-devices'); list.replaceChildren();
  for (const device of devices) {
    const row = document.createElement('div'); row.className = 'search-root';
    const label = document.createElement('span'); label.textContent = `${device.name} — paired ${new Date(device.createdAt).toLocaleDateString()}`;
    const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = 'REVOKE';
    remove.addEventListener('click', async () => { await window.jarvis.mobile.revoke(device.id); refreshMobileSection(); });
    row.append(label, remove); list.append(row);
  }
}

const SCHEDULE_WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const SCHEDULE_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const SCHEDULE_REPEATS = ['once', 'daily', 'weekdays', 'weekly'];

function formatScheduleClock(date) {
  return new Intl.DateTimeFormat([], { hour: 'numeric', minute: '2-digit', hour12: true }).format(date);
}

function formatScheduleWhen(when) {
  const [hourStr, minStr] = String(when?.time || '0:0').split(':');
  const clockDate = new Date();
  clockDate.setHours(Number(hourStr) || 0, Number(minStr) || 0, 0, 0);
  const clock = formatScheduleClock(clockDate);
  if (when?.repeat === 'weekly') return `${clock}, ${SCHEDULE_WEEKDAYS[when.weekday] || 'weekly'}`;
  if (when?.repeat === 'weekdays') return `${clock}, weekdays`;
  if (when?.repeat === 'daily') return `${clock}, daily`;
  return `${clock}, once`;
}

function formatScheduleLastResult(item) {
  if (!item.lastResult) return item.enabled ? 'Not run yet.' : 'Disabled.';
  const clock = formatScheduleClock(new Date(item.lastResult.at));
  const text = String(item.lastResult.text || '');
  const truncated = text.length > 120 ? `${text.slice(0, 120)}…` : text;
  return `${item.lastResult.ok ? 'ran' : 'failed'} ${clock} — ${truncated}`;
}

function updateScheduleFormVisibility() {
  const repeat = $('schedule-repeat').value;
  const weekdayRow = $('schedule-weekday-row');
  const becomingWeekly = repeat === 'weekly' && weekdayRow.hidden;
  weekdayRow.hidden = repeat !== 'weekly';
  if (becomingWeekly) $('schedule-weekday').value = String(new Date().getDay());
  const kind = $('schedule-action').value;
  $('schedule-text-row').hidden = kind === 'briefing';
  $('schedule-text-label').textContent = kind === 'ask' ? 'ASK JARVIS THIS' : 'SAY THIS';
}

function scheduleFormWhen() {
  const repeat = $('schedule-repeat').value;
  return {
    time: $('schedule-time').value,
    repeat,
    weekday: repeat === 'weekly' ? Number($('schedule-weekday').value) : null
  };
}

function scheduleFormAction() {
  const kind = $('schedule-action').value;
  if (kind === 'speak') return { kind, text: $('schedule-text').value.trim() };
  if (kind === 'ask') return { kind, prompt: $('schedule-text').value.trim() };
  return { kind: 'briefing' };
}

function validateScheduleWhen(when) {
  if (!SCHEDULE_TIME_RE.test(when.time || '')) return 'Pick a valid time.';
  if (!SCHEDULE_REPEATS.includes(when.repeat)) return 'Pick a repeat option.';
  if (when.repeat === 'weekly' && !(Number.isInteger(when.weekday) && when.weekday >= 0 && when.weekday <= 6)) {
    return 'A weekly schedule needs a weekday.';
  }
  return '';
}

function validateScheduleAction(action) {
  if (action.kind === 'speak' && !action.text) return 'Type what JARVIS should say.';
  if (action.kind === 'ask' && !action.prompt) return 'Type what to ask JARVIS.';
  if (!['speak', 'ask', 'briefing'].includes(action.kind)) return 'Pick a valid action.';
  return '';
}

function renderScheduleList() {
  const list = $('schedule-list');
  list.replaceChildren();
  if (!state.schedules.length) {
    list.innerHTML = '<li class="empty-state">NO SCHEDULED TASKS YET.</li>';
    return;
  }
  for (const item of state.schedules) {
    const row = document.createElement('li');
    row.className = 'search-root';
    row.style.cssText = 'height:auto;min-height:40px;padding:7px 0;gap:8px;grid-template-columns:1fr auto';

    const copy = document.createElement('div');
    const title = document.createElement('div');
    title.textContent = `${item.name} — ${formatScheduleWhen(item.when)}`;
    const detail = document.createElement('div');
    detail.textContent = formatScheduleLastResult(item);
    detail.style.cssText = 'opacity:.7;margin-top:3px';
    copy.append(title, detail);

    const actions = document.createElement('div');
    actions.style.cssText = 'display:flex;gap:4px;align-items:center';

    const runButton = document.createElement('button');
    runButton.type = 'button'; runButton.className = 'outline-action'; runButton.textContent = 'RUN NOW';
    runButton.addEventListener('click', async () => {
      const result = await window.jarvis.schedule.runNow(item.id);
      if (result && result.ok === false) showToast(result.text || 'That schedule did not run.');
      await refreshScheduleList();
    });

    const toggleButton = document.createElement('button');
    toggleButton.type = 'button'; toggleButton.className = 'outline-action';
    toggleButton.textContent = item.enabled ? 'DISABLE' : 'ENABLE';
    toggleButton.addEventListener('click', async () => {
      const result = await window.jarvis.schedule.update(item.id, { enabled: !item.enabled });
      if (!result.ok) { showToast(result.error); return; }
      await refreshScheduleList();
    });

    const removeButton = document.createElement('button');
    removeButton.type = 'button'; removeButton.className = 'task-delete'; removeButton.textContent = '×';
    removeButton.addEventListener('click', async () => {
      const result = await window.jarvis.schedule.remove(item.id);
      if (result && result.ok === false) { showToast(result.error || 'Could not delete that schedule.'); return; }
      await refreshScheduleList();
    });

    actions.append(runButton, toggleButton, removeButton);
    row.append(copy, actions);
    list.append(row);
  }
}

async function refreshScheduleList() {
  state.schedules = await window.jarvis.schedule.list();
  renderScheduleList();
}

async function addSchedule() {
  const name = $('schedule-name').value.trim();
  if (!name) return showToast('Give the schedule a name.');
  const when = scheduleFormWhen();
  const whenError = validateScheduleWhen(when);
  if (whenError) return showToast(whenError);
  const action = scheduleFormAction();
  const actionError = validateScheduleAction(action);
  if (actionError) return showToast(actionError);

  const result = await window.jarvis.schedule.add({ name, when, action });
  if (!result.ok) { showToast(result.error); return; }
  $('schedule-name').value = '';
  $('schedule-text').value = '';
  $('schedule-time').value = '';
  $('schedule-repeat').value = 'once';
  $('schedule-action').value = 'speak';
  updateScheduleFormVisibility();
  await refreshScheduleList();
  showToast('Schedule added.');
}

// Workspaces are the user's own list (Settings > System). Until 0.20.4 there
// were three hardcoded slots carrying the developer's project names.
function updateFolderLabels() {
  resetWorkspaceDraft();
  renderWorkspaces();
  resetShortcutDrafts();
}

function selectProject(name) {
  state.activeProject = name;
  $('active-project').textContent = name.toUpperCase();
  document.querySelectorAll('[data-project]').forEach((item) => item.classList.toggle('active', item.dataset.project === name));
}

function renderProjectSwitcher() {
  const box = document.querySelector('[data-module="projects"] .project-list');
  if (!box) return;
  const projects = state.settings.projects || {};
  if (state.activeProject !== 'general' && !Object.prototype.hasOwnProperty.call(projects, state.activeProject)) {
    state.activeProject = 'general';
    $('active-project').textContent = 'GENERAL';
  }
  const make = (name, sub) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.project = name;
    button.classList.toggle('active', name === state.activeProject);
    const dot = document.createElement('i');
    const label = document.createElement('span'); label.textContent = name.toUpperCase();
    const tag = document.createElement('b'); tag.textContent = sub;
    button.append(dot, label, tag);
    return button;
  };
  const label = window.Workspaces ? window.Workspaces.folderLabel : () => '';
  box.replaceChildren(make('general', 'PERSONAL'), ...Object.keys(projects).map((name) => make(name, label(projects[name]))));
}

async function chooseWorkspaceFolder(name) {
  const selected = await window.jarvis.chooseFolder(`Choose the folder for the ${name} workspace`);
  if (selected && state.workspaceDraft) { state.workspaceDraft[name] = selected; renderWorkspaces(); }
}

// Settings edits a copy of the workspace list: SAVE SETTINGS writes it,
// Cancel/Esc throws it away, and the Projects panel only changes on save.
function resetWorkspaceDraft() {
  state.workspaceDraft = { ...(state.settings.projects || {}) };
}

function renderWorkspaces(focusAfter) {
  const list = $('workspace-list');
  if (list) {
    list.replaceChildren();
    if (!state.workspaceDraft) resetWorkspaceDraft();
    const projects = state.workspaceDraft;
    const names = Object.keys(projects);
    if (!names.length) {
      const empty = document.createElement('p');
      empty.className = 'workspace-empty';
      empty.textContent = 'No workspaces yet. Name one below, then choose its folder.';
      list.append(empty);
    }
    for (const name of names) {
      const row = document.createElement('div'); row.className = 'folder-setting';
      const copy = document.createElement('span');
      const title = document.createElement('b'); title.textContent = name.toUpperCase();
      const where = document.createElement('small'); where.textContent = projects[name] || 'Not assigned';
      copy.append(title, where);
      const actions = document.createElement('span'); actions.className = 'folder-actions';
      const choose = document.createElement('button'); choose.type = 'button'; choose.textContent = 'CHOOSE';
      choose.addEventListener('click', () => chooseWorkspaceFolder(name));
      const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'folder-remove';
      remove.textContent = '×'; remove.title = `Remove ${name.toUpperCase()}`; remove.setAttribute('aria-label', `Remove ${name} workspace`);
      remove.addEventListener('click', () => {
        const next = names[names.indexOf(name) + 1] || null;
        delete state.workspaceDraft[name];
        renderWorkspaces(next);
      });
      actions.append(choose, remove);
      row.dataset.workspace = name;
      row.append(copy, actions);
      list.append(row);
    }
    // After a remove, keep keyboard focus in the list: the next row's ×, or
    // the name box when the last row went.
    if (focusAfter !== undefined) {
      const nextRow = focusAfter && [...list.children].find((row) => row.dataset.workspace === focusAfter);
      (nextRow ? nextRow.querySelector('.folder-remove') : $('workspace-name'))?.focus();
    }
  }
}

// ---------- Quick Commands and Focus mode apps ----------
// The user's own lists (src/shortcuts.js), edited like workspaces: Settings
// changes a copy, SAVE SETTINGS keeps it, Cancel throws it away.
function renderQuickCommands() {
  const grid = $('quick-grid');
  if (!grid) return;
  const items = window.Shortcuts.cleanQuickCommands(state.settings.quickCommands);
  if (!items.length) {
    grid.innerHTML = '<div class="empty-state">NO QUICK COMMANDS.<br>ADD SOME IN SETTINGS.</div>';
    return;
  }
  grid.replaceChildren(...items.map((item) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.command = item.command;
    button.title = item.command;
    const { small, large } = window.Shortcuts.splitLabel(item.label);
    if (small) { const top = document.createElement('span'); top.textContent = small; button.append(top); }
    button.append(large);
    return button;
  }));
}

function resetShortcutDrafts() {
  state.quickDraft = window.Shortcuts.cleanQuickCommands(state.settings.quickCommands);
  state.focusDraft = window.Shortcuts.cleanFocusApps(state.settings.focusApps);
  stopQuickEdit();
  renderQuickList();
  renderFocusList();
  loadKnownApps();
}

// One row: a name, a line under it, and its buttons.
function shortcutRow(title, detail, buttons) {
  const row = document.createElement('div'); row.className = 'folder-setting';
  const copy = document.createElement('span');
  const name = document.createElement('b'); name.textContent = title;
  const under = document.createElement('small'); under.textContent = detail; under.title = detail;
  copy.append(name, under);
  const actions = document.createElement('span'); actions.className = 'folder-actions';
  for (const { text, label, run, disabled, danger } of buttons) {
    const button = document.createElement('button');
    button.type = 'button'; button.textContent = text; button.title = label; button.setAttribute('aria-label', label);
    button.disabled = Boolean(disabled);
    if (danger) button.className = 'folder-remove';
    button.addEventListener('click', run);
    actions.append(button);
  }
  row.append(copy, actions);
  return row;
}

// Redraws a list and puts keyboard focus back near the button just pressed.
function redrawList(id, rows, emptyText, focusAt) {
  const list = $(id);
  if (!rows.length) {
    const empty = document.createElement('p'); empty.className = 'workspace-empty'; empty.textContent = emptyText;
    list.replaceChildren(empty);
    return;
  }
  list.replaceChildren(...rows);
  if (!focusAt) return;
  const row = rows[Math.min(focusAt.row, rows.length - 1)];
  const wanted = row.querySelectorAll('button')[focusAt.button];
  (wanted && !wanted.disabled ? wanted : row.querySelector('button:not(:disabled)'))?.focus();
}

function renderQuickList(focusAt) {
  const items = state.quickDraft;
  const move = (index, step, button) => { state.quickDraft = window.Shortcuts.moveItem(items, index, step); stopQuickEdit(); renderQuickList({ row: index + step, button }); };
  redrawList('quick-list', items.map((item, index) => shortcutRow(item.label.toUpperCase(), item.command, [
    { text: '↑', label: `Move ${item.label} up`, disabled: index === 0, run: () => move(index, -1, 0) },
    { text: '↓', label: `Move ${item.label} down`, disabled: index === items.length - 1, run: () => move(index, 1, 1) },
    { text: 'EDIT', label: `Edit ${item.label}`, run: () => startQuickEdit(index) },
    { text: '×', label: `Remove ${item.label}`, danger: true, run: () => { state.quickDraft = items.filter((_, at) => at !== index); stopQuickEdit(); renderQuickList({ row: index, button: 3 }); } }
  ])), 'No quick commands yet. Name one below, then type what it says.', focusAt);
}

function startQuickEdit(index) {
  state.quickEditing = index;
  $('quick-label').value = state.quickDraft[index].label;
  $('quick-command').value = state.quickDraft[index].command;
  $('quick-add').textContent = 'UPDATE';
  $('quick-label').focus();
}

function stopQuickEdit() {
  state.quickEditing = null;
  $('quick-label').value = '';
  $('quick-command').value = '';
  $('quick-add').textContent = 'ADD';
}

// False when what is typed cannot be kept (and the user has been told why).
function addQuickCommand() {
  const checked = window.Shortcuts.normalizeQuickCommand($('quick-label').value, $('quick-command').value);
  if (!checked.ok) { showToast(checked.error); return false; }
  const editing = Number.isInteger(state.quickEditing) ? state.quickEditing : null;
  if (editing === null && state.quickDraft.length >= window.Shortcuts.MAX_COMMANDS) { showToast(`${window.Shortcuts.MAX_COMMANDS} quick commands is the most. Remove one first.`); return false; }
  if (editing === null) state.quickDraft.push(checked.item);
  else state.quickDraft[editing] = checked.item;
  stopQuickEdit();
  renderQuickList();
  return true;
}

function renderFocusList(focusAt) {
  const items = state.focusDraft;
  const known = new Map((state.knownApps || []).map((item) => [item.name, item]));
  const detail = (item) => {
    if (typeof item !== 'string') return item.path;
    return known.has(item) && !known.get(item).installed ? 'Not found on this PC, so it is skipped' : 'On this PC';
  };
  const move = (index, step, button) => { state.focusDraft = window.Shortcuts.moveItem(items, index, step); renderFocusList({ row: index + step, button }); };
  redrawList('focus-list', items.map((item, index) => {
    const name = window.Shortcuts.focusLabel(item);
    return shortcutRow(name.toUpperCase(), detail(item), [
      { text: '↑', label: `Move ${name} up`, disabled: index === 0, run: () => move(index, -1, 0) },
      { text: '↓', label: `Move ${name} down`, disabled: index === items.length - 1, run: () => move(index, 1, 1) },
      { text: '×', label: `Remove ${name}`, danger: true, run: () => { state.focusDraft = items.filter((_, at) => at !== index); renderFocusList({ row: index, button: 2 }); } }
    ]);
  }), 'No apps yet. Pick one below.', focusAt);
  // Only apps that are really here, and not already in the list.
  const select = $('focus-known');
  const free = (state.knownApps || []).filter((item) => item.installed && !items.includes(item.name));
  select.replaceChildren(...(free.length
    ? free.map((item) => new Option(item.name.toUpperCase(), item.name))
    : [new Option(state.knownApps ? 'NO MORE KNOWN APPS' : 'LOOKING FOR APPS ON THIS PC…', '')]));
  $('focus-add').disabled = !free.length;
}

async function loadKnownApps() {
  try { state.knownApps = await window.jarvis.apps.known(); } catch { state.knownApps = []; }
  renderFocusList();
}

function addFocusApp(item) {
  if (!item) return;
  if (state.focusDraft.length >= window.Shortcuts.MAX_FOCUS_APPS) return showToast(`${window.Shortcuts.MAX_FOCUS_APPS} apps is the most. Remove one first.`);
  state.focusDraft = window.Shortcuts.cleanFocusApps([...state.focusDraft, item]);
  renderFocusList();
}

// Settings tabs: every section in the dialog is tagged data-tab, and the strip
// under the header shows one group at a time. Groups live in settings-tabs.js.
function selectSettingsTab(id) {
  const tabs = window.SettingsTabs;
  const active = tabs ? tabs.normalizeTab(id) : id;
  document.querySelectorAll('#settings-tabs button').forEach((button) => {
    const isActive = button.dataset.tab === active;
    button.classList.toggle('active', isActive);
    button.setAttribute('aria-selected', String(isActive));
  });
  document.querySelectorAll('#settings-modal .settings-grid > section').forEach((section) => {
    section.hidden = tabs ? tabs.sectionHidden(section.dataset.tab, active) : false;
  });
}

function initSettingsTabs() {
  const strip = $('settings-tabs');
  if (!strip || !window.SettingsTabs) return;
  strip.replaceChildren(...window.SettingsTabs.TABS.map((tab) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.tab = tab.id;
    button.setAttribute('role', 'tab');
    button.textContent = tab.label;
    button.addEventListener('click', () => selectSettingsTab(tab.id));
    return button;
  }));
}

function openSettings(tab = 'general') {
  $('setting-ollama-model').value = state.settings.ollamaModel || 'qwen3:8b';
  renderModelChoices();
  refreshModelChoices();
  $('setting-ai-mode').value = state.settings.aiMode || 'local';
  $('setting-openai-model').value = state.settings.openaiModel || 'gpt-5-mini';
  $('setting-openai-key').value = '';
  $('setting-anthropic-model').value = state.settings.anthropicModel || 'claude-sonnet-5';
  $('setting-anthropic-key').value = '';
  $('setting-cloud-provider').value = state.settings.cloudProvider || 'anthropic';
  $('setting-profile-name').value = state.settings.profileName || 'User';
  $('setting-clock-offset').value = state.settings.clockUtcOffset || '';
  showClockNote();
  $('setting-assistant-name').value = state.settings.assistantName || '';
  $('setting-voice').checked = Boolean(state.settings.voiceEnabled);
  $('setting-wake').checked = Boolean(state.settings.wakeWordEnabled);
  $('setting-camera-ai').checked = state.settings.cameraAiDescriptions !== false;
  $('setting-camera-cloud').checked = state.settings.cameraCloudVision === true;
  $('setting-orb').checked = Boolean(state.settings.minimizeToOrb);
  $('setting-top').checked = Boolean(state.settings.orbAlwaysOnTop);
  $('setting-startup').checked = Boolean(state.settings.startWithWindows);
  $('setting-motion').value = state.settings.motionMode || 'cinematic';
  $('setting-skin').value = state.settings.skin || 'classic';
  const orbSkinSelect = $('setting-orb-skin');
  if (orbSkinSelect && window.OrbEngine) {
    orbSkinSelect.replaceChildren(...window.OrbEngine.list().map((skin) => {
      const option = document.createElement('option');
      option.value = skin.name;
      option.textContent = skin.label.toUpperCase();
      return option;
    }));
    orbSkinSelect.value = state.settings.orbSkin || 'plasma';
  }
  $('setting-orb-color').value = state.settings.orbColor || 'obsidian';
  const glassSelect = $('setting-glass');
  if (glassSelect && window.JarvisGlass) {
    glassSelect.replaceChildren(...window.JarvisGlass.GLASS_LEVELS.map((level) => {
      const option = document.createElement('option');
      option.value = level.id;
      option.textContent = level.label;
      return option;
    }));
    glassSelect.value = window.JarvisGlass.normalizeGlass(state.settings.windowGlass);
  }
  $('setting-nightshift').checked = state.settings.nightShiftEnabled === true;
  $('setting-heartbeat').checked = state.settings.heartbeatEnabled === true;
  $('setting-nightshift-budget').value = Number(state.settings.nightShiftCloudBudgetUsd) || 0;
  populateVoiceSelect();
  $('setting-tts-engine').value = state.settings.ttsEngine || 'kokoro';
  populateKokoroVoices();
  fillHourSelect($('setting-autonomy-night-start'));
  fillHourSelect($('setting-autonomy-night-end'));
  $('setting-autonomy').checked = state.settings.autonomyEnabled === true;
  const autonomyRules = state.settings.autonomyRules || {};
  $('setting-autonomy-doorbell').checked = autonomyRules.speakDoorbell === true;
  $('setting-autonomy-card').checked = autonomyRules.someoneHereCard === true;
  $('setting-autonomy-motion').checked = autonomyRules.speakMotion === true;
  $('setting-autonomy-night').checked = autonomyRules.nightMotionOnly === true;
  $('setting-autonomy-night-start').value = String(state.settings.autonomyNightStart ?? 21);
  $('setting-autonomy-night-end').value = String(state.settings.autonomyNightEnd ?? 7);
  $('setting-mobile').checked = Boolean(state.settings.mobileEnabled);
  $('setting-mobile-port').value = state.settings.mobilePort || 27183;
  $('setting-mobile-public-url').value = state.settings.mobilePublicUrl || '';
  $('call-enabled').checked = Boolean(state.settings.callEnabled);
  $('setting-claude-bridge').checked = Boolean(state.settings.claudeBridgeEnabled);
  $('setting-screen-control').checked = Boolean(state.settings.screenControlEnabled);
  $('setting-web-search').checked = Boolean(state.settings.webSearchEnabled);
  $('setting-web-search-address').value = state.settings.webSearchAddress || 'http://localhost:8081';
  $('setting-screen-drive').checked = Boolean(state.settings.screenDriveEnabled);
  $('setting-schedules').checked = Boolean(state.settings.schedulesEnabled);
  populateDefenseSettings();
  updateScheduleFormVisibility();
  updateFolderLabels(); renderSearchRoots(); renderVoiceStatus(state.voiceStatus); renderCloudStatus(state.cloudConfigured); renderClaudeStatus(state.anthropicConfigured); refreshMobileSection(); refreshScheduleList();
  if (!state.updateUrl) applyUpdateInfo({ current: state.version });
  selectSettingsTab(tab);
  $('settings-modal').showModal();
}

// A UTC offset as he might type it: -7, UTC-7, +5:30, -0330, as minutes east
// of UTC, or null. A copy of core/clock.js parseOffset (test/clock.test.js
// holds them to the same answers); main.js checks again on save.
function clockOffsetMinutes(typed) {
  const text = String(typed ?? '').trim().replace(/^(?:utc|gmt)\s*/i, '');
  if (!text) return null;
  const match = text.match(/^([+-]?)\s*(\d{1,2})(?::?(\d{2}))?$/);
  if (!match) return null;
  const hours = Number(match[2]);
  const minutes = Number(match[3] || 0);
  if (minutes >= 60 || (minutes && minutes % 15)) return null;
  const total = (hours * 60 + minutes) * (match[1] === '-' ? -1 : 1);
  return Math.abs(total) <= 14 * 60 ? total : null;
}

async function showClockNote() {
  const base = 'If his time is wrong, type your offset from UTC, like -7 or +5:30. A typed offset doesn’t change for daylight time. The screen catches up the next time he starts.';
  try { $('setting-clock-note').textContent = `${await window.jarvis.clockNote()} ${base}`; }
  catch { $('setting-clock-note').textContent = base; }
}

async function saveSettings(event) {
  event.preventDefault();
  const clockOffset = $('setting-clock-offset').value.trim();
  if (clockOffset && clockOffsetMinutes(clockOffset) === null) {
    showToast('Type the clock offset like -7 or +5:30, or leave it blank.');
    $('setting-clock-offset').focus();
    return;
  }
  // A quick command typed in but not added yet still counts.
  if ($('quick-label').value.trim() && $('quick-command').value.trim()) addQuickCommand();
  const patch = {
    profileName: $('setting-profile-name').value.trim() || 'User',
    // The rename option. main.js normalizes it (same rules as first-run
    // naming), so an emptied field falls back rather than breaking prompts.
    assistantName: $('setting-assistant-name').value,
    aiMode: $('setting-ai-mode').value,
    openaiModel: $('setting-openai-model').value,
    anthropicModel: $('setting-anthropic-model').value,
    cloudProvider: $('setting-cloud-provider').value,
    ollamaModel: $('setting-ollama-model').value.trim() || 'qwen3:8b',
    voiceEnabled: $('setting-voice').checked,
    wakeWordEnabled: $('setting-wake').checked,
    cameraAiDescriptions: $('setting-camera-ai').checked,
    cameraCloudVision: $('setting-camera-cloud').checked,
    minimizeToOrb: $('setting-orb').checked,
    orbAlwaysOnTop: $('setting-top').checked,
    startWithWindows: $('setting-startup').checked,
    motionMode: $('setting-motion').value,
    skin: $('setting-skin').value,
    orbSkin: $('setting-orb-skin').value || 'plasma',
    orbColor: $('setting-orb-color').value || 'obsidian',
    windowGlass: $('setting-glass').value || 'glass',
    nightShiftEnabled: $('setting-nightshift').checked,
    heartbeatEnabled: $('setting-heartbeat').checked,
    nightShiftCloudBudgetUsd: Math.max(0, Number($('setting-nightshift-budget').value) || 0),
    voiceName: $('setting-voice-name').value,
    ttsEngine: $('setting-tts-engine').value || 'kokoro',
    kokoroVoice: $('setting-kokoro-voice').value || 'bm_daniel',
    autonomyEnabled: $('setting-autonomy').checked,
    autonomyRules: {
      speakDoorbell: $('setting-autonomy-doorbell').checked,
      nightMotionOnly: $('setting-autonomy-night').checked,
      someoneHereCard: $('setting-autonomy-card').checked,
      speakMotion: $('setting-autonomy-motion').checked
    },
    autonomyNightStart: Number($('setting-autonomy-night-start').value),
    autonomyNightEnd: Number($('setting-autonomy-night-end').value),
    mobileEnabled: $('setting-mobile').checked,
    mobilePort: Number($('setting-mobile-port').value) || 27183,
    mobilePublicUrl: $('setting-mobile-public-url').value.trim(),
    callEnabled: $('call-enabled').checked,
    claudeBridgeEnabled: $('setting-claude-bridge').checked,
    screenControlEnabled: $('setting-screen-control').checked,
    webSearchEnabled: $('setting-web-search').checked,
    webSearchAddress: $('setting-web-search-address').value.trim() || 'http://localhost:8081',
    screenDriveEnabled: $('setting-screen-drive').checked,
    schedulesEnabled: $('setting-schedules').checked,
    defense: {
      countyZone: $('setting-defense-county').value,
      countyName: $('setting-defense-county').selectedOptions[0]?.dataset.name || '',
      countyState: $('setting-defense-state').value,
      autoWeather: $('setting-defense-weather').checked,
      autoCamera: $('setting-defense-camera').checked,
      rssFeeds: state.defenseFeeds || []
    },
    projects: state.workspaceDraft || state.settings.projects,
    quickCommands: state.quickDraft || state.settings.quickCommands,
    focusApps: state.focusDraft || state.settings.focusApps,
    searchRoots: state.settings.searchRoots,
    clockUtcOffset: clockOffset
  };
  state.settings = await window.jarvis.saveSettings(patch);
  applyGlass(state.settings.windowGlass);
  renderProjectSwitcher();
  renderQuickCommands();
  // A rename changes the wake phrase everywhere it appears.
  applyWakeCopy();
  renderVoiceStatus(state.voiceStatus);
  $('settings-modal').close();
  showToast('Settings saved locally.');
}

const diagnostics = { data: null, micTest: null, wakeTimer: null, wakeCountdown: null };

function renderDiagnosticRow(key, ok, detail) {
  const row = document.querySelector(`.diagnostic-row[data-check="${key}"]`);
  if (!row) return;
  row.classList.toggle('pass', ok);
  row.classList.toggle('fail', !ok);
  row.querySelector('span').textContent = detail || (ok ? 'Working' : 'Needs attention');
}

async function refreshDiagnostics() {
  document.querySelectorAll('.diagnostic-row').forEach((row) => {
    row.classList.remove('pass', 'fail');
    row.querySelector('span').textContent = 'Checking…';
  });
  try {
    const data = await window.jarvis.diagnoseVoice();
    diagnostics.data = data;
    const checks = data.checks || {};
    renderDiagnosticRow('micPermission', data.micPermission === 'granted', `Windows reports: ${data.micPermission || 'unknown'}`);
    renderDiagnosticRow('microphone', Boolean(checks.microphone?.ok), checks.microphone?.detail || 'Install Local Voice to check devices');
    renderDiagnosticRow('installed', Boolean(data.installed), data.installed ? `Python ${data.python || 'ready'}` : 'Select Repair Voice below');
    renderDiagnosticRow('speechModel', Boolean(checks.speechModel?.ok), checks.speechModel?.detail || 'Install Local Voice to download it');
    renderDiagnosticRow('wakeModel', Boolean(checks.wakeModel?.ok), checks.wakeModel?.detail || 'Install Local Voice to download it');
    renderDiagnosticRow('running', Boolean(data.running), data.statusMessage || (data.running ? 'Background service is on' : 'Not running'));
    renderDiagnosticRow('wakeReady', Boolean(data.wakeReady), data.wakeReady ? `Say “Hey ${assistantName()}”` : 'Wake word is off or still starting');
  } catch (error) {
    $('diagnostic-result').textContent = friendlyError(error);
  }
}

async function runMicTest() {
  if (diagnostics.micTest) return;
  const button = $('diag-test-mic');
  const output = $('diagnostic-result');
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    const preferred = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'];
    const mimeType = preferred.find((type) => MediaRecorder.isTypeSupported(type)) || '';
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    const context = new AudioContext();
    const analyser = context.createAnalyser(); analyser.fftSize = 512;
    context.createMediaStreamSource(stream).connect(analyser);
    const samples = new Uint8Array(analyser.fftSize);
    const chunks = [];
    recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
    diagnostics.micTest = { recorder, stream };
    button.disabled = true;
    button.textContent = 'RECORDING · SPEAK NOW';
    output.textContent = 'Say a short phrase, for example: “Testing my microphone.”';
    const meter = () => {
      if (!diagnostics.micTest) { $('diagnostic-level').style.width = '0%'; return; }
      analyser.getByteTimeDomainData(samples);
      let total = 0;
      for (const sample of samples) { const value = (sample - 128) / 128; total += value * value; }
      $('diagnostic-level').style.width = `${Math.min(100, Math.sqrt(total / samples.length) * 900)}%`;
      requestAnimationFrame(meter);
    };
    meter();
    recorder.onstop = async () => {
      stream.getTracks().forEach((track) => track.stop());
      await context.close();
      diagnostics.micTest = null;
      button.textContent = 'TRANSCRIBING…';
      const blob = new Blob(chunks, { type: recorder.mimeType || mimeType || 'audio/webm' });
      try {
        if (blob.size < 800) { output.textContent = 'I did not hear anything. Check the microphone rows above.'; return; }
        const transcript = await window.jarvis.transcribe(new Uint8Array(await blob.arrayBuffer()), blob.type);
        output.textContent = transcript ? `I heard: “${transcript}”` : 'The recording worked, but no words were recognized. Try speaking louder.';
      } catch (error) {
        output.textContent = friendlyError(error);
      } finally {
        button.disabled = false;
        button.textContent = 'TEST MICROPHONE';
      }
    };
    recorder.start(250);
    setTimeout(() => { if (recorder.state === 'recording') recorder.stop(); }, 4200);
  } catch (error) {
    diagnostics.micTest = null;
    button.disabled = false;
    button.textContent = 'TEST MICROPHONE';
    output.textContent = friendlyError(error);
  }
}

function runWakeTest() {
  const button = $('diag-test-wake');
  const output = $('diagnostic-result');
  if (diagnostics.wakeTimer) return;
  if (!diagnostics.data?.wakeReady) {
    output.textContent = 'The wake word is not listening yet. Fix the red rows above first, then try again.';
    return;
  }
  let remaining = 15;
  button.disabled = true;
  const tick = () => { button.textContent = `SAY “${wakePhrase()}” · ${remaining}s`; };
  tick();
  output.textContent = `Listening… say “Hey ${assistantName()}” out loud, then pause.`;
  diagnostics.wakeCountdown = setInterval(() => { remaining -= 1; tick(); }, 1000);
  diagnostics.wakeTimer = setTimeout(() => finishWakeTest(false), 15000);
}

// heardName: the name the voice engine was listening for when it woke. It
// can differ from his name now if a rename hasn't reached the engine yet, and
// then the test must not say the new name works.
function finishWakeTest(detected, heardName = '') {
  if (!diagnostics.wakeTimer) return;
  clearTimeout(diagnostics.wakeTimer);
  clearInterval(diagnostics.wakeCountdown);
  diagnostics.wakeTimer = null;
  diagnostics.wakeCountdown = null;
  const button = $('diag-test-wake');
  button.disabled = false;
  button.textContent = `TEST “${wakePhrase()}”`;
  const stale = detected && heardName && heardName.toUpperCase() !== assistantName().toUpperCase();
  $('diagnostic-result').textContent = stale
    ? `He woke up, but to “Hey ${heardName}”, not “Hey ${assistantName()}”. Restarting him on the new name. Test again in a few seconds.`
    : detected
    ? `Wake word detected. “Hey ${assistantName()}” is working.`
    : `I did not hear “Hey ${assistantName()}” in 15 seconds. Say it, then pause — or speak closer to the microphone, or select Repair Voice.`;
  // The check restarts an engine left on an old name (main.js voice:diagnose).
  if (stale) refreshDiagnostics();
}

function openVoiceDiagnostics() {
  $('voice-diagnostics-modal').showModal();
  $('diagnostic-result').textContent = 'Use the buttons below to test your microphone and wake word.';
  refreshDiagnostics();
}

function bindEvents() {
  document.querySelectorAll('[data-window]').forEach((button) => button.addEventListener('click', () => window.jarvis.windowControl(button.dataset.window)));
  $('command-form').addEventListener('submit', (event) => { event.preventDefault(); executeCommand($('command-input').value); });

  $('terminal-form').addEventListener('submit', (event) => {
    event.preventDefault();
    terminal.submit($('terminal-input').value);
  });
  $('terminal-clear').addEventListener('click', () => terminal.clear());
  $('terminal-full').addEventListener('click', () => terminal.toggleFull());
  $('mic-button').addEventListener('click', () => startRecording('manual'));
  $('quick-task-form').addEventListener('submit', async (event) => {
    event.preventDefault(); const title = $('quick-task-input').value.trim(); if (!title) return;
    await window.jarvis.tasks.add({ title, project: state.activeProject }); $('quick-task-input').value = ''; renderTasks(await window.jarvis.tasks.list());
  });
  document.querySelectorAll('[data-task-filter]').forEach((button) => button.addEventListener('click', () => {
    state.taskFilter = button.dataset.taskFilter; document.querySelectorAll('[data-task-filter]').forEach((item) => item.classList.toggle('active', item === button)); renderTasks();
  }));
  $('memory-search').addEventListener('input', () => renderMemories());
  $('memory-form').addEventListener('submit', async (event) => {
    event.preventDefault(); const text = $('memory-input').value.trim(); if (!text) return;
    await window.jarvis.memories.add(text, state.activeProject); $('memory-input').value = ''; renderMemories(await window.jarvis.memories.list());
  });
  // Delegated: the workspace buttons are rebuilt whenever the list changes.
  document.querySelector('[data-module="projects"] .project-list')?.addEventListener('click', (event) => {
    const button = event.target.closest('[data-project]');
    if (button) selectProject(button.dataset.project);
  });
  // Not a <form>: the Settings dialog is already one, and HTML drops a form
  // nested inside another, so Enter and the ADD button are wired by hand.
  const addWorkspace = () => {
    if (!state.workspaceDraft) resetWorkspaceDraft();
    const result = window.Workspaces.normalizeWorkspaceName($('workspace-name').value, state.workspaceDraft);
    if (!result.ok) return showToast(result.error);
    state.workspaceDraft[result.name] = '';
    $('workspace-name').value = '';
    renderWorkspaces();
    chooseWorkspaceFolder(result.name);
  };
  $('workspace-add').addEventListener('click', addWorkspace);
  $('workspace-name').addEventListener('keydown', (event) => {
    // Enter here must add a workspace, not submit (and close) Settings.
    if (event.key === 'Enter') { event.preventDefault(); addWorkspace(); }
  });
  // Delegated: the buttons are rebuilt whenever the list changes.
  $('quick-grid').addEventListener('click', (event) => {
    const button = event.target.closest('[data-command]');
    if (button) executeCommand(button.dataset.command);
  });
  $('quick-add').addEventListener('click', addQuickCommand);
  for (const id of ['quick-label', 'quick-command']) {
    $(id).addEventListener('keydown', (event) => {
      // Enter adds the button; it must not submit (and close) Settings.
      if (event.key === 'Enter') { event.preventDefault(); addQuickCommand(); }
    });
  }
  $('quick-defaults').addEventListener('click', () => { state.quickDraft = window.Shortcuts.defaultQuickCommands(); stopQuickEdit(); renderQuickList(); });
  $('focus-add').addEventListener('click', () => addFocusApp($('focus-known').value));
  $('focus-browse').addEventListener('click', async () => addFocusApp(await window.jarvis.apps.choose()));
  $('focus-defaults').addEventListener('click', () => { state.focusDraft = []; renderFocusList(); });
  // Clicking away from a "which one should I read?" list closes it.
  document.addEventListener('pointerdown', (event) => {
    if (state.pick && !event.target.closest('[data-module="file-explorer"], #cc-doc-overlay')) closeFileExplorer();
  });

  $('modules-button').addEventListener('click', () => $('module-drawer').classList.toggle('open'));
  $('close-modules').addEventListener('click', () => $('module-drawer').classList.remove('open'));
  $('layout-button').addEventListener('click', () => {
    state.editing = !state.editing; document.body.classList.toggle('layout-editing', state.editing); $('layout-button').classList.toggle('active', state.editing); showToast(state.editing ? 'Drag modules and resize from the bottom-right corner.' : 'Layout saved.');
  });
  document.querySelectorAll('[data-toggle-module]').forEach((button) => button.addEventListener('click', () => toggleModule(button.dataset.toggleModule)));
  document.querySelectorAll('[data-hide]').forEach((button) => button.addEventListener('click', () => {
    const name = button.closest('.module').dataset.module;
    if (name === 'file-explorer') closeFileExplorer();
    else toggleModule(name, false);
  }));
  document.querySelectorAll('[data-collapse]').forEach((button) => button.addEventListener('click', () => {
    const module = button.closest('.module');
    module.classList.toggle('collapsed');
    if (module.dataset.module === 'browser') syncBrowserAudio();
  }));
  document.querySelectorAll('[data-maximize]').forEach((button) => button.addEventListener('click', () => {
    const module = button.closest('.module');
    module.classList.remove('collapsed'); // a maximized module should show its content
    state.engine?.maximize(module.dataset.module);
  }));
  // Closing the command bar leaves voice as the only way in, so say so plainly
  // if the wake word is off. Reopening is always in Modules.
  $('dock-close')?.addEventListener('click', () => {
    toggleModule('command', false);
    if (!state.settings.wakeWordEnabled) {
      showToast(`Command bar closed. “${wakePhrase()}” is off, so turn it on in Settings — or reopen the bar from Modules.`, 7000);
    } else {
      showToast(`Command bar closed. Say “Hey ${assistantName()}” to talk, or reopen it from Modules.`, 5000);
    }
  });
  $('reset-layout').addEventListener('click', () => {
    // Mirrors DEFAULT_SETTINGS.hiddenModules — test/reset-layout-drift.test.js
    // fails if either this list or RESET_LAYOUT drifts from core/defaults.js.
    state.hiddenModules = ['performance','memory','activity','quick-commands','projects','file-explorer','document-viewer','cameras','night-shift','terminal','browser'];
    for (const key of Object.keys(state.layout)) delete state.layout[key];
    Object.assign(state.layout, JSON.parse(JSON.stringify(RESET_LAYOUT)));
    renderModuleVisibility(); scheduleLayoutSave(); showToast('Default layout restored.');
  });

  $('file-up').addEventListener('click', async () => {
    if (!state.currentDirectory) return showFileRoots();
    const roots = (await window.jarvis.files.roots()).map((root) => root.replace(/[\\/]+$/, '').toLowerCase());
    const current = state.currentDirectory.replace(/[\\/]+$/, '');
    // Navigation stops at the approved roots: going up from a root shows the
    // roots list instead of erroring on a folder outside the allowed area.
    if (roots.includes(current.toLowerCase())) return showFileRoots();
    const separator = current.includes('\\') ? '\\' : '/';
    const parent = current.split(separator).slice(0, -1).join(separator);
    const parentAllowed = roots.some((root) => parent.toLowerCase() === root || parent.toLowerCase().startsWith(`${root}${separator}`));
    if (parent && parentAllowed) browseDirectory(parent); else showFileRoots();
  });
  $('file-close-search').addEventListener('click', () => closeFileExplorer({ instant: false }));
  $('file-pin').addEventListener('click', async () => {
    if (!state.currentDirectory) return showToast('Open a folder first, then pin it.');
    const pinned = [...(state.settings.pinnedFolders || [])];
    const index = pinned.indexOf(state.currentDirectory);
    if (index >= 0) pinned.splice(index, 1); else pinned.unshift(state.currentDirectory);
    state.settings = await window.jarvis.saveSettings({ pinnedFolders: pinned.slice(0, 8) });
    $('file-pin').textContent = index >= 0 ? '☆' : '★';
    showToast(index >= 0 ? 'Folder unpinned.' : 'Folder pinned to the top of the explorer.');
  });
  $('copy-document-output').addEventListener('click', async () => {
    await window.jarvis.writeClipboard($('document-output').textContent);
    showToast('Document summary copied.');
  });

  initSettingsTabs();
  $('settings-button').addEventListener('click', () => openSettings());
  // Cameras module: ＋ ADD sends you to the one place linking happens.
  $('camera-add-toggle')?.addEventListener('click', () => openSettings('cameras'));
  document.querySelectorAll('[data-close-settings]').forEach((button) => button.addEventListener('click', () => $('settings-modal').close()));
  $('settings-form').addEventListener('submit', saveSettings);
  $('setting-defense-state').addEventListener('change', () => fillDefenseCounties($('setting-defense-state').value, ''));
  $('defense-feed-add').addEventListener('click', () => {
    const input = $('defense-feed-url');
    const url = input.value.trim();
    if (!/^https?:\/\//i.test(url)) { showToast('A feed link starts with https:// — copy it from your station’s RSS page.'); return; }
    state.defenseFeeds = [...new Set([...(state.defenseFeeds || []), url])];
    input.value = '';
    renderDefenseFeeds();
  });
  $('setting-ollama-preset').addEventListener('change', () => {
    const preset = $('setting-ollama-preset').value;
    if (preset !== 'custom') $('setting-ollama-model').value = preset;
    labelConnectButton();
  });
  $('setting-ollama-model').addEventListener('input', syncModelChoice);
  $('install-local-voice').addEventListener('click', async () => { const result = await window.jarvis.setupLocalVoice(); showToast(result.message, 5000); });
  $('open-voice-diagnostics').addEventListener('click', openVoiceDiagnostics);
  $('close-diagnostics').addEventListener('click', () => { finishWakeTest(false); $('voice-diagnostics-modal').close(); });
  $('diag-refresh').addEventListener('click', refreshDiagnostics);
  $('diag-test-mic').addEventListener('click', runMicTest);
  $('diag-test-wake').addEventListener('click', runWakeTest);
  $('diag-repair').addEventListener('click', async () => {
    const result = await window.jarvis.setupLocalVoice();
    $('diagnostic-result').textContent = `${result.message} When the installer window finishes, select Run Checks Again.`;
  });
  $('diag-copy').addEventListener('click', async () => {
    const data = { ...(diagnostics.data || {}) };
    const checks = data.checks || {};
    const label = (ok) => (ok ? 'PASS' : 'FAIL');
    const lines = [
      'VOICE DIAGNOSTIC REPORT',
      `Wake phrase: Hey ${assistantName()}`,
      `App version: ${data.appVersion || 'unknown'} · Python: ${data.python || 'not installed'}`,
      `[${label(data.micPermission === 'granted')}] Microphone permission — ${data.micPermission || 'unknown'}`,
      `[${label(checks.microphone?.ok)}] Microphone device — ${checks.microphone?.detail || 'not checked'}`,
      `[${label(data.installed)}] Python voice environment`,
      `[${label(checks.speechModel?.ok)}] Speech model — ${checks.speechModel?.detail || 'not checked'}`,
      `[${label(checks.wakeModel?.ok)}] Wake-word model — ${checks.wakeModel?.detail || 'not checked'}`,
      `[${label(data.running)}] Voice service running — ${data.statusMessage || ''}`,
      `[${label(data.wakeReady)}] Wake word listening`
    ];
    await window.jarvis.writeClipboard(lines.join('\n'));
    showToast('Diagnostic report copied. Paste it anywhere.');
  });
  $('connect-ollama').addEventListener('click', () => connectOllama({ thorough: true, model: $('setting-ollama-model').value.trim() }));
  $('connect-openai').addEventListener('click', connectOpenAI);
  $('remove-openai').addEventListener('click', async () => {
    const result = await window.jarvis.removeOpenAIKey();
    renderCloudStatus(false, result.message);
    if (state.settings.aiMode === 'cloud') $('setting-ai-mode').value = 'local';
    showToast(result.message);
  });
  $('openai-billing').addEventListener('click', () => window.jarvis.openOpenAIBilling());
  $('openai-keys').addEventListener('click', () => window.jarvis.openOpenAIKeys());
  $('connect-anthropic').addEventListener('click', connectAnthropic);
  $('remove-anthropic').addEventListener('click', async () => {
    const result = await window.jarvis.removeAnthropicKey();
    renderClaudeStatus(false, result.message);
    showToast(result.message);
  });
  $('anthropic-keys').addEventListener('click', () => window.jarvis.openAnthropicKeys());
  $('check-update').addEventListener('click', async () => {
    $('check-update').disabled = true;
    $('check-update').textContent = 'CHECKING…';
    $('update-detail').textContent = 'Checking the release page…';
    const info = await window.jarvis.checkForUpdate();
    applyUpdateInfo(info);
    $('check-update').disabled = false;
    $('check-update').textContent = 'CHECK FOR UPDATES';
    if (!info.latest) showToast('Could not reach the update page. Check your connection or try later.', 5000);
    else if (!info.updateAvailable) showToast('You are on the latest version.');
  });
  $('download-update').addEventListener('click', () => window.jarvis.openUpdate(state.updateUrl));
  window.jarvis.onUpdateAvailable(applyUpdateInfo);
  $('export-backup').addEventListener('click', async () => {
    const result = await window.jarvis.exportBackup();
    showToast(result.message, 6000);
  });
  $('import-backup').addEventListener('click', async () => {
    const result = await window.jarvis.importBackup();
    showToast(result.message, 6000);
    if (result.ok) {
      if (result.tasks) renderTasks(result.tasks);
      if (result.memories) renderMemories(result.memories);
      state.settings = await window.jarvis.bootstrap().then((b) => b.settings).catch(() => state.settings);
      updateFolderLabels(); renderSearchRoots(); renderProjectSwitcher(); renderQuickCommands();
    }
  });
  // The conversation record. Copying goes through the browser clipboard rather
  // than a main-process call so the text never makes a second trip; an empty
  // record says so instead of silently copying nothing.
  $('copy-transcript').addEventListener('click', async () => {
    const { text } = await window.jarvis.readTranscript();
    if (!text) { showToast('Nothing said yet today.', 4000); return; }
    try {
      await navigator.clipboard.writeText(text);
      showToast(`Copied ${text.split('\n').filter(Boolean).length} lines to the clipboard.`, 5000);
    } catch {
      showToast('Could not reach the clipboard — use OPEN THE TRANSCRIPT FOLDER instead.', 6000);
    }
  });
  $('open-transcript').addEventListener('click', async () => {
    const result = await window.jarvis.revealTranscript();
    if (!result.ok) showToast(result.message || 'Could not open the folder.', 6000);
  });
  $('setting-cloud-provider').addEventListener('change', () => {
    state.settings.cloudProvider = $('setting-cloud-provider').value;
  });
  $('get-ollama').addEventListener('click', () => window.jarvis.openOllamaDownload());
  $('add-search-root').addEventListener('click', async () => {
    const selected = await window.jarvis.chooseFolder('Add a folder JARVIS may search');
    if (selected && !state.settings.searchRoots.includes(selected)) { state.settings.searchRoots.push(selected); renderSearchRoots(); }
  });
  $('file-watch').addEventListener('click', async () => {
    if (!state.currentDirectory) return showToast('Open a folder first, then watch it.');
    const watched = [...(state.settings.watchedFolders || [])];
    const index = watched.findIndex((entry) => entry.path === state.currentDirectory);
    if (index >= 0) watched.splice(index, 1); else watched.unshift({ path: state.currentDirectory, pattern: '*' });
    state.settings = await window.jarvis.saveSettings({ watchedFolders: watched.slice(0, 6) });
    $('file-watch').classList.toggle('active', index < 0);
    showToast(index >= 0 ? 'Stopped watching this folder.' : 'Watching this folder. You will get a notification when files change.');
  });
  $('approval-deny').addEventListener('click', () => resolveApproval(false));
  $('approval-accept').addEventListener('click', () => resolveApproval(true));
  // Esc closes a <dialog> without either button firing. Without this, a
  // dismissed console card never resolves and the console stays wedged on
  // "still working on the last one". Dismissing means no.
  //
  // Both events on purpose: Esc fires 'cancel' then 'close', and 'close' alone
  // has proven unobservable in a page that isn't compositing (it is queued on
  // the user-interaction task source). dismiss() is idempotent, so the pair is
  // free. Neither BUTTON depends on this — resolveApproval claims the card
  // itself — so this only covers Esc.
  $('approval-modal').addEventListener('cancel', () => cardGate().dismiss());
  $('approval-modal').addEventListener('close', () => cardGate().dismiss());

  $('mobile-pair-btn').addEventListener('click', async () => {
    const out = await window.jarvis.mobile.pair();
    const panel = $('mobile-pair-panel');
    if (!out.ok) { $('mobile-status').textContent = out.reason; return; }
    panel.hidden = false;
    $('mobile-qr').src = out.qr;
    $('mobile-url').textContent = out.url;
    $('mobile-code').textContent = out.code;
  });
  window.jarvis.mobile.onStatus(() => refreshMobileSection());

  $('schedule-repeat').addEventListener('change', updateScheduleFormVisibility);
  $('schedule-action').addEventListener('change', updateScheduleFormVisibility);
  $('schedule-add-btn').addEventListener('click', addSchedule);
  window.jarvis.schedule.onChanged((items) => { state.schedules = items; renderScheduleList(); renderNightShift(); });

  window.jarvis.onWakeDetected((payload) => {
    if (diagnostics.wakeTimer) return finishWakeTest(true, payload?.name);
    startRecording('wake');
  });
  window.jarvis.onScreenViewing(({ active }) => {
    $('screen-privacy').classList.toggle('visible', Boolean(active));
  });
  // Driving sessions: orb goes amber-busy, an audio cue marks the start and
  // end, and Escape becomes a kill switch for the whole session (the main
  // process routes ai:cancel to the hands as well as the brain).
  window.jarvis.onScreenDrive((event) => {
    if (!event || !event.type) return;
    if (event.type === 'started') {
      state.driving = true;
      document.body.classList.add('busy', 'driving');
      setCoreState('driving', 'DRIVING YOUR SCREEN');
      playDriveCue('start');
    } else if (event.type === 'step' || event.type === 'awaiting-approval') {
      setCoreState('driving', event.text || 'DRIVING YOUR SCREEN');
    } else if (event.type === 'approval' && event.approval) {
      // A mid-session "will ask again" card — same modal, answered through the
      // same approval:resolve path as every other card.
      showApproval(event.approval);
    } else if (event.type === 'ended') {
      state.driving = false;
      document.body.classList.remove('busy', 'driving');
      setCoreState('ready');
      playDriveCue('end');
      if (event.text) {
        setResponse(event.text);
        speak(event.text);
      }
    }
  });
  $('ai-stop').addEventListener('click', () => interruptJarvis());
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    // A dialog handles its own Escape (approval modal, settings, diagnostics)
    // — let it close normally instead of also cutting off speech underneath it.
    if (document.querySelector('dialog[open]')) return;
    // Escape is the way out of the fullscreen console, and it takes priority:
    // being stuck in a screen-filling panel is worse than a stray speech cut.
    if (terminal.isFull()) { terminal.setFull(false); return; }
    // The file window closes on Escape: at once when a command opened it,
    // and after stopping a running reply when it is just sitting open.
    const explorer = moduleElement('file-explorer');
    const explorerOpen = !explorer.classList.contains('hidden-module') && $('defense-board').hidden;
    if (explorerOpen && (state.pick || explorer.classList.contains('spotlight'))) { closeFileExplorer(); return; }
    const speaking = 'speechSynthesis' in window && speechSynthesis.speaking;
    if (speaking || currentSpeech || document.body.classList.contains('busy')) interruptJarvis();
    else if (explorerOpen) closeFileExplorer();
  });
  window.jarvis.onAIBrain(({ brain }) => setCoreState('processing', brain === 'cloud' ? 'ASKING THE CLOUD BRAIN' : 'ASKING OLLAMA'));
  window.jarvis.onAIStream(({ piece }) => {
    state.streamBuffer = (state.streamBuffer || '') + piece;
    setResponse(state.streamBuffer, { terminal: false });
    setCoreState('speaking', 'LOCAL MODEL RESPONDING');
  });
  window.jarvis.onAIStreamReset(() => {
    state.streamBuffer = '';
    setResponse('Working with local tools…', { terminal: false });
  });
  window.jarvis.onVoiceSetupProgress(({ line }) => {
    $('diag-repair').disabled = true;
    $('diag-repair').textContent = 'INSTALLING…';
    $('diagnostic-result').textContent = line;
    $('local-voice-detail').textContent = line;
  });
  window.jarvis.onVoiceSetupDone(({ ok, message }) => {
    $('diag-repair').disabled = false;
    $('diag-repair').textContent = 'REPAIR VOICE';
    $('diagnostic-result').textContent = message;
    showToast(message, 6000);
    if (ok) setTimeout(refreshDiagnostics, 2400);
  });
  window.jarvis.onWakeStatus(renderVoiceStatus);
  window.jarvis.onOllamaStatus(renderOllamaStatus);
  window.jarvis.onTasksChanged(renderTasks);
  // Live agent steps: show what the brain is doing, in whichever skin is active.
  window.jarvis.onAgentStep((step) => {
    pushTimeline(step.summary);
    window.JarvisCommandCenter?.setResponse?.(step.summary);
  });
  $('setting-skin').addEventListener('change', (event) => applySkin(event.target.value));
  $('setting-orb-skin').addEventListener('change', (event) => window.jarvisHologram?.applySettings({ skin: event.target.value }));
  $('setting-orb-color').addEventListener('change', (event) => {
    window.jarvisHologram?.applySettings({ color: event.target.value });
    // Preview the console in the new colourway straight away, like the orb.
    state.settings.orbColor = event.target.value;
    terminal.applyAccent();
  });
  $('audition-voice').addEventListener('click', auditionVoice);
  speechSynthesis.addEventListener?.('voiceschanged', () => { if ($('settings-modal').open) populateVoiceSelect(); });
  window.jarvis.onAutonomyEvent((action) => {
    if (action.speak) speak(action.speak);
    if (action.card) showAutonomyCard(action.card);
  });
  // While a pick list is up it stays as it is, whatever else is searching.
  window.jarvis.onFileStart((payload) => { if (state.pick) return; if (!state.searchActive) startSearchExperience(payload.query); $('scan-label').textContent = 'SCANNING APPROVED LOCATIONS'; });
  window.jarvis.onFileProgress((payload) => { if (state.pick) return; $('scan-path').textContent = payload.directory; $('scan-counter').textContent = `${payload.scannedFolders} FOLDERS · ${payload.scannedItems} ITEMS`; });
  window.jarvis.onFileMatch((payload) => { if (state.pick) return; $('scan-label').textContent = 'POSSIBLE MATCH DETECTED'; if (payload.file) { state.searchResults = [payload.file, ...state.searchResults.filter((item) => item.path !== payload.file.path)].slice(0, 30); renderFileRows(state.searchResults, true); } });
  window.jarvis.onFileComplete((payload) => { if (state.pick) return; $('scan-counter').textContent = `${payload.scannedFolders} FOLDERS · ${payload.files.length} MATCHES`; renderFileRows(payload.files, true); });
}

// ── first-run naming ────────────────────────────────────────────────────
// Retail builds only, first launch only; main.js decides (bootstrap.needsNaming)
// and the stamp makes every exit final. Two steps: pick the name, then say it
// back so faster-whisper proves it can hear the chosen name — a name the
// recognizer can't transcribe is a name voice control will fight forever.
// The say-back is coaching, never a gate: every button here moves forward.
// voiceInstalled: false skips the say-it-back. Speech recognition is part of
// Local Voice, so before it's installed the check can only fail ("Local voice
// is not installed yet") while the meter shows it hearing him fine.
function runFirstRunNaming({ voiceInstalled = true } = {}) {
  return new Promise((resolve) => {
    const screen = $('naming-screen');
    const verdict = $('naming-verdict');
    let chosenName = '';
    let recording = false;

    const finish = async () => {
      screen.hidden = true;
      const result = await window.jarvis.onboarding.name(chosenName);
      state.settings = result.settings;
      resolve();
    };

    const showVoiceStep = () => {
      $('naming-step-name').hidden = true;
      $('naming-step-voice').hidden = false;
      $('naming-say-title').textContent = `Now say “Hey ${chosenName || 'JARVIS'}”`;
      if (!voiceInstalled) {
        $('naming-say-title').textContent = `He'll answer to “Hey ${chosenName || 'JARVIS'}”`;
        $('naming-say-hint').textContent = 'Voice isn’t set up yet, so there’s nothing to test right now. Install Local Voice in Settings, then use Voice Diagnostics there to try his name. You can type to him until then.';
        document.querySelector('#naming-step-voice .naming-meter').hidden = true;
        $('naming-record').hidden = true;
        $('naming-voice-skip').textContent = 'CONTINUE';
      }
    };

    // Same capture pattern as Voice Diagnostics' mic test — record a short
    // clip, transcribe it through the same local pipeline he'll use daily.
    const record = async () => {
      if (recording) return;
      recording = true;
      const button = $('naming-record');
      button.disabled = true;
      button.textContent = 'LISTENING…';
      verdict.className = 'naming-verdict';
      verdict.textContent = '';
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
        const preferred = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'];
        const mimeType = preferred.find((type) => MediaRecorder.isTypeSupported(type)) || '';
        const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
        const context = new AudioContext();
        const analyser = context.createAnalyser(); analyser.fftSize = 512;
        context.createMediaStreamSource(stream).connect(analyser);
        const samples = new Uint8Array(analyser.fftSize);
        const chunks = [];
        recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
        const meter = () => {
          if (!recording) { $('naming-level').style.width = '0%'; return; }
          analyser.getByteTimeDomainData(samples);
          let total = 0;
          for (const sample of samples) { const value = (sample - 128) / 128; total += value * value; }
          $('naming-level').style.width = `${Math.min(100, Math.sqrt(total / samples.length) * 900)}%`;
          requestAnimationFrame(meter);
        };
        meter();
        recorder.onstop = async () => {
          stream.getTracks().forEach((track) => track.stop());
          await context.close();
          recording = false;
          button.textContent = 'CHECKING…';
          try {
            const blob = new Blob(chunks, { type: recorder.mimeType || mimeType || 'audio/webm' });
            if (blob.size < 800) {
              verdict.className = 'naming-verdict bad';
              verdict.textContent = 'I did not hear anything — check the microphone and try again.';
              return;
            }
            const result = await window.jarvis.onboarding.heard(new Uint8Array(await blob.arrayBuffer()), blob.type, chosenName);
            if (result.heard) {
              verdict.className = 'naming-verdict good';
              verdict.textContent = `Heard it: “${result.transcript}”. Voice recognition knows his name.`;
              $('naming-done').hidden = false;
              $('naming-record').textContent = 'SAY IT AGAIN';
            } else if (result.transcript) {
              verdict.className = 'naming-verdict bad';
              verdict.textContent = `I heard “${result.transcript}”, which doesn't sound like ${chosenName}. Try once more — or pick a name that's easier to say.`;
            } else {
              verdict.className = 'naming-verdict bad';
              verdict.textContent = 'The recording worked, but no words were recognized. Try speaking louder.';
            }
          } catch (error) {
            verdict.className = 'naming-verdict bad';
            verdict.textContent = friendlyError(error);
          } finally {
            button.disabled = false;
            if (button.textContent === 'CHECKING…') button.textContent = 'RECORD · SAY IT';
          }
        };
        recorder.start(250);
        setTimeout(() => { if (recorder.state === 'recording') recorder.stop(); }, 3000);
      } catch (error) {
        recording = false;
        button.disabled = false;
        button.textContent = 'RECORD · SAY IT';
        verdict.className = 'naming-verdict bad';
        verdict.textContent = friendlyError(error);
      }
    };

    $('naming-continue').addEventListener('click', () => {
      chosenName = $('naming-input').value.trim();
      showVoiceStep();
    });
    $('naming-input').addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { chosenName = $('naming-input').value.trim(); showVoiceStep(); }
    });
    $('naming-skip').addEventListener('click', () => { chosenName = ''; finish(); });
    $('naming-record').addEventListener('click', record);
    $('naming-done').addEventListener('click', finish);
    $('naming-voice-skip').addEventListener('click', finish);

    screen.hidden = false;
    $('naming-input').focus();
  });
}

async function initialize() {
  bindEvents(); bindModuleLayout(); initPasswordReveals(); setCoreState('processing', 'LOCAL BOOT SEQUENCE');
  try {
    const bootstrap = await window.jarvis.bootstrap();
    state.settings = bootstrap.settings;
    // Retail first run: he needs a name before anything else happens. Await
    // it so the greeting below uses whatever the buyer just chose.
    if (bootstrap.needsNaming) await runFirstRunNaming({ voiceInstalled: bootstrap.voiceStatus?.installed !== false });
    // Stamp every baked-in "Hey <name>" string with whatever he's called.
    applyWakeCopy();
    window.jarvisHologram?.applySettings({ skin: state.settings.orbSkin, color: state.settings.orbColor });
    applyGlass(state.settings.windowGlass);
    applySkin(state.settings.skin || 'classic');
    renderProjectSwitcher();
    renderQuickCommands();
    // Must come before renderModuleVisibility — that's what starts the rain.
    terminal.init();
    state.tasks = bootstrap.tasks;
    state.memories = bootstrap.memories;
    state.activity = bootstrap.recentActivity;
    state.hiddenModules = [...(state.settings.hiddenModules || [])];
    // Mutate, never reassign: the layout engine holds a reference to this object.
    Object.assign(state.layout, JSON.parse(JSON.stringify(state.settings.moduleLayout || {})));
    state.voiceStatus = bootstrap.voiceStatus;
    state.cloudConfigured = Boolean(bootstrap.cloudConfigured);
    state.anthropicConfigured = Boolean(bootstrap.anthropicConfigured);
    $('app-version').textContent = `VERSION ${bootstrap.version}`;
    state.version = bootstrap.version;
    renderModuleVisibility(); renderTasks(); renderMemories(); renderActivity(); renderTelemetry(bootstrap.telemetry); renderVoiceStatus(state.voiceStatus); renderNightShift();
    setResponse(`Good ${new Date().getHours() < 12 ? 'morning' : new Date().getHours() < 18 ? 'afternoon' : 'evening'}, ${state.settings.profileName || 'User'}. Your private local assistant is online.`);
    $('system-status').textContent = 'LOCAL CORE ONLINE'; $('status-dot').style.background = '#61efb2'; setCoreState('ready');
    connectOllama();
  } catch (error) {
    setResponse(friendlyError(error)); setCoreState('error', 'LOCAL BOOT NEEDS ATTENTION');
  }
  setInterval(async () => { try { renderTelemetry(await window.jarvis.telemetry()); } catch {} }, 4000);
}

// Dual export, same pattern as src/skins.js: node:test can require this file
// to unit-test isInterrupt() directly; the browser loads it as a classic
// <script> where `module` is never defined, so this line is a no-op there.
if (typeof module !== 'undefined' && module.exports) module.exports = { isInterrupt, INTERRUPT_PHRASES, shouldAttemptResume, friendlyError };
if (typeof window !== 'undefined') window.addEventListener('DOMContentLoaded', initialize);
