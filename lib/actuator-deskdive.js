import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import pkg from '../package.json' with { type: 'json' };
import { DEFAULT_CONFIG, resolveRealUserHome } from './config.js';
import { resolveActionPoint } from './uia-windows.js';

export function toDeskDiveCommand(action, controls = []) {
  const target = (value) => ({ point: resolveActionPoint(value, controls) });
  const { button = 'left', count = 1, chord, delta, ms, intent, expected_effect } = action;
  switch (action.type) {
    case 'click': return { action: { click: { button, count, target: target(action) } } };
    case 'move': return { action: { move: { target: target(action) } } };
    case 'drag': return { action: { drag: { from: target(action.from), to: target(action.to) } } };
    case 'scroll': return { action: { scroll: { delta, target: target(action) } } };
    case 'key': return { action: { key: { chord } } };
    case 'text': return { action: { text: action.text } };
    case 'wait': return { action: { wait: { secs: Math.floor(ms / 1000), nanos: (ms % 1000) * 1e6 } } };
    case 'semantic': return { update: { semantic_action: { intent, target: action.target, expected_effect } } };
    default: throw new Error('Unsupported DeskDive action');
  }
}

export class DeskDiveActuator {
  #config;
  #child;
  #ready;
  #pending = new Map();
  #id = 0;
  #disposed = false;

  constructor(options = {}) {
    this.#config = { ...DEFAULT_CONFIG.actuator, timeoutMs: 15000, ...options };
  }

  get running() { return !!this.#child; }

  configure(options) {
    if (this.running && this.#config.binaryPath !== options.binaryPath) {
      this.#disconnect(this.#child, new Error('DeskDive path changed'));
    }
    Object.assign(this.#config, options);
  }

  #disconnect(proc, reason) {
    if (proc !== this.#child) return;
    this.#child = this.#ready = undefined;
    proc?.kill();
    for (const entry of this.#pending.values()) entry.reject(reason);
    this.#pending.clear();
  }

  #connect() {
    if (this.#disposed) throw new Error('DeskDive disposed');
    if (this.#ready) return this.#ready;
    const home = resolveRealUserHome();
    const env = { ...process.env, HOME: home, USERPROFILE: home };
    for (const key of Object.keys(env)) if (/^(http|https|all)_proxy$/i.test(key)) delete env[key];
    const launch = this.#config.spawn ?? spawn;
    const proc = launch(this.#config.binaryPath, ['mcp'], { env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    this.#child = proc;
    const closed = () => this.#disconnect(proc, new Error('DeskDive unavailable or disconnected'));
    for (const source of [proc.stdin, proc.stdout]) source.on('error', closed);
    // A missing executable is the most common first-run failure: say so instead of "disconnected".
    proc.on('error', (error) => this.#disconnect(proc, new Error(error?.code === 'ENOENT'
      ? 'DeskDive executable not found: set its path in Skywing settings or DESKDIVE_BINARY'
      : 'DeskDive unavailable or disconnected')));
    proc.once('exit', closed);
    const lines = createInterface({ input: proc.stdout });
    lines.on('error', closed);
    lines.on('line', (line) => {
      if (proc !== this.#child) return;
      let reply;
      try { reply = JSON.parse(line); } catch { return closed(); }
      const entry = this.#pending.get(reply?.id);
      if (!entry) return;
      this.#pending.delete(reply.id);
      if (reply.error) entry.reject(new Error(`DeskDive RPC failed (${reply.error.code}): ${reply.error.message || 'unknown'}`));
      else entry.resolve(reply.result);
    });
    this.#ready = this.#request(proc, 'initialize', {
      protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: pkg.name, version: pkg.version },
    }).then(() => {
      if (this.#child !== proc) throw new Error('DeskDive disconnected');
      proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
      return proc;
    }).catch((error) => { this.#disconnect(proc, error); throw error; });
    return this.#ready;
  }

  #request(proc, method, params) {
    const id = ++this.#id;
    const line = JSON.stringify({ jsonrpc: '2.0', id, method, params });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.#disconnect(proc, new Error('DeskDive timed out')), this.#config.timeoutMs);
      this.#pending.set(id, {
        resolve(value) { clearTimeout(timer); resolve(value); },
        reject(error) { clearTimeout(timer); reject(error); },
      });
      proc.stdin.write(line + '\n');
    });
  }

  async #call(name, args = {}, signal) {
    signal?.throwIfAborted();
    const proc = await this.#connect();
    signal?.throwIfAborted();
    if (proc !== this.#child) throw new Error('DeskDive disconnected');
    const cancel = () => this.#disconnect(proc, new Error('DeskDive cancelled'));
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      const reply = await this.#request(proc, 'tools/call', { name, arguments: args });
      if (reply?.isError) {
        const detail = (reply.content || [])
          .filter((block) => block?.type === 'text' && typeof block.text === 'string')
          .map((block) => block.text.trim())
          .filter(Boolean)
          .join(' ')
          .slice(0, 240);
        throw new Error(`DeskDive rejected ${name}${detail ? `: ${detail}` : ''}`);
      }
      const text = reply?.content?.find((block) => block.type === 'text')?.text;
      let data;
      try { data = JSON.parse(text); } catch { throw new Error(`Invalid DeskDive ${name} response`); }
      if (name !== 'desktop_observe') return data;
      const image = reply.content.find((block) => block.type === 'image' && block.mimeType === 'image/jpeg');
      if (!image?.data || !data?.bounds || !data.envelope) throw new Error('Incomplete DeskDive observation');
      return { ...data, image: { mimeType: image.mimeType, base64: image.data } };
    } finally { signal?.removeEventListener('abort', cancel); }
  }

  observe({ monitorId, maxSize, roi, sinceObservationId, signal } = {}) {
    return this.#call('desktop_observe', {
      monitor_id: monitorId ?? this.#config.defaultMonitorId ?? undefined,
      max_size: maxSize ?? this.#config.captureMaxSize, roi, since_observation_id: sinceObservationId,
    }, signal);
  }
  async act(action, envelope, controls, signal) {
    // DeskDive has no sustained key press. A tap reported as a hold would mislead the caller.
    if (action.hold_ms > 0) return { ok: false, status: 'blocked', reason: 'Sustained key hold requires the dual-monitor actuator' };
    return this.#call('desktop_act', { ...toDeskDiveCommand(action, controls), envelope }, signal);
  }
  annotate(shapes, envelope, signal) { return this.#call('overlay_annotate', { shapes, envelope }, signal); }
  status(signal) { return this.#call('session_status', {}, signal); }
  async resume() {
    try {
      return await this.#call('session_resume');
    } catch (err) {
      // DeskDive v0.4.1 session_stop enters permanent state="terminated" (-32001 on session_resume).
      // Detach the terminated child so the next call cleanly boots a fresh ready session.
      if (!/terminated|-32001/i.test(String(err?.message || ''))) throw err;
      if (this.#child) this.#disconnect(this.#child, new Error('DeskDive respawn'));
      return await this.status(AbortSignal.timeout(5000));
    }
  }
  async stop() {
    const proc = this.#child;
    if (!proc) return { state: 'stopped' };
    try {
      return await this.#call('session_stop', {}, AbortSignal.timeout(2000));
    } finally {
      // Detach the terminated DeskDive child so future resume/tasks never hit permanent -32001 terminated state.
      if (this.#child === proc) this.#disconnect(proc, new Error('DeskDive stopped'));
    }
  }
  dispose() {
    this.#disposed = true;
    this.#disconnect(this.#child, new Error('DeskDive disposed'));
  }
}
