import { createConfigStore } from './config.js';
import { DeskDiveActuator } from './actuator-deskdive.js';
import { createWindowsUiaProvider } from './uia-windows.js';
import { DshLlmSubBrain } from './subbrain-dsh.js';
import { DesktopTaskOrchestrator } from './orchestrator.js';
import { DashScopeVoiceStub } from './voice-stub.js';
import { createDesktopTools } from './tools.js';

export const name = 'skywing';
export { DeskDiveActuator, createWindowsUiaProvider, DshLlmSubBrain, DesktopTaskOrchestrator, createDesktopTools };
export { VoiceAdapter, DashScopeVoiceStub } from './voice-stub.js';

export function apply(ctx, rowConfig = {}, extraOpts = {}) {
  const config = createConfigStore({ dshHome: extraOpts.dshHome ?? rowConfig.dshHome, rowConfig }).get();
  if (!config.enabled) return;
  if (config.actuator.kind !== 'deskdive' && !extraOpts.actuator) throw new Error('M1 requires DeskDive');
  const orchestrator = new DesktopTaskOrchestrator({
    config, mutex: extraOpts.mutex,
    actuator: extraOpts.actuator ?? new DeskDiveActuator(config.actuator),
    uiaProvider: extraOpts.uiaProvider ?? createWindowsUiaProvider(config.uia),
    subBrain: extraOpts.subBrain ?? new DshLlmSubBrain(ctx, config.subBrain),
  });
  const voice = extraOpts.voice ?? new DashScopeVoiceStub(config.voice);
  const api = {
    runTask: (args) => orchestrator.runTask(args),
    observeOnce: (args) => orchestrator.observeOnce(args),
    actDirect: (args) => orchestrator.actDirect(args),
    status: () => orchestrator.mutex.status(), voice,
    dispose() { orchestrator.dispose(); return voice.dispose(); },
  };
  ctx.effect?.(() => api.dispose, 'skywing: workers');
  const unprovide = ctx.provide?.('skywing', api);
  if (typeof unprovide === 'function') ctx.effect?.(() => unprovide, 'skywing: service');
  function register(scope) {
    const tools = scope.get?.('tools') ?? scope.tools;
    for (const tool of createDesktopTools(orchestrator, scope)) {
      if (scope.effect) scope.effect(() => tools.register(tool), `skywing: ${tool.name}`);
      else tools.register(tool);
    }
  }
  if (ctx.inject) ctx.inject(['tools'], register);
  else if (ctx.get?.('tools') ?? ctx.tools) register(ctx);
  // Cordis treats non-void plugin returns as effects, never as service objects.
  if (!ctx.fiber) return api;
}
