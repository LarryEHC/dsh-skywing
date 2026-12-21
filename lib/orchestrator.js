import { randomUUID } from 'node:crypto';
import { DesktopMutex } from './mutex.js';
import { normalizeConfig } from './config.js';
import { inspectActionBatch } from './safety.js';
import { fastActions, sanitizeActions } from './subbrain-dsh.js';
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
      if (p?.som_id !== undefined) resolveActionPoint(p, controls);
    }
  }
  const context = { activeWindow: frame.active_window, uiaControls: controls,
    safetyMode: safety.mode, confirmHighRisk: safety.confirmHighRisk };
  const risk = inspectActionBatch(actions, context);
  if (risk.blocked) return risk;
  // A coordinate click over a known control deserves the same label checks as its ID.
  for (const [index, a] of actions.entries()) {
    if ((a.type !== 'click' && !(a.type === 'text' && a.x != null)) || a.som_id !== undefined) continue;
    const b = frame.bounds, x = b.x + a.x * b.width, y = b.y + a.y * b.height;
    for (const control of controls) {
      const r = control.bounds;
      if (r && x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height) {
        // Keep the action type: plain text over a Send-labelled box is typing, not sending.
        const hit = inspectActionBatch([{ ...a, som_id: control.somId }], context);
        if (hit.blocked) return { ...hit, action: a, index };
      }
    }
  }
  return risk;
}

// A DeskDive focus click is assessed as the text action it serves, never as a Send click.
const textFocusOrigin = new WeakMap();

// DeskDive accepts only a text string. Keep each dispatch in the normal loop so
// it gets a fresh sequence, interruption checks and a confirmed predecessor.
function deskDiveSteps(action, terra) {
  if (action.type !== 'text') return [action];
  const { x, y, submit, ...plain } = action;
  const steps = [];
  if (x != null || (terra && action.reason?.trim())) {
    const click = { type: 'click', x, y, reason: action.reason?.trim() || 'Input field at the indicated point', button: 'left', count: 1 };
    textFocusOrigin.set(click, action);
    steps.push(click);
    delete plain.reason; // The click, not the subsequent text, owns the target.
  }
  steps.push(plain);
  if (submit) steps.push({ type: 'key', chord: ['Enter'] });
  return steps;
}

// Holding focus across a longer gap would send the user's own typing to the borrowed window.
const MAX_HELD_WAIT_MS = 250;
const FOCUS_TYPES = ['click', 'key', 'text', 'drag', 'scroll'];

// True while another click or keystroke follows at once. A long wait, or a model call that has
// to locate the next target first, ends the hold; the later step borrows focus again by itself.
function inputFollows(actions, index, needsGrounding) {
  let waited = 0;
  for (const next of actions.slice(index + 1)) {
    if (next.type === 'wait' && (waited += next.ms) > MAX_HELD_WAIT_MS) return false;
    if (needsGrounding(next)) return false;
    if (['click', 'key', 'text'].includes(next.type)) return true;
  }
  return false;
}

function pausedFrame(frame) {
  return frame.pausedByCursor || frame.paused || frame.status === 'paused';
}

function pauseSummary(frame) {
  return frame.pausedByCursor ? 'Physical cursor entered secondary monitor territory' : 'Desktop session paused';
}

function interrupted(status, envelope) {
  return !status || status.pausedByCursor || status.status === 'paused' || status.paused || status.interrupted || status.user_interrupted ||
    (status.state && status.state !== 'ready') ||
    ['session_id', 'generation_id'].some((k) => status[k] != null && status[k] !== envelope[k]);
}

export class DesktopTaskOrchestrator {
  #shutdown = new AbortController();
  #getConfig;
  #lastStreamFrame;
  #streamCapture;
  #interrupt = new AbortController();

  // A video frame holds the desktop mutex for tens of milliseconds. A command
  // that arrives meanwhile waits for that capture instead of reporting busy.
  async #settleStream() {
    while (this.#streamCapture) await this.#streamCapture;
  }

  #forgetStreamFrame() {
    const cached = this.#lastStreamFrame;
    cached?.signal.removeEventListener('abort', cached.forget);
    this.#lastStreamFrame = undefined;
  }

  async emergencyStop() {
    this.onEmergencyStop?.();
    this.#forgetStreamFrame();
    this.#interrupt.abort();
    this.#interrupt = new AbortController();
    try {
      if (this.actuator.running !== false) await this.actuator.stop();
    } finally { this.onEmergencyStopped?.(); }
  }
  async resume() {
    if (this.actuator.running && typeof this.actuator.resume === 'function') {
      await this.actuator.resume();
    }
  }
  constructor({ actuator, uiaProvider, subBrain, onTrace, mutex = new DesktopMutex(), config = {} }) {
    this.#getConfig = typeof config === 'function' ? config : () => normalizeConfig(config);
    Object.assign(this, { actuator, uiaProvider, subBrain, mutex, onTrace });
  }

  #trace(event) {
    try { this.onTrace?.(event)?.catch?.(() => {}); } catch { /* Diagnostics never gate input. */ }
  }

  get config() {
    return this.#getConfig();
  }

  async #observe(monitorId, includeUia, signal, maxSize, grid = false) {
    this.#forgetStreamFrame();
    const cfg = this.config;
    const effectiveMonitor = monitorId ?? cfg.actuator.defaultMonitorId ?? undefined;
    signal.throwIfAborted();
    this.actuator.configure?.(cfg.actuator);
    // Only live vision frames carry the coordinate ruler; sub-brain and observe frames stay clean.
    const request = { monitorId: effectiveMonitor, signal, maxSize, includeUia, ...(grid ? { grid: true } : {}) };
    let frame;
    try {
      frame = await this.actuator.observe(request);
    } catch (err) {
      // If DeskDive was previously stopped/terminated via its HUD or an earlier pause, recover once before observing.
      if (/session is currently terminated/i.test(String(err?.message || '')) && typeof this.actuator.resume === 'function') {
        await this.actuator.resume();
        signal.throwIfAborted();
        frame = await this.actuator.observe(request);
      } else {
        throw err;
      }
    }
    signal.throwIfAborted();
    const controls = includeUia && cfg.uia.enabled && this.uiaProvider
      ? await this.uiaProvider.observe(frame.bounds, { hwnd: frame.active_window?.hwnd }) : [];
    signal.throwIfAborted();
    return { ...frame, controls };
  }

  #checkOwner(ownerId) {
    const binding = this.sessionLock?.status();
    if (binding?.paused) throw new Error('Desktop paused');
    if (binding?.locked && String(binding.sessionId) !== String(ownerId ?? "")) throw new Error('Desktop locked_by_other');
  }

  async observeOnce({ monitorId, includeUia = true, signal, ownerId } = {}) {
    this.#checkOwner(ownerId);
    await this.#settleStream();
    this.#checkOwner(ownerId);
    const lock = this.mutex.tryAcquire({ goal: 'Observe', ownerId });
    if (!lock.ok) throw new Error('Desktop busy');
    try {
      const frame = await this.#observe(monitorId, includeUia, AbortSignal.any([this.#shutdown.signal, this.#interrupt.signal, signal].filter(Boolean)));
      this.#trace({ sessionId: ownerId, kind: 'action', title: 'observe_desktop', text: frame.active_window?.title,
        detail: { ...describe(frame), status: pausedFrame(frame) ? 'paused' : 'done' } });
      return { ...describe(frame), controls: frame.controls, image: frame.image };
    } finally { lock.release(); }
  }

  async captureStreamFrame({ monitorId, maxSize, signal, ownerId } = {}) {
    this.#checkOwner(ownerId);
    const lock = this.mutex.tryAcquire({ goal: 'Vision stream frame', ownerId });
    if (!lock.ok) return { skipped: 'busy' };
    const capture = Promise.withResolvers();
    this.#streamCapture = capture.promise;
    try {
      const cfg = this.config;
      if (cfg.allowedWorkspaces?.length) throw new Error('Voice has no trusted workspace');
      const started = Date.now();
      const active = AbortSignal.any([this.#shutdown.signal, this.#interrupt.signal, signal].filter(Boolean));
      monitorId ??= cfg.actuator.defaultMonitorId ?? undefined;
      const frame = await this.#observe(monitorId, false, active, maxSize ?? cfg.voice.videoMaxSize, true);
      active.throwIfAborted();
      this.#checkOwner(ownerId);
      const at = Date.now();
      if (!pausedFrame(frame)) {
        const forget = () => this.#forgetStreamFrame();
        this.#lastStreamFrame = { frame, at, ownerId, monitorId, kind: cfg.actuator.kind, signal: active, forget };
        active.addEventListener('abort', forget, { once: true });
      }
      return { frame, captureMs: at - started, bytes: Buffer.byteLength(frame.image?.base64 ?? '', 'base64') };
    } finally {
      lock.release();
      this.#streamCapture = undefined;
      capture.resolve();
    }
  }

  async actFast({ actions, monitorId, ownerId, signal, targeting } = {}) {
    this.#checkOwner(ownerId);
    if (this.config.allowedWorkspaces?.length) return { ok: false, status: 'blocked', summary: 'Voice has no trusted workspace' };
    const mode = targeting ?? this.sessionLock?.status?.()?.visionTargeting ?? this.config.voice?.visionTargeting ?? 'terra';
    const terra = mode === 'terra' && typeof this.subBrain?.groundPoint === 'function';
    return this.#run({ terra, actions: fastActions(actions, terra), monitorId, ownerId, signal, goal: 'Fast actions', maxSteps: 1 }, true, true);
  }

  runTask(args) {
    if (typeof args.goal !== 'string' || !args.goal.trim()) throw new Error('A goal is required');
    return this.#run(args, false);
  }

  actDirect(args) { return this.#run({ ...args, goal: 'Direct actions', maxSteps: 1 }, true); }

  async #run(args, direct, fast = false) {
    const { goal, appHint, monitorId, ownerId } = args;
    const options = this.config.subBrain;
    const maxSteps = bounded(args.maxSteps ?? options.defaultMaxSteps, 50);
    const deadline = AbortSignal.timeout(bounded(args.timeoutSec ?? options.defaultTimeoutSec, 600) * 1000);
    const signal = AbortSignal.any([deadline, this.#shutdown.signal, this.#interrupt.signal, args.signal].filter(Boolean));
    const started = Date.now(), frames = [], subBrainSessionId = `skywing-${randomUUID()}`;
    let frame, stepsExecuted = 0, actionsExecuted = 0, thought = '', consecutiveRejects = 0;
    const trace = (title, text, detail, kind = 'action') => this.#trace({ sessionId: ownerId, kind, title, text,
      detail: { ...detail, elapsedMs: Date.now() - started, activeWindow: frame?.active_window } });
    const result = (status, summary, pendingConfirmation) => {
      trace(fast ? 'Fast batch' : direct ? 'Direct actions' : 'run_desktop_task', summary,
        { goal, status, summary, action: pendingConfirmation?.action, reason: pendingConfirmation?.reason, executed: actionsExecuted, stepsExecuted });
      return {
        ok: status === 'done', status, summary, thought, stepsExecuted, actionsExecuted,
        elapsedMs: Date.now() - started, finalObservation: describe(frame),
        ...(pendingConfirmation ? { pendingConfirmation } : {}),
      };
    };
    const interruptedResult = (state, fallback) => ({
      ...result('interrupted', state?.pausedByCursor ? pauseSummary(state) : state?.reason || fallback),
      ...(fast && state && pausedFrame(state) ? { paused: true, pausedByCursor: !!state.pausedByCursor } : {}),
    });
    this.#checkOwner(ownerId);
    await this.#settleStream();
    this.#checkOwner(ownerId);
    const lock = this.mutex.tryAcquire({ ownerId, goal });
    if (!lock.ok) return result('busy', 'Desktop busy');
    try {
      this.onDesktop?.({ running: true });
      while (stepsExecuted < maxSteps) {
        const cached = this.#lastStreamFrame;
        this.#forgetStreamFrame();
        const target = fast ? monitorId ?? this.config.actuator.defaultMonitorId ?? undefined : monitorId;
        const reuse = fast && cached && !cached.signal.aborted && cached.ownerId === ownerId &&
          cached.kind === this.config.actuator.kind && cached.monitorId === target &&
          (!target || cached.frame.monitor_id === target) && Date.now() - cached.at <= 3000 && !pausedFrame(cached.frame);
        frame = reuse ? cached.frame : await this.#observe(monitorId, !fast, signal);
        if (pausedFrame(frame)) return interruptedResult(frame, pauseSummary(frame));
        stepsExecuted++;
        frames.push({ image: frame.image });
        if (frames.length > options.maxHistoryFrames) frames.shift();
        const decision = direct ? { status: 'continue', actions: args.actions } : await this.subBrain.decide({
          goal, appHint, frames, controls: frame.controls, sessionId: subBrainSessionId,
          provider: args.provider, model: args.model, reasoningEffort: args.reasoningEffort, signal,
        });
        signal.throwIfAborted();
        thought = decision.thought ?? '';
        if (!direct) trace('Sub-brain step', thought || decision.summary || decision.status,
          { step: stepsExecuted, status: decision.status, actions: decision.actions }, 'thought');
        if (decision.status !== 'continue') {
          const summary = decision.summary || decision.confirmationReason || decision.status;
          return result(decision.status, summary, decision.status === 'needs_confirmation'
            ? { reason: decision.confirmationReason || summary } : undefined);
        }
        const requests = fast ? args.actions : sanitizeActions(decision.actions, options.maxBatchActions);
        const dual = (this.actuator.kind ?? this.config.actuator.kind) === 'dual-monitor';
        const actions = dual ? requests : requests.flatMap(a => deskDiveSteps(a, fast && args.terra));
        // Assess what was requested: an expanded DeskDive focus click inherits its text's submit flag.
        const risk = preflight(requests, frame, this.config.safety);
        if (risk.blocked && !(direct && args.confirmedHighRisk === true)) {
          return result('needs_confirmation', risk.reason, risk);
        }
        const executedLog = [];
        let reobserveNeeded = false;
        let heldBatchFocus = false;
        let batchPausedByUser = false;
        const needsGrounding = a => fast && args.terra && (a.type === 'text'
          ? !!a.reason?.trim() || a.x != null
          : ['click', 'drag'].includes(a.type) && !!a.reason?.trim());
        // Focus cleanup must never replace the outcome of the batch.
        const releaseFocus = async restore => {
          heldBatchFocus = false;
          try { await this.actuator.releaseBatchFocus?.(restore); } catch { /* best effort */ }
        };
        try {
          for (const [index, request] of actions.entries()) {
            let action = request;
            const ground = needsGrounding(action);
            const keepFocus = dual && inputFollows(actions, index, needsGrounding);
            const holdBatchFocus = keepFocus && FOCUS_TYPES.includes(action.type);
            signal.throwIfAborted();
            let state = await this.actuator.status(signal);
            signal.throwIfAborted();
            if (interrupted(state, frame.envelope)) {
              batchPausedByUser = !!state?.pausedByCursor;
              return interruptedResult(state, 'Desktop session paused or changed');
            }
            const sceneChanged = () => state.scene_revision != null && frame.envelope.scene_revision != null &&
              state.scene_revision !== frame.envelope.scene_revision;
            // A fast action follows a user's live command. When the scene moved since the cached frame
            // (a rapid previous click, an animation), take one fresh fast frame and act on it at once
            // instead of failing the command; coordinates stay valid while the monitor bounds match.
            if (fast && index === 0 && sceneChanged()) {
              const refreshed = await this.#observe(monitorId, false, signal, this.config.voice?.videoMaxSize);
              signal.throwIfAborted();
              if (pausedFrame(refreshed)) { batchPausedByUser = !!refreshed.pausedByCursor; return interruptedResult(refreshed, pauseSummary(refreshed)); }
              if (['x', 'y', 'width', 'height'].some(k => refreshed.bounds?.[k] !== frame.bounds?.[k])) {
                return result('interrupted', 'Desktop monitor changed before action');
              }
              frame = refreshed;
              frames.push({ image: frame.image });
              if (frames.length > options.maxHistoryFrames) frames.shift();
              state = await this.actuator.status(signal);
              signal.throwIfAborted();
              if (interrupted(state, frame.envelope)) {
                batchPausedByUser = !!state?.pausedByCursor;
                return interruptedResult(state, 'Desktop session paused or changed');
              }
              if (sceneChanged()) return result('interrupted', 'Desktop scene changed before action');
            }
            // If an async app launch or window focus changed the scene while the SubBrain was thinking,
            // skip sending stale actions from the old view and immediately re-observe the updated screen.
            if (!direct && index === 0 && sceneChanged()) {
              executedLog.push({ type: action.type, skipped: 'scene_changed_before_act' });
              reobserveNeeded = true;
              break;
            }
            // DeskDive clears status.observation_id = None and bumps scene_revision after every act.
            // Non-spatial chained actions (text/key/wait/semantic) must send observation_id: state.observation_id ?? null
            // instead of the stale frame.envelope.observation_id, otherwise DeskDive returns Nack.
            const isSpatial = ['click', 'move', 'drag', 'scroll'].includes(action.type) ||
              (action.type === 'text' && (ground || action.x != null));
            let activeEnvelope = frame.envelope;
            if (index > 0 && isSpatial && (ground || state.observation_id == null)) {
              const refreshed = await this.actuator.observe({ monitorId: frame.monitor_id ?? monitorId, signal });
              signal.throwIfAborted();
              // Do not replay coordinates onto a newly selected backend or a relocated screen.
              if (pausedFrame(refreshed)) { batchPausedByUser = !!refreshed.pausedByCursor; return interruptedResult(refreshed, pauseSummary(refreshed)); }
              if (refreshed.envelope.session_id !== frame.envelope.session_id ||
                  refreshed.envelope.generation_id !== frame.envelope.generation_id ||
                  ['x', 'y', 'width', 'height'].some(k => refreshed.bounds?.[k] !== frame.bounds?.[k])) {
                return result('interrupted', 'Desktop session or monitor changed during action batch');
              }
              activeEnvelope = refreshed.envelope;
              if (ground) frame = { ...refreshed, controls: refreshed.controls ?? [] };
            }
            if (ground) {
              const isDrag = action.type === 'drag';
              const hintPoint = isDrag ? action.from : action.x == null ? undefined : { x: action.x, y: action.y };
              const point = await this.subBrain.groundPoint({ target: action.reason?.trim() || 'Input field at the indicated point', hintPoint, frame,
                controls: frame.controls, signal, isDrag, toHintPoint: action.to });
              signal.throwIfAborted();
              trace('Terra ground', action.reason || action.type, { target: action.reason, terra: point, actionType: action.type });
              if (point?.found !== true) return result('blocked', point?.reason || 'Terra could not locate target on current frame');
              const coords = isDrag ? { from: point.from, to: point.to } : { x: point.x, y: point.y };
              [action] = sanitizeActions([{ ...action, ...coords }]);
              const origin = textFocusOrigin.get(request);
              const risk = preflight([origin ? { ...origin, x: action.x, y: action.y } : action], frame, this.config.safety);
              if (risk.blocked) return result('needs_confirmation', risk.reason, risk);
              // Never transfer a grounded point to a different scene while the model was thinking.
              state = await this.actuator.status(signal);
              signal.throwIfAborted();
              if (interrupted(state, frame.envelope) || sceneChanged()) {
                batchPausedByUser = !!state?.pausedByCursor;
                return interruptedResult(state, 'Desktop scene changed before action');
              }
            }
            const envelope = index === 0 && state.next_seq == null
              ? activeEnvelope
              : {
                  ...activeEnvelope,
                  command_id: index === 0 ? activeEnvelope.command_id : randomUUID(),
                  seq: state.next_seq ?? activeEnvelope.seq + index,
                  scene_revision: state.scene_revision ?? activeEnvelope.scene_revision,
                  observation_id: index === 0
                    ? activeEnvelope.observation_id
                    : (isSpatial ? activeEnvelope.observation_id : (state.observation_id ?? null)),
                };
            let reply;
            const outcome = (status, reason, executed = false) => trace(fast ? 'fast_act' : action.type,
              action.reason || action.text || action.type, { action, delivery: reply?.delivery, status, reason, executed });
            try {
              if (fast) {
                this.#checkOwner(ownerId);
                if (this.config.allowedWorkspaces?.length) return result('blocked', 'Voice has no trusted workspace');
              }
              if (dual && action.type === 'text' && action.x != null) action = { ...action, clickFirst: true };
              if (holdBatchFocus) heldBatchFocus = true;
              const actOpts = (fast || holdBatchFocus)
                ? { ...(fast ? { sourceLabel: ground ? 'Terra' : 'Fast' } : {}), ...(holdBatchFocus ? { holdFocus: true } : {}) }
                : undefined;
              reply = await this.actuator.act(action, envelope, frame.controls, signal, actOpts);
              consecutiveRejects = 0;
            } catch (actErr) {
              const actMsg = String(actErr?.message || '');
              outcome('interrupted', actMsg);
              if (/\b(-32001|paused|interrupted)\b/i.test(actMsg)) throw actErr;
              if (!direct && /DeskDive rejected desktop_act/i.test(actMsg) && consecutiveRejects < 2) {
                consecutiveRejects++;
                executedLog.push({ type: action.type, rejected: actMsg.slice(0, 180) });
                reobserveNeeded = true;
                break;
              }
              throw actErr;
            }
            if (reply?.status === 'reviewing' || reply?.requires_confirmation) {
              outcome('needs_confirmation', reply.reason);
              return result('needs_confirmation', reply?.reason || 'DeskDive requested local confirmation on desktop', {
                blocked: true,
                index,
                action,
                category: 'deskdive-review',
                reason: reply?.reason || 'Awaiting local Confirm button click on DeskDive HUD',
              });
            }
            if (reply && pausedFrame(reply)) {
              batchPausedByUser = !!reply.pausedByCursor;
              outcome('paused', reply.reason);
              return interruptedResult(reply, 'Desktop session paused');
            }
            if (reply?.status === 'blocked') {
              outcome('blocked', reply.reason);
              return result('blocked', reply.reason || 'Desktop action blocked');
            }
            if (reply?.ok === false || reply?.interrupted || reply?.error ||
                reply?.status === 'failed' || reply?.status === 'nack' || reply?.status === 'planned') {
              outcome(reply.status || 'interrupted', reply.reason);
              return result('interrupted', `DeskDive did not complete action (${reply?.status || reply?.reason || 'halted'})`);
            }
            if (heldBatchFocus && !keepFocus) {
              // A borrowed last step already gave focus back. One delivered through UIA or a posted
              // message did not; leave focus alone after a right-click so its menu stays open.
              if (reply?.delivery === 'flash-borrow') heldBatchFocus = false;
              else await releaseFocus(!(action.type === 'click' && action.button === 'right'));
            }
            outcome('ok', reply?.reason, true);
            executedLog.push(action.reason ? { type: action.type, reason: action.reason } : { type: action.type });
            actionsExecuted++;
            this.onDesktop?.({ running: true, text: `${actionsExecuted} · ${action.type}` });
            signal.throwIfAborted();
          }
        } finally {
          if (heldBatchFocus) await releaseFocus(!batchPausedByUser);
        }
        frames.at(-1).executed = executedLog;
        if (direct && !reobserveNeeded) break;
      }
      if (fast) return result('done', 'Action batch dispatched');
      frame = await this.#observe(monitorId, false, signal);
      if (pausedFrame(frame)) return interruptedResult(frame, pauseSummary(frame));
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
        if (!fast && frame && this.config.actuator.enableHudOverlay && !signal.aborted) {
          const state = await this.actuator.status(AbortSignal.timeout(1000));
          if (!interrupted(state, frame.envelope)) await this.actuator.annotate([], { ...frame.envelope,
            command_id: randomUUID(), seq: state.next_seq ?? frame.envelope.seq,
            scene_revision: state.scene_revision ?? frame.envelope.scene_revision }, AbortSignal.timeout(1000));
        }
      } catch { /* Optional overlay cleanup must not mask the task outcome. */ }
      finally { lock.release(); this.onDesktop?.({ running: false }); }
    }
  }

  dispose() {
    this.onEmergencyStop?.();
    this.#forgetStreamFrame();
    this.#shutdown.abort();
    this.uiaProvider?.dispose();
    this.actuator.dispose();
  }
}
