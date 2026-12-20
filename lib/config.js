import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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

export const DEFAULT_CONFIG = Object.freeze({
  enabled: true,
  allowedWorkspaces: [],
  actuator: Object.freeze({
    kind: 'deskdive',
    binaryPath: 'D:\\DSHDownload\\Work\\tools\\deskdive\\deskdive.exe',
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
  safety: Object.freeze({
    mode: 'tiered',
    confirmHighRisk: true,
  }),
  voice: Object.freeze({
    enabled: false,
    kind: 'dashscope-qwen-omni-realtime',
    model: 'qwen3.8-omni-flash-realtime',
    region: 'beijing',
    audioOnly: true,
  }),
});

function clampInt(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

export function normalizeConfig(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const act = src.actuator && typeof src.actuator === 'object' ? src.actuator : {};
  const uia = src.uia && typeof src.uia === 'object' ? src.uia : {};
  const sub = src.subBrain && typeof src.subBrain === 'object' ? src.subBrain : {};
  const saf = src.safety && typeof src.safety === 'object' ? src.safety : {};
  const voi = src.voice && typeof src.voice === 'object' ? src.voice : {};

  const maxSizeRaw = Array.isArray(act.captureMaxSize) && act.captureMaxSize.length === 2
    ? act.captureMaxSize
    : DEFAULT_CONFIG.actuator.captureMaxSize;

  return {
    enabled: src.enabled !== false,
    allowedWorkspaces: Array.isArray(src.allowedWorkspaces)
      ? src.allowedWorkspaces.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim())
      : [],
    actuator: {
      kind: act.kind === 'dual-monitor' ? 'dual-monitor' : 'deskdive',
      binaryPath: typeof act.binaryPath === 'string' && act.binaryPath.trim()
        ? act.binaryPath.trim()
        : DEFAULT_CONFIG.actuator.binaryPath,
      defaultMonitorId: typeof act.defaultMonitorId === 'string' && act.defaultMonitorId.trim()
        ? act.defaultMonitorId.trim()
        : null,
      captureMaxSize: [
        clampInt(maxSizeRaw[0], 640, 3840, 1280),
        clampInt(maxSizeRaw[1], 360, 2160, 720),
      ],
      enableHudOverlay: act.enableHudOverlay !== false,
    },
    uia: {
      enabled: uia.enabled !== false,
      maxControls: clampInt(uia.maxControls, 10, 200, 80),
      timeoutMs: clampInt(uia.timeoutMs, 300, 10000, 1500),
    },
    subBrain: {
      provider: typeof sub.provider === 'string' && sub.provider.trim()
        ? sub.provider.trim()
        : DEFAULT_CONFIG.subBrain.provider,
      model: typeof sub.model === 'string' && sub.model.trim()
        ? sub.model.trim()
        : DEFAULT_CONFIG.subBrain.model,
      reasoningEffort: typeof sub.reasoningEffort === 'string' && sub.reasoningEffort.trim()
        ? sub.reasoningEffort.trim()
        : DEFAULT_CONFIG.subBrain.reasoningEffort,
      maxHistoryFrames: clampInt(sub.maxHistoryFrames, 1, 5, 2),
      maxBatchActions: clampInt(sub.maxBatchActions, 1, 10, 5),
      defaultMaxSteps: clampInt(sub.defaultMaxSteps, 1, 50, 15),
      defaultTimeoutSec: clampInt(sub.defaultTimeoutSec, 10, 600, 120),
      maxTokens: clampInt(sub.maxTokens, 256, 4096, 1024),
    },
    safety: {
      mode: saf.mode === 'unrestricted' || saf.mode === 'step-confirm' ? saf.mode : 'tiered',
      confirmHighRisk: saf.confirmHighRisk !== false,
    },
    voice: {
      enabled: Boolean(voi.enabled),
      kind: typeof voi.kind === 'string' && voi.kind.trim() ? voi.kind.trim() : DEFAULT_CONFIG.voice.kind,
      model: typeof voi.model === 'string' && voi.model.trim() ? voi.model.trim() : DEFAULT_CONFIG.voice.model,
      region: typeof voi.region === 'string' && voi.region.trim() ? voi.region.trim() : DEFAULT_CONFIG.voice.region,
      audioOnly: voi.audioOnly !== false,
    },
  };
}

export function createConfigStore({ dshHome, rowConfig = {} } = {}) {
  const configPath = join(resolveDshHome(dshHome), 'skywing', 'config.json');
  function readDisk() {
    if (!existsSync(configPath)) return {};
    try {
      const parsed = JSON.parse(readFileSync(configPath, 'utf8'));
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }
  let current = normalizeConfig({ ...readDisk(), ...rowConfig });
  return {
    path: configPath,
    get() { return current; },
    reload() { current = normalizeConfig({ ...readDisk(), ...rowConfig }); return current; },
    update(patch = {}) {
      const merged = normalizeConfig({
        ...current,
        ...patch,
        actuator: { ...current.actuator, ...(patch.actuator || {}) },
        uia: { ...current.uia, ...(patch.uia || {}) },
        subBrain: { ...current.subBrain, ...(patch.subBrain || {}) },
        safety: { ...current.safety, ...(patch.safety || {}) },
        voice: { ...current.voice, ...(patch.voice || {}) },
      });
      mkdirSync(dirname(configPath), { recursive: true });
      writeFileSync(configPath, JSON.stringify(merged, null, 2) + '\n', 'utf8');
      current = merged;
      return current;
    },
  };
}
