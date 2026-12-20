/** Voice boundary: implementations own audio transport, never desktop input. */
export class VoiceAdapter {
  /** @param {{onGoal: (goal: string) => Promise<unknown>, onInterrupt: () => void, signal?: AbortSignal}} hooks */
  async start(hooks) { throw new Error('VoiceAdapter.start not implemented'); }
  /** @param {string} text */
  async speak(text) { throw new Error('VoiceAdapter.speak not implemented'); }
  async stop() {}
  dispose() { return this.stop(); }
}

/** Inert placeholder for embedders and tests. The plugin itself uses DashScopeRealtimeVoice. */
export class DashScopeVoiceStub extends VoiceAdapter {
  constructor({ model = 'qwen3.8-omni-flash-realtime', region = 'beijing' } = {}) {
    super();
    this.model = model;
    this.region = region;
  }
  async start() { throw new Error('DashScopeVoiceStub has no transport: use DashScopeRealtimeVoice'); }
  async speak() { throw new Error('DashScopeVoiceStub has no transport: use DashScopeRealtimeVoice'); }
}
