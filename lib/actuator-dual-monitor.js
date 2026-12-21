import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { DEFAULT_CONFIG } from './config.js';
import { resolveActionPoint } from './uia-windows.js';

const worker = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Drawing,System.Windows.Forms,UIAutomationClient,UIAutomationTypes,WindowsBase
Add-Type -Path ./dual-monitor.cs -ReferencedAssemblies System.Drawing,System.Windows.Forms,UIAutomationClient,UIAutomationTypes,WindowsBase
[SkywingNative]::Init()
while ($null -ne ($line = [SkywingNative]::ReadCommand())) {
  try {
    $r = ConvertFrom-Json -InputObject $line
    $b = $r.bounds
    $a = $r.action
    $result = switch ($r.method) {
      'snapshot' { [SkywingNative]::Snapshot() }
      'hide' { if ($r.overlayOnly) { [SkywingNative]::HideOverlay() } else { [SkywingNative]::Hide() }; $true }
      'releaseFocus' { [SkywingNative]::ReleaseBatchFocus([bool]$r.restore); $true }
      'observe' { [SkywingNative]::Capture($r.monitorId,$b.x,$b.y,$b.width,$b.height,$r.maxSize[0],$r.maxSize[1],$r.mode,$r.guard,[bool]$r.grid) }
      'act' { [SkywingNative]::Act($r.monitorId,$b.x,$b.y,$b.width,$b.height,$r.guard,$r.virtualCursor,$r.borrow,$a.type,$r.point.x,$r.point.y,$r.to.x,$r.to.y,$a.button,$a.count,$a.delta,$a.text,$a.chord,$a.intent,$r.holdMs,$r.sourceLabel,$r.mode,[bool]$r.submit,[bool]$r.clickFirst,[bool]$r.holdFocus) }
    }
    [Console]::WriteLine((ConvertTo-Json -InputObject @{ id=$r.id; result=$result } -Depth 8 -Compress))
  } catch { [Console]::WriteLine((ConvertTo-Json -InputObject @{ id=$r.id; error=$_.Exception.GetBaseException().Message } -Compress)) }
}
[SkywingNative]::ReleaseBatchFocus($true)`;

const inside = (p, b) => p && p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height;
const cursorReason = 'Physical cursor entered secondary monitor territory';
const blocked = reason => ({ ok: false, status: 'blocked', reason });

// UIA centers are physical, but model points are normalized to the captured
// monitor. Never clamp a stale primary-screen center into secondary territory.
function actionPoints(action, controls, bounds, previous) {
  function pixel(reference) {
    const { x, y } = resolveActionPoint(reference, controls);
    const center = controls.find(c => c.somId === reference.som_id)?.centerPx;
    const point = {
      x: bounds.x + Math.min(bounds.width - 1, Math.round(x * bounds.width)),
      y: bounds.y + Math.min(bounds.height - 1, Math.round(y * bounds.height)),
    };
    if (!inside(point, bounds) || (center && !inside(center, bounds))) {
      throw new Error('Point outside monitor territory');
    }
    return point;
  }

  if (action.type === 'drag') return { point: pixel(action.from), to: pixel(action.to) };
  const spatial = ['move', 'click', 'scroll'].includes(action.type);
  const explicit = action.x != null || action.y != null || action.som_id != null;
  const point = spatial || explicit ? pixel(action) : previous ?? pixel({ x: 0.5, y: 0.5 });
  if (!inside(point, bounds)) throw new Error('Last point outside monitor territory');
  return { point, to: point };
}

function matchesObservation(envelope, state, target) {
  if (!target || !envelope || envelope.seq !== state.next_seq) return false;
  const fields = ['session_id', 'generation_id', 'scene_revision', 'observation_id'];
  if (fields.some(k => (envelope[k] ?? null) !== (state[k] ?? null))) return false;
  return ['x', 'y', 'width', 'height'].every(k => target.bounds[k] === state.target.bounds[k]);
}

export class DualMonitorActuator {
  #config;
  #child;
  #disposed = false;
  #stopped = false;
  #pending = new Map();
  #id = 0;
  #session = randomUUID();
  #generation = 1;
  #revision = 0;
  #seq = 1;
  #target;
  #point;
  #observation;
  #acting = false;
  #cancelHold;
  #overlay = false;
  #batchHeld = false;

  constructor(options = {}) { this.#config = { ...DEFAULT_CONFIG.actuator, timeoutMs: 15000, ...options }; }
  get kind() { return 'dual-monitor'; }
  get running() { return !!this.#child; }
  configure(options) {
    const previous = this.#config.fallbackMode;
    Object.assign(this.#config, options);
    if (previous === 'takeover' && previous !== this.#config.fallbackMode) {
      // The worker serializes this reset before subsequent status/action requests.
      void this.clearTakeover().catch(() => {});
    }
  }
  async clearTakeover() { if (this.running) await this.#hide(); }
  pause() { return this.stop(); }

  #disconnect(proc, error) {
    if (!proc || proc !== this.#child) return;
    this.#child = undefined;
    this.#generation++;
    this.#observation = this.#point = undefined;
    this.#overlay = this.#batchHeld = false;
    proc.kill();
    for (const entry of this.#pending.values()) entry.finish(error);
  }

  #start() {
    const launch = this.#config.spawn ?? spawn;
    const proc = launch('powershell.exe', ['-NoProfile', '-NonInteractive', '-Mta', '-EncodedCommand',
      Buffer.from(worker, 'utf16le').toString('base64')], { cwd: new URL('.', import.meta.url), windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    this.#child = proc;
    const closed = () => this.#disconnect(proc, new Error('Dual-monitor worker unavailable or disconnected'));
    const lines = createInterface({ input: proc.stdout });
    for (const source of [proc, proc.stdin, proc.stdout, lines]) source.on('error', closed);
    proc.once('exit', closed);
    lines.on('line', line => {
      if (proc !== this.#child) return;
      let reply;
      try { reply = JSON.parse(line); } catch { return closed(); }
      this.#pending.get(reply?.id)?.finish(reply.error ? new Error(reply.error) : null, reply.result);
    });
    return proc;
  }

  async #call(method, args = {}, signal) {
    signal?.throwIfAborted();
    if (this.#disposed) throw new Error('Dual-monitor disposed');
    const proc = this.#child ?? this.#start(), id = ++this.#id;
    return new Promise((resolve, reject) => {
      const held = method === 'act' && args.holdMs > 0;
      // Killing the worker during a hold would leave the key down: it cannot run its finally block.
      const timer = setTimeout(() => this.#disconnect(proc, new Error('Dual-monitor timed out')),
        this.#config.timeoutMs + (held ? args.holdMs : 0));
      const cancel = () => {
        if (!held) return finish(signal.reason);
        if (proc.stdin.writable) proc.stdin.write(JSON.stringify({ method: 'cancelHold' }) + '\n');
      };
      if (held) this.#cancelHold = cancel;
      const finish = (error, result) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        if (held) this.#cancelHold = undefined;
        this.#pending.delete(id);
        if (error) reject(error); else resolve(result);
      };
      // Never kill a worker in a borrow/restore critical section on cancellation.
      if (method !== 'act' || held) signal?.addEventListener('abort', cancel, { once: true });
      this.#pending.set(id, { finish });
      proc.stdin.write(JSON.stringify({ id, method, ...args }) + '\n');
    });
  }

  async #hide(signal, overlayOnly = false) {
    await this.#call('hide', { overlayOnly }, signal);
    this.#overlay = false;
  }

  async listMonitors(signal) { return (await this.#call('snapshot', {}, signal)).monitors; }

  async #check(monitorId, signal) {
    const { monitors, cursor, parked, held } = await this.#call('snapshot', {}, signal);
    const target = monitorId ? monitors.find(m => m.id === monitorId) : monitors.find(m => !m.primary) ?? monitors[0];
    if (!target) throw new Error('Target monitor unavailable');
    const guard = !target.primary && this.#config.pauseOnCursorEnter !== false;
    const takeover = this.#config.fallbackMode === 'takeover';
    const pausedByCursor = guard && ((takeover && !!held) || (inside(cursor, target.bounds) && !(takeover && parked)));
    // Hide only when an overlay may be up: a redundant round trip per frame otherwise.
    if (pausedByCursor || (!this.#config.virtualCursor && this.#overlay)) await this.#hide(signal, !pausedByCursor);
    const paused = this.#stopped || pausedByCursor;
    return { target, guard, singleMonitorFallback: monitors.length === 1, pausedByCursor, paused,
      user_interrupted: paused, state: this.#stopped ? 'stopped' : paused ? 'paused' : 'ready',
      reason: pausedByCursor ? cursorReason : this.#stopped ? 'Desktop stopped' : undefined };
  }

  async status(signal) {
    const state = await this.#check(this.#target?.id ?? this.#config.defaultMonitorId, signal);
    return { ...state, monitor_id: state.target.id, session_id: this.#session, generation_id: this.#generation,
      scene_revision: this.#revision, observation_id: this.#observation, next_seq: this.#seq };
  }

  // grid paints the 0.2 / 0.4 / 0.6 / 0.8 coordinate ruler. Only live vision frames ask for it.
  async observe({ monitorId, maxSize, signal, grid } = {}) {
    const state = await this.#check(monitorId ?? this.#config.defaultMonitorId, signal);
    const { target, guard } = state;
    const size = maxSize ?? this.#config.captureMaxSize;
    if (!Array.isArray(size) || size.length !== 2 || !size.every(v => Number.isInteger(v) && v > 0)) throw new Error('Invalid capture dimensions');
    const frame = await this.#call('observe', { monitorId: target.id, bounds: target.bounds, guard, mode: this.#config.fallbackMode, maxSize: size, ...(grid === true ? { grid: true } : {}) }, signal);
    if (!frame?.base64) throw new Error('Incomplete dual-monitor capture');
    if (this.#target?.id !== target.id || !inside(this.#point, target.bounds)) this.#point = undefined;
    this.#target = target;
    const observation_id = this.#observation = randomUUID();
    const pausedByCursor = state.pausedByCursor || !!frame.pausedByCursor;
    const paused = pausedByCursor || this.#stopped;
    return { observation_id, bounds: target.bounds, monitor_id: target.id, width: frame.width, height: frame.height,
      active_window: frame.active_window, singleMonitorFallback: state.singleMonitorFallback,
      pausedByCursor, paused, user_interrupted: paused, state: paused ? 'paused' : 'ready',
      envelope: { session_id: this.#session, generation_id: this.#generation, command_id: randomUUID(),
        seq: this.#seq, scene_revision: this.#revision, observation_id }, image: { mimeType: 'image/jpeg', base64: frame.base64 } };
  }

  async act(action, envelope, controls = [], signal, { sourceLabel, holdFocus } = {}) {
    if (this.#acting) return blocked('Actuator busy');
    this.#acting = true;
    try {
      const state = await this.status(signal);
      if (state.paused) return { ...state, ok: false, status: 'paused' };
      const { target, guard } = state;
      if (target.primary && !state.singleMonitorFallback) {
        return blocked('Primary monitor is read-only in dual-monitor mode');
      }
      if (!matchesObservation(envelope, state, this.#target)) {
        return blocked('Stale observation or monitor topology');
      }
      const { point, to } = actionPoints(action, controls, target.bounds, this.#point);
      const mode = this.#config.fallbackMode;
      const borrow = ['flash-borrow', 'keep-focus', 'takeover'].includes(mode);
      if (!borrow && (action.type === 'drag' || action.chord?.length > 1 || action.hold_ms > 0)) {
        return blocked('Control requires focus or physical cursor (focusless-only mode)');
      }
      if (this.#stopped || envelope.generation_id !== this.#generation) return blocked('Desktop stopped');
      let result;
      if (action.type === 'wait') {
        await sleep(action.ms, undefined, { signal });
        result = { ok: true, delivery: 'virtual' };
      } else {
        if (this.#config.virtualCursor) this.#overlay = true;
        if (holdFocus === true) this.#batchHeld = true;
        result = await this.#call('act', { monitorId: target.id, bounds: target.bounds, guard, point, to, action, mode,
          submit: action.type === 'text' && action.submit === true,
          clickFirst: action.type === 'text' && action.x != null && action.y != null,
          holdFocus: holdFocus === true,
          ...(['Terra', 'Fast', 'UIA'].includes(sourceLabel) && { sourceLabel }),
          holdMs: action.hold_ms ?? 0, borrow, virtualCursor: this.#config.virtualCursor }, signal);
      }
      if (!result.ok) return result;
      if (holdFocus !== true && result.delivery === 'flash-borrow') this.#batchHeld = false; // handed back in the worker
      this.#point = to;
      this.#seq++;
      this.#observation = undefined;
      return { ...result, status: 'ok', monitor_id: target.id, scene_revision: ++this.#revision };
    } finally { this.#acting = false; }
  }

  async releaseBatchFocus(restore = true) {
    if (!this.running || !this.#batchHeld) return;
    this.#batchHeld = false;
    await this.#call('releaseFocus', { restore: restore !== false });
  }
  async annotate(shapes, envelope, signal) {
    if (shapes.length) return blocked('Only cursor annotations supported');
    if (this.running) await this.#hide(signal, true);
    return { ok: true };
  }
  async resume() {
    this.#stopped = false;
    this.#target = undefined;
    return this.status();
  }
  async stop() {
    this.#stopped = true;
    this.#cancelHold?.();
    this.#generation++;
    this.#point = this.#observation = undefined;
    // Hide forgets the saved window, so a stop in the middle of a batch must give focus back first.
    await this.releaseBatchFocus().catch(() => {});
    await this.clearTakeover();
    return { state: 'stopped' };
  }
  dispose() {
    this.#disposed = true;
    const proc = this.#child;
    if ((this.#acting || this.#batchHeld) && proc) proc.stdin.end(); // The worker hands focus back on EOF.
    else this.#disconnect(proc, new Error('Dual-monitor disposed'));
  }
}

export class SwitchingActuator {
  #active;
  #options;
  #transition = Promise.resolve();
  #stopped = new Set();
  constructor({ deskdive, dualMonitor, getKind }) { Object.assign(this, { deskdive, dualMonitor, getKind }); }
  get kind() { return this.#active === this.dualMonitor ? 'dual-monitor' : this.#active ? 'deskdive' : this.getKind(); }
  get running() { return !!this.#active?.running; }
  configure(options) {
    this.#options = options;
    // Cached frames bypass observe(). Only the input policy may change mid-frame.
    if (options.fallbackMode) this.dualMonitor.configure?.({ fallbackMode: options.fallbackMode });
  }
  listMonitors(signal) { return this.dualMonitor.listMonitors(signal); }
  // Only switch at observation boundaries, never between status() and act().
  async observe(options) {
    const next = this.getKind() === 'dual-monitor' ? this.dualMonitor : this.deskdive;
    const transition = this.#transition.then(async () => {
      if (this.#active && this.#active !== next) {
        await this.#active.stop();
        this.#stopped.add(this.#active);
      }
      if (this.#options) next.configure?.(this.#options);
      if (this.#stopped.has(next)) {
        await next.resume?.();
        this.#stopped.delete(next);
      }
      this.#active = next;
    });
    this.#transition = transition.catch(() => {});
    await transition;
    return next.observe(options);
  }
  act(...args) { return this.#active.act(...args); }
  status(...args) {
    if (this.#active) return this.#active.status(...args);
    if (this.getKind() === 'dual-monitor') return this.dualMonitor.status(...args);
    return { state: 'idle' };
  }
  // Always the dual-monitor worker: the backend may have been switched in the middle of a batch.
  async releaseBatchFocus(...args) { await this.dualMonitor.releaseBatchFocus?.(...args); }
  annotate(...args) { return this.#active.annotate(...args); }
  // A stop halts the task in flight; it is not a latch (the session lock owns pause). A backend
  // that keeps running stopped, such as the dual-monitor worker, is resumed by the next observe.
  async stop() {
    const active = this.#active;
    if (!active) return;
    try { return await active.stop(); }
    finally { if (active.running) this.#stopped.add(active); }
  }
  async resume() {
    const active = this.#active;
    if (!active) return;
    this.#stopped.delete(active);
    return active.resume?.();
  }
  dispose() {
    this.deskdive.dispose();
    this.dualMonitor.dispose();
  }
}
