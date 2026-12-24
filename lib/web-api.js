import { randomUUID } from 'node:crypto';
import { SessionRecorder } from './recorder.js';
import { saveKey } from './voice-dashscope.js';
import { FALLBACK_MODES, ROUTES, defaultMouth, validAsrModel, validWorkspacePath, resolveRecorderDir } from './config.js';
import { VisionStreamPump } from './vision-stream.js';
import { SessionLock } from './session-lock.js';
import { mimoCredentialStatus, MimoNarrator } from './tts-mimo.js';
import { proxyAddress } from './realtime-socket.js';

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

function admit(ctx, server, req) {
  try {
    const { host, origin } = req.headers;
    if (!host || req.headers['sec-fetch-site'] === 'cross-site') return false;
    const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host);
    const own = server.getOrigin?.();
    if (!local && (!own || new URL(own).host !== host)) return false;
    if (origin && origin !== `${req.socket?.encrypted ? 'https' : 'http'}://${host}` &&
        !(own && origin === new URL(own).origin && new URL(own).host === host)) return false;
    const connection = ctx.get?.('connection');
    if (!connection?.requestRejection) return local;
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers || {})) {
      if (typeof v === 'string') headers.set(k, v);
      else if (Array.isArray(v)) headers.set(k, v.join(', '));
    }
    return !connection.requestRejection(new Request(`http://${host}${req.url}`, { method: req.method, headers }));
  } catch { return false; }
}

async function body(req, binary) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1_000_000) throw new Error('Request too large');
    chunks.push(Buffer.from(chunk));
  }
  const bytes = Buffer.concat(chunks);
  if (binary && /^(application\/octet-stream|audio\/pcm)/i.test(req.headers['content-type'])) return { audio: bytes.toString('base64') };
  const value = JSON.parse(bytes.toString() || '{}');
  if (!record(value)) throw new Error('Expected object');
  return value;
}

// Only these fixed validation messages may reach the browser. Everything else stays a bare 400.
const SAFE_ERRORS = new Set(['Re-enter key for custom endpoint', 'Invalid API key', 'Invalid settings',
  'Voice credential missing or invalid', 'Voice start failed', 'Voice session not ready', 'Invalid lock options',
  'Invalid audio', 'Invalid text', 'Missing text', 'Missing tab', 'Missing binding', 'Request too large', 'Expected object']);
export function safeError(error) {
  const message = error?.message;
  return typeof message === 'string' && SAFE_ERRORS.has(message) ? message : undefined;
}

// DSH llm/stream ends with { type: 'finish', reason: { kind } }; older adapters send a string reason
// or a finishReason field on the last chunk. Normalize all three shapes.
export function finishKind(chunk) {
  if (!chunk || typeof chunk !== 'object') return undefined;
  const reason = chunk.type === 'finish' ? chunk.reason : chunk.finishReason;
  const kind = typeof reason === 'string' ? reason : reason?.kind;
  return typeof kind === 'string' ? kind : undefined;
}
// A finish that means the turn did not run to completion.
export const incompleteFinish = chunk => ['aborted', 'error'].includes(finishKind(chunk));

function record(x) { return x && typeof x === 'object' && !Array.isArray(x); }
const text = x => typeof x === 'string' && !!x.trim() && x.length <= 512 && !/[\x00-\x1f]/.test(x);
const choice = (...options) => x => options.includes(x);
const count = max => x => Number.isInteger(x) && x >= 1 && x <= max;
const bool = choice(true, false);
const optionalText = x => x === '' || text(x);
const fields = {
  recorder: { enabled: bool, dir: validWorkspacePath },
  mainBrain: { workspaceId: optionalText, cwd: validWorkspacePath, provider: optionalText, model: optionalText,
    reasoningEffort: choice('', 'none', 'low', 'medium', 'high', 'xhigh'),
    sessionTitle: x => optionalText(x) && x.length <= 80, asyncDispatch: bool, timeoutSec: x => count(1800)(x) && x >= 10 },
  subBrain: { provider: text, model: text, reasoningEffort: choice('none', 'low', 'medium', 'high'),
    maxBatchActions: count(10), defaultMaxSteps: count(50) },
  uia: { enabled: bool }, safety: { mode: choice('tiered', 'step-confirm', 'unrestricted') },
  actuator: { kind: choice('deskdive', 'dual-monitor'), fallbackMode: choice(...FALLBACK_MODES),
    virtualCursor: bool, pauseOnCursorEnter: bool,
    defaultMonitorId: x => x == null || x === '' || text(x),
    // Empty restores the per-machine default. Otherwise only an absolute path to deskdive.exe:
    // a bare name would be resolved through the working directory and PATH.
    binaryPath: x => x === '' || (text(x) && /^[a-z]:[\\/](?:.*[\\/])?deskdive\.exe$/i.test(x)) },
  voice: { videoFps: choice(0.5, 1, 2), visionTargeting: choice('terra', 'direct'),
    autopilotMaxSteps: x => Number.isInteger(x) && x >= 0 && x <= 10000, autopilotIntervalMs: x => count(2000)(x) && x >= 150,
    videoMaxSize: x => Array.isArray(x) && x.length === 2 && x.every(Number.isInteger),
    inputMode: choice('toggle', 'hold'), bargeInMode: choice('auto', 'manual'),
    silenceMs: x => count(5000)(x) && x >= 500, mainBrainTimeoutMs: count(600000),
    routeMode: choice(...ROUTES), speechOutputMode: choice('mimo', 'mute', 'realtime'), autoSend: bool,
    mimoVoice: x => x === '' || text(x), mimoModel: x => x === '' || text(x),
    mimoBaseUrl: x => x === '' || (text(x) && /^https:\/\/[a-z0-9.-]+(:\d+)?(\/[a-z0-9._/-]*)?$/i.test(x) && !!new URL(x)),
    kind: choice('dashscope-qwen-omni-realtime', 'gemini-live'), asrModel: validAsrModel,
    model: x => text(x) && /^[a-z0-9._/-]+$/i.test(x), proxyUrl: x => x === '' || (text(x) && !!proxyAddress(x)),
    region: choice('beijing', 'singapore'),
    audioOnly: bool, voice: choice('Tina', 'Cherry', 'Ethan'), workspaceId: x => typeof x === 'string' && /^(?:[a-z0-9][a-z0-9-]{0,62})?$/i.test(x) },
};
function validate(patch) {
  return record(patch) && Object.entries(patch).every(([group, values]) => Object.hasOwn(fields, group) && record(values) &&
    Object.entries(values).every(([key, val]) => Object.hasOwn(fields[group], key) && fields[group][key](val)));
}

async function list(fn) {
  let timer;
  try {
    const values = await Promise.race([fn(), new Promise(resolve => { timer = setTimeout(resolve, 3000, []); })]);
    return values.map(x => typeof x === 'string' ? { id: x } : { id: x?.id, name: text(x?.name) ? x.name : undefined }).filter(x => text(x.id));
  } catch { return []; } finally { clearTimeout(timer); }
}
async function catalog(ctx) {
  const providers = await list(() => ctx.get('llm').listProviders());
  const models = Object.fromEntries(await Promise.all(providers.map(async ({ id }) => [id, await list(() => ctx.get('llm').listModels(id))])));
  return { providers, models };
}

function cleanReply(text) {
  return text.replace(/```[\s\S]*?(?:```|$)/g, ' ').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*#`~>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 1200);
}

// DSH 0.3 publishes Session log entries as { type, seq, time, data }: assistant/message carries
// data.message.content blocks ({ type: 'text' | 'reasoning' | 'tool-call' }), turn/end carries
// data.reason.kind. Older adapters put the payload on the event itself, sometimes as a string.
function contentParts(content) {
  let text = '', tools = false;
  for (const part of Array.isArray(content) ? content : [content]) {
    if (typeof part === 'string') text += part;
    else if (part?.type === 'text' && typeof part.text === 'string') text += part.text;
    else if (part?.type === 'tool-call') tools = true;
  }
  return { text, tools };
}
const INTERRUPTED_TURN = new Set(['aborted', 'interrupted', 'forked']);
const VOICE_NOTICE = /^(?:语音服务(?:错误|提示)|急停失败)/;
const LOG_FILTERS = ['q', 'kind', 'sessionId', 'from', 'to'];
const FAILED_TURN = new Set(['error', 'blocked']);

// Only one main-brain request can be active. Claim a waiter when the stream opens, never
// when it ends: an older in-flight response must not satisfy a newer request.
function createMainBrain(lock, dispatch, timeoutMs, trace) {
  let pending;
  return {
    ask({ sessionId, request, signal }) {
      const current = lock.status();
      if (signal?.aborted) return Promise.resolve({ status: 'interrupted' });
      if (pending || !current.locked || current.paused || !['realtime_butler', 'vision_stream'].includes(current.routeMode) ||
          current.sessionId !== sessionId || typeof request !== 'string' || !request.trim()) {
        return Promise.resolve({ status: 'unavailable' });
      }
      const { promise, resolve } = Promise.withResolvers();
      const finish = result => {
        if (pending !== waiter) return;
        pending = undefined;
        clearTimeout(timer);
        signal?.removeEventListener('abort', interrupt);
        trace({ kind: 'main_brain', title: 'Main brain result', text: result.reply || result.status, detail: result });
        resolve(result);
      };
      const interrupt = () => finish({ status: 'interrupted' });
      const timer = setTimeout(() => finish({ status: 'timeout' }), timeoutMs());
      // A queued prompt runs after any turn already in flight, so a DSH session that reports its
      // own events is attributed by our user/message before its stream or turn/end may answer.
      const waiter = pending = { finish, interrupt, sessionId, request: request.trim(), claimed: false, text: '',
        toolStep: false, observed: false, anchored: false };
      signal?.addEventListener('abort', interrupt, { once: true });
      // Some prompt implementations await the entire turn, so do not await dispatch here.
      trace({ kind: 'main_brain', title: 'Main brain request', text: request, detail: { request } });
      dispatch(current, request.trim(), () => pending === waiter, signal).then(result => {
        if (result?.ok === false) finish({ status: 'unavailable' });
      }, () => finish({ status: 'unavailable' }));
      return promise;
    },
    cancel() { pending?.interrupt(); },
    observeSessionEvent(sessionId, event) {
      const waiter = pending;
      if (!waiter || waiter.sessionId !== String(sessionId ?? '') || !record(event)) return;
      const native = record(event.data), data = native ? event.data : event;
      if (native) waiter.observed = true;
      if (event.type === 'user/message' && !waiter.anchored &&
          contentParts(data.content ?? data.message?.content).text.includes(waiter.request)) {
        waiter.anchored = true;
        waiter.text = '';
        waiter.toolStep = false;
        return;
      }
      if (waiter.claimed) return;
      const reset = () => { waiter.text = ''; waiter.toolStep = false; };
      switch (event.type) {
        case 'turn/start': if (!waiter.anchored) reset(); break;
        case 'assistant/message': {
          // A turn cancelled mid-stream finalizes its partial prefix: never report that.
          if (data.interrupted) break;
          const message = record(data.message) ? data.message : data;
          const { text, tools } = contentParts(message.content);
          // A tool step may carry a preamble ("let me search..."): the step after the tools
          // replaces it, so only the final answer is reported, never the concatenation.
          if (waiter.toolStep) reset();
          waiter.text += text.slice(0, Math.max(0, 32768 - waiter.text.length));
          if (tools || message.toolCalls?.length || data.toolCalls?.length) waiter.toolStep = true;
          break;
        }
        case 'tool/call': case 'tool/result': waiter.toolStep = true; break;
        case 'turn/end': case 'turn/complete': case 'turn/completed': {
          // An earlier turn (in flight before this request, or left over from a timed-out
          // request) is not this answer.
          if (native && !waiter.anchored) { reset(); break; }
          const kind = typeof data.reason === 'string' ? data.reason : data.reason?.kind;
          if (INTERRUPTED_TURN.has(kind)) { waiter.interrupt(); break; }
          if (FAILED_TURN.has(kind)) { waiter.finish({ status: 'unavailable' }); break; }
          const reply = cleanReply(waiter.text);
          if (reply) waiter.finish({ status: 'done', reply });
          else if (native) waiter.finish({ status: 'unavailable' });
          break;
        }
        // Legacy bridges that report the outcome as its own event type.
        case 'turn/abort': case 'turn/error': waiter.interrupt(); break;
      }
    },
    claim() {
      const waiter = pending;
      // Once the session reports events, only a stream that follows our own prompt may answer.
      if (!waiter || waiter.claimed || (waiter.observed && !waiter.anchored)) return;
      waiter.claimed = true;
      waiter.text = '';
      let text = '', tools = false;
      return {
        push(chunk) {
          if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') text += chunk.text.slice(0, 32768 - text.length);
          if (chunk?.type === 'tool-call' || chunk?.type === 'tool-call-delta' || finishKind(chunk) === 'tool-calls') tools = true;
        },
        finish(complete) {
          if (!complete) return waiter.interrupt();
          // A tool step may include a spoken preamble; wait for the final assistant reply.
          if (tools) { waiter.claimed = false; return; }
          const reply = cleanReply(text);
          waiter.finish(reply ? { status: 'done', reply } : { status: 'unavailable' });
        },
      };
    },
  };
}

export function registerWebApi(ctx, { dshHome, configStore, orchestrator, voice, graceMs, env, fetch, mainBrainTimeoutMs, secrets,
  recorder = new SessionRecorder({ dshHome, getConfig: () => configStore.get(), secrets,
    redact: text => voice.redactRecording?.(text) ?? text }) }) {
  const streams = new Map(), unregister = [];
  let disposed = false, creating, generation = 0;
  const mimo = { dshHome, env, fetch };
  const narrator = new MimoNarrator(mimo);
  const lock = new SessionLock({ graceMs, onStop: async () => {
    narrator.cancel();
    await Promise.allSettled([Promise.resolve().then(() => orchestrator.emergencyStop()), Promise.resolve().then(() => voice.stop())]);
  } });
  orchestrator.sessionLock = lock;
  let assistant = '', recording = false;
  const trace = entry => {
    const { locked, sessionId, sessionTitle, routeMode } = lock.status();
    const owner = (locked ? sessionId : '') || entry.sessionId;
    // Without a lease or an explicit owner, only continue an open log: never start an orphan one.
    if (!owner && !recorder.activeSessionId) return;
    try { recorder.record({ ...entry, sessionId: owner, sessionTitle, routeMode }); }
    catch { /* A failed recorder must never interrupt an active lease. */ }
  };
  const flushReply = () => {
    if (assistant) trace({ kind: 'transcript', role: 'assistant', text: assistant });
    assistant = '';
  };
  const previousTrace = orchestrator.onTrace;
  orchestrator.onTrace = entry => { trace(entry); return previousTrace?.(entry); };
  voice.setRecorderTrace?.(trace, flushReply);
  function updateConfig(patch) {
    const changed = patch?.recorder || patch?.recorderEnabled !== undefined || patch?.recorderDir !== undefined;
    if (changed) flushReply();
    const saved = configStore.update(patch);
    if (changed) {
      recorder.configure();
      recording = configStore.get().recorder?.enabled !== false;
    }
    return saved;
  }
  const service = name => ctx.get?.(name) ?? ctx[name];
  const mainBrain = createMainBrain(lock, queuePrompt, () => {
    const cfg = configStore.get();
    return mainBrainTimeoutMs ?? cfg.voice.mainBrainTimeoutMs ?? (cfg.mainBrain?.timeoutSec ?? 300) * 1000;
  }, trace);
  voice.setMainBrain?.(mainBrain);
  const visible = tabId => lock.owns(tabId) ? lock.status() : { ...lock.status(), ownerTabId: null };
  const emit = (name, data) => {
    for (const { tabId, push } of streams.values()) {
      if (name === 'lock') push(name, visible(tabId));
      else if (lock.owns(tabId) || ['state', 'desktop', 'vision', 'actuator'].includes(name)) push(name, data);
    }
  };
  let autopilot = { active: false };
  const stopAutopilot = reason => {
    voice.stopAutopilot?.(reason);
    if (autopilot.active) emit('autopilot', autopilot = { active: false, reason });
  };
  const vision = new VisionStreamPump({ orchestrator, voice, emit: data => {
    if (data.pausedByCursor || !data.active) stopAutopilot(data.pausedByCursor ? 'cursor_entered' : 'stream_stopped');
    emit('vision', data);
  } });
  voice.setAutopilotPulse?.(() => vision.captureNow());
  // A stop halts input in flight, never a later frame. A voice "stop" keeps the lease and the
  // socket, so resume watching once it settles: the model must not act on a stale picture.
  orchestrator.onEmergencyStop = () => {
    if (!disposed && lock.status().locked) {
      flushReply();
      trace({ kind: 'system', title: 'Emergency stop' });
    }
    stopAutopilot('emergency_stop'); vision.stop();
  };
  orchestrator.onEmergencyStopped = () => { if (!disposed) vision.start(lock.status()); };
  // A video frame takes the desktop mutex for a moment. That is not a running desktop task.
  const desktopBusy = () => {
    const { locked, holder } = orchestrator.mutex.status();
    return locked && holder?.goal !== 'Vision stream frame' ? { locked, acquiredAt: holder?.acquiredAt } : { locked: false };
  };
  // Preserve finalized commands across a short EventSource reconnect, never across leases.
  const pending = [];
  // Realtime replies spoken through MiMo outside conversation mode: one narrator turn per
  // response. The main-brain tap in index.js owns MiMo in conversation mode.
  let voiceNarration = null;
  const stopNarration = () => {
    const turn = voiceNarration;
    voiceNarration = null;
    turn?.abort();
  };
  let background = 'idle';
  // A stale "running" badge must not survive the socket or the lease that ran the task.
  const resetBackground = () => {
    if (background === 'idle') return;
    background = 'idle';
    emit('main_brain_bg', { type: 'main_brain_bg', at: Date.now(), state: 'idle', status: 'interrupted' });
  };
  const unsubscribe = voice.subscribe(e => {
    if (lock.status().locked) {
      if (e.type === 'transcript' && e.role === 'assistant' && typeof e.text === 'string') {
        if (recording) assistant += e.text;
      }
      if (e.type === 'transcript' && e.role === 'user' && e.final) trace({ kind: 'transcript', role: 'user', text: e.text });
      if (['response_done', 'barge_in', 'error'].includes(e.type) || (e.type === 'state' && ['idle', 'error'].includes(e.state))) flushReply();
      if (e.type === 'autopilot') trace({ kind: 'autopilot', title: e.active ? (e.step ? 'Step' : 'Started') : 'Stopped',
        text: e.reason || e.goal || e.summary, detail: e });
      // The request and the full reply are recorded once by the main-brain bridge; keep only the lifecycle here.
      if (e.type === 'main_brain_bg') trace({ kind: 'main_brain', title: 'Background ' + e.state, text: e.status || e.state, detail: { state: e.state, status: e.status } });
      if (['notice', 'error', 'state', 'barge_in'].includes(e.type)) trace({ kind: 'system', title: e.type, text: e.text || e.message || e.state, detail: e });
      // Upstream voice errors, recoverable notices and failed stops reach the console as action lines.
      if (e.type === 'action' && typeof e.text === 'string' && VOICE_NOTICE.test(e.text)) trace({ kind: 'system', title: 'Voice notice', text: e.text });
    }
    if (e.type === 'autopilot') autopilot = e;
    if (e.type === 'main_brain_bg') background = e.state === 'running' ? 'running' : 'idle';
    if (e.type === 'error' || (e.type === 'state' && ['idle', 'error'].includes(e.state))) {
      stopAutopilot('voice_stop');
      vision.stop();
      stopNarration();
      resetBackground();
    }
    if (e.type === 'barge_in') {
      voiceNarration = null;
      narrator.cancel();
    }
    if (e.type === 'transcript' && e.role === 'assistant' && typeof e.text === 'string' && e.text && !e.muted) {
      const current = lock.status();
      if (current.locked && !current.paused && current.speechOutputMode === 'mimo' && current.routeMode !== 'conversation') {
        // A cancel() (barge-in, pause, emergency stop) kills the open turn: never push into it.
        if (!voiceNarration?.active) voiceNarration = narrator.begin(current.sessionId, emit);
        voiceNarration.push(e.text);
      }
    }
    if (e.type === 'response_done') {
      const turn = voiceNarration;
      voiceNarration = null;
      // A cancelled or failed reply must not flush its unfinished tail.
      if (turn?.active) {
        if (e.status === 'completed') void turn.finish();
        else turn.abort();
      }
      return;
    }
    if (e.type === 'user_utterance') {
      const current = lock.status();
      if (!current.locked || current.paused || current.routeMode !== 'conversation' || current.sessionId !== e.sessionId) return;
      if (![...streams.values()].some(s => lock.owns(s.tabId))) {
        pending.push(e);
        if (pending.length > 20) pending.shift();
        return;
      }
    }
    emit(e.type === 'user_utterance' ? 'utterance' : e.type, e);
  });
  lock.subscribe((value, old) => {
    if (value.locked && !old.locked) {
      recording = configStore.get().recorder?.enabled !== false;
      recorder.openSession(value);
    }
    if (!value.locked || value.paused || value.routeMode !== old.routeMode) pending.length = 0;
    const changed = ['routeMode', 'speechOutputMode', 'inputMode', 'bargeInMode', 'silenceMs'].some(k => value[k] !== old[k]);
    if (old.locked && (value.paused || !value.locked || changed)) flushReply();
    if (value.locked) {
      const title = !old.locked ? 'Lock acquired' : value.paused !== old.paused ? (value.paused ? 'Paused' : 'Resumed') : 'Mode changed';
      const { routeMode, speechOutputMode, inputMode, visionTargeting } = value;
      trace({ kind: 'system', title, text: routeMode, detail: { routeMode, speechOutputMode, inputMode, visionTargeting } });
    }
    if (value.paused || !value.locked || changed) {
      stopAutopilot(value.paused ? 'paused' : !value.locked ? 'released' : 'route_changed');
      vision.stop();
      mainBrain.cancel();
      stopNarration();
      resetBackground();
      voiceEpoch++;
      voiceTurn = Promise.resolve();
    }
    if (old.locked && (changed || !value.locked)) {
      narrator.cancel();
      if (value.locked) void voice.stop();
    }
    if (vision.status().active && (value.videoFps !== old.videoFps || value.videoMaxSize.some((v, i) => v !== old.videoMaxSize[i]))) {
      vision.start(value);
    }
    if (!value.locked) recorder.closeSession('Lock released');
    emit('lock');
  });
  orchestrator.onDesktop = data => emit('desktop', data);
  const unavailable = code => ({ ok: false, status: 501, code });
  function acquire(input) {
    const desktop = orchestrator.mutex.status();
    if (creating || (desktop.locked && desktop.holder?.ownerId !== input.sessionId)) return lock.conflict();
    if (!text(input.tabId) || !text(input.sessionId)) throw new Error('Missing binding');
    const defaults = lock.status().locked ? {} : configStore.get().voice;
    return lock.acquire({ ...defaults, ...(input.routeMode && input.routeMode !== defaults.routeMode && !lock.status().locked &&
      { speechOutputMode: defaultMouth(input.routeMode) }), ...input, sessionTitle: text(input.sessionTitle) ? input.sessionTitle : null });
  }
  async function create(input) {
    if (creating || lock.status().locked || orchestrator.mutex.status().locked) return lock.conflict();
    if (!text(input.tabId)) throw new Error('Missing tab');
    const controller = service('sessionController');
    if (!controller?.create) return unavailable('session_create_unavailable');
    const ticket = creating = ++generation;
    try {
      const cfg = configStore.get().mainBrain;
      if (input.workspaceId && !text(input.workspaceId)) throw new Error('Invalid lock options');
      const spaces = await workspaces();
      const norm = p => process.platform === 'win32' ? p.replace(/[\\/]+$/, '').toLowerCase() : p.replace(/\/+$/, '');
      const matched = cfg.cwd ? spaces.find(w => w.path && norm(w.path) === norm(cfg.cwd))?.id : '';
      const workspaceId = input.workspaceId || matched || (!cfg.cwd && (cfg.workspaceId || spaces[0]?.id));
      if (disposed || ticket !== generation) return lock.conflict();
      const result = await controller.create(workspaceId ? { workspaceId } : { cwd: cfg.cwd || process.cwd() });
      if (disposed || ticket !== generation) return lock.conflict();
      const sessionId = result?.sessionId ?? result?.id ?? result;
      let sessionTitle = result?.title, modelFailed = false, renameFailed = false;
      if (cfg.provider && cfg.model && typeof controller.selectModel === 'function') {
        try {
          const selection = await controller.selectModel({ sessionId, provider: cfg.provider, model: cfg.model,
            ...(cfg.reasoningEffort && { reasoningEffort: cfg.reasoningEffort }) });
          modelFailed = selection?.ok === false;
        } catch { modelFailed = true; }
        if (disposed || ticket !== generation) return lock.conflict();
      }
      if (cfg.sessionTitle && typeof controller.rename === 'function') {
        try {
          const renamed = await controller.rename({ sessionId, title: cfg.sessionTitle });
          renameFailed = renamed?.ok === false;
          if (!renameFailed) sessionTitle = cfg.sessionTitle;
        } catch { renameFailed = true; }
        if (disposed || ticket !== generation) return lock.conflict();
      }
      creating = null;
      const binding = acquire({ ...input, sessionId, sessionTitle });
      if (binding.ok && modelFailed) emit('action', { text: 'main_brain: model unavailable; using DSH default' });
      if (binding.ok && renameFailed) emit('action', { text: 'main_brain: using DSH default title' });
      return { ...binding, sessionId };
    } finally { if (creating === ticket) creating = null; }
  }
  async function dispatch({ sessionId, tabId, text: value }) {
    const current = lock.status();
    if (!lock.owns(tabId) || current.paused || sessionId !== current.sessionId || current.routeMode !== 'conversation') return lock.conflict();
    if (typeof value !== 'string' || !value.trim()) throw new Error('Missing text');
    return queuePrompt(current, value, () => current === lock.status());
  }
  async function queuePrompt(current, value, active, signal) {
    const { sessionId } = current;
    const controller = service('sessionController');
    if (typeof controller?.prompt === 'function') {
      // DSH 0.3 SessionController.prompt(request, signal) unconditionally calls signal.throwIfAborted().
      const result = await controller.prompt(
        { sessionId, requestId: randomUUID(), mode: 'queue', content: [{ type: 'text', text: value }] },
        signal ?? new AbortController().signal,
      );
      return result?.ok === false ? unavailable('session_dispatch_unavailable') : undefined;
    }
    const resolved = await controller?.resolveAgent?.(sessionId) ?? await service('sessions')?.get?.(sessionId);
    const agent = resolved?.agent ?? resolved;
    if (!active()) return lock.conflict();
    let result;
    if (typeof agent?.send === 'function') result = await agent.send(value);
    else if (typeof agent?.prompt === 'function') result = await agent.prompt([{ type: 'text', text: value }], 'queue');
    else if (current.routeMode === 'conversation' && typeof agent?.steer === 'function') result = await agent.steer(value);
    else {
      const owner = [...streams.values()].find(s => lock.owns(s.tabId));
      if (!owner || !['realtime_butler', 'vision_stream'].includes(current.routeMode)) return unavailable('session_dispatch_unavailable');
      owner.push('main_brain_dispatch', { sessionId, lockedAt: current.lockedAt, request: value });
    }
    if (result?.ok === false) return unavailable('session_dispatch_unavailable');
  }
  // Serialize voice sessions: a restart after a live lock/options switch must stop the previous
  // session first, and two overlapping starts must never race into "Session already active".
  let voiceTurn = Promise.resolve();
  let voiceEpoch = 0;
  function startVoice() {
    const epoch = voiceEpoch;
    const run = voiceTurn.then(async () => {
      if (epoch !== voiceEpoch) return lock.conflict();
      vision.stop();
      if (voice.status().state !== 'idle') await voice.stop();
      const current = lock.status();
      if (epoch !== voiceEpoch || !current.locked || current.paused) return lock.conflict();
      if (current.routeMode === 'escort_only') return {};
      await voice.start(current);
      // The old socket was already stopped by the lock listener. A late completion
      // must never close the replacement session.
      if (epoch !== voiceEpoch) return lock.conflict();
      if (current.routeMode === 'vision_stream') vision.start(lock.status());
    });
    voiceTurn = run.catch(() => {});
    return run;
  }
  const settings = () => {
    const config = configStore.get();
    delete config.voice.workspaceId;
    if (config.voice.proxyUrl) {
      try { config.voice.proxyUrl = proxyAddress(config.voice.proxyUrl).origin; }
      catch { config.voice.proxyUrl = ''; }
    }
    return {
      config,
      recorderDir: resolveRecorderDir(config.recorder?.dir, dshHome),
      mimoCredential: mimoCredentialStatus(mimo),
      voiceCredentialStatus: voice.credentialStatus(),
      ...(typeof voice.credentialStatuses === 'function' ? { voiceCredentials: voice.credentialStatuses() } : {}),
    };
  };
  function inputPolicy() {
    const { kind, fallbackMode } = configStore.get().actuator;
    return { kind, fallbackMode };
  }
  function events({ tabId }, res, legacy = false) {
    if (!legacy && !text(tabId)) throw new Error('Missing tab');
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    res.write('retry: 3000\n\n');
    const push = (name, data) => {
      if (res.writableLength > 4_000_000) return res.destroy();
      if (res.destroyed || res.writableEnded || (legacy && name !== 'state')) return;
      res.write((legacy ? '' : 'event: ' + name + '\n') + 'data: ' + JSON.stringify(data) + '\n\n');
    };
    streams.set(res, { tabId, push });
    const disconnect = lock.connect(tabId);
    let closed = false;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      disconnect();
      streams.delete(res);
    };
    const timer = setInterval(() => {
      try { if (!res.destroyed && !res.writableEnded) res.write(': ping\n\n'); else cleanup(); }
      catch { cleanup(); }
    }, 5000);
    res.once('close', cleanup);
    push('lock', visible(tabId));
    push('actuator', inputPolicy());
    push('state', { type: 'state', state: voice.status().state });
    if (lock.owns(tabId)) push('main_brain_bg', { state: background });
    if (lock.owns(tabId)) push('autopilot', autopilot);
    push('vision', vision.status());
    push('desktop', { running: desktopBusy().locked });
    if (lock.owns(tabId)) for (const item of pending.splice(0)) push('utterance', item);
  }
  async function diagnostic(read, fallback) {
    const signal = AbortSignal.timeout(2000);
    try {
      return await Promise.race([
        read(signal),
        new Promise(resolve => signal.addEventListener('abort', () => resolve(fallback), { once: true })),
      ]) ?? fallback;
    } catch { return fallback; }
  }
  async function workspaces() {
    const rows = await diagnostic(() => service('workspaceRegistry')?.list?.(), []);
    // DSH 0.3 WorkspaceEntity exposes getters `title` and `path` (no `name` property).
    return Array.isArray(rows) ? rows.filter(row => text(row?.id)).map(row => {
      const path = text(row.path) ? row.path : '';
      const label = text(row.title) ? row.title : text(row.name) ? row.name : path || row.id;
      return { id: row.id, name: label, path };
    }) : [];
  }
  async function monitors() {
    const value = await diagnostic(signal => orchestrator.actuator.listMonitors?.(signal), []);
    return Array.isArray(value) ? value : [];
  }
  const routes = {
    logs: { GET: input => {
      // Whitespace-only filters list sessions instead of matching every entry.
      const query = { ...input };
      for (const key of LOG_FILTERS) query[key] = typeof input[key] === 'string' ? input[key].trim() : '';
      return LOG_FILTERS.some(key => query[key]) ? recorder.search(query) : recorder.list(query);
    } },
    'logs/read': { GET: ({ id, format, offset, limit }) => {
      if (format !== 'md') return recorder.read(id, { offset, limit });
      const markdown = recorder.readMarkdown(id);
      return { id, markdown, mdPath: recorder.read(id, { limit: 1 }).mdPath };
    } },
    monitors: { GET: async () => ({ monitors: await monitors() }) },
    config: {
      GET: async () => {
        const [models, screens, spaces] = await Promise.all([catalog(ctx), monitors(), workspaces()]);
        return { ...settings(), ...models, monitors: screens, workspaces: spaces };
      },
      POST: ({ dashscopeApiKey, geminiApiKey, mimoApiKey, tabId, ...input }) => {
        const patch = input.config ?? input;
        if (!validate(patch)) throw new Error('Invalid settings');
        if (patch.actuator && !lock.canConfigureActuator(tabId)) return lock.conflict();
        const base = patch.voice?.mimoBaseUrl;
        if (base && new URL(base).origin !== 'https://api.xiaomimimo.com' && base !== configStore.get().voice.mimoBaseUrl && !text(mimoApiKey)) throw new Error('Re-enter key for custom endpoint');
        const keys = Object.entries({ dashscopeApiKey, geminiApiKey, mimoApiKey }).filter(([, key]) => key !== undefined && key !== '');
        // Validate every key before writing any, so one bad key never leaves a partial save.
        if (keys.some(([, key]) => typeof key !== 'string' || !/^[!-~]{1,512}$/.test(key))) throw new Error('Invalid API key');
        for (const [name, key] of keys) saveKey(dshHome, key, name);
        updateConfig(patch);
        if (patch.actuator) {
          orchestrator.actuator.configure?.(configStore.get().actuator);
          emit('actuator', inputPolicy());
        }
        return settings();
      },
    },
    status: { GET: async ({ tabId }) => {
      const { actuator } = orchestrator;
      const kind = actuator.kind ?? configStore.get().actuator.kind;
      // Settings polls this every few seconds: never cold-spawn an idle worker just to report the cursor.
      const state = kind === 'dual-monitor' && actuator.running ? await diagnostic(signal => actuator.status?.(signal), {}) : {};
      return { lock: visible(tabId), vision: vision.status(), mimoCredential: mimoCredentialStatus(mimo), mutex: desktopBusy(), actuator: { running: !!actuator.running, kind, fallbackMode: inputPolicy().fallbackMode, pausedByCursor: !!state.pausedByCursor },
        uia: { enabled: configStore.get().uia.enabled, supported: process.platform === 'win32' }, voice: { state: voice.status().state } };
    } },
    events: { GET: events },
    'lock/acquire': { POST: acquire },
    'lock/create-and-acquire': { POST: create },
    'lock/pause': { POST: async ({ tabId, force }) => {
      const result = await lock.pause({ tabId, force: force === true });
      return { ...result, lock: visible(tabId) };
    } },
    'lock/resume': { POST: async ({ tabId }) => {
      const result = await lock.resume({ tabId });
      if (result?.ok) await Promise.resolve(orchestrator.resume?.()).catch(() => {});
      return result;
    } },
    'lock/release': { POST: ({ tabId }) => lock.release({ tabId }) },
    'lock/options': { POST: input => lock.updateOptions(input) },
    'session/dispatch': { POST: dispatch },
    'autopilot/stop': { POST: () => { stopAutopilot('user_stop'); return { autopilot }; } },
    'voice/start': { POST: startVoice },
    'voice/stop': { POST: () => {
      voiceEpoch++;
      voiceTurn = Promise.resolve();
      vision.stop();
      flushReply();
      return voice.stop();
    } },
    'voice/test': { POST: () => voice.testConnection() },
    'voice/events': { GET: (_, res) => events({}, res, true) },
    'voice/commit': { POST: () => lock.status().inputMode === 'hold' ? voice.commit() : lock.conflict() },
    'voice/clear': { POST: () => lock.status().inputMode === 'hold' ? voice.clear() : lock.conflict() },
    'voice/audio': { POST: ({ audio }) => {
      if (typeof audio !== 'string' || !audio || audio.length % 4 || !/^[a-z0-9+/]+={0,2}$/i.test(audio) || Buffer.byteLength(audio, 'base64') % 2) throw new Error('Invalid audio');
      voice.audio(audio);
    } },
    'voice/text': { POST: ({ text: value }) => {
      if (!text(value)) throw new Error('Invalid text');
      voice.speak(value);
      trace({ kind: 'transcript', role: 'user', text: value });
    } },
    'emergency-stop': { POST: () => { generation++; creating = null; trace({ kind: 'system', title: 'Emergency stop' }); return lock.release({ force: true }); } },
  };
  function mount(scope) {
    const server = scope.webServer ?? scope.get('webServer');
    for (const [path, methods] of Object.entries(routes)) {
      const register = () => server.register({ kind: 'exact', path: `/skywing/api/${path}`, async handler(req, res) {
        const reject = code => json(res, code, { ok: false });
        if (disposed || !admit(ctx, server, req)) return reject(403);
        if (!Object.hasOwn(methods, req.method)) return reject(405);
        try {
          const query = new URL(req.url, 'http://localhost').searchParams;
          const input = req.method === 'POST' && path !== 'emergency-stop' ? await body(req, path === 'voice/audio') : {};
          if (path === 'logs' || path === 'logs/read') {
            for (const key of ['q', 'kind', 'sessionId', 'from', 'to', 'id', 'format', 'offset', 'limit']) {
              if (query.has(key)) input[key] = query.get(key);
            }
          }
          if (query.has('tabId')) input.tabId = query.get('tabId');
          if (disposed) return reject(403);
          const current = lock.status();
          // The handshake test is read-only: allowed unlocked, paused or by the owner, and refused
          // only while another tab actively holds the microphone.
          const testBlocked = path === 'voice/test' && current.locked && !current.paused && !lock.owns(input.tabId);
          const protectedRoute = path === 'autopilot/stop' || path.startsWith('voice/') && req.method === 'POST' && path !== 'voice/test';
          const stale = query.has('lease') && Number(query.get('lease')) !== current.lockedAt;
          if (testBlocked || (protectedRoute && (!lock.owns(input.tabId) || current.paused)) || (stale && path !== 'emergency-stop')) {
            return json(res, 409, { ok: false, code: 'locked_by_other', lock: visible(input.tabId) });
          }
          const output = await methods[req.method](input, res);
          if (output?.ok === false) return json(res, output.status || 400, { ...output, lock: visible(input.tabId) });
          if (!res.headersSent) json(res, 200, { ok: true, ...output });
        } catch (error) {
          if (res.headersSent) return res.end();
          const message = safeError(error);
          json(res, 400, { ok: false, ...(message && { error: message }) });
        }
      } });
      if (scope.effect) scope.effect(register);
      else unregister.push(register());
    }
  }
  if (ctx.inject && (ctx.fiber || ctx.get || ctx.webServer)) ctx.inject(['webServer'], mount);
  else if (ctx.webServer || ctx.get?.('webServer')) mount(ctx);
  function close() {
    disposed = true;
    stopAutopilot('disposed');
    voice.setAutopilotPulse?.(undefined);
    vision.stop();
    unsubscribe();
    flushReply();
    voice.setRecorderTrace?.(undefined);
    orchestrator.onTrace = previousTrace;
    narrator.cancel();
    if (lock.status().locked) void lock.release({ force: true }).catch(() => {});
    recorder.closeSession('Disposed');
    for (const res of streams.keys()) res.end();
    for (const off of unregister.splice(0)) off?.();
  }
  return Object.assign(close, { lock, narrator, emit, mainBrain, recorder, updateConfig, trace });
}
