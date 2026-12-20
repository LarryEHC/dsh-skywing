import { DEFAULT_CONFIG } from './config.js';

function empty() {
  const { routeMode, speechOutputMode, autoSend } = DEFAULT_CONFIG.voice;
  return Object.freeze({ locked: false, sessionId: null, sessionTitle: null, ownerTabId: null, lockedAt: null,
    routeMode, speechOutputMode, autoSend });
}

function options(input, base) {
  const { routeMode = base.routeMode, speechOutputMode = base.speechOutputMode, autoSend = base.autoSend } = input;
  if (!['conversation', 'direct_subbrain', 'escort_only'].includes(routeMode) ||
      !['mimo', 'mute', 'realtime'].includes(speechOutputMode) || typeof autoSend !== 'boolean') throw new Error('Invalid lock options');
  return { routeMode, speechOutputMode, autoSend };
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
    const result = this.#publish({ locked: true, sessionId, sessionTitle: sessionTitle || null, ownerTabId: tabId,
      lockedAt: this.#last, ...opts });
    this.#watch();
    return result;
  }
  updateOptions(input) {
    if (!this.owns(input.tabId)) return this.conflict();
    return this.#publish({ ...this.#state, ...options(input, this.#state) });
  }
  async release({ tabId, force = false } = {}) {
    if (!force && !this.owns(tabId)) return this.conflict();
    if (this.#stopping) return this.#stopping;
    clearTimeout(this.#timer);
    const result = this.#publish(empty());
    this.#stopping = Promise.resolve().then(this.#stop).then(() => result).finally(() => { this.#stopping = null; });
    return this.#stopping;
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
