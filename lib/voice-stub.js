/** M2 boundary: implementations own audio transport, not desktop input. */
export class VoiceAdapter {
  /** @param {{onGoal: (goal: string) => Promise<unknown>, onInterrupt: () => void, signal?: AbortSignal}} hooks */
  async start(hooks) { throw new Error('VoiceAdapter.start not implemented'); }
  /** @param {string} text */
  async speak(text) { throw new Error('VoiceAdapter.speak not implemented'); }
  async stop() {}
  dispose() { return this.stop(); }
}

export class DashScopeVoiceStub extends VoiceAdapter {
  constructor({ model = 'qwen3.8-omni-flash-realtime', region = 'beijing' } = {}) {
    super();
    this.model = model;
    this.region = region;
  }
  async start() { throw new Error('DashScope realtime voice is reserved for M2'); }
  async speak() { throw new Error('DashScope realtime voice is reserved for M2'); }
}
