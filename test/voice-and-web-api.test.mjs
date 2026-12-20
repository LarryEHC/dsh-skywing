import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { frame, decoder, connect, tunnel } from '../lib/realtime-socket.js';
import { DashScopeRealtimeVoice, saveKey } from '../lib/voice-dashscope.js';
import { createConfigStore } from '../lib/config.js';
import { registerWebApi } from '../lib/web-api.js';
import { DesktopTaskOrchestrator } from '../lib/orchestrator.js';

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'skywing-m2-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return { dshHome: home, home, toml: join(home, 'test.toml'), env: { DASHSCOPE_API_KEY: randomUUID(), GEMINI_API_KEY: randomUUID() } };
}
async function serve(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${server.address().port}`;
}
function inbox() {
  const items = [], waits = [];
  return {
    add(item) { if (waits.length) waits.shift()(item); else items.push(item); },
    next() { return items.length ? Promise.resolve(items.shift()) : new Promise(resolve => waits.push(resolve)); },
  };
}

for (const length of [0, 125, 126, 65535, 65536, 100000]) {
  test(`masked binary RFC 6455 round trip ${length}`, () => {
    const data = Buffer.alloc(length, 123), encoded = frame(2, data);
    const values = [], parse = decoder((op, bytes) => values.push({ op, bytes }), true);
    for (let i = 0; i < encoded.length; i += 700) parse(encoded.subarray(i, i + 700));
    assert.deepEqual(values, [{ op: 2, bytes: data }]);
  });
}
test('fragmentation with intervening controls, close, malformed frames', () => {
  const values = [], parse = decoder((op, data) => values.push([op, data.toString()]));
  parse(Buffer.concat([frame(1, 'he', false, false), frame(9, 'p', false), frame(10, 'q', false), frame(0, 'llo', false), frame(8, '', false)]));
  assert.deepEqual(values, [[9, 'p'], [10, 'q'], [1, 'hello'], [8, '']]);
  for (const bad of [frame(1, 'masked'), frame(0, '', false), frame(9, '', false, false), frame(8, 'x', false), frame(1, [255], false)]) {
    assert.throws(() => decoder(() => {})(bad), /Invalid WebSocket frame/);
  }
});

test('local 101, session negotiation, audio, interruptions, safe tool outputs and stop', { timeout: 6000 }, async t => {
  const opts = fixture(t), server = createServer(), messages = inbox(), events = [], started = inbox();
  let peer, stopped = 0, authorized = false;
  server.on('upgrade', (req, socket) => {
    peer = socket;
    authorized = req.headers.authorization === `Bearer ${opts.env.DASHSCOPE_API_KEY}`;
    const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.on('data', decoder((op, data) => {
      if (op === 8) { socket.end(frame(8, data, false)); messages.add('closed'); }
      else messages.add(op === 10 ? 'pong' : JSON.parse(data));
    }, true));
  });
  const url = await serve(t, server);
  const orchestrator = {
    actuator: { stop() { stopped++; } },
    async runTask(args) {
      started.add(args);
      if (args.goal === 'pause') return { status: 'needs_confirmation', pendingConfirmation: { reason: 'Review locally' } };
      await once(args.signal, 'abort'); return { status: 'interrupted' };
    },
    async observeOnce() { return { activeWindow: { app: 'Demo' }, controls: [{ name: 'File' }], image: 'NOT_SHARED' }; },
  };
  const voice = new DashScopeRealtimeVoice({ ...opts, orchestrator, config: { routeMode: 'direct_subbrain', speechOutputMode: 'realtime' }, connect: (_, key, handlers) => connect(url.replace('http:', 'ws:'), key, handlers) });
  t.after(() => { voice.stop(); peer?.destroy(); });
  voice.subscribe(e => events.push(e));
  await voice.start();
  assert.ok(authorized);
  const update = await messages.next();
  assert.equal(update.type, 'session.update');
  assert.equal(update.session.tools.length, 3);
  assert.equal(update.session.turn_detection.type, 'server_vad');
  voice.audio('AAA=');
  assert.deepEqual(await messages.next(), { type: 'input_audio_buffer.append', audio: 'AAA=' });
  const send = event => peer.write(frame(1, JSON.stringify(event), false));
  send({ type: 'response.audio.delta', delta: 'AAA=', response_id: 'a' });
  send({ type: 'input_audio_buffer.speech_started' });
  send({ type: 'response.audio.delta', delta: 'AAA=', response_id: 'a' });
  send({ type: 'response.text.delta', delta: opts.env.DASHSCOPE_API_KEY });
  peer.write(frame(9, 'hi', false));
  assert.equal(await messages.next(), 'pong');
  assert.equal(events.filter(e => e.type === 'audio_delta').length, 1);
  assert.ok(events.some(e => e.type === 'barge_in'));
  assert.ok(!JSON.stringify(voice.status()).includes(opts.env.DASHSCOPE_API_KEY));
  const invoke = (name, call_id, goal) => send({ type: 'response.function_call_arguments.done', call_id, name, arguments: JSON.stringify({ goal }) });
  invoke('run_desktop_task', 'one', 'pause');
  assert.equal((await started.next()).ownerId, 'skywing-voice');
  assert.equal(JSON.parse((await messages.next()).item.output).reason, 'Review locally');
  assert.equal((await messages.next()).type, 'response.create');
  invoke('observe_desktop', 'two');
  const output = (await messages.next()).item.output;
  assert.match(output, /File/); assert.doesNotMatch(output, /NOT_SHARED/);
  await messages.next();
  invoke('run_desktop_task', 'three', 'long');
  const args = await started.next();
  invoke('stop_desktop_task', 'four');
  const replies = await Promise.all(Array.from({ length: 4 }, () => messages.next()));
  assert.equal(stopped, 1); assert.ok(args.signal.aborted);
  assert.ok(replies.some(r => r.item?.call_id === 'four'));
  await voice.stop(); assert.equal(await messages.next(), 'closed');
});

test('credential priority, private persistence and endpoint selection', async t => {
  const opts = fixture(t), config = {}, desk = randomUUID(), stored = randomUUID(), id = randomUUID();
  let used, target;
  const voice = new DashScopeRealtimeVoice({ ...opts, config, connect: (url, key) => { used = key; target = url; return { close() {} }; } });
  assert.equal(voice.credentialStatus().source, 'env');
  await voice.testConnection(); assert.ok(used === opts.env.DASHSCOPE_API_KEY);
  const dir = join(opts.home, '.config', 'deskdive'); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'env'), `dashscope=${desk}\n`);
  writeFileSync(opts.toml, `workspace_id = "${id}"`);
  assert.equal(voice.credentialStatus().source, 'deskdive');
  await voice.testConnection(); assert.ok(used === desk && target.includes(`${id}.cn-beijing.`));
  saveKey(opts.dshHome, stored);
  saveKey(opts.dshHome, randomUUID(), 'geminiApiKey');
  assert.equal(voice.credentialStatus().source, 'secrets');
  config.region = 'singapore'; config.workspaceId = randomUUID();
  await voice.testConnection(); assert.ok(used === stored && target.includes(`${config.workspaceId}.ap-southeast-1.`));
  config.model = 'qwen3.5-omni-flash-realtime';
  await voice.testConnection(); assert.ok(target.startsWith('wss://dashscope.aliyuncs.com/'));
});

test('Gemini setup, gated PCM, text, transcription, tool response and hot switch', async t => {
  const opts = fixture(t), config = { routeMode: 'direct_subbrain', speechOutputMode: 'realtime', kind: 'gemini-live', model: 'gemini-4-live', proxyUrl: 'http://127.0.0.1:1' };
  const sent = [], events = [];
  let receive, google = false;
  const voice = new DashScopeRealtimeVoice({ ...opts, config, orchestrator: { async runTask() { return { status: 'done' }; } },
    connect: (url, key, handlers) => {
      google = url.endsWith('BidiGenerateContent') && handlers.google && handlers.proxy === config.proxyUrl && key === opts.env.GEMINI_API_KEY;
      receive = event => handlers.message(JSON.stringify(event));
      return { send: x => sent.push(x), close() {} };
    } });
  voice.subscribe(e => events.push(e));
  await voice.start(); assert.ok(google);
  assert.equal(sent[0].setup.tools[0].functionDeclarations.length, 3);
  voice.audio('AAA='); assert.equal(sent.length, 1);
  receive({ setupComplete: {} }); assert.equal(sent[1].realtimeInput.audio.mimeType, 'audio/pcm;rate=16000');
  voice.speak('hello'); assert.equal(sent[2].realtimeInput.text, 'hello');
  receive({ serverContent: { modelTurn: { parts: [{ inlineData: { data: 'AAA=' } }] }, inputTranscription: { text: 'hey' } } });
  receive({ serverContent: { interrupted: true } });
  receive({ toolCall: { functionCalls: [{ id: 'a', name: 'run_desktop_task', args: { goal: 'Read' } }] } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sent[3].toolResponse.functionResponses[0].response.status, 'done');
  for (const type of ['transcript', 'barge_in', 'audio_delta']) assert.ok(events.some(e => e.type === type));
  await voice.stop(); config.kind = 'dashscope-qwen-omni-realtime'; config.model = 'qwen3.8-omni-flash-realtime';
  await voice.start(); assert.equal(sent.at(-1).type, 'session.update'); assert.ok(!google); await voice.stop();
});

test('HTTP CONNECT targets only requested TLS authority; failures never fall back', async t => {
  const server = createServer();
  let request;
  server.on('connect', (req, socket) => {
    request = req;
    socket.end(req.url === 'example.invalid:443' ? 'HTTP/1.1 200 OK\r\n\r\n' : 'HTTP/1.1 403 Forbidden\r\n\r\n');
  });
  const proxy = await serve(t, server);
  const socket = await tunnel(proxy, 'example.invalid');
  assert.equal(request.headers.host, 'example.invalid:443'); assert.ok(!request.headers.authorization); socket.destroy();
  await assert.rejects(tunnel(proxy, 'other.invalid'), /CONNECT failed/);
});

test('authenticated web API: real HTTP hot update, discovery, redaction, SSE and emergency stop', { timeout: 8000 }, async t => {
  const opts = fixture(t), server = createServer(), handlers = new Map(), origin = await serve(t, server);
  const configStore = createConfigStore({ ...opts, rowConfig: { subBrainProvider: { value: 'default' } } });
  const secret = randomUUID(), workspaceId = randomUUID();
  const ctx = {
    get(name) {
      if (name === 'connection') return { requestRejection: request => !request.headers.has('x-local') };
      if (name === 'llm') return { listProviders: () => [{ id: 'example', secret }, 'unavailable'],
        listModels: id => { if (id === 'unavailable') throw new Error('offline'); return [{ id: 'vision', name: 'Vision', secret }]; } };
    },
    inject(names, fn) { assert.deepEqual(names, ['webServer']); fn({ webServer: { getOrigin: () => origin,
      register(route) { handlers.set(route.path, route.handler); return () => handlers.delete(route.path); } } }); },
  };
  let stopped = 0, message;
  const started = inbox();
  const orchestrator = new DesktopTaskOrchestrator({ config: () => configStore.get(),
    actuator: { stop() { stopped++; }, async observe({ signal }) { started.add(signal); await once(signal, 'abort'); } } });
  const voice = new DashScopeRealtimeVoice({ ...opts, config: () => configStore.get(), connect: (_, __, handlers) => {
    message = handlers.message; return { send() {}, close() {} };
  } });
  const close = registerWebApi(ctx, { ...opts, configStore, orchestrator, voice }); t.after(close);
  server.on('request', (req, res) => handlers.get(req.url)(req, res));
  const api = (path, body, headers = { 'x-local': 'test' }) => fetch(`${origin}/skywing/api/${path}`, { headers, method: body ? 'POST' : 'GET', body: JSON.stringify(body) });
  assert.equal((await api('config', undefined, {})).status, 403);
  assert.equal((await api('config', {}, { 'x-local': 'test', origin: 'https://example.invalid' })).status, 403);
  assert.equal((await api('config', { subBrain: { maxBatchActions: 15 } })).status, 400);
  const first = await (await api('config')).json();
  assert.deepEqual(first.models, { example: [{ id: 'vision', name: 'Vision' }], unavailable: [] });
  assert.ok(!JSON.stringify(first).includes(secret));
  const posted = await api('config', { dashscopeApiKey: secret, voice: { workspaceId }, subBrain: { provider: 'example' } });
  assert.equal(posted.status, 200);
  assert.ok(!readFileSync(configStore.path, 'utf8').includes(secret));
  assert.equal(configStore.get().subBrain.provider, 'example');
  const stream = await api('voice/events'), reader = stream.body.getReader();
  assert.match(new TextDecoder().decode((await reader.read()).value), /idle/);
  assert.equal((await api('lock/acquire', { sessionId: 's', tabId: 'a' })).status, 200);
  assert.equal((await api('voice/start', { tabId: 'a' })).status, 200);
  assert.match(new TextDecoder().decode((await reader.read()).value), /connecting/);
  await reader.cancel();
  for (let i = 0; i < 40; i++) message(JSON.stringify({ type: 'response.text.delta', delta: secret + workspaceId }));
  assert.equal(voice.status().events.length, 30);
  const task = orchestrator.runTask({ goal: secret, ownerId: 's' });
  const signal = await started.next();
  for (const response of [posted, await api('config'), await api('status')]) {
    const text = await response.text(); assert.ok(!text.includes(secret) && !text.includes(workspaceId));
  }
  assert.equal((await api('emergency-stop', {})).status, 200);
  assert.ok(signal.aborted); assert.equal(stopped, 1); assert.equal((await task).status, 'interrupted');
  assert.equal(voice.status().state, 'idle'); assert.equal(orchestrator.mutex.status().locked, false);
});

test('zero-build DSH client registers Chinese-first bundle and settings slots', () => {
  let plugin;
  const slots = [];
  const window = { __ModuleLoader__: { load({ id, factory }) { assert.equal(id, 'dsh-skywing'); plugin = factory(() => ({ createElement: () => ({}) })); } } };
  runInNewContext(readFileSync(new URL('../client.js', import.meta.url), 'utf8'), { window });
  plugin.apply({ effect: fn => fn(), locale: { register: (_, dict) => assert.deepEqual(Object.keys(dict), ['zh', 'en']), bind: () => () => undefined },
    slots: { inject: (_, fn) => fn(), register: (props, render) => slots.push({ ...props, render }) } });
  assert.equal(slots[0].name, 'plugins.bundle.config'); assert.equal(slots[0].key, 'dsh-skywing');
  assert.equal(slots[0].render({ view: 'summary' }), null);
  assert.equal(slots[1].name, 'settings.section'); assert.equal(slots[1].id, 'skywing'); assert.equal(slots[1].order, 65);
  assert.equal(slots[1].label(), 'Skywing 控屏与语音');
});

test('dashscopeApiKey and geminiApiKey coexist independently and credentialStatuses reports both', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'skywing-dual-cred-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  saveKey(dir, 'fake-dashscope-key', 'dashscopeApiKey');
  saveKey(dir, 'fake-gemini-key', 'geminiApiKey');
  const voice = new DashScopeRealtimeVoice({
    dshHome: dir,
    home: dir,
    env: {},
    toml: join(dir, 'missing.toml'),
    config: () => ({ kind: 'gemini-live', model: 'gemini-4-live' }),
  });
  const both = voice.credentialStatuses();
  assert.equal(both.dashscope.configured, true);
  assert.equal(both.dashscope.source, 'secrets');
  assert.equal(both.gemini.configured, true);
  assert.equal(both.gemini.source, 'secrets');
});

// ---- Full-repo audit regressions --------------------------------------------------------

test('qwen3.8 workspace discovery: DESKDIVE_CONFIG, beside the configured DeskDive, then ~/.config/deskdive', async t => {
  const home = mkdtempSync(join(tmpdir(), 'skywing-workspace-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const profile = (dir, id) => { mkdirSync(dir, { recursive: true }); const path = join(dir, 'qwen38-realtime.toml'); writeFileSync(path, `workspace_id = "${id}"\n`); return path; };
  const urls = [];
  const make = (env, actuator, voice = {}) => new DashScopeRealtimeVoice({ dshHome: home, home, env: { DASHSCOPE_API_KEY: 'k', ...env },
    config: () => ({ voice: { model: 'qwen3.8-omni-flash-realtime', ...voice }, actuator }),
    connect: async url => { urls.push(new URL(url).hostname); return { close() {}, send() {} }; } });
  const host = async voice => { await voice.testConnection(); return urls.at(-1); };

  // Nothing to find: the public endpoint, and no personal default path is consulted.
  assert.equal(make({}).credentialStatus().workspaceIdConfigured, false);
  assert.equal(await host(make({})), 'dashscope.aliyuncs.com');

  profile(join(home, '.config', 'deskdive'), 'ws-home');
  assert.equal(await host(make({})), 'ws-home.cn-beijing.maas.aliyuncs.com');

  const tools = join(home, 'tools', 'deskdive');
  profile(tools, 'ws-beside');
  const actuator = { binaryPath: join(tools, 'deskdive.exe') };
  assert.equal(await host(make({}, actuator)), 'ws-beside.cn-beijing.maas.aliyuncs.com');
  assert.equal(make({}, actuator).credentialStatuses().dashscope.workspaceIdConfigured, true);
  // A relative executable name has no folder worth trusting.
  assert.equal(await host(make({}, { binaryPath: 'deskdive.exe' })), 'ws-home.cn-beijing.maas.aliyuncs.com');

  const explicit = profile(join(home, 'elsewhere'), 'ws-env');
  assert.equal(await host(make({ DESKDIVE_CONFIG: explicit }, actuator)), 'ws-env.cn-beijing.maas.aliyuncs.com');
  // An unreadable candidate (here: a directory) is skipped, never fatal.
  assert.equal(await host(make({ DESKDIVE_CONFIG: home }, actuator)), 'ws-beside.cn-beijing.maas.aliyuncs.com');
  // The saved setting always wins over discovery.
  assert.equal(await host(make({ DESKDIVE_CONFIG: explicit }, actuator, { workspaceId: 'ws-saved' })), 'ws-saved.cn-beijing.maas.aliyuncs.com');
});
