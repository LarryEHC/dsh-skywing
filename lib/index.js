import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createConfigStore, DEFAULT_CONFIG, FALLBACK_MODES, resolveDshHome } from './config.js';
import { DualMonitorActuator, SwitchingActuator } from './actuator-dual-monitor.js';
import { DeskDiveActuator } from './actuator-deskdive.js';
import { createWindowsUiaProvider } from './uia-windows.js';
import { DshLlmSubBrain } from './subbrain-dsh.js';
import { DesktopTaskOrchestrator } from './orchestrator.js';
import { DashScopeRealtimeVoice } from './voice-dashscope.js';
import { registerWebApi, incompleteFinish } from './web-api.js';
import { createDesktopTools } from './tools.js';

export { DashScopeRealtimeVoice, GeminiLiveVoice } from './voice-dashscope.js';

async function loadSchemastery() {
  try {
    const m = await import('@deepseek-ai/schemastery');
    return m.default ?? m;
  } catch { /* fallback for link: local plugin outside profile node_modules */ }
  try {
    const req = createRequire(join(resolveDshHome(), 'profiles', 'desktop', 'package.json'));
    const resolved = req.resolve('@deepseek-ai/schemastery');
    const m = await import(pathToFileURL(resolved).href);
    return m.default ?? m;
  } catch {
    return undefined;
  }
}

const Schema = await loadSchemastery();

export const name = 'skywing';
export const SETTINGS_NS = 'skywing';

export const Config = Schema
  ? Schema.object({
      recorderEnabled: Schema.boolean().default(true).description('自动保存全部记录').volatile(),
      recorderDir: Schema.string().default('').description('自动保存目录').volatile(),
      mainBrainWorkspaceId: Schema.string().default('').description('后台主脑默认工作区 ID').volatile(),
      mainBrainCwd: Schema.string().default('').description('后台主脑工作区绝对路径（优先）').volatile(),
      mainBrainProvider: Schema.string().default('').description('后台主脑渠道').volatile(),
      mainBrainModel: Schema.string().default('').description('后台主脑模型').volatile(),
      mainBrainReasoningEffort: Schema.union(['', 'none', 'low', 'medium', 'high', 'xhigh']).default('').description('后台思考档位').volatile(),
      mainBrainAsyncDispatch: Schema.boolean().default(true).description('异步后台派单').volatile(),
      subBrainProvider: Schema.string()
        .default(DEFAULT_CONFIG.subBrain.provider)
        .description('小脑渠道 / Provider ID（如 chatgpt、codex-link、codex-link-2、qianwen、antigravity、mag-chat）')
        .volatile(),
      subBrainModel: Schema.string()
        .default(DEFAULT_CONFIG.subBrain.model)
        .description('小脑模型 ID（如 gpt-6.1-terra、gui-plus、qwen3-vl-plus、gemini-helium）')
        .volatile(),
      subBrainReasoningEffort: Schema.union(['none', 'low', 'medium', 'high'])
        .default(DEFAULT_CONFIG.subBrain.reasoningEffort)
        .description('小脑思考档位（控屏推荐 none 或 low，反应最快）')
        .volatile(),
      safetyMode: Schema.union(['tiered', 'step-confirm', 'unrestricted'])
        .default(DEFAULT_CONFIG.safety.mode)
        .description('安全护栏模式：tiered=高危拦截确认，step-confirm=步步确认，unrestricted=全自动')
        .volatile(),
      actuatorKind: Schema.union(['deskdive', 'dual-monitor']).default('deskdive').description('执行器模式').volatile(),
      dualMonitorFallback: Schema.union([...FALLBACK_MODES]).default('flash-borrow').description('顽固控件兜底策略').volatile(),
      visionTargeting: Schema.union(['terra', 'direct']).default('terra').description('视频流瞄准方式 / Vision targeting').volatile(),
      virtualCursor: Schema.boolean().default(true).description('显示副屏 AI 虚拟光标').volatile(),
      pauseOnCursorEnter: Schema.boolean().default(true).description('物理鼠标进入副屏自动暂停').volatile(),
      defaultMonitorId: Schema.string()
        .default('')
        .description('默认操作屏幕 ID（留空=全桌面或自动副屏，例如 \\\\.\\DISPLAY1 或 \\\\.\\DISPLAY2）')
        .volatile(),
      uiaEnabled: Schema.boolean()
        .default(DEFAULT_CONFIG.uia.enabled)
        .description('启用 Windows UIA 无障碍控件编号（4K 屏 0 像素误差点击）')
        .volatile(),
      maxBatchActions: Schema.number()
        .min(1)
        .max(10)
        .step(1)
        .default(DEFAULT_CONFIG.subBrain.maxBatchActions)
        .description('小脑单轮最多连发动作宏数量（1-10）')
        .volatile(),
      defaultMaxSteps: Schema.number()
        .min(1)
        .max(50)
        .step(1)
        .default(DEFAULT_CONFIG.subBrain.defaultMaxSteps)
        .description('desktop_task 默认最大执行步数（1-50）')
        .volatile(),
      deskdiveBinaryPath: Schema.string()
        .default(DEFAULT_CONFIG.actuator.binaryPath)
        .description('DeskDive 可执行文件完整路径'),
    })
  : undefined;

export { DualMonitorActuator, SwitchingActuator, DeskDiveActuator, createWindowsUiaProvider, DshLlmSubBrain, DesktopTaskOrchestrator, createDesktopTools };
export { SessionRecorder } from './recorder.js';
export { VoiceAdapter, DashScopeVoiceStub } from './voice-stub.js';

export function apply(ctx, rowConfig = {}, extraOpts = {}) {
  const configStore = createConfigStore({ dshHome: extraOpts.dshHome ?? rowConfig.dshHome, rowConfig });
  const initial = configStore.get();
  if (!initial.enabled) return;
  const orchestrator = new DesktopTaskOrchestrator({
    config: () => configStore.get(),
    mutex: extraOpts.mutex,
    actuator: extraOpts.actuator ?? new SwitchingActuator({
      deskdive: new DeskDiveActuator(initial.actuator),
      dualMonitor: new DualMonitorActuator(initial.actuator),
      getKind: () => configStore.get().actuator.kind,
    }),
    // The orchestrator checks the live toggle before every observation.
    uiaProvider: extraOpts.uiaProvider ?? createWindowsUiaProvider({ ...initial.uia, enabled: true }),
    subBrain: extraOpts.subBrain ?? new DshLlmSubBrain(ctx, () => configStore.get().subBrain),
  });
  const dshHome = extraOpts.dshHome ?? rowConfig.dshHome;
  const voice = extraOpts.voice ?? new DashScopeRealtimeVoice({ dshHome, orchestrator, config: () => configStore.get() });
  const closeWeb = registerWebApi(ctx, { ...extraOpts, dshHome, configStore, orchestrator, voice });
  const { lock, narrator, emit, mainBrain, recorder } = closeWeb;
  const offSession = ctx.on?.('session/event', (session, event) => {
    if (session?.id) mainBrain.observeSessionEvent(session.id, event);
  }, { global: true });
  const unhook = ctx.on?.('llm/stream', (options, next) => {
    const current = lock.status();
    const source = next();
    if (!current.locked || current.paused || current.routeMode === 'escort_only' || String(current.sessionId) !== String(options.sessionId ?? '') || options.purpose !== undefined) return source;
    const waiter = mainBrain.claim();
    const conversation = current.routeMode === 'conversation' && configStore.get().recorder.enabled;
    if (!waiter && !conversation && current.speechOutputMode !== 'mimo') return source;
    return (async function* () {
      // A claimed waiter means the realtime model asked the main brain (realtime_butler or
      // vision_stream) and will summarize this answer itself; web-api narrates that summary
      // through MiMo. Narrating the raw main-brain stream as well would speak everything twice.
      const turn = current.speechOutputMode === 'mimo' && !waiter && current === lock.status() ? narrator.begin(current.sessionId, emit) : null;
      let complete = false, aborted = false, reply = '';
      try {
        for await (const chunk of source) {
          // DSH reports a cancelled or failed turn as a clean finish chunk, not a thrown error.
          if (incompleteFinish(chunk)) aborted = true;
          waiter?.push(chunk);
          if (chunk?.type === 'text-delta' && typeof chunk.text === 'string' && !aborted) {
            if (conversation) reply += chunk.text;
            turn?.push(chunk.text);
          }
          yield chunk;
        }
        complete = !aborted;
      } finally {
        // An aborted or failed main turn must not keep narrating or flush its unfinished tail.
        // A consumer that stops iterating early (return()) also lands here with complete = false.
        if (reply && lock.status().lockedAt === current.lockedAt) {
          closeWeb.trace({ kind: 'transcript', role: 'assistant', text: reply, detail: { complete } });
        }
        waiter?.finish(complete);
        if (complete) void turn?.finish(); else turn?.abort();
      }
    })();
  });
  const api = {
    lock, mainBrain, recorder,
    runTask: (args) => orchestrator.runTask(args),
    observeOnce: (args) => orchestrator.observeOnce(args),
    actDirect: (args) => orchestrator.actDirect(args),
    getConfig: () => configStore.get(),
    updateConfig: closeWeb.updateConfig,
    status: () => orchestrator.mutex.status(),
    voice,
    dispose() {
      if (typeof offSession === 'function') offSession();
      if (typeof unhook === 'function') unhook();
      closeWeb(); orchestrator.dispose(); return voice.dispose();
    },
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
