import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { setTimeout as delay, setImmediate as tick } from 'node:timers/promises';
import { apply } from '../lib/index.js';
import { SessionLock } from '../lib/session-lock.js';
import { DashScopeRealtimeVoice } from '../lib/voice-dashscope.js';
import { MimoNarrator, SentenceSegmenter, mimoCredentialStatus, synthesizeMimo } from '../lib/tts-mimo.js';

const owner = { tabId: 'tab-A', sessionId: 'A' };
const wav = Buffer.from('RIFF....WAVE').toString('base64');
const response = () => Response.json({ choices: [{ message: { audio: { data: wav } } }] });
function fixture(t) {
  const home = mkdtempSync(join(process.cwd(), 'skywing-fixture-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return { dshHome: home, home, toml: join(home, 'no.toml'), env: { DASHSCOPE_API_KEY: randomUUID(), GEMINI_API_KEY: randomUUID() } };
}

test('exclusive pair, immutable snapshots, no preemption, owner release and forced stop', async () => {
  const changes = []; let stops = 0;
  const lock = new SessionLock({ onStop: () => stops++ });
  lock.subscribe(s => changes.push(s));
  const first = lock.acquire(owner).lock;
  assert.equal(first.routeMode, 'conversation'); assert.equal(first.speechOutputMode, 'mimo');
  for (const result of [lock.acquire({ ...owner, sessionId: 'B' }), lock.acquire({ ...owner, tabId: 'other' }),
    lock.updateOptions({ tabId: 'other', autoSend: false }), await lock.release({ tabId: 'other' })]) {
    assert.deepEqual(result, { ok: false, code: 'locked_by_other', status: 409, lock: first });
  }
  assert.equal(stops, 0); assert.equal(changes.length, 1);
  lock.updateOptions({ ...owner, autoSend: false });
  assert.equal(lock.status().autoSend, false); assert.equal(first.autoSend, true);
  await lock.release(owner); assert.equal(stops, 1);
  lock.acquire(owner); await lock.release({ force: true });
  assert.equal(stops, 2); assert.equal(lock.status().locked, false);
});

test('disconnect waits for last owner SSE, reconnect cancels grace timer, orphan fully releases', async () => {
  let stops = 0;
  const lock = new SessionLock({ graceMs: 15, onStop: () => stops++ });
  const one = lock.connect(owner.tabId), two = lock.connect(owner.tabId);
  lock.acquire(owner); one(); one(); await delay(30); assert.equal(stops, 0);
  two(); const back = lock.connect(owner.tabId); await delay(30); assert.equal(stops, 0);
  lock.connect('other'); back(); await delay(30); assert.equal(stops, 1); assert.equal(lock.status().locked, false);
});

for (const kind of ['dashscope-qwen-omni-realtime', 'gemini-live']) {
  for (const speechOutputMode of ['mimo', 'mute', 'realtime']) {
    test(`${kind} ${speechOutputMode}: modalities, preview, single utterance, stop, no direct tools`, async t => {
      const gemini = kind === 'gemini-live', realtime = speechOutputMode === 'realtime';
      let receive, setup, stops = 0, tasks = 0;
      const events = [];
      const voice = new DashScopeRealtimeVoice({ ...fixture(t), config: { kind, speechOutputMode },
        orchestrator: { emergencyStop() { stops++; }, runTask() { tasks++; } },
        connect: (_, __, handlers) => {
          receive = data => handlers.message(JSON.stringify(data));
          return { send(data) { setup = data; }, close() {} };
        } });
      voice.subscribe(e => events.push(e));
      await voice.start(owner);
      if (gemini) {
        assert.deepEqual(setup.setup.generationConfig.responseModalities, realtime ? ['AUDIO'] : ['TEXT']);
        assert.deepEqual(setup.setup.tools, []);
        receive({ serverContent: { inputTranscription: { text: '打' } } });
        receive({ serverContent: { inputTranscription: { text: '开' }, turnComplete: true,
          modelTurn: { parts: [{ inlineData: { data: 'AAA=' } }] } } });
        receive({ toolCall: { functionCalls: [{ name: 'run_desktop_task', id: 'x' }] } });
        receive({ serverContent: { inputTranscription: { text: '别点了' }, turnComplete: true } });
      } else {
        assert.deepEqual(setup.session.modalities, realtime ? ['text', 'audio'] : ['text']);
        assert.deepEqual(setup.session.tools, []);
        receive({ type: 'conversation.item.input_audio_transcription.delta', delta: '打' });
        receive({ type: 'conversation.item.input_audio_transcription.completed', transcript: '打开' });
        receive({ type: 'response.audio.delta', delta: 'AAA=' });
        receive({ type: 'response.function_call_arguments.done', name: 'run_desktop_task', call_id: 'x' });
        receive({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'stop' });
      }
      assert.equal(stops, 1); assert.equal(tasks, 0);
      assert.equal(events.some(e => e.type === 'audio_delta'), realtime);
      assert.ok(events.some(e => e.type === 'transcript' && e.final === false && e.text === '打'));
      assert.deepEqual(events.filter(e => e.type === 'user_utterance').map(e => [e.sessionId, e.text, e.final]), [['A', '打开', true]]);
      await voice.stop();
    });
  }
}
test('escort never opens Realtime', async t => {
  let calls = 0;
  const voice = new DashScopeRealtimeVoice({ ...fixture(t), connect() { calls++; } });
  await voice.start({ routeMode: 'escort_only' }); assert.equal(calls, 0); assert.equal(voice.status().state, 'idle');
});

test('MiMo read-only settings, redacted status, exact wire format and nonempty WAV', async t => {
  const opts = fixture(t), key = randomUUID();
  const file = join(opts.home, 'voice-mode.settings.json'), raw = JSON.stringify({ mimoApiKey: key, voice: '茉莉' });
  writeFileSync(file, raw); opts.env.MIMO_API_KEY = randomUUID();
  assert.deepEqual(mimoCredentialStatus(opts), { configured: true, source: 'voice-mode', voice: '茉莉' });
  const data = await synthesizeMimo('你好。', { ...opts, fetch(url, req) {
    assert.equal(url, 'https://api.xiaomimimo.com/v1/chat/completions'); assert.equal(req.method, 'POST');
    assert.equal(req.headers['api-key'], key);
    assert.deepEqual(JSON.parse(req.body), { model: 'mimo-v2.5-tts', messages: [{ role: 'assistant', content: '你好。' }], audio: { voice: '茉莉', format: 'wav' }, stream: false });
    return response();
  } });
  assert.equal(Buffer.from(data, 'base64').toString(), 'RIFF....WAVE'); assert.equal(readFileSync(file, 'utf8'), raw);
  await assert.rejects(synthesizeMimo('x', { ...opts, fetch: () => Response.json({}) }), /Missing MiMo audio/);
});

test('streaming sentence cleanup, serial synthesis and cancellation including stale completion', async t => {
  const s = new SentenceSegmenter();
  assert.deepEqual(s.push('# **标题**\n[打开](https://example.com)。``'), ['标题', '打开。']);
  assert.deepEqual(s.push('`js\nsecret!\n```\n`OK`；尾巴'), ['OK；']); assert.deepEqual(s.flush(), ['尾巴']);
  const opts = fixture(t); opts.env.MIMO_API_KEY = randomUUID();
  const wait = Promise.withResolvers(), events = []; let requests = 0, signal;
  const narrator = new MimoNarrator({ ...opts, fetch(url, req) { requests++; signal = req.signal; return wait.promise; } });
  const turn = narrator.begin('A', type => events.push(type));
  turn.push('一。二。'); const done = turn.finish(); await tick(); assert.equal(requests, 1);
  narrator.cancel(); assert.equal(signal.aborted, true); wait.resolve(response()); await done;
  assert.deepEqual(events, ['main_turn']); assert.equal(requests, 1);
});

async function host(t, services = {}, overrides = {}) {
  const opts = fixture(t), routes = new Map(), hooks = new Map();
  const server = createServer((req, res) => routes.get(req.url.split('?')[0])(req, res));
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}/skywing/api/`;
  const voice = new DashScopeRealtimeVoice({ ...opts, connect: () => ({ send() {}, close() {} }) });
  const actuator = { stops: 0, stop() { this.stops++; }, dispose() {} };
  const api = apply({ get: k => services[k], on(name, fn) { hooks.set(name, fn); },
    webServer: { register(route) { routes.set(route.path, route.handler); } } }, {}, {
    ...opts, voice, actuator, uiaProvider: { dispose() {} }, ...overrides,
  });
  t.after(() => { api.dispose(); server.closeAllConnections(); server.close(); });
  const post = async (path, data, status = 200) => {
    const res = await fetch(url + path, { method: 'POST', body: JSON.stringify(data) });
    assert.equal(res.status, status, path); return res.json();
  };
  return { ...opts, api, hooks, post, url, actuator };
}

test('create-and-acquire workspace selection, conflict and locked-only dispatch; any tab emergency', async t => {
  const created = [], sent = [];
  const { api, post, actuator, url } = await host(t, { workspaceRegistry: { list: () => [{ id: 'first' }] },
    sessionController: { create(opts) { created.push(opts); return { sessionId: 'A' }; }, resolveAgent: id => ({ agent: { send: text => sent.push([id, text]) } }) } });
  const result = await post('lock/create-and-acquire', owner);
  assert.equal(result.lock.sessionId, 'A'); assert.equal(result.sessionId, 'A');
  await post('lock/create-and-acquire', owner, 409); assert.deepEqual(created, [{ workspaceId: 'first' }]);
  for (const path of ['lock/acquire', 'lock/options', 'lock/release', 'voice/start', 'voice/audio', 'voice/stop', 'session/dispatch']) {
    const rejected = await post(path, { ...owner, tabId: 'other', force: true }, 409);
    assert.equal(rejected.code, 'locked_by_other'); assert.equal(rejected.lock.ownerTabId, null);
  }
  await assert.rejects(api.runTask({ ownerId: 'B', goal: 'other' }), /locked_by_other/);
  await post('session/dispatch', { ...owner, sessionId: 'B', text: 'no' }, 409);
  await post('session/dispatch', { ...owner, text: '打开' }); assert.deepEqual(sent, [['A', '打开']]);
  await post('voice/start', owner); assert.equal(api.voice.status().state, 'listening');
  await post('emergency-stop', { tabId: 'other' }); assert.equal(actuator.stops, 1); assert.equal(api.voice.status().state, 'idle');
  assert.equal((await (await fetch(url + 'status')).json()).lock.locked, false);
  await post('lock/create-and-acquire', { ...owner, workspaceId: 'explicit' }); assert.equal(created[1].workspaceId, 'explicit');
  await post('lock/release', owner); assert.equal(actuator.stops, 2);
});

test('concurrent create cannot be displaced or resurrect a lock after emergency stop', async t => {
  const pending = Promise.withResolvers(), started = Promise.withResolvers();
  const { api, post } = await host(t, { sessionController: { create(opts) { started.resolve(opts); return pending.promise; } } });
  const first = post('lock/create-and-acquire', owner, 409);
  assert.deepEqual(await started.promise, { cwd: process.cwd() });
  await post('lock/acquire', { sessionId: 'B', tabId: 'b' }, 409);
  await post('lock/create-and-acquire', owner, 409);
  await post('emergency-stop', {}); pending.resolve({ sessionId: 'late' }); await first;
  assert.equal(api.lock.status().locked, false);
});

test('owner SSE receives retained utterance and disconnect stops voice and desktop', { timeout: 5000 }, async t => {
  const opts = fixture(t); let receive;
  const voice = new DashScopeRealtimeVoice({ ...opts, connect: (_, __, handlers) => {
    receive = handlers.message; return { send() {}, close() {} };
  } });
  const { api, post, url, actuator } = await host(t, {}, { voice, graceMs: 150 });
  await post('lock/acquire', owner); await post('voice/start', owner);
  receive(JSON.stringify({ type: 'conversation.item.input_audio_transcription.completed', transcript: '读一下' }));
  const other = (await fetch(url + 'events?tabId=other')).body.getReader();
  const decoder = new TextDecoder();
  const publicState = decoder.decode((await other.read()).value);
  assert.doesNotMatch(publicState, /读一下|tab-A/);
  const stream = (await fetch(url + 'events?tabId=tab-A')).body.getReader();
  let wire = '';
  while (!wire.includes('event: utterance')) wire += decoder.decode((await stream.read()).value, { stream: true });
  assert.match(wire, /读一下/);
  const unlocked = Promise.withResolvers(); api.lock.subscribe(s => { if (!s.locked) unlocked.resolve(); });
  await stream.cancel(); await unlocked.promise; await tick();
  assert.equal(voice.status().state, 'idle'); assert.equal(actuator.stops, 1); await other.cancel();
});

test('unsupported session creation returns structured 501 without locking', async t => {
  const { api, post } = await host(t);
  assert.equal((await post('lock/create-and-acquire', owner, 501)).code, 'session_create_unavailable');
  assert.equal(api.lock.status().locked, false);
});

test('independent private keys, explicit MiMo wins over voice-mode; config and status do not leak', async t => {
  const { home, post, url } = await host(t);
  const keys = { dashscopeApiKey: randomUUID(), geminiApiKey: randomUUID(), mimoApiKey: randomUUID() };
  writeFileSync(join(home, 'voice-mode.settings.json'), JSON.stringify({ mimoApiKey: randomUUID() }));
  await post('config', { dashscopeApiKey: keys.dashscopeApiKey, geminiApiKey: keys.geminiApiKey });
  const result = await post('config', { mimoApiKey: keys.mimoApiKey, voice: { mimoVoice: '茉莉', mimoModel: 'custom', mimoBaseUrl: 'https://example.invalid/v1' } });
  assert.deepEqual(JSON.parse(readFileSync(join(home, 'skywing', 'secrets.json'))), keys);
  assert.deepEqual(result.mimoCredential, { configured: true, source: 'secrets', voice: '茉莉' });
  const status = await (await fetch(url + 'status')).json(); assert.deepEqual(status.mimoCredential, result.mimoCredential);
  for (const key of Object.values(keys)) assert.ok(!(JSON.stringify([result, status]) + readFileSync(join(home, 'skywing', 'config.json'))).includes(key));
});

test('main stream tap is transparent, owner-only SSE, ignores auxiliary sessions and other mouths', { timeout: 5000 }, async t => {
  const bodies = [];
  const { hooks, post, url, home } = await host(t, {}, { fetch: (_, req) => { bodies.push(JSON.parse(req.body)); return response(); } });
  writeFileSync(join(home, 'voice-mode.settings.json'), JSON.stringify({ mimoApiKey: randomUUID() }));
  const reader = (await fetch(url + 'events?tabId=tab-A')).body.getReader();
  const hook = hooks.get('llm/stream');
  const chunks = [{ type: 'text-delta', text: '**你好**。' }, { type: 'tool-call-delta', name: 'x' }, { type: 'finish' }];
  async function run(options) {
    const out = await Array.fromAsync(hook(options, async function* () { yield* chunks; }));
    assert.deepEqual(out, chunks);
  }
  await run(owner); await post('lock/acquire', owner);
  await run({ sessionId: 'B' }); await run({ ...owner, purpose: 'auxiliary' }); await run({});
  await run(owner);
  let wire = ''; const decoder = new TextDecoder();
  while (!wire.includes('event: tts_audio')) wire += decoder.decode((await reader.read()).value, { stream: true });
  assert.match(wire, /event: lock/); assert.match(wire, /event: main_turn/); assert.match(wire, /"caption":"你好。"/);
  for (const speechOutputMode of ['mute', 'realtime']) { await post('lock/options', { ...owner, speechOutputMode }); await run(owner); }
  await tick(); assert.equal(bodies.length, 1); await reader.cancel();
});

test('all four slots, one persistent SSE/mic across A → B, disabled non-owner button, routing and stop', async () => {
  const slots = [], streams = [], effects = [], posts = [], prompts = [], drafts = [];
  let plugin, stopped = 0, opened = 0;
  const react = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: fn => [fn(), () => {}], useEffect: fn => effects.push(fn()),
  };
  class EventSource {
    listeners = new Map();
    constructor(url) { this.url = url; streams.push(this); }
    addEventListener(type, fn) { this.listeners.set(type, fn); }
    send(type, data) { this.listeners.get(type)({ data: JSON.stringify(data) }); }
    close() { this.closed = true; }
  }
  const node = () => ({ connect() {}, disconnect() {} });
  class AudioContext {
    resume() {} close() {} createMediaStreamSource() { return node(); } createScriptProcessor() { return node(); }
  }
  const window = { crypto: { randomUUID: () => owner.tabId }, __ModuleLoader__: { load({ factory }) { plugin = factory(() => react); } } };
  const track = { stop() { stopped++; } };
  runInNewContext(readFileSync(new URL('../client.js', import.meta.url), 'utf8'), {
    window, EventSource, AudioContext, AbortController,
    navigator: { mediaDevices: { getUserMedia() { opened++; return { getAudioTracks: () => [track], getTracks: () => [track] }; } } },
    fetch: async (url, req) => { posts.push([url, JSON.parse(req.body)]); return Response.json({ ok: true }); },
  });
  plugin.apply({ effect: fn => fn(), locale: { register() {}, bind: () => () => undefined },
    sessions: { binding: id => ({ session: { prompt: parts => prompts.push([id, parts[0].text]) } }) },
    slots: { inject: (_, fn) => fn(), register: (props, render) => slots.push({ ...props, render }) } });
  assert.deepEqual(slots.map(s => s.name), ['plugins.bundle.config', 'settings.section', 'conversation.input.right', 'conversation.input.dock']);
  const stream = streams[0]; stream.onopen(); assert.match(stream.url, /events\?tabId=tab-A/);
  const lock = { locked: true, lockedAt: 1, sessionId: 'A', ownerTabId: owner.tabId, autoSend: true, routeMode: 'conversation', speechOutputMode: 'mimo' };
  stream.send('lock', lock); await tick();
  const button = sessionId => slots[2].render({ sessionId, inputActions: { setDraft: text => drafts.push(text), submit: () => drafts.push('sent') } }).children[0];
  assert.equal(button('A').props.disabled, false);
  const say = text => stream.send('utterance', { sessionId: 'A', final: true, text });
  // The session binding wins over the composer: no React draft race and no clobbered draft.
  say('first'); assert.deepEqual(prompts, [['A', 'first']]); assert.deepEqual(drafts, []);
  for (const off of effects.splice(0)) off?.();
  const other = button('B'); assert.equal(other.props.disabled, true); assert.equal(other.props.onClick, undefined);
  assert.ok(slots[3].render({ sessionId: 'B' })); say('second'); await tick();
  assert.deepEqual(prompts, [['A', 'first'], ['A', 'second']]); assert.equal(streams.length, 1); assert.equal(stream.closed, undefined);
  assert.equal(opened, 1); assert.equal(stopped, 0); assert.equal(posts.length, 1); assert.match(posts[0][0], /voice\/start/);
  stream.send('lock', { ...lock, ownerTabId: null, lockedAt: 2 }); assert.equal(button('A').props.disabled, true);
  assert.equal(stopped, 1);
});

// ---- Audit #1 regressions -------------------------------------------------------------

test('DSH 0.3.0 agent.id / session.header identify the locked conversation; others rejected; unlocked any', async () => {
  const { createDesktopTools, callerOf } = await import('../lib/tools.js');
  const { DesktopTaskOrchestrator } = await import('../lib/orchestrator.js');
  const frame = { bounds: { x: 0, y: 0, width: 10, height: 10 }, width: 10, height: 10, envelope: {} };
  const orchestrator = new DesktopTaskOrchestrator({ config: {},
    actuator: { observe: async () => frame, status: async () => ({}), annotate: async () => {}, stop() {}, dispose() {} },
    subBrain: { decide: async () => ({ status: 'done', summary: 'ok' }) } });
  const lock = new SessionLock(); orchestrator.sessionLock = lock;
  const task = createDesktopTools(orchestrator).find(x => x.name === 'desktop_task');
  const mine = { agent: { id: 'sess-real-1', session: { header: { id: 'sess-real-1', cwd: 'D:/work' } } }, callId: 'call-999' };
  const other = { agent: { id: 'sess-other', session: { header: { id: 'sess-other' } } }, callId: 'call-1' };
  assert.deepEqual(callerOf(mine), { cwd: 'D:/work', ownerId: 'sess-real-1' });
  assert.deepEqual(callerOf({ agent: { id: 42 } }), { cwd: undefined, ownerId: '42' });
  assert.deepEqual(callerOf({}), { cwd: undefined, ownerId: undefined });
  lock.acquire({ tabId: 'tab', sessionId: 'sess-real-1' });
  assert.equal((await task.execute({ goal: 'x' }, mine)).status, 'done');
  await assert.rejects(task.execute({ goal: 'x' }, other), /Desktop locked_by_other/);
  await lock.release({ force: true });
  assert.equal((await task.execute({ goal: 'x' }, other)).status, 'done');
  assert.equal((await task.execute({ goal: 'x' }, {})).status, 'done');
  orchestrator.dispose();
});

test('stop words: true commands stop, ordinary sentences with 停/取消 pass through untouched', async t => {
  const { isStopCommand } = await import('../lib/voice-dashscope.js');
  for (const x of ['停', '停！', ' 别点了 ', '停止控屏', 'stop', 'Stop.', '取消任务', '帮我马上停下鼠标']) assert.equal(isStopCommand(x), true, x);
  for (const x of ['帮我查一下附近停车场', '把暂停的视频继续播放', '取消这个注释', 'stop the music after this song']) assert.equal(isStopCommand(x), false, x);
  assert.equal(isStopCommand('停', false), false, 'a partial "停" may still become 停车场');
  for (const kind of ['dashscope-qwen-omni-realtime', 'gemini-live']) {
    let receive, stops = 0; const events = [];
    const voice = new DashScopeRealtimeVoice({ ...fixture(t), config: { kind }, orchestrator: { emergencyStop() { stops++; } },
      connect: (_, __, handlers) => { receive = data => handlers.message(JSON.stringify(data)); return { send() {}, close() {} }; } });
    voice.subscribe(e => events.push(e));
    await voice.start(owner);
    const say = (deltas) => {
      if (kind === 'gemini-live') deltas.forEach((text, i) => receive({ serverContent: { inputTranscription: { text }, turnComplete: i === deltas.length - 1 } }));
      else {
        for (const delta of deltas) receive({ type: 'conversation.item.input_audio_transcription.delta', delta });
        receive({ type: 'conversation.item.input_audio_transcription.completed', transcript: deltas.join('') });
      }
    };
    for (const sentence of [['帮我查一下附近', '停', '车场'], ['停', '车场'], ['把暂停的视频继续播放'], ['取消这个注释']]) say(sentence);
    assert.equal(stops, 0, kind);
    assert.deepEqual(events.filter(e => e.type === 'user_utterance').map(e => e.text), ['帮我查一下附近停车场', '停车场', '把暂停的视频继续播放', '取消这个注释']);
    for (const command of [['停'], ['别点了'], ['停止控屏'], ['stop']]) say(command);
    assert.equal(stops, 4, kind);
    assert.equal(events.filter(e => e.type === 'user_utterance').length, 4, 'stop commands are swallowed');
    await voice.stop();
  }
});

test('upstream error is published redacted before the error state (DashScope and Gemini)', async t => {
  for (const kind of ['dashscope-qwen-omni-realtime', 'gemini-live']) {
    const opts = fixture(t); let receive; const events = [];
    const key = kind === 'gemini-live' ? opts.env.GEMINI_API_KEY : opts.env.DASHSCOPE_API_KEY;
    const voice = new DashScopeRealtimeVoice({ ...opts, config: { kind },
      connect: (_, __, handlers) => { receive = data => handlers.message(JSON.stringify(data)); return { send() {}, close() {} }; } });
    voice.subscribe(e => events.push(e));
    await voice.start(owner);
    const error = { message: `Model access denied for ${key}`, code: 403 };
    receive(kind === 'gemini-live' ? { error } : { type: 'error', error });
    const action = events.findIndex(e => e.type === 'action'), failed = events.findIndex(e => e.type === 'state' && e.state === 'error');
    assert.ok(action >= 0 && action < failed, kind);
    assert.match(events[action].text, /Model access denied for \[redacted\]/);
    assert.ok(!JSON.stringify(events).includes(key));
  }
});

test('parseUrl works without URL.parse (Node 22.0)', async () => {
  const { parseUrl } = await import('../lib/tts-mimo.js');
  assert.equal(parseUrl('https://api.xiaomimimo.com/v1').origin, 'https://api.xiaomimimo.com');
  assert.equal(parseUrl('not a url'), null);
  const original = URL.parse;
  try { URL.parse = undefined; assert.equal(parseUrl('http://localhost:1').hostname, 'localhost'); } finally { URL.parse = original; }
});

test('voice/start after a live options switch or a duplicate start restarts cleanly; safe 400 details', async t => {
  const { api, post, url, home } = await host(t);
  await post('lock/acquire', owner);
  await post('voice/start', owner); assert.equal(api.voice.status().state, 'listening');
  await post('voice/start', owner); assert.equal(api.voice.status().state, 'listening');
  await post('lock/options', { ...owner, speechOutputMode: 'realtime' });
  await Promise.all([post('voice/start', owner), post('voice/start', owner)]);
  assert.equal(api.voice.status().state, 'listening');
  await post('lock/options', { ...owner, routeMode: 'escort_only' });
  await post('voice/start', owner); assert.equal(api.voice.status().state, 'idle');
  assert.deepEqual(await post('lock/options', { ...owner, routeMode: 'bogus' }, 400), { ok: false, error: 'Invalid lock options' });
  assert.deepEqual(await post('config', { subBrain: { maxBatchActions: 99 } }, 400), { ok: false, error: 'Invalid settings' });
  const good = randomUUID();
  assert.deepEqual(await post('config', { dashscopeApiKey: good, geminiApiKey: 'has spaces' }, 400), { ok: false, error: 'Invalid API key' });
  assert.throws(() => readFileSync(join(home, 'skywing', 'secrets.json')), /ENOENT/, 'no partial key save');
  const raw = await fetch(url + 'lock/acquire', { method: 'POST', body: '{broken' });
  assert.equal(raw.status, 400); assert.deepEqual(await raw.json(), { ok: false }, 'parser text never leaks');
});

test('aborted main turn stops MiMo narration and returns the dock to idle', { timeout: 5000 }, async t => {
  const bodies = [];
  const { hooks, post, url, home } = await host(t, {}, { fetch: (_, req) => { bodies.push(JSON.parse(req.body)); return new Promise(() => {}); } });
  writeFileSync(join(home, 'voice-mode.settings.json'), JSON.stringify({ mimoApiKey: randomUUID() }));
  const reader = (await fetch(url + 'events?tabId=tab-A')).body.getReader();
  await post('lock/acquire', owner);
  const source = async function* () { yield { type: 'text-delta', text: '一。二' }; throw new Error('aborted'); };
  await assert.rejects(Array.fromAsync(hooks.get('llm/stream')(owner, source)), /aborted/);
  let wire = ''; const decoder = new TextDecoder();
  while (!/"state":"idle"/.test(wire.split('event: main_turn').slice(1).join(''))) wire += decoder.decode((await reader.read()).value, { stream: true });
  await tick();
  assert.ok(bodies.every(b => !b.messages[0].content.includes('二')), 'unfinished tail is never synthesized');
  await reader.cancel();
});

test('qwen3.8 omits voice in muted-ear mode and maps legacy Cherry to Tina in realtime mode', async t => {
  const sent = [];
  const connect = async () => ({ send: p => sent.push(p), close() {} });
  const base = fixture(t);
  const make = (speechOutputMode) => new DashScopeRealtimeVoice({
    ...base,
    connect,
    config: { voice: { kind: 'dashscope-qwen-omni-realtime', model: 'qwen3.8-omni-flash-realtime', voice: 'Cherry', routeMode: 'conversation', speechOutputMode } },
  });
  const muted = make('mimo');
  await muted.start({ sessionId: 's1' });
  assert.equal('voice' in sent[0].session, false, 'muted-ear omits voice field');
  await muted.stop();
  sent.length = 0;
  const rt = make('realtime');
  await rt.start({ sessionId: 's1' });
  assert.equal(sent[0].session.voice, 'Tina', 'qwen3.8 maps unsupported Cherry to Tina');
  await rt.stop();
});

function loadClient({ AudioContext, fetch: fetchImpl, sessions } = {}) {
  const slots = [], streams = [], effects = [], posts = [], media = { opened: 0 };
  let plugin, latest;
  const react = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: fn => [typeof fn === 'function' ? fn() : fn, value => { latest = value; }], useEffect: fn => effects.push(fn()), useRef: () => ({}),
  };
  class EventSource {
    listeners = new Map();
    constructor(url) { this.url = url; streams.push(this); }
    addEventListener(type, fn) { this.listeners.set(type, fn); }
    send(type, data) { this.listeners.get(type)({ data: JSON.stringify(data) }); }
    close() { this.closed = true; }
  }
  const node = () => ({ connect() {}, disconnect() {} });
  const track = { stop() {} };
  const window = { crypto: { randomUUID: () => owner.tabId }, __ModuleLoader__: { load({ factory }) { plugin = factory(() => react); } } };
  runInNewContext(readFileSync(new URL('../client.js', import.meta.url), 'utf8'), {
    window, EventSource, AbortController, setTimeout, clearTimeout, atob, Promise, Uint8Array, Int16Array,
    AudioContext: AudioContext ?? class { resume() {} close() {} createMediaStreamSource() { return node(); } createScriptProcessor() { return node(); } },
    navigator: { mediaDevices: { getUserMedia() { media.opened++; return { getAudioTracks: () => [track], getTracks: () => [track] }; } } },
    fetch: async (url, req) => { posts.push([url, JSON.parse(req.body ?? 'null')]); return fetchImpl ? fetchImpl(url, req) : Response.json({ ok: true }); },
  });
  let dict;
  plugin.apply({ effect: fn => fn(), locale: { register(_, d) { dict = d; }, bind: () => () => undefined }, sessions,
    slots: { inject: (_, fn) => fn(), register: (props, render) => slots.push({ ...props, render }) } });
  const button = (sessionId, extra = {}) => slots[2].render({ sessionId, ...extra });
  return { slots, streams, effects, posts, media, dict, button, state: () => latest, stream: streams[0] };
}
const clientLock = { locked: true, lockedAt: 1, sessionId: 'A', ownerTabId: owner.tabId, autoSend: true, routeMode: 'conversation', speechOutputMode: 'mimo' };

test('client: English dictionary has every Chinese key', () => {
  const { dict } = loadClient();
  assert.deepEqual(Object.keys(dict.zh).filter(k => !(k in dict.en)), []);
});

test('client: MiMo playback resumes a suspended AudioContext; escort mouth switch keeps the context and never opens the mic', async () => {
  const log = []; let made = 0, closed = 0;
  class AudioContext {
    state = 'suspended'; currentTime = 0; destination = {};
    constructor() { made++; }
    resume() { log.push('resume'); this.state = 'running'; return Promise.resolve(); }
    close() { closed++; }
    decodeAudioData() { log.push('decode:' + this.state); return Promise.resolve({ duration: .1 }); }
    createBufferSource() { return { connect() {}, stop() {}, start: () => log.push('start') }; }
  }
  const c = loadClient({ AudioContext });
  c.stream.onopen();
  const lock = { ...clientLock, routeMode: 'escort_only' };
  c.stream.send('lock', lock); await tick();
  c.stream.send('tts_audio', { sessionId: 'A', data: wav, caption: '你好' }); await delay(5);
  assert.deepEqual(log, ['resume', 'decode:running', 'start']);
  c.stream.send('lock', { ...lock, speechOutputMode: 'mute' });
  c.stream.send('tts_audio', { sessionId: 'A', data: wav, caption: 'muted' }); await delay(5);
  c.stream.send('lock', { ...lock, speechOutputMode: 'mimo' });
  c.stream.send('tts_audio', { sessionId: 'A', data: wav, caption: 'again' }); await delay(5);
  assert.deepEqual(log.filter(x => x === 'start').length, 2, 'mute drops audio, mimo plays again');
  assert.equal(made, 1); assert.equal(closed, 0); assert.equal(c.media.opened, 0);
  assert.equal(c.posts.length, 0, 'escort mouth switches do not restart voice');
});

test('client: an early click waits for the event stream and unlocks audio inside the gesture', async () => {
  let made = 0;
  class AudioContext { state = 'suspended'; constructor() { made++; } resume() { this.state = 'running'; } close() {} }
  const c = loadClient({ AudioContext });
  const btn = c.button('A').children[0];
  const started = btn.props.onClick();
  assert.equal(made, 1, 'AudioContext created synchronously in the click');
  await delay(20); assert.equal(c.posts.length, 0);
  c.stream.onopen(); await started;
  assert.match(c.posts[0][0], /lock\/acquire/); assert.ok(!c.state()?.error);
});

test('client: safe host error details are shown instead of a blank failure', async () => {
  const c = loadClient({ fetch: async url => /lock\/options/.test(url)
    ? Response.json({ ok: false, error: 'Invalid lock options' }, { status: 400 }) : Response.json({ ok: true }) });
  c.stream.onopen(); c.button('A');
  c.stream.send('lock', { ...clientLock, routeMode: 'escort_only' }); await tick();
  const dock = c.slots[3].render({ sessionId: 'A' });
  const select = dock.children[2].children[1]; // speech output select
  await select.props.onChange({ target: { value: 'mute' } });
  assert.match(c.state().error, /Invalid lock options/);
});

test('client autoSend: composer fallback submits only after React commits; manual draft goes to the host', async () => {
  const drafts = [];
  const c = loadClient();
  c.stream.onopen();
  c.stream.send('lock', clientLock); await tick();
  const actions = { setDraft: text => drafts.push(text), submit: () => drafts.push('sent') };
  c.button('A', { inputActions: actions });
  c.stream.send('utterance', { sessionId: 'A', final: true, text: 'hi' });
  assert.deepEqual(drafts, ['hi'], 'submit is not called in the same tick as setDraft');
  await delay(5); assert.deepEqual(drafts, ['hi', 'sent']);
  for (const off of c.effects.splice(0)) off?.();
  c.button('A', { inputActions: actions, useInput: fn => fn({ draft: 'my manual text' }) });
  c.stream.send('utterance', { sessionId: 'A', final: true, text: 'voice' }); await delay(5);
  assert.deepEqual(drafts, ['hi', 'sent'], 'manual draft untouched');
  const dispatched = c.posts.find(([url]) => /session\/dispatch/.test(url));
  assert.deepEqual(dispatched[1], { sessionId: 'A', tabId: owner.tabId, text: 'voice' });
});

test('client autoSend false: quick utterances accumulate; drafts stash while away and flush on return', async () => {
  const drafts = [];
  const c = loadClient({ sessions: { binding: () => ({ session: { prompt() { throw new Error('must not send'); } } }) } });
  c.stream.onopen();
  c.stream.send('lock', { ...clientLock, autoSend: false }); await tick();
  const actions = { setDraft: text => drafts.push(text), submit() { throw new Error('must not submit'); } };
  c.button('A', { inputActions: actions });
  c.stream.send('utterance', { sessionId: 'A', final: true, text: 'one' });
  c.stream.send('utterance', { sessionId: 'A', final: true, text: 'two' });
  assert.deepEqual(drafts, ['one', 'one\ntwo']);
  for (const off of c.effects.splice(0)) off?.();
  c.button('B', { inputActions: actions });
  c.stream.send('utterance', { sessionId: 'A', final: true, text: 'three' }); await tick();
  assert.equal(drafts.length, 2, 'nothing written into conversation B');
  c.button('A', { inputActions: actions, useInput: fn => fn({ draft: 'one\ntwo' }) });
  assert.deepEqual(drafts.at(-1), 'one\ntwo\nthree');
});
