const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const DEFAULT_MODEL = 'qwen3:8b';

// Ollama calls "gemma3" "gemma3:latest". Same model, two spellings.
function fullName(name) {
  const plain = String(name || '').trim().toLowerCase();
  return !plain || plain.split('/').pop().includes(':') ? plain : `${plain}:latest`;
}

function nameOf(item) {
  return String(item?.name || item?.model || '');
}

// Which installed model answers when `requested` is the one in Settings.
// Settings is never rewritten to match: the user's choice stays the user's
// choice, and a stand-in is reported as a stand-in.
function pickModel(models, requested) {
  const list = models || [];
  const exact = list.find((item) => fullName(nameOf(item)) === fullName(requested));
  if (exact) return { name: nameOf(exact), exact: true };
  const stand = list.find((item) => nameOf(item) && !/embed/i.test(nameOf(item))) || list[0];
  return stand ? { name: nameOf(stand), exact: false } : null;
}

// Ollama's errors are written for people who build Ollama. A missing
// llama-server.exe comes back as "Run 'cmake -S llama/server --preset cpu'",
// and JARVIS used to read that out loud.
function explainOllamaError(error, model = '') {
  const detail = [error?.message || error, error?.cause?.code, error?.cause?.message].filter(Boolean).join(' ');
  const name = model || 'that model';
  if (error?.name === 'AbortError' || /aborted|timed out/i.test(detail)) return 'Ollama took too long to answer.';
  if (/ECONNREFUSED|ECONNRESET|fetch failed/i.test(detail)) return "Ollama isn't running. Open Settings, Brains, and select Connect.";
  if (/more system memory|out of memory|not enough memory|exceed available memory|unable to allocate|failed to allocate/i.test(detail)) {
    return `This PC doesn't have enough free memory to load ${name}. Pick a smaller model in Settings, under Brains.`;
  }
  if (/llama-server|llama runner|runner process|cmake|executable file not found|unable to load model|error loading model/i.test(detail)) {
    return `Ollama is running, but the engine it uses to run models won't start, so ${name} can't load. Reinstalling Ollama from ollama.com usually fixes that.`;
  }
  if (/model .*not found|no model installed/i.test(detail)) return `Ollama doesn't have ${model || 'a model'} installed yet. You can download it in Settings, under Brains.`;
  return `Ollama reported a problem: ${String(error?.message || error || 'unknown error').slice(0, 200)}`;
}

function standIn(wanted, model) {
  return `${wanted} isn't downloaded yet, so JARVIS is using ${model} for now.`;
}

class OllamaService {
  constructor({ config, emit }) {
    this.config = config;
    this.emit = emit;
    this.connection = null;
    this.last = null;
  }

  announce(payload) {
    this.last = payload;
    this.emit('ollama:status', payload);
    return payload;
  }

  executable() {
    if (process.platform !== 'win32') return 'ollama';
    const local = process.env.LOCALAPPDATA || '';
    const candidates = [
      path.join(local, 'Programs', 'Ollama', 'ollama.exe'),
      path.join(local, 'Ollama', 'ollama.exe'),
      'ollama.exe'
    ];
    return candidates.find((candidate) => candidate === 'ollama.exe' || fs.existsSync(candidate));
  }

  async request(endpoint, options = {}, timeoutMs = 5000) {
    const settings = this.config.getSettings();
    const baseUrl = String(settings.ollamaUrl || 'http://127.0.0.1:11434').replace(/\/$/, '');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(`${baseUrl}${endpoint}`, { ...options, signal: controller.signal });
    } finally {
      clearTimeout(timeout);
    }
  }

  async serverStatus() {
    try {
      const response = await this.request('/api/tags');
      if (!response.ok) return { online: false, models: [] };
      const payload = await response.json();
      return { online: true, models: payload.models || [] };
    } catch {
      return { online: false, models: [] };
    }
  }

  // The models you can pick from, for the list in Settings.
  async installedModels() {
    const { models } = await this.serverStatus();
    return models.map(nameOf).filter((name) => name && !/embed/i.test(name));
  }

  startServer() {
    try {
      const child = spawn(this.executable(), ['serve'], { detached: true, stdio: 'ignore', windowsHide: true });
      child.on('error', () => {});
      child.unref();
      return true;
    } catch {
      return false;
    }
  }

  async waitForServer() {
    for (let attempt = 0; attempt < 15; attempt += 1) {
      const status = await this.serverStatus();
      if (status.online) return status;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    return { online: false, models: [] };
  }

  // Already loaded means the engine works: no need to test it.
  async isLoaded(model) {
    try {
      const response = await this.request('/api/ps');
      if (!response.ok) return false;
      return ((await response.json()).models || []).some((item) => fullName(nameOf(item)) === fullName(model));
    } catch {
      return false;
    }
  }

  // Ollama answers "which models do you have?" even when it can't run one.
  // Loading the model (no question asked) is the only real proof. Same memory
  // settings as a chat, so the first question doesn't load it twice.
  async loadModel(model) {
    const settings = this.config.getSettings();
    const ctx = Number(settings.localNumCtx);
    const response = await this.request('/api/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        stream: false,
        keep_alive: settings.localKeepAlive || '30m',
        options: { num_ctx: Number.isFinite(ctx) && ctx > 0 ? ctx : 8192 }
      })
    }, 120000);
    if (response.ok) return;
    let detail = '';
    try { detail = (await response.json())?.error; } catch { /* no reason given */ }
    throw new Error(detail || `Ollama returned ${response.status} for ${model}.`);
  }

  async pullModel(model) {
    const response = await this.request('/api/pull', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, stream: true })
    }, 60 * 60 * 1000);
    if (!response.ok || !response.body) throw new Error(`Model download returned ${response.status}.`);
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let pending = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      pending += decoder.decode(value, { stream: true });
      const lines = pending.split('\n');
      pending = lines.pop() || '';
      for (const line of lines) {
        if (!line.trim()) continue;
        const item = JSON.parse(line);
        if (item.error) throw new Error(item.error);
        const percent = item.total ? Math.max(0, Math.min(100, Math.round((item.completed / item.total) * 100))) : null;
        this.announce({
          state: 'downloading', ready: false, percent,
          message: percent === null ? String(item.status || 'Preparing local model…') : `Downloading ${model} — ${percent}%`
        });
      }
    }
  }

  // thorough: the user pressed the button, so download the model if it is
  // missing and prove it loads. Otherwise (startup, a settings change) just
  // look, without pulling gigabytes or filling the graphics card.
  async connect({ thorough = false } = {}) {
    const previous = this.connection;
    const run = (async () => {
      if (previous) await previous.catch(() => {});
      return this._connect(thorough);
    })();
    this.connection = run;
    try {
      return await run;
    } finally {
      if (this.connection === run) this.connection = null;
    }
  }

  // The brain just answered, or failed to: that is better proof than any test.
  noteReply({ ok, model, error }) {
    if (['connecting', 'starting', 'downloading', 'testing'].includes(this.last?.state)) return;
    const wanted = String(this.config.getSettings().ollamaModel || DEFAULT_MODEL).trim();
    if (ok && fullName(model) !== fullName(wanted)) {
      // A stand-in answered. That says nothing about the model that was chosen.
      if (this.last?.missing !== wanted) this.announce({ state: 'online', ready: true, verified: false, model, missing: wanted, quiet: true, message: standIn(wanted, model) });
    } else if (ok) {
      if (this.last?.verified && this.last.model === model) return;
      this.announce({ state: 'online', ready: true, verified: true, model, quiet: true, message: `${model} is loaded and answering.` });
    } else {
      this.announce({ state: 'error', ready: false, model, quiet: true, message: explainOllamaError(error, model) });
    }
  }

  async _connect(thorough) {
    const wanted = String(this.config.getSettings().ollamaModel || DEFAULT_MODEL).trim();
    this.announce({ state: 'connecting', ready: false, message: 'Connecting to the local brain…' });
    let status = await this.serverStatus();
    if (!status.online) {
      this.announce({ state: 'starting', ready: false, message: 'Starting Ollama…' });
      this.startServer();
      status = await this.waitForServer();
    }
    if (!status.online) {
      return this.announce({ state: 'needs-install', ready: false, message: 'Ollama could not be started. Install Ollama, then select Connect again.' });
    }
    let picked = pickModel(status.models, wanted);
    // Nothing installed at all is a first run: fetch the model, as ever.
    if (!picked || (thorough && !picked.exact)) {
      try {
        this.announce({ state: 'downloading', ready: false, percent: 0, message: `Preparing to download ${wanted}…` });
        await this.pullModel(wanted);
        picked = { name: wanted, exact: true };
      } catch (error) {
        const failed = `${wanted} could not be downloaded: ${error.message}.`.replace(/\.\.$/, '.');
        return this.announce(picked
          ? { state: 'online', ready: true, verified: false, model: picked.name, missing: wanted, message: `${failed} JARVIS is using ${picked.name} for now.` }
          : { state: 'error', ready: false, message: failed });
      }
    }
    const model = picked.name;
    if (!picked.exact) {
      return this.announce({
        state: 'online', ready: true, verified: false, model, missing: wanted,
        message: standIn(wanted, model)
      });
    }
    let verified = await this.isLoaded(model);
    if (!verified && thorough) {
      this.announce({ state: 'testing', ready: false, model, message: `Loading ${model} to make sure it works…` });
      try {
        await this.loadModel(model);
        verified = true;
      } catch (error) {
        return this.announce({ state: 'error', ready: false, model, message: explainOllamaError(error, model) });
      }
    }
    return this.announce({
      state: 'online', ready: true, verified, percent: 100, model,
      message: verified ? `${model} is loaded and ready.` : `${model} is installed. It loads when you ask the first question.`
    });
  }
}

module.exports = { OllamaService, pickModel, explainOllamaError, fullName };
