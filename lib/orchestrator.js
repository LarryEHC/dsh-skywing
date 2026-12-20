import { randomUUID } from 'node:crypto';
import { DesktopMutex } from './mutex.js';
import { normalizeConfig } from './config.js';
import { inspectActionBatch } from './safety.js';
import { sanitizeActions } from './subbrain-dsh.js';
import { resolveActionPoint } from './uia-windows.js';

function describe(frame) {
  if (!frame) return null;
  const { active_window, observation_id, bounds, width, height, monitor_id } = frame;
  return { activeWindow: active_window ?? null, observationId: observation_id ?? null,
    bounds, width, height, monitorId: monitor_id ?? null };
}

function bounded(n, max) {
  if (!Number.isInteger(n) || n < 1 || n > max) throw new Error(`Expected an integer in 1..${max}`);
  return n;
}

// Validate all references before the first input. A bad tail must never execute a prefix.
function preflight(actions, frame, safety) {
  const controls = frame.controls;
  for (const a of actions) {
    for (const p of a.type === 'drag' ? [a.from, a.to] : [a]) {
      if (p.som_id !== undefined) resolveActionPoint(p, controls);
    }
  }
  const context = { activeWindow: frame.active_window, uiaControls: controls,
    safetyMode: safety.mode, confirmHighRisk: safety.confirmHighRisk };
  const risk = inspectActionBatch(actions, context);
  if (risk.blocked) return risk;
  // A coordinate click over a known control deserves the same label checks as its ID.
  for (const [index, a] of actions.entries()) {
    if (a.type !== 'click' || a.som_id !== undefined) continue;
    const b = frame.bounds, x = b.x + a.x * b.width, y = b.y + a.y * b.height;
    for (const control of controls) {
      const r = control.bounds;
      if (r && x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height) {
        const hit = inspectActionBatch([{ ...a, som_id: control.somId }], context);
        if (hit.blocked) return { ...hit, action: a, index };
      }
    }
  }
  return risk;
}

function interrupted(status, envelope) {
  return !status || status.paused || status.interrupted || status.user_interrupted ||
    (status.state && status.state !== 'ready') ||
    ['session_id', 'generation_id'].some((k) => status[k] != null && status[k] !== envelope[k]);
}

export class DesktopTaskOrchestrator {
  #shutdown = new AbortController();
  constructor({ actuator, uiaProvider, subBrain, mutex = new DesktopMutex(), config = {} }) {
    Object.assign(this, { actuator, uiaProvider, subBrain, mutex, config: normalizeConfig(config) });
  }

  async #observe(monitorId, includeUia, signal) {
    signal.throwIfAborted();
    const frame = await this.actuator.observe({ monitorId, signal });
    signal.throwIfAborted();
    const controls = includeUia && this.config.uia.enabled && this.uiaProvider
      ? await this.uiaProvider.observe(frame.bounds) : [];
    signal.throwIfAborted();
    return { ...frame, controls };
  }

  async observeOnce({ monitorId, includeUia = true, signal, ownerId } = {}) {
    const lock = this.mutex.tryAcquire({ goal: 'Observe', ownerId });
    if (!lock.ok) throw new Error('Desktop busy');
    try {
      const frame = await this.#observe(monitorId, includeUia, AbortSignal.any([this.#shutdown.signal, signal].filter(Boolean)));
      return { ...describe(frame), controls: frame.controls, image: frame.image };
    } finally { lock.release(); }
  }

  runTask(args) {
    if (typeof args.goal !== 'string' || !args.goal.trim()) throw new Error('A goal is required');
    return this.#run(args, false);
  }

  actDirect(args) { return this.#run({ ...args, goal: 'Direct actions', maxSteps: 1 }, true); }

  async #run(args, direct) {
    const { goal, appHint, monitorId, ownerId } = args;
    const options = this.config.subBrain;
    const maxSteps = bounded(args.maxSteps ?? options.defaultMaxSteps, 50);
    const deadline = AbortSignal.timeout(bounded(args.timeoutSec ?? options.defaultTimeoutSec, 600) * 1000);
    const signal = AbortSignal.any([deadline, this.#shutdown.signal, args.signal].filter(Boolean));
    const started = Date.now(), frames = [], subBrainSessionId = `skywing-${randomUUID()}`;
    let frame, stepsExecuted = 0, actionsExecuted = 0, thought = '';
    const result = (status, summary, pendingConfirmation) => ({
      ok: status === 'done', status, summary, thought, stepsExecuted, actionsExecuted,
      elapsedMs: Date.now() - started, finalObservation: describe(frame),
      ...(pendingConfirmation ? { pendingConfirmation } : {}),
    });
    const lock = this.mutex.tryAcquire({ ownerId, goal });
    if (!lock.ok) return result('busy', 'Desktop busy');
    try {
      while (stepsExecuted < maxSteps) {
        frame = await this.#observe(monitorId, true, signal);
        stepsExecuted++;
        frames.push({ image: frame.image });
        if (frames.length > options.maxHistoryFrames) frames.shift();
        const decision = direct ? { status: 'continue', actions: args.actions } : await this.subBrain.decide({
          goal, appHint, frames, controls: frame.controls, sessionId: subBrainSessionId, signal,
        });
        signal.throwIfAborted();
        thought = decision.thought ?? '';
        if (decision.status !== 'continue') {
          const summary = decision.summary || decision.confirmationReason || decision.status;
          return result(decision.status, summary, decision.status === 'needs_confirmation'
            ? { reason: decision.confirmationReason || summary } : undefined);
        }
        const actions = sanitizeActions(decision.actions, options.maxBatchActions);
        const risk = preflight(actions, frame, this.config.safety);
        if (risk.blocked && !(direct && args.confirmedHighRisk === true)) {
          return result('needs_confirmation', risk.reason, risk);
        }
        for (const [index, action] of actions.entries()) {
          signal.throwIfAborted();
          const state = await this.actuator.status(signal);
          signal.throwIfAborted();
          if (interrupted(state, frame.envelope)) return result('interrupted', 'Desktop session paused or changed');
          // DeskDive deduplicates command IDs. Keep the observation identity but advance sequence per action.
          const envelope = index === 0 ? frame.envelope : { ...frame.envelope, command_id: randomUUID(),
            seq: state.next_seq ?? frame.envelope.seq + index, scene_revision: state.scene_revision ?? frame.envelope.scene_revision };
          const reply = await this.actuator.act(action, envelope, frame.controls, signal);
          if (reply?.ok === false || reply?.paused || reply?.interrupted || reply?.error || reply?.requires_confirmation) {
            return result('interrupted', 'DeskDive did not complete the action');
          }
          actionsExecuted++;
          signal.throwIfAborted();
        }
        frames.at(-1).executed = actions.map(({ type, reason }) => reason ? { type, reason } : { type });
        if (direct) break;
      }
      frame = await this.#observe(monitorId, false, signal);
      return direct ? result('done', 'Action batch dispatched') : result('max_steps', 'Step limit reached');
    } catch (err) {
      if (deadline.aborted) return result('timeout', 'Desktop task timed out');
      if (signal.aborted) return result('interrupted', 'Desktop task cancelled');
      const msg = String(err?.message || '').replace(/\s+/g, ' ').trim();
      if (/\b(-32001|paused|interrupted)\b/i.test(msg)) {
        return result('interrupted', 'Desktop session paused by user input');
      }
      const safeDetail = msg ? msg.slice(0, 220) : 'unknown error';
      return result('blocked', `Desktop step failed (${safeDetail}); verify the desktop before retrying`);
    } finally {
      try {
        if (frame && this.config.actuator.enableHudOverlay && !this.#shutdown.signal.aborted) {
          const state = await this.actuator.status(AbortSignal.timeout(1000));
          if (!interrupted(state, frame.envelope)) await this.actuator.annotate([], { ...frame.envelope,
            command_id: randomUUID(), seq: state.next_seq ?? frame.envelope.seq,
            scene_revision: state.scene_revision ?? frame.envelope.scene_revision }, AbortSignal.timeout(1000));
        }
      } catch { /* Optional overlay cleanup must not mask the task outcome. */ }
      finally { lock.release(); }
    }
  }

  dispose() {
    this.#shutdown.abort();
    this.uiaProvider?.dispose();
    this.actuator.dispose();
  }
}
