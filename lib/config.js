import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export function resolveRealUserHome(env = process.env) {
  const userProfile = env.USERPROFILE || env.HOME || '';
  const isoMatch = /^([A-Za-z]:\\Users\\[^\\]+)\\\.dsh\\agy-accounts\\/i.exec(userProfile);
  if (isoMatch) return isoMatch[1];
  if (env.HOMEDRIVE && env.HOMEPATH) {
    const candidate = `${env.HOMEDRIVE}${env.HOMEPATH}`;
    if (existsSync(candidate)) return candidate;
  }
  return userProfile || homedir();
}

export function resolveDshHome(override) {
  if (typeof override === 'string' && override.trim()) return override.trim();
  if (typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME.trim()) {
    return process.env.DSH_HOME.trim();
  }
  return join(resolveRealUserHome(), '.dsh');
}

// DeskDive is a separate install. Resolve it per machine, never from a developer's drive:
// DESKDIVE_BINARY wins, otherwise the private Skywing folder under the DSH home.
export function defaultDeskDivePath(env = process.env) {
  const override = typeof env.DESKDIVE_BINARY === 'string' ? env.DESKDIVE_BINARY.trim() : '';
  return override || join(resolveDshHome(), 'skywing', 'bin', 'deskdive.exe');
}

export const FALLBACK_MODES = Object.freeze(['flash-borrow', 'keep-focus', 'takeover', 'focusless-only']);
export const ROUTES = Object.freeze(['realtime_butler', 'vision_stream', 'conversation', 'direct_subbrain', 'escort_only']);
export function defaultMouth(routeMode) {
  return routeMode === 'conversation' ? 'mimo' : routeMode === 'escort_only' ? 'mute' : 'realtime';
}

export const DEFAULT_CONFIG = Object.freeze({
  enabled: true,
  allowedWorkspaces: [],
  recorder: Object.freeze({ enabled: true, dir: '' }),
  actuator: Object.freeze({
    kind: 'deskdive',
    fallbackMode: 'flash-borrow',
    virtualCursor: true,
    pauseOnCursorEnter: true,
    binaryPath: defaultDeskDivePath(),
    defaultMonitorId: null,
    captureMaxSize: Object.freeze([1280, 720]),
    enableHudOverlay: true,
  }),
  uia: Object.freeze({
    enabled: true,
    maxControls: 80,
    timeoutMs: 1500,
  }),
  subBrain: Object.freeze({
    provider: 'chatgpt',
    model: 'gpt-6.1-terra',
    reasoningEffort: 'none',
    maxHistoryFrames: 2,
    maxBatchActions: 5,
    defaultMaxSteps: 15,
    defaultTimeoutSec: 120,
    maxTokens: 1024,
  }),
  mainBrain: Object.freeze({
    workspaceId: '', cwd: '', provider: '', model: '', reasoningEffort: '',
    sessionTitle: 'Skywing · 后台参谋部', asyncDispatch: true, timeoutSec: 300,
  }),
  safety: Object.freeze({
    mode: 'tiered',
    confirmHighRisk: true,
  }),
  voice: Object.freeze({
    enabled: false,
    kind: 'dashscope-qwen-omni-realtime',
    model: 'qwen3.8-omni-flash-realtime',
    asrModel: 'paraformer-realtime-v2',
    region: 'beijing',
    workspaceId: '',
    proxyUrl: '',
    voice: 'Tina',
    audioOnly: true,
    videoFps: 1,
    visionTargeting: 'terra',
    autopilotMaxSteps: 0,
    autopilotIntervalMs: 300,
    videoMaxSize: Object.freeze([768, 432]),
    routeMode: 'realtime_butler',
    speechOutputMode: 'realtime',
    silenceMs: 1500,
    inputMode: 'toggle',
    bargeInMode: 'auto',
    autoSend: true,
  }),
});

function clampInt(val, min, max, fallback) {
  // Number(null), Number('') and Number(false) are 0: an empty field must mean "default", not "minimum".
  if (typeof val !== 'number' && !(typeof val === 'string' && val.trim())) return fallback;
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

export function videoSize(size) {
  const [w, h] = Array.isArray(size) && size.length === 2 ? size : DEFAULT_CONFIG.voice.videoMaxSize;
  return [clampInt(w, 320, 1280, 768), clampInt(h, 180, 720, 432)];
}

function unwrap(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return v;
  if (typeof v.get === 'function') return v.get();
  if ('value' in v) return v.value;
  return v;
}

export function validAsrModel(value) {
  return typeof value === 'string' && value.length <= 128 && /^[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)*$/i.test(value);
}

export function validWorkspacePath(value) {
  return typeof value === 'string' && value.length <= 512 && !/[\x00-\x1f\x7f]/.test(value) &&
    (value === '' || /^(?:[a-z]:[\\/]|\/(?![\\/]))/i.test(value));
}

export function resolveRecorderDir(dir, dshHome) {
  return dir && validWorkspacePath(dir) ? dir : join(resolveDshHome(dshHome), 'skywing', 'logs');
}

export function normalizeConfig(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const act = src.actuator && typeof src.actuator === 'object' ? src.actuator : {};
  const uia = src.uia && typeof src.uia === 'object' ? src.uia : {};
  const sub = src.subBrain && typeof src.subBrain === 'object' ? src.subBrain : {};
  const recorderDir = unwrap(src.recorderDir) ?? src.recorder?.dir;
  const main = src.mainBrain ?? {};
  const mainText = (key, fallback = '') => {
    const value = unwrap(src['mainBrain' + key[0].toUpperCase() + key.slice(1)]) ?? main[key];
    return typeof value === 'string' && !/[\x00-\x1f\x7f]/.test(value) ? value.trim() : fallback;
  };
  const effort = mainText('reasoningEffort'), cwd = mainText('cwd');
  const legacyTimeout = clampInt(src.voice?.mainBrainTimeoutMs, 1, 600000);
  const saf = src.safety && typeof src.safety === 'object' ? src.safety : {};
  const voi = src.voice && typeof src.voice === 'object' ? src.voice : {};
  const asrModel = typeof voi.asrModel === 'string' ? voi.asrModel.trim() : '';

  // Support both nested config.json fields and flat DSH Settings UI volatile Refs ({ value }).
  const providerVal = unwrap(src.subBrainProvider) ?? sub.provider;
  const modelVal = unwrap(src.subBrainModel) ?? sub.model;
  const effortVal = unwrap(src.subBrainReasoningEffort) ?? sub.reasoningEffort;
  const batchVal = unwrap(src.maxBatchActions) ?? sub.maxBatchActions;
  const maxStepsVal = unwrap(src.defaultMaxSteps) ?? sub.defaultMaxSteps;
  const safetyModeVal = unwrap(src.safetyMode) ?? saf.mode;
  const fallbackMode = unwrap(src.dualMonitorFallback) ?? act.fallbackMode;
  const monitorVal = src.defaultMonitorId !== undefined ? unwrap(src.defaultMonitorId) : act.defaultMonitorId;
  const binVal = unwrap(src.deskdiveBinaryPath) ?? act.binaryPath;
  const uiaEnabledVal = src.uiaEnabled !== undefined ? unwrap(src.uiaEnabled) : uia.enabled;

  const maxSizeRaw = Array.isArray(act.captureMaxSize) && act.captureMaxSize.length === 2
    ? act.captureMaxSize
    : DEFAULT_CONFIG.actuator.captureMaxSize;

  return {
    enabled: src.enabled !== false,
    recorder: { enabled: (unwrap(src.recorderEnabled) ?? src.recorder?.enabled) !== false,
      dir: validWorkspacePath(recorderDir) ? recorderDir : '' },
    allowedWorkspaces: Array.isArray(src.allowedWorkspaces)
      ? src.allowedWorkspaces.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim())
      : [],
    actuator: {
      kind: (unwrap(src.actuatorKind) ?? act.kind) === 'dual-monitor' ? 'dual-monitor' : 'deskdive',
      fallbackMode: FALLBACK_MODES.includes(fallbackMode) ? fallbackMode : DEFAULT_CONFIG.actuator.fallbackMode,
      virtualCursor: (unwrap(src.virtualCursor) ?? act.virtualCursor) !== false,
      pauseOnCursorEnter: (unwrap(src.pauseOnCursorEnter) ?? act.pauseOnCursorEnter) !== false,
      binaryPath: typeof binVal === 'string' && binVal.trim()
        ? binVal.trim()
        : DEFAULT_CONFIG.actuator.binaryPath,
      defaultMonitorId: typeof monitorVal === 'string' && monitorVal.trim()
        ? monitorVal.trim()
        : null,
      captureMaxSize: [
        clampInt(maxSizeRaw[0], 640, 3840, 1280),
        clampInt(maxSizeRaw[1], 360, 2160, 720),
      ],
      enableHudOverlay: act.enableHudOverlay !== false,
    },
    uia: {
      enabled: uiaEnabledVal !== false,
      maxControls: clampInt(uia.maxControls, 10, 200, 80),
      timeoutMs: clampInt(uia.timeoutMs, 300, 10000, 1500),
    },
    subBrain: {
      provider: typeof providerVal === 'string' && providerVal.trim()
        ? providerVal.trim()
        : DEFAULT_CONFIG.subBrain.provider,
      model: typeof modelVal === 'string' && modelVal.trim()
        ? modelVal.trim()
        : DEFAULT_CONFIG.subBrain.model,
      reasoningEffort: typeof effortVal === 'string' && effortVal.trim()
        ? effortVal.trim()
        : DEFAULT_CONFIG.subBrain.reasoningEffort,
      maxHistoryFrames: clampInt(sub.maxHistoryFrames, 1, 5, 2),
      maxBatchActions: clampInt(batchVal, 1, 10, 5),
      defaultMaxSteps: clampInt(maxStepsVal, 1, 50, 15),
      defaultTimeoutSec: clampInt(sub.defaultTimeoutSec, 10, 600, 120),
      maxTokens: clampInt(sub.maxTokens, 256, 4096, 1024),
    },
    mainBrain: {
      workspaceId: mainText('workspaceId'), cwd: validWorkspacePath(cwd) ? cwd : '',
      provider: mainText('provider'), model: mainText('model'),
      reasoningEffort: ['none', 'low', 'medium', 'high', 'xhigh'].includes(effort) ? effort : '',
      sessionTitle: mainText('sessionTitle', DEFAULT_CONFIG.mainBrain.sessionTitle).slice(0, 80),
      asyncDispatch: (unwrap(src.mainBrainAsyncDispatch) ?? main.asyncDispatch) !== false,
      timeoutSec: clampInt(main.timeoutSec, 10, 1800, DEFAULT_CONFIG.mainBrain.timeoutSec),
    },
    safety: {
      mode: safetyModeVal === 'unrestricted' || safetyModeVal === 'step-confirm' ? safetyModeVal : 'tiered',
      confirmHighRisk: saf.confirmHighRisk !== false,
    },
    voice: {
      enabled: Boolean(voi.enabled),
      kind: typeof voi.kind === 'string' && voi.kind.trim() ? voi.kind.trim() : DEFAULT_CONFIG.voice.kind,
      model: typeof voi.model === 'string' && voi.model.trim() ? voi.model.trim() : DEFAULT_CONFIG.voice.model,
      asrModel: validAsrModel(asrModel) ? asrModel : DEFAULT_CONFIG.voice.asrModel,
      region: typeof voi.region === 'string' && voi.region.trim() ? voi.region.trim() : DEFAULT_CONFIG.voice.region,
      proxyUrl: typeof voi.proxyUrl === 'string' ? voi.proxyUrl.trim() : '',
      workspaceId: typeof voi.workspaceId === 'string' ? voi.workspaceId.trim() : '',
      voice: ['Tina', 'Ethan', 'Cherry'].includes(voi.voice) ? voi.voice : DEFAULT_CONFIG.voice.voice,
      audioOnly: voi.audioOnly !== false,
      videoFps: [0.5, 1, 2].includes(voi.videoFps) ? voi.videoFps : 1,
      videoMaxSize: videoSize(voi.videoMaxSize),
      visionTargeting: (unwrap(src.visionTargeting) ?? voi.visionTargeting) === 'direct' ? 'direct' : 'terra',
      autopilotMaxSteps: clampInt(voi.autopilotMaxSteps, 0, 10000, DEFAULT_CONFIG.voice.autopilotMaxSteps),
      autopilotIntervalMs: clampInt(voi.autopilotIntervalMs, 150, 2000, DEFAULT_CONFIG.voice.autopilotIntervalMs),
      routeMode: ROUTES.includes(voi.routeMode) ? voi.routeMode : DEFAULT_CONFIG.voice.routeMode,
      inputMode: voi.inputMode === 'hold' ? 'hold' : 'toggle',
      bargeInMode: voi.bargeInMode === 'manual' ? 'manual' : 'auto',
      silenceMs: clampInt(voi.silenceMs, 500, 5000, DEFAULT_CONFIG.voice.silenceMs),
      ...(legacyTimeout && { mainBrainTimeoutMs: legacyTimeout }),
      speechOutputMode: ['mute', 'mimo', 'realtime'].includes(voi.speechOutputMode) ? voi.speechOutputMode : defaultMouth(voi.routeMode),
      autoSend: voi.autoSend !== false,
      // Empty overrides inherit voice-mode settings, then MiMo defaults.
      mimoVoice: typeof voi.mimoVoice === 'string' ? voi.mimoVoice.trim() : '',
      mimoBaseUrl: typeof voi.mimoBaseUrl === 'string' ? voi.mimoBaseUrl.trim() : '',
      mimoModel: typeof voi.mimoModel === 'string' ? voi.mimoModel.trim() : '',
    },
  };
}

export function createConfigStore({ dshHome, rowConfig = {} } = {}) {
  const configPath = join(resolveDshHome(dshHome), 'skywing', 'config.json');
  function readDisk() {
    if (!existsSync(configPath)) return {};
    try {
      // Windows PowerShell and Notepad save UTF-8 with a BOM, which JSON.parse rejects.
      const parsed = JSON.parse(readFileSync(configPath, 'utf8').replace(/^\uFEFF/, ''));
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }
  function resolveLive() {
    // Cordis injects flat defaults even for untouched rows. Saved panel fields must win.
    const row = normalizeConfig(rowConfig), disk = readDisk();
    const live = { ...row, ...disk };
    for (const key of ['actuator', 'subBrain', 'mainBrain', 'uia', 'safety', 'voice', 'recorder']) live[key] = { ...row[key], ...disk[key] };
    if (disk.voice?.routeMode && !disk.voice.speechOutputMode) live.voice.speechOutputMode = defaultMouth(disk.voice.routeMode);
    if (rowConfig.enabled !== undefined) live.enabled = row.enabled;
    if (rowConfig.allowedWorkspaces !== undefined) live.allowedWorkspaces = row.allowedWorkspaces;
    return normalizeConfig(live);
  }
  return {
    path: configPath,
    get() { return resolveLive(); },
    reload() { return resolveLive(); },
    update(patch = {}) {
      const base = resolveLive();
      const merged = normalizeConfig({
        ...base,
        ...patch,
        recorder: { ...base.recorder, ...patch.recorder },
        actuator: { ...base.actuator, ...(patch.actuator || {}) },
        uia: { ...base.uia, ...(patch.uia || {}) },
        subBrain: { ...base.subBrain, ...(patch.subBrain || {}) },
        mainBrain: { ...base.mainBrain, ...patch.mainBrain },
        safety: { ...base.safety, ...(patch.safety || {}) },
        // An explicit edit in seconds supersedes a legacy millisecond override from disk.
        voice: { ...base.voice, ...(patch.mainBrain?.timeoutSec != null && { mainBrainTimeoutMs: undefined }),
          ...(patch.voice?.routeMode && patch.voice.routeMode !== base.voice.routeMode &&
          { speechOutputMode: defaultMouth(patch.voice.routeMode) }), ...patch.voice },
      });
      mkdirSync(dirname(configPath), { recursive: true });
      // Write beside the target and rename: a crash mid-write must not truncate the saved settings.
      const tmp = `${configPath}.${process.pid}.tmp`;
      try {
        writeFileSync(tmp, JSON.stringify(merged, null, 2) + '\n', 'utf8');
        renameSync(tmp, configPath);
      } finally { rmSync(tmp, { force: true }); }
      return merged;
    },
  };
}
