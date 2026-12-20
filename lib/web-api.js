import { saveKey } from './voice-dashscope.js';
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
    return !connection.requestRejection(new Request(`http://${host}${req.url}`, { method: req.method, headers: req.headers }));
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

function record(x) { return x && typeof x === 'object' && !Array.isArray(x); }
const text = x => typeof x === 'string' && !!x.trim() && x.length <= 512 && !/[\x00-\x1f]/.test(x);
const choice = (...options) => x => options.includes(x);
const count = max => x => Number.isInteger(x) && x >= 1 && x <= max;
const bool = choice(true, false);
const fields = {
  subBrain: { provider: text, model: text, reasoningEffort: choice('none', 'low', 'medium', 'high'),
    maxBatchActions: count(10), defaultMaxSteps: count(50) },
  uia: { enabled: bool }, safety: { mode: choice('tiered', 'step-confirm', 'unrestricted') },
  actuator: { defaultMonitorId: x => x == null || x === '' || text(x),
    binaryPath: x => text(x) && /^[a-z]:[\\/].*[\\/]?deskdive\.exe$/i.test(x) && /[\\/]deskdive\.exe$/i.test(x) },
  voice: { kind: choice('dashscope-qwen-omni-realtime', 'gemini-live'),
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

export function registerWebApi(ctx, { dshHome, configStore, orchestrator, voice }) {
  const streams = new Set(), unregister = [];
  let disposed = false;
  const settings = () => {
    const config = configStore.get();
    delete config.voice.workspaceId;
    if (config.voice.proxyUrl) {
      try { config.voice.proxyUrl = proxyAddress(config.voice.proxyUrl).origin; }
      catch { config.voice.proxyUrl = ''; }
    }
    return {
      config,
      voiceCredentialStatus: voice.credentialStatus(),
      ...(typeof voice.credentialStatuses === 'function' ? { voiceCredentials: voice.credentialStatuses() } : {}),
    };
  };
  function events(res) {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store, no-transform', 'x-accel-buffering': 'no' });
    const push = e => {
      if (res.writableLength > 1_000_000) return res.destroy();
      res.write(`data: ${JSON.stringify(e)}\n\n`);
    };
    streams.add(res);
    const unsubscribe = voice.subscribe(push);
    const timer = setInterval(() => res.write(': ping\n\n'), 15000);
    res.once('close', () => { clearInterval(timer); unsubscribe(); streams.delete(res); });
    push({ type: 'state', state: voice.status().state });
  }
  const routes = {
    config: {
      GET: async () => ({ ...settings(), ...await catalog(ctx) }),
      POST: ({ dashscopeApiKey, geminiApiKey, ...input }) => {
        const patch = input.config ?? input;
        if (!validate(patch)) throw new Error('Invalid settings');
        if (typeof dashscopeApiKey === 'string' && dashscopeApiKey.length > 0) saveKey(dshHome, dashscopeApiKey, 'dashscopeApiKey');
        if (typeof geminiApiKey === 'string' && geminiApiKey.length > 0) saveKey(dshHome, geminiApiKey, 'geminiApiKey');
        configStore.update(patch);
        return settings();
      },
    },
    status: { GET: () => {
      const { locked, holder } = orchestrator.mutex.status();
      return { mutex: { locked, acquiredAt: holder?.acquiredAt }, actuator: { running: !!orchestrator.actuator.running },
        uia: { enabled: configStore.get().uia.enabled, supported: process.platform === 'win32' }, voice: voice.status() };
    } },
    'voice/start': { POST: () => voice.start() },
    'voice/stop': { POST: () => voice.stop() },
    'voice/test': { POST: () => voice.testConnection() },
    'voice/events': { GET: (_, res) => events(res) },
    'voice/audio': { POST: ({ audio }) => {
      if (typeof audio !== 'string' || !audio || audio.length % 4 || !/^[a-z0-9+/]+={0,2}$/i.test(audio) || Buffer.byteLength(audio, 'base64') % 2) throw new Error('Invalid audio');
      voice.audio(audio);
    } },
    'voice/text': { POST: ({ text: value }) => { if (!text(value)) throw new Error('Invalid text'); voice.speak(value); } },
    'emergency-stop': { POST: async () => { await Promise.all([orchestrator.emergencyStop(), voice.stop()]); } },
  };
  function mount(scope) {
    const server = scope.webServer ?? scope.get('webServer');
    for (const [path, methods] of Object.entries(routes)) {
      const register = () => server.register({ kind: 'exact', path: `/skywing/api/${path}`, async handler(req, res) {
        const reject = code => json(res, code, { ok: false });
        if (disposed || !admit(ctx, server, req)) return reject(403);
        if (!Object.hasOwn(methods, req.method)) return reject(405);
        try {
          const input = req.method === 'POST' ? await body(req, path === 'voice/audio') : {};
          if (disposed) return reject(403);
          const output = await methods[req.method](input, res);
          if (!res.headersSent) json(res, 200, { ok: true, ...output });
        } catch { if (res.headersSent) res.end(); else reject(400); }
      } });
      if (scope.effect) scope.effect(register);
      else unregister.push(register());
    }
  }
  if (ctx.inject && (ctx.fiber || ctx.get || ctx.webServer)) ctx.inject(['webServer'], mount);
  else if (ctx.webServer || ctx.get?.('webServer')) mount(ctx);
  return () => {
    disposed = true;
    for (const res of streams) res.end();
    for (const off of unregister.splice(0)) off?.();
  };
}
