import { DEFAULT_CONFIG, ROUTES, defaultMouth, videoSize } from './config.js';

function empty() {
  return Object.freeze({ locked: false, paused: false, sessionId: null, sessionTitle: null, ownerTabId: null, lockedAt: null,
    ...options({}, DEFAULT_CONFIG.voice) });
}

function options(input, base) {
  const { routeMode = base.routeMode, speechOutputMode = routeMode === base.routeMode ? base.speechOutputMode : defaultMouth(routeMode), autoSend = base.autoSend,
    inputMode = base.inputMode, bargeInMode = base.bargeInMode, silenceMs = base.silenceMs,
    visionTargeting = base.visionTargeting, autopilotMaxSteps = base.autopilotMaxSteps, autopilotIntervalMs = base.autopilotIntervalMs,
    videoFps = base.videoFps, videoMaxSize = base.videoMaxSize } = input;
  if (![0.5, 1, 2].includes(videoFps) || !ROUTES.includes(routeMode) || !['toggle', 'hold'].includes(inputMode) || !['auto', 'manual'].includes(bargeInMode) ||
      !['terra', 'direct'].includes(visionTargeting) || !Number.isInteger(autopilotMaxSteps) || autopilotMaxSteps < 0 || autopilotMaxSteps > 10000 ||
      !Number.isInteger(autopilotIntervalMs) || autopilotIntervalMs < 150 || autopilotIntervalMs > 2000 ||
      !Number.isInteger(silenceMs) || silenceMs < 500 || silenceMs > 5000 ||
      !['mimo', 'mute', 'realtime'].includes(speechOutputMode) || typeof autoSend !== 'boolean') throw new Error('Invalid lock options');
  return { routeMode, speechOutputMode, autoSend, inputMode, bargeInMode, silenceMs, videoFps, visionTargeting, autopilotMaxSteps, autopilotIntervalMs,
    videoMaxSize: Object.freeze(videoSize(videoMaxSize)) };
}

// One instance shared by every route, tool and stream in the host service.
export class SessionLock {
  #state = empty();
  #listeners = new Set();
  #tabs = new Map();
  #timer;
  #stopping;
  #last = 0;
  #graceMs;
  #stop;
  constructor({ graceMs = 10000, onStop = () => {} } = {}) {
    this.#graceMs = graceMs;
    this.#stop = onStop;
  }
  status() { return this.#state; }
  owns(tabId) { return this.#state.locked && this.#state.ownerTabId === tabId; }
  // Actuator policy is persisted separately from voice options. While leased,
  // only the controlling tab may broaden input privileges, even when paused.
  canConfigureActuator(tabId) { return !this.#state.locked || this.owns(tabId); }
  subscribe(fn) { this.#listeners.add(fn); return () => this.#listeners.delete(fn); }
  #publish(value) {
    const previous = this.#state;
    this.#state = Object.freeze(value);
    for (const fn of this.#listeners) fn(this.#state, previous);
    return { ok: true, lock: this.#state };
  }
  conflict() { return { ok: false, status: 409, code: 'locked_by_other', lock: this.#state }; }
  acquire(input) {
    const { sessionId, sessionTitle, tabId } = input;
    if (this.#stopping || (this.#state.locked && (!this.owns(tabId) || this.#state.sessionId !== sessionId))) return this.conflict();
    if (!sessionId?.trim() || !tabId?.trim()) throw new Error('Session and tab required');
    if (this.#state.locked) return this.updateOptions(input);
    const opts = options(input, this.#state);
    this.#last = Math.max(Date.now(), this.#last + 1);
    const result = this.#publish({ locked: true, paused: false, sessionId, sessionTitle: sessionTitle || null, ownerTabId: tabId,
      lockedAt: this.#last, ...opts });
    this.#watch();
    return result;
  }
  updateOptions(input) {
    if (!this.owns(input.tabId)) return this.conflict();
    return this.#publish({ ...this.#state, ...options(input, this.#state) });
  }
  #halt() {
    if (!this.#stopping) {
      let timer;
      this.#stopping = Promise.race([
        Promise.resolve().then(this.#stop),
        new Promise(resolve => { timer = setTimeout(resolve, 3000); }),
      ]).catch(() => {}).finally(() => { clearTimeout(timer); this.#stopping = null; });
    }
    return this.#stopping;
  }
  async pause({ tabId, force = false } = {}) {
    if (!this.#state.locked || (!force && !this.owns(tabId))) return this.conflict();
    // Idempotent: republishing an identical paused state would invalidate a resume that is
    // already waiting on the first halt and make it fail with a spurious conflict.
    if (this.#state.paused) { await this.#stopping; return { ok: true, lock: this.#state }; }
    const halt = this.#halt();
    this.#publish({ ...this.#state, paused: true });
    await halt;
    return { ok: true, lock: this.#state };
  }
  async resume({ tabId } = {}) {
    const current = this.#state;
    if (!this.owns(tabId) || !current.paused) return this.conflict();
    if (this.#stopping) await this.#stopping;
    if (this.#state !== current) return this.conflict();
    return this.#publish({ ...current, paused: false });
  }
  async release({ tabId, force = false } = {}) {
    if (!force && !this.owns(tabId)) return this.conflict();
    clearTimeout(this.#timer);
    const halt = this.#halt();
    const result = this.#publish(empty());
    await halt;
    return result;
  }
  #watch() {
    clearTimeout(this.#timer);
    const { ownerTabId, lockedAt } = this.#state;
    if (!ownerTabId || this.#tabs.has(ownerTabId)) return;
    this.#timer = setTimeout(() => {
      if (this.#state.lockedAt === lockedAt && !this.#tabs.has(ownerTabId)) void this.release({ force: true }).catch(() => {});
    }, this.#graceMs);
    this.#timer.unref?.();
  }
  connect(tabId) {
    if (!tabId) return () => {};
    this.#tabs.set(tabId, (this.#tabs.get(tabId) || 0) + 1);
    if (this.owns(tabId)) this.#watch();
    let open = true;
    return () => {
      if (!open) return;
      open = false;
      const remaining = this.#tabs.get(tabId) - 1;
      if (remaining) this.#tabs.set(tabId, remaining);
      else { this.#tabs.delete(tabId); if (this.owns(tabId)) this.#watch(); }
    };
  }
}
