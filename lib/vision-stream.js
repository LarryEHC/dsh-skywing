import { videoSize } from './config.js';

const idle = () => ({ active: false, pausedByCursor: false, fps: 0, framesSent: 0, lastCaptureMs: 0, lastBytes: 0 });

// One capture at a time, including across lease changes. Aborted captures may
// finish late, but must never feed the replacement socket or its telemetry.
export class VisionStreamPump {
  #controller;
  #timer;
  #busy = false;
  #inflight;
  #sentAt = -Infinity;
  #failures = 0;
  #lock;
  #latest;
  #state = idle();

  constructor({ orchestrator, voice, emit = () => {} }) {
    Object.assign(this, { orchestrator, voice, emit });
  }
  status() { return { ...this.#state }; }
  latestFrame() { return this.#latest; }
  #live() { return ['listening', 'speaking', 'executing'].includes(this.voice.status().state); }
  start(lock) {
    if (!lock?.locked || lock.paused || lock.routeMode !== 'vision_stream' || !this.#live() ||
        this.orchestrator.config?.allowedWorkspaces?.length) return this.stop();
    if (this.#lock?.lockedAt !== lock.lockedAt || this.#lock?.sessionId !== lock.sessionId) this.stop();
    this.#lock = lock;
    this.#controller ??= new AbortController();
    this.#state.active = true;
    this.#state.fps = [0.5, 1, 2].includes(lock.videoFps) ? lock.videoFps : 1;
    this.emit(this.status());
    this.#schedule(0);
  }
  stop() {
    clearTimeout(this.#timer);
    this.#controller?.abort();
    this.#sentAt = -Infinity;
    this.#controller = this.#lock = this.#latest = undefined;
    this.#failures = 0;
    if (!this.#state.active) return;
    this.#state = idle();
    this.emit(this.status());
  }
  #schedule(delay) {
    if (this.#busy || !this.#controller) return;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.#capture(), delay);
    this.#timer.unref?.();
  }
  #capture() {
    if (this.#busy) return this.#inflight;
    clearTimeout(this.#timer);
    if (this.#controller) this.#inflight = this.#tick();
    return this.#inflight;
  }
  async captureNow() {
    const controller = this.#controller;
    if (controller && !this.#state.pausedByCursor && Date.now() - this.#sentAt >= 250) await this.#capture();
    return { ...this.status(), fresh: !!controller && this.#controller === controller && Date.now() - this.#sentAt < 250 };
  }
  async #tick() {
    const { signal } = this.#controller;
    let sending = false;
    this.#busy = true;
    try {
      const cfg = this.orchestrator.config;
      if (!this.#live() || cfg?.allowedWorkspaces?.length) return this.stop();
      const result = await this.orchestrator.captureStreamFrame({ ownerId: this.#lock.sessionId, signal,
        monitorId: cfg?.actuator?.defaultMonitorId ?? undefined, maxSize: videoSize(this.#lock.videoMaxSize ?? cfg?.voice?.videoMaxSize) });
      if (signal.aborted || result.skipped === 'busy') return;
      if (!this.#live() || this.orchestrator.config?.allowedWorkspaces?.length) return this.stop();
      this.#failures = 0;
      const { frame, captureMs, bytes } = result;
      if (frame.pausedByCursor || frame.paused || frame.status === 'paused') {
        this.#latest = undefined;
        this.#state.pausedByCursor = true;
      } else {
        if (!frame.image?.base64) throw new Error('Missing video frame');
        sending = true;
        await this.voice.image(frame.image.base64);
        if (signal.aborted) return;
        this.#latest = frame;
        this.#sentAt = Date.now();
        Object.assign(this.#state, { pausedByCursor: false, lastCaptureMs: captureMs, lastBytes: bytes });
        this.#state.framesSent++;
      }
      this.emit(this.status());
    } catch (error) {
      // Fail closed without broadcasting raw worker errors. A lost socket or lease ends the
      // stream at once. A capture hiccup (secure desktop, worker restart) is retried with
      // backoff, so one bad frame does not blind a long session.
      if (!signal.aborted && (sending || /paused|locked_by_other|trusted workspace/.test(error?.message) ||
          ++this.#failures > 3)) this.stop();
    } finally {
      this.#busy = false;
      const interval = 1000 / this.#state.fps;
      if (this.#controller) this.#schedule(signal.aborted ? 0 : Math.max(interval, Math.min(5000, interval * 2 ** this.#failures)));
    }
  }
}
