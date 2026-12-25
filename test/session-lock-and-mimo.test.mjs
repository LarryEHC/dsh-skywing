import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { setTimeout as delay, setImmediate as tick } from 'node:timers/promises';
import { apply } from '../lib/index.js';
import { SessionLock } from '../lib/session-lock.js';
import { DashScopeRealtimeVoice } from '../lib/voice-dashscope.js';
import { MimoNarrator, SentenceSegmenter, mimoCredentialStatus, synthesizeMimo } from '../lib/tts-mimo.js';

const owner = { tabId: 'tab-A', sessionId: 'A' };
const conversation = { ...owner, routeMode: 'conversation', speechOutputMode: 'mimo' };
const asrSentence = (text, sentence_end = true) => ({ header: { event: 'result-generated' }, payload: { output: { sentence: { text, sentence_end } } } });
const wav = Buffer.from('RIFF....WAVE').toString('base64');
const response = () => Response.json({ choices: [{ message: { audio: { data: wav } } }] });
function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'skywing-fixture-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return { dshHome: home, home, toml: join(home, 'no.toml'), env: { DASHSCOPE_API_KEY: randomUUID(), GEMINI_API_KEY: randomUUID() } };
}

test('exclusive pair, immutable snapshots, no preemption, owner release and forced stop', async () => {
  const changes = []; let stops = 0;
  const lock = new SessionLock({ onStop: () => stops++ });
  lock.subscribe(s => changes.push(s));
  const first = lock.acquire(owner).lock;
  assert.equal(first.routeMode, 'realtime_butler'); assert.equal(first.speechOutputMode, 'realtime');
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
      const voice = new DashScopeRealtimeVoice({ ...fixture(t), config: { kind, speechOutputMode, routeMode: 'conversation' },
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
      } else if (!realtime) {
        assert.equal(setup.header.action, 'run-task');
        assert.equal(setup.payload.task, 'asr');
        assert.ok(!('tools' in setup.payload) && !('modalities' in setup.payload));
        receive({ header: { event: 'task-started' } });
        receive(asrSentence('打', false));
        receive(asrSentence('打开'));
        receive({ type: 'response.audio.delta', delta: 'AAA=' });
        receive({ type: 'response.function_call_arguments.done', name: 'run_desktop_task', call_id: 'x' });
        receive(asrSentence('stop'));
      } else {
        assert.deepEqual(setup.session.modalities, ['text', 'audio']);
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
  const result = await post('lock/create-and-acquire', conversation);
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
  await post('lock/acquire', conversation); await post('voice/start', owner);
  receive(JSON.stringify({ header: { event: 'task-started' } }));
  receive(JSON.stringify(asrSentence('读一下')));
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
  await run(owner); await post('lock/acquire', conversation);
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
    window, EventSource, AudioContext, AbortController, clearTimeout, setTimeout,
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
  for (const [kind, speechOutputMode] of [['dashscope-qwen-omni-realtime', 'realtime'], ['dashscope-qwen-omni-realtime', 'mimo'], ['gemini-live', 'mimo']]) {
    let receive, stops = 0; const events = [];
    const voice = new DashScopeRealtimeVoice({ ...fixture(t), config: { kind, routeMode: 'conversation', speechOutputMode }, orchestrator: { emergencyStop() { stops++; } },
      connect: (_, __, handlers) => { receive = data => handlers.message(JSON.stringify(data)); return { send() {}, close() {} }; } });
    voice.subscribe(e => events.push(e));
    await voice.start(owner);
    const asr = kind !== 'gemini-live' && speechOutputMode !== 'realtime';
    if (asr) receive({ header: { event: 'task-started' } });
    const say = (deltas) => {
      if (kind === 'gemini-live') deltas.forEach((text, i) => receive({ serverContent: { inputTranscription: { text }, turnComplete: i === deltas.length - 1 } }));
      else if (asr) {
        for (let i = 1; i <= deltas.length; i++) receive(asrSentence(deltas.slice(0, i).join(''), false));
        receive(asrSentence(deltas.join('')));
      } else {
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
  await post('lock/acquire', conversation);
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
  await post('lock/acquire', conversation);
  const source = async function* () { yield { type: 'text-delta', text: '一。二' }; throw new Error('aborted'); };
  await assert.rejects(Array.fromAsync(hooks.get('llm/stream')(owner, source)), /aborted/);
  let wire = ''; const decoder = new TextDecoder();
  while (!/"state":"idle"/.test(wire.split('event: main_turn').slice(1).join(''))) wire += decoder.decode((await reader.read()).value, { stream: true });
  await tick();
  assert.ok(bodies.every(b => !b.messages[0].content.includes('二')), 'unfinished tail is never synthesized');
  await reader.cancel();
});

test('conversation omits Omni for MiMo, maps legacy Cherry to Tina for realtime, and keeps muted butler on Omni', async t => {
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
  assert.equal(sent[0].header.action, 'run-task');
  assert.equal('session' in sent[0], false, 'no Omni session or create_response override');
  assert.equal('voice' in sent[0].payload, false, 'ASR has no voice field');
  await muted.stop();
  await muted.start({ routeMode: 'realtime_butler', speechOutputMode: 'mimo' });
  assert.equal('voice' in sent.at(-1).session, false, 'muted Omni still omits voice field');
  await muted.stop();
  sent.length = 0;
  const rt = make('realtime');
  await rt.start({ sessionId: 's1' });
  assert.equal(sent[0].session.voice, 'Tina', 'qwen3.8 maps unsupported Cherry to Tina');
  await rt.stop();
});

function loadClient({ AudioContext, fetch: fetchImpl, sessions, lang } = {}) {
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
  const track = { stop() { media.stopped++; } };
  media.stopped = 0;
  const keys = {};
  const window = { crypto: { randomUUID: () => owner.tabId }, __ModuleLoader__: { load({ factory }) { plugin = factory(() => react); } } };
  runInNewContext(readFileSync(new URL('../client.js', import.meta.url), 'utf8'), {
    window: Object.assign(window, { addEventListener(name, fn) { keys[name] = fn; } }), EventSource, AbortController, setTimeout, clearTimeout, atob, Promise, Uint8Array, Int16Array, ArrayBuffer,
    AudioContext: AudioContext ?? class { resume() {} close() {} createMediaStreamSource() { return node(); } createScriptProcessor() { return node(); } },
    navigator: { mediaDevices: { getUserMedia() { media.opened++; return { getAudioTracks: () => [track], getTracks: () => [track] }; } } },
    fetch: async (url, req) => { posts.push([url, req.body instanceof ArrayBuffer ? req.body : JSON.parse(req.body ?? 'null')]); return fetchImpl ? fetchImpl(url, req) : Response.json({ ok: true }); },
  });
  let dict;
  plugin.apply({ effect: fn => fn(), locale: { register(_, d) { dict = d; }, bind: () => key => dict[lang]?.[key] }, sessions,
    slots: { inject: (_, fn) => fn(), register: (props, render) => slots.push({ ...props, render }) } });
  const button = (sessionId, extra = {}) => slots[2].render({ sessionId, ...extra });
  return { slots, streams, effects, posts, media, keys, dict, button, state: () => latest, stream: streams[0] };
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

// M2.6: exercise the actual host stream tap, HTTP routes and both socket adapters.
function socketFixture(t, config = {}) {
  const sent = [];
  let receive;
  const voice = new DashScopeRealtimeVoice({ ...fixture(t), config, connect: (_, __, handlers) => {
    receive = data => handlers.message(JSON.stringify(data));
    return { send: packet => sent.push(packet), sendBinary: frame => sent.push(frame), close() {} };
  } });
  return { voice, sent, receive: data => receive(data),
    ask: id => receive({ type: 'response.function_call_arguments.done', call_id: id, name: 'ask_main_brain', arguments: JSON.stringify({ request: '检查仓库' }) }) };
}

test('butler defaults: four tools, queued prompt, one bounded main reply and no MiMo', async t => {
  const { voice, sent, ask } = socketFixture(t, { mainBrain: { asyncDispatch: false } });
  const prompts = []; let tts = 0;
  const { hooks, post, api, home } = await host(t, { sessionController: { prompt: args => prompts.push(args) } },
    { voice, fetch() { tts++; return response(); } });
  writeFileSync(join(home, 'voice-mode.settings.json'), JSON.stringify({ mimoApiKey: randomUUID() }));
  const { lock } = await post('lock/acquire', owner);
  assert.equal(lock.paused, false); assert.equal(lock.inputMode, 'toggle'); assert.equal(lock.bargeInMode, 'auto');
  await post('voice/start', owner);
  const { session } = sent[0];
  assert.deepEqual(session.modalities, ['text', 'audio']);
  assert.deepEqual(session.turn_detection, { type: 'server_vad', silence_duration_ms: 1500, create_response: true, interrupt_response: true });
  assert.deepEqual(session.tools.map(x => x.name), ['run_desktop_task', 'observe_desktop', 'stop_desktop_task', 'ask_main_brain']);
  const hook = hooks.get('llm/stream');
  const stream = (options, ...texts) => Array.fromAsync(hook(options, async function* () {
    for (const text of texts) yield { type: 'text-delta', text };
  }));
  assert.deepEqual(await api.mainBrain.ask({ sessionId: 'B', request: 'wrong' }), { status: 'unavailable' });
  assert.deepEqual(await api.mainBrain.ask({ sessionId: 'A', request: '  ' }), { status: 'unavailable' });
  ask('one'); ask('one');
  assert.equal(prompts.length, 1); assert.match(prompts[0].requestId, /^[\da-f-]{36}$/);
  assert.deepEqual(prompts[0], { sessionId: 'A', requestId: prompts[0].requestId, mode: 'queue', content: [{ type: 'text', text: '检查仓库' }] });
  await stream({ sessionId: 'B' }, 'other'); await stream({ ...owner, purpose: 'title' }, 'title');
  await Array.fromAsync(hook(owner, async function* () {
    yield { type: 'text-delta', text: '我先检查一下。' };
    yield { type: 'tool-call' };
  }));
  assert.equal(sent.length, 1);
  await stream(owner, '**已', '完成**。', 'x'.repeat(1500)); await tick();
  assert.equal(sent[1].item.type, 'function_call_output'); assert.equal(sent[1].item.call_id, 'one');
  assert.deepEqual(JSON.parse(sent[1].item.output), { status: 'done', reply: '已完成。' + 'x'.repeat(1196) });
  assert.equal(sent[2].type, 'response.create'); assert.equal(tts, 0);
  assert.deepEqual(voice.status().events.filter(e => e.type === 'action').map(e => e.text), ['main_brain: 已派发给主脑处理', 'main_brain: done']);
  await post('lock/options', { ...owner, speechOutputMode: 'mimo' }); await post('voice/start', owner);
  assert.deepEqual(sent.at(-1).session.modalities, ['text']); assert.equal(sent.at(-1).session.turn_detection.create_response, true);
  await stream(owner, '一句。'); await tick(); assert.equal(tts, 1);
});

test('butler: hanging dispatch cannot trap cancel_tool, stop command, timeout, pause or exit', { timeout: 3000 }, async t => {
  const { voice, sent, receive, ask } = socketFixture(t, { mainBrain: { asyncDispatch: false } });
  const { post, api } = await host(t, { sessionController: { prompt: () => new Promise(() => {}) } }, { voice, mainBrainTimeoutMs: 100 });
  await post('lock/acquire', owner); await post('voice/start', owner);
  for (const event of [{ type: 'cancel_tool', call_id: 'cancel' },
    { type: 'conversation.item.input_audio_transcription.completed', transcript: '停', call_id: 'stop' }]) {
    ask(event.call_id); receive(event); await tick();
    assert.deepEqual(JSON.parse(sent.at(-2).item.output), { status: 'interrupted' });
    assert.equal(sent.at(-2).item.call_id, event.call_id);
  }
  const run = () => api.mainBrain.ask({ sessionId: 'A', request: '检查' });
  assert.deepEqual(await run(), { status: 'timeout' });
  const paused = run(); await post('lock/pause', owner); assert.deepEqual(await paused, { status: 'interrupted' });
  await post('lock/resume', owner);
  const stopped = run(); await post('emergency-stop', {}); assert.deepEqual(await stopped, { status: 'interrupted' });
});

test('pause keeps exclusive binding and stops desktop and voice, resume only by owner', async t => {
  const { post, api, actuator } = await host(t);
  const { lock } = await post('lock/acquire', owner); await post('voice/start', owner);
  await post('lock/pause', { tabId: 'other' }, 409);
  const paused = await post('lock/pause', owner);
  assert.deepEqual(paused.lock, { ...lock, paused: true }); assert.equal(actuator.stops, 1);
  assert.equal(api.voice.status().state, 'idle');
  await assert.rejects(api.runTask({ goal: 'blocked', ownerId: 'A' }), /paused/);
  await post('lock/acquire', { sessionId: 'B', tabId: 'other' }, 409);
  await post('voice/start', owner, 409); await post('voice/audio', { ...owner, audio: 'AAA=' }, 409);
  await post('lock/resume', { tabId: 'other', force: true }, 409);
  assert.deepEqual((await post('lock/resume', owner)).lock, lock);
  await post('voice/start', owner); assert.equal(api.voice.status().state, 'listening');
  const forced = await post('lock/pause', { tabId: 'other', force: true });
  assert.equal(forced.lock.ownerTabId, null); assert.equal(forced.lock.paused, true);
  await post('emergency-stop', {}); await post('lock/acquire', owner); await post('voice/start', owner);
  assert.equal(api.voice.status().state, 'listening');
});

test('release always clears stopping even after thrown or indefinitely pending shutdown', { timeout: 5000 }, async () => {
  for (const onStop of [() => { throw new Error('failed'); }, () => new Promise(() => {})]) {
    const lock = new SessionLock({ onStop }); lock.acquire(owner);
    const release = lock.release(owner); assert.equal(lock.acquire(owner).status, 409);
    assert.equal((await release).ok, true); assert.equal(lock.acquire(owner).ok, true);
  }
});

test('speech pacing config and hot lock overrides: validation, manual VAD, hold commit and clear', async t => {
  const { voice, sent, receive } = socketFixture(t);
  const { post } = await host(t, {}, { voice });
  for (const patch of [{ silenceMs: 499 }, { silenceMs: 5001 }, { silenceMs: 500.5 }, { inputMode: 'auto' }, { bargeInMode: 'hold' }]) {
    await post('config', { voice: patch }, 400);
  }
  await post('config', { voice: { silenceMs: 5000, bargeInMode: 'manual', inputMode: 'toggle' } });
  await post('lock/acquire', owner); await post('voice/start', owner);
  assert.equal(sent[0].session.turn_detection.silence_duration_ms, 5000);
  assert.equal(sent[0].session.turn_detection.interrupt_response, false);
  receive({ type: 'input_audio_buffer.speech_started' }); assert.ok(!voice.status().events.some(e => e.type === 'barge_in'));
  await post('voice/commit', owner, 409);
  await post('lock/options', { ...owner, silenceMs: 0 }, 400);
  await post('lock/options', { ...owner, silenceMs: 500, inputMode: 'hold', bargeInMode: 'auto' });
  await post('voice/start', owner); assert.equal(sent.at(-1).session.turn_detection, null);
  await post('voice/clear', { tabId: 'other' }, 409);
  await post('voice/clear', owner); await post('voice/commit', owner);
  assert.deepEqual(sent.slice(-3).map(x => x.type), ['input_audio_buffer.clear', 'input_audio_buffer.commit', 'response.create']);
  await post('lock/options', { ...conversation, speechOutputMode: 'realtime' }); await post('voice/start', owner); await post('voice/commit', owner);
  assert.equal(sent.at(-1).type, 'input_audio_buffer.commit');
  await post('lock/options', conversation); await post('voice/start', owner); await post('voice/commit', owner);
  assert.equal(sent.at(-1).header.action, 'run-task', 'no audio means no ASR finish-task');
});

test('Gemini butler: tool round trip, toggle pacing and cancellable hold boundaries', async t => {
  const { voice, sent, receive } = socketFixture(t, { kind: 'gemini-live', mainBrain: { asyncDispatch: false } });
  voice.setMainBrain({ ask: async ({ request }) => ({ status: 'done', reply: request }) });
  await voice.start({ ...owner, silenceMs: 2500, speechOutputMode: 'mimo' });
  assert.deepEqual(sent[0].setup.generationConfig.responseModalities, ['TEXT']);
  assert.equal(sent[0].setup.realtimeInputConfig.automaticActivityDetection.silenceDurationMs, 2500);
  assert.equal(sent[0].setup.tools[0].functionDeclarations[3].name, 'ask_main_brain');
  receive({ setupComplete: {} }); receive({ toolCall: { functionCalls: [{ id: 'one', name: 'ask_main_brain', args: { request: '检查' } }] } });
  await tick(); assert.deepEqual(sent.at(-1).toolResponse.functionResponses[0].response, { status: 'done', reply: '检查' });
  await voice.stop(); await voice.start({ ...owner, inputMode: 'hold', bargeInMode: 'manual' });
  assert.deepEqual(sent.at(-1).setup.realtimeInputConfig, { automaticActivityDetection: { disabled: true }, activityHandling: 'NO_INTERRUPTION' });
  receive({ setupComplete: {} }); voice.audio('AAA='); voice.clear(); assert.ok(sent.at(-1).setup);
  voice.audio('AQI='); voice.commit(); assert.deepEqual(sent.slice(-3).map(x => x.realtimeInput), [
    { activityStart: {} }, { audio: { mimeType: 'audio/pcm;rate=16000', data: 'AQI=' } }, { activityEnd: {} },
  ]); await voice.stop();
});

test('client: pause retains Dock, owner resumes once, exit unlocks, settings expose pacing', async () => {
  const c = loadClient(); c.stream.onopen();
  const dock = () => c.slots[3].render({ sessionId: 'A' });
  const controls = () => dock().children[1].children.filter(x => x?.type === 'button');
  const lock = { ...clientLock, paused: false, inputMode: 'toggle', bargeInMode: 'auto', silenceMs: 1500 };
  c.stream.send('lock', lock); await tick();
  assert.equal(c.button('A').children.filter(x => x?.type === 'button').length, 1);
  assert.equal(controls()[0].children[0], '暂停'); assert.equal(controls()[1].children[0], '退出控屏');
  await controls()[0].props.onClick(); assert.match(c.posts.at(-1)[0], /lock\/pause/);
  c.stream.send('lock', { ...lock, paused: true }); assert.equal(c.media.stopped, 1);
  assert.equal(dock().children[1].children[0].children[0], '已暂停（点恢复继续）');
  assert.equal(controls()[0].children[0], '恢复'); assert.equal(c.button('A').children[0].children[0], '已暂停 · 点恢复');
  await controls()[0].props.onClick(); assert.match(c.posts.at(-1)[0], /lock\/resume/);
  c.stream.send('lock', lock); c.stream.send('lock', lock); await tick();
  assert.equal(c.media.opened, 2); assert.equal(c.posts.filter(([url]) => url.includes('voice/start')).length, 2);
  await controls()[1].props.onClick(); assert.match(c.posts.at(-1)[0], /emergency-stop/);
  c.stream.send('lock', { locked: false }); assert.equal(dock(), null);
  assert.equal(c.button('A').children[0].children[0], 'Skywing');
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
  for (const key of ['inputMode', 'bargeInMode', 'silenceMs']) assert.ok(source.includes(`field('${key}', 'voice', '${key}'`));
  assert.match(c.dict.zh.silenceHint, /1500ms 默认.*2500ms 慢思考.*4000ms 长停顿/);
});

test('client: hold gates PCM, serializes commit, Esc clears, Ctrl combinations never send, manual skips playback', async () => {
  let processor, playing;
  const node = () => ({ connect() {}, disconnect() {} });
  class AudioContext {
    sampleRate = 16000; currentTime = 0;
    createMediaStreamSource() { return node(); }
    createScriptProcessor() { return processor = node(); }
    decodeAudioData() { return Promise.resolve({ duration: 1 }); }
    createBufferSource() { return playing = { connect() {}, start() {}, stop() {} }; }
  }
  const c = loadClient({ AudioContext }); c.stream.onopen();
  const lock = { ...clientLock, inputMode: 'hold', bargeInMode: 'manual' };
  c.stream.send('lock', lock); await tick();
  const pcm = () => processor.onaudioprocess({ inputBuffer: { getChannelData: () => [.25, .5] } });
  const button = c.slots[3].render({ sessionId: 'A' }).children[2].children.find(x => x?.type === 'button');
  assert.equal(button.children[0], '按住说话 (或长按 Ctrl)');
  const down = () => button.props.onPointerDown({ button: 0, currentTarget: {} });
  const paths = () => c.posts.map(([p]) => p.split('voice/')[1].split('?')[0]);
  pcm(); assert.deepEqual(paths(), ['start']);
  down(); pcm(); pcm(); button.props.onPointerUp(); pcm(); await tick();
  assert.deepEqual(paths(), ['start', 'audio', 'audio', 'commit']);
  down(); pcm(); c.keys.keydown({ key: 'Escape' }); button.props.onPointerUp(); await tick();
  assert.deepEqual(paths().slice(-2), ['audio', 'clear']);
  c.keys.keydown({ key: 'Control' }); c.keys.keydown({ key: 'c' }); c.keys.keyup({ key: 'Control' }); pcm();
  assert.equal(paths().length, 6);
  c.keys.keydown({ key: 'Control' }); await delay(230); pcm(); c.keys.keyup({ key: 'Control' }); await tick();
  assert.deepEqual(paths().slice(-2), ['audio', 'commit']);
  c.stream.send('lock', { ...lock, inputMode: 'toggle' }); await tick();
  c.stream.send('tts_audio', { data: wav, caption: '听' }); await tick();
  pcm(); assert.equal(paths().at(-1), 'start'); playing.onended(); pcm(); assert.equal(paths().at(-1), 'audio');
});

test('client dispatch fallback always queues only for the owning active butler lease', async () => {
  const submitted = [];
  const c = loadClient({ sessions: { binding: id => ({ session: { running: true, prompt: (parts, mode) => submitted.push([id, parts[0].text, mode]) } }) } });
  c.stream.onopen(); c.stream.send('lock', { ...clientLock, routeMode: 'realtime_butler' });
  for (const lockedAt of [2, 1]) c.stream.send('main_brain_dispatch', { lockedAt, request: 'check', sessionId: 'A' });
  await tick(); assert.deepEqual(submitted, [['A', 'check', 'queue']]);
});

test('exit detaches an unresolved voice dial; late resolution cannot close the new socket', { timeout: 3000 }, async t => {
  const dial = Promise.withResolvers(), started = Promise.withResolvers();
  let first = true, closed = 0;
  const voice = new DashScopeRealtimeVoice({ ...fixture(t), connect() {
    if (first) { first = false; started.resolve(); return dial.promise; }
    return { send() {}, close() { closed++; } };
  } });
  const { post } = await host(t, {}, { voice });
  await post('lock/acquire', owner);
  const old = post('voice/start', owner, 400); await started.promise;
  await post('emergency-stop', {}); await post('lock/acquire', owner); await post('voice/start', owner);
  dial.resolve({ send() {}, close() {} }); await old;
  assert.equal(closed, 0); assert.equal(voice.status().state, 'listening');
});

test('host butler fallback uses owner SSE only and returns unavailable without a dispatcher', { timeout: 3000 }, async t => {
  const { post, hooks, api, url } = await host(t);
  await post('lock/acquire', owner);
  const ask = () => api.mainBrain.ask({ sessionId: 'A', request: '检查文件' });
  assert.deepEqual(await ask(), { status: 'unavailable' });
  const reader = (await fetch(url + 'events?tabId=tab-A')).body.getReader();
  const pending = ask();
  let wire = ''; const decoder = new TextDecoder();
  while (!wire.includes('event: main_brain_dispatch')) wire += decoder.decode((await reader.read()).value, { stream: true });
  assert.match(wire, /检查文件/);
  await Array.fromAsync(hooks.get('llm/stream')(owner, async function* () { yield { type: 'text-delta', text: '完成' }; }));
  assert.deepEqual(await pending, { status: 'done', reply: '完成' }); await reader.cancel();
});

// ---- M2.6 Audit #1 regressions ----

test('finishKind normalizes DSH finish chunks, string reasons and legacy finishReason', async () => {
  const { finishKind, incompleteFinish } = await import('../lib/web-api.js');
  assert.equal(finishKind({ type: 'finish', reason: { kind: 'aborted', failure: {} } }), 'aborted');
  assert.equal(finishKind({ type: 'finish', reason: 'tool-calls' }), 'tool-calls');
  assert.equal(finishKind({ type: 'text-delta', finishReason: 'tool-calls' }), 'tool-calls');
  assert.equal(finishKind({ type: 'text-delta', text: 'x' }), undefined);
  assert.equal(finishKind(null), undefined);
  for (const kind of ['aborted', 'error']) assert.equal(incompleteFinish({ type: 'finish', reason: { kind } }), true);
  for (const kind of ['stop', 'tool-calls', 'max-tokens']) assert.equal(incompleteFinish({ type: 'finish', reason: { kind } }), false);
});

test('DSH finish chunks: aborted interrupts the butler, tool-calls waits for the final reply', { timeout: 5000 }, async t => {
  const { voice, sent, ask } = socketFixture(t, { mainBrain: { asyncDispatch: false } });
  const { hooks, post } = await host(t, { sessionController: { prompt: () => {} } }, { voice });
  await post('lock/acquire', owner); await post('voice/start', owner);
  const run = (...chunks) => Array.fromAsync(hooks.get('llm/stream')(owner, async function* () { yield* chunks; }));
  const output = () => JSON.parse(sent.at(-2).item.output);
  for (const reason of [{ kind: 'aborted', failure: { message: 'user' } }, 'aborted', { kind: 'error', failure: {} }]) {
    const id = 'abort-' + sent.length; ask(id);
    await run({ type: 'text-delta', text: '我正在改' }, { type: 'finish', reason }); await tick();
    assert.equal(sent.at(-2).item.call_id, id); assert.deepEqual(output(), { status: 'interrupted' });
  }
  for (const reason of [{ kind: 'tool-calls' }, 'tool-calls']) {
    const id = 'tools-' + sent.length, before = sent.length; ask(id);
    await run({ type: 'text-delta', text: '我先看看文件。' }, { type: 'finish', reason }); await tick();
    assert.equal(sent.length, before, 'a tool step never answers the butler');
    await run({ type: 'text-delta', text: '已修好。' }, { type: 'finish', reason: { kind: 'stop' } }); await tick();
    assert.equal(sent.at(-2).item.call_id, id); assert.deepEqual(output(), { status: 'done', reply: '已修好。' });
  }
});

test('DSH aborted finish chunk stops MiMo narration without flushing the unfinished tail', { timeout: 5000 }, async t => {
  for (const reason of [{ kind: 'aborted', failure: {} }, 'aborted']) {
    const bodies = [];
    const { hooks, post, url, home } = await host(t, {}, { fetch: (_, req) => { bodies.push(JSON.parse(req.body)); return new Promise(() => {}); } });
    writeFileSync(join(home, 'voice-mode.settings.json'), JSON.stringify({ mimoApiKey: randomUUID() }));
    const reader = (await fetch(url + 'events?tabId=tab-A')).body.getReader();
    await post('lock/acquire', conversation);
    const chunks = await Array.fromAsync(hooks.get('llm/stream')(owner, async function* () {
      yield { type: 'text-delta', text: '一。二' }; yield { type: 'finish', reason };
    }));
    assert.equal(chunks.length, 2, 'the tap stays transparent');
    let wire = ''; const decoder = new TextDecoder();
    while (!/"state":"idle"/.test(wire.split('event: main_turn').slice(1).join(''))) wire += decoder.decode((await reader.read()).value, { stream: true });
    await tick();
    assert.ok(bodies.every(b => !b.messages[0].content.includes('二')), 'unfinished tail is never synthesized');
    await reader.cancel();
  }
});

test('ambient speech_started mutes playback but never aborts ask_main_brain; stop, pause and exit still do', { timeout: 5000 }, async t => {
  const { voice, sent, receive, ask } = socketFixture(t, { mainBrain: { asyncDispatch: false } });
  let prompts = 0;
  const { post } = await host(t, { sessionController: { prompt: () => { prompts++; } } }, { voice });
  await post('lock/acquire', owner); await post('voice/start', owner);
  const deltas = []; voice.subscribe(e => { if (e.type === 'audio_delta') deltas.push(e); });
  ask('long'); await tick(); const before = sent.length;
  receive({ type: 'response.created', response: { id: 'r1' } });
  receive({ type: 'input_audio_buffer.speech_started' });
  receive({ type: 'response.audio.delta', response_id: 'r1', delta: 'AAA=' }); await tick();
  assert.equal(deltas.length, 0, 'the interrupted reply is muted');
  assert.ok(voice.status().events.some(e => e.type === 'barge_in'));
  assert.equal(voice.status().state, 'executing', 'main brain still working');
  assert.equal(sent.length, before, 'no interrupted result was sent');
  receive({ type: 'conversation.item.input_audio_transcription.completed', transcript: '顺便看看测试' }); await tick();
  assert.equal(sent.length, before, 'a casual follow-up does not cancel it either');
  receive({ type: 'conversation.item.input_audio_transcription.completed', transcript: '停止' }); await tick();
  assert.equal(sent.at(-2).item.call_id, 'long'); assert.deepEqual(JSON.parse(sent.at(-2).item.output), { status: 'interrupted' });
  // Pause and exit tear down the voice session, which releases the main-brain waiter.
  for (const teardown of [async () => { await post('lock/pause', owner); await post('lock/resume', owner); },
    async () => { await post('emergency-stop', {}); await post('lock/acquire', owner); }]) {
    await post('voice/start', owner); ask('t' + prompts); await tick(); const n = prompts;
    await teardown(); await post('voice/start', owner);
    ask('again' + n); await tick();
    assert.equal(prompts, n + 1, 'the previous waiter was released, so a new ask dispatches');
  }
});

test('client: manual barge-in + hold-to-talk flushes playback and records immediately', async () => {
  let processor, source;
  const node = () => ({ connect() {}, disconnect() {} });
  class AudioContext {
    sampleRate = 16000; currentTime = 0;
    createMediaStreamSource() { return node(); }
    createScriptProcessor() { return processor = node(); }
    decodeAudioData() { return Promise.resolve({ duration: 1 }); }
    createBufferSource() { return source = { connect() {}, start() {}, stop() { this.stopped = true; } }; }
  }
  const c = loadClient({ AudioContext }); c.stream.onopen();
  const lock = { ...clientLock, inputMode: 'hold', bargeInMode: 'manual' };
  c.stream.send('lock', lock); await tick();
  const dock = () => c.slots[3].render({ sessionId: 'A' });
  dock();
  const pcm = () => processor.onaudioprocess({ inputBuffer: { getChannelData: () => [.25, .5] } });
  const paths = () => c.posts.map(([p]) => p.split('voice/')[1]?.split('?')[0]).filter(Boolean);
  c.stream.send('tts_audio', { data: wav, caption: '播报' }); await tick(); await tick();
  assert.equal(c.state().playing, true);
  const first = source;
  const button = dock().children[2].children.find(x => x?.type === 'button');
  button.props.onPointerDown({ button: 0, currentTarget: {} });
  assert.equal(first.stopped, true, 'holding stops playback'); assert.equal(c.state().playing, false);
  pcm(); assert.deepEqual(paths(), ['start', 'audio']);
  c.stream.send('tts_audio', { data: wav, caption: '迟到的' }); await tick(); await tick();
  pcm(); assert.deepEqual(paths(), ['start', 'audio', 'audio'], 'a late chunk cannot silence the mic mid-hold');
  button.props.onPointerUp(); await tick();
  assert.equal(paths().at(-1), 'commit');
  // Ctrl hold behaves the same way.
  c.stream.send('tts_audio', { data: wav, caption: '再播' }); await tick(); await tick();
  c.keys.keydown({ key: 'Control' }); await delay(230);
  assert.equal(c.state().playing, false); pcm(); c.keys.keyup({ key: 'Control' }); await tick();
  assert.deepEqual(paths().slice(-2), ['audio', 'commit']);
});

test('client: Ctrl+wheel and Ctrl+click cancel a Ctrl hold instead of sending a turn', async () => {
  let processor;
  const node = () => ({ connect() {}, disconnect() {} });
  class AudioContext { sampleRate = 16000; createMediaStreamSource() { return node(); } createScriptProcessor() { return processor = node(); } }
  const c = loadClient({ AudioContext }); c.stream.onopen();
  c.stream.send('lock', { ...clientLock, inputMode: 'hold', bargeInMode: 'auto' }); await tick();
  const pcm = () => processor.onaudioprocess({ inputBuffer: { getChannelData: () => [.25, .5] } });
  const paths = () => c.posts.map(([p]) => p.split('voice/')[1]?.split('?')[0]).filter(Boolean);
  c.keys.keydown({ key: 'Control' }); await delay(230); pcm();
  c.keys.wheel({ ctrlKey: true }); c.keys.keyup({ key: 'Control' }); await tick();
  assert.deepEqual(paths(), ['start', 'audio', 'clear']);
  c.keys.keydown({ key: 'Control' }); c.keys.pointerdown({ ctrlKey: true }); await delay(230); pcm();
  c.keys.keyup({ key: 'Control' }); await tick();
  assert.deepEqual(paths(), ['start', 'audio', 'clear'], 'a pending Ctrl hold never starts');
  c.keys.wheel({ ctrlKey: false }); assert.equal(paths().length, 3);
});

test('client: voice failure message survives a 409 from voice/stop teardown', async () => {
  const c = loadClient({ fetch: async url => /voice\/start/.test(url)
    ? Response.json({ ok: false, error: 'Voice credential missing or invalid' }, { status: 400 })
    : /voice\/stop/.test(url) ? Response.json({ ok: false, code: 'locked_by_other' }, { status: 409 }) : Response.json({ ok: true }) });
  c.stream.onopen(); c.slots[3].render({ sessionId: 'A' });
  c.stream.send('lock', clientLock);
  for (let i = 0; i < 10 && !c.posts.some(([u]) => /voice\/stop/.test(u)); i++) await tick();
  await delay(10);
  assert.ok(c.posts.some(([u]) => /voice\/stop/.test(u)));
  assert.match(c.state().error, /麦克风或实时连接失败.*Voice credential missing or invalid/);
  assert.doesNotMatch(c.state().error, /另一对话/);
});

test('client: main_brain_dispatch without a session binding reports a clean error', async () => {
  const c = loadClient({ sessions: { binding: () => undefined } });
  c.stream.onopen(); c.slots[3].render({ sessionId: 'A' });
  c.stream.send('lock', { ...clientLock, routeMode: 'realtime_butler', speechOutputMode: 'realtime' }); await tick();
  c.stream.send('main_brain_dispatch', { lockedAt: 1, request: 'check', sessionId: 'A' }); await tick(); await tick();
  assert.match(c.state().error, /未能发送到控屏对话/); assert.doesNotMatch(c.state().error, /undefined|TypeError/);
});

test('client: a failed pause request reopens the microphone it closed', async () => {
  const c = loadClient({ fetch: async url => /lock\/pause/.test(url) ? new Response('{}', { status: 500 }) : Response.json({ ok: true }) });
  c.stream.onopen();
  c.stream.send('lock', { ...clientLock, routeMode: 'realtime_butler', speechOutputMode: 'realtime' }); await tick(); await tick();
  assert.equal(c.media.opened, 1);
  const row = c.slots[3].render({ sessionId: 'A' }).children[1];
  row.children.find(x => x?.type === 'button' && x.children[0] === '暂停').props.onClick();
  for (let i = 0; i < 10 && c.media.opened < 2; i++) await tick();
  assert.equal(c.media.opened, 2); assert.match(c.state().error, /HTTP 500/);
});

test('voice/test handshake: works unlocked, paused or by the owner; refused only for an active other tab', async t => {
  let dials = 0;
  const voice = new DashScopeRealtimeVoice({ ...fixture(t), connect: () => { dials++; return { send() {}, close() {} }; } });
  const { post } = await host(t, {}, { voice });
  const other = { tabId: 'tab-B' };
  await post('voice/test', other);
  await post('lock/acquire', owner);
  await post('voice/test', other, 409); await post('voice/test', {}, 409);
  await post('voice/test', owner);
  await post('lock/pause', owner);
  await post('voice/test', other); await post('voice/test', owner);
  await post('voice/start', owner, 409);
  await post('lock/resume', owner); await post('voice/test', other, 409);
  await post('lock/release', owner); await post('voice/test', other);
  assert.equal(dials, 5);
});

test('legacy M2 config.json (voice: Tina, no pacing or route fields) defaults to butler/realtime/1500/toggle/auto', async t => {
  const { post, home, api } = await host(t);
  mkdirSync(join(home, 'skywing'), { recursive: true });
  writeFileSync(join(home, 'skywing', 'config.json'), JSON.stringify({ enabled: true, voice: { enabled: true, kind: 'dashscope-qwen-omni-realtime',
    model: 'qwen3.8-omni-flash-realtime', region: 'beijing', voice: 'Tina', audioOnly: true } }));
  const voice = api.getConfig().voice;
  assert.deepEqual({ routeMode: voice.routeMode, speechOutputMode: voice.speechOutputMode, silenceMs: voice.silenceMs, inputMode: voice.inputMode,
    bargeInMode: voice.bargeInMode, autoSend: voice.autoSend, voice: voice.voice }, { routeMode: 'realtime_butler', speechOutputMode: 'realtime',
    silenceMs: 1500, inputMode: 'toggle', bargeInMode: 'auto', autoSend: true, voice: 'Tina' });
  const { lock } = await post('lock/acquire', owner);
  assert.deepEqual({ routeMode: lock.routeMode, speechOutputMode: lock.speechOutputMode, silenceMs: lock.silenceMs, inputMode: lock.inputMode,
    bargeInMode: lock.bargeInMode, autoSend: lock.autoSend }, { routeMode: 'realtime_butler', speechOutputMode: 'realtime', silenceMs: 1500,
    inputMode: 'toggle', bargeInMode: 'auto', autoSend: true });
});

test('SessionLock: a repeated pause is idempotent and cannot break a resume waiting on the halt', { timeout: 5000 }, async () => {
  const stop = Promise.withResolvers(); let stops = 0;
  const lock = new SessionLock({ onStop: () => { stops++; return stop.promise; } });
  lock.acquire(owner);
  const first = lock.pause(owner);
  const paused = lock.status();
  const resumed = lock.resume(owner);
  const again = lock.pause(owner);
  assert.equal(lock.status(), paused, 'no republish while already paused');
  stop.resolve();
  assert.equal((await first).ok, true); assert.equal((await again).ok, true);
  const result = await resumed;
  assert.equal(result.ok, true); assert.equal(lock.status().paused, false); assert.equal(stops, 1);
});

test('DashScope: cancelled response drops queued function_call_arguments.done instead of replying to a dead call_id', async t => {
  let runs = 0, receive;
  const sent = [];
  const voice = new DashScopeRealtimeVoice({
    ...fixture(t),
    orchestrator: {
      observeOnce: async () => { runs++; return { activeWindow: { app: 'a', title: 't' }, controls: [] }; },
      emergencyStop: async () => {},
    },
    connect: (_, __, handlers) => {
      receive = data => handlers.message(JSON.stringify(data));
      return { send: packet => sent.push(packet), close() {} };
    },
  });
  await voice.start({ routeMode: 'realtime_butler', speechOutputMode: 'realtime', sessionId: 'A' });
  const before = sent.length;
  receive({ type: 'response.created', response: { id: 'resp_cancelled' } });
  receive({ type: 'response.function_call_arguments.done', response_id: 'resp_cancelled', call_id: 'call_dead', name: 'observe_desktop', arguments: '{}' });
  assert.equal(runs, 0, 'waits for response.done before executing DashScope tool call');
  receive({ type: 'response.done', response: { id: 'resp_cancelled', status: 'cancelled' } });
  await tick();
  assert.equal(runs, 0, 'cancelled tool call is never executed');
  assert.equal(sent.length, before, 'no function_call_output sent for cancelled call_id');
  // Completed response executes and submits function_call_output + response.create.
  receive({ type: 'response.created', response: { id: 'resp_ok' } });
  receive({ type: 'response.function_call_arguments.done', response_id: 'resp_ok', call_id: 'call_live', name: 'observe_desktop', arguments: '{}' });
  receive({ type: 'response.done', response: { id: 'resp_ok', status: 'completed' } });
  await tick();
  assert.equal(runs, 1);
  assert.equal(sent.at(-2)?.item?.call_id, 'call_live');
  assert.equal(sent.at(-1)?.type, 'response.create');
});

test('DashScope: recoverable call_id error keeps live voice session open; fatal error still ends it', async t => {
  const { voice, receive } = socketFixture(t);
  await voice.start({ routeMode: 'realtime_butler', speechOutputMode: 'realtime', sessionId: 'A' });
  receive({ type: 'error', error: { type: 'invalid_request_error', message: 'Unknown function call id: call_543ffcea355e4380a1287fba' } });
  assert.equal(voice.status().state, 'listening', 'recoverable turn error does not kill the live session');
  assert.ok(voice.status().events.some(e => e.type === 'action' && /语音服务提示：Unknown function call id/.test(e.text)));
  receive({ type: 'error', error: { message: "Voice 'Cherry' is not supported." } });
  assert.equal(voice.status().state, 'error', 'fatal error still terminates the session');
  assert.ok(voice.status().events.some(e => e.type === 'action' && /语音服务错误：Voice 'Cherry'/.test(e.text)));
});

// ---- Standalone sidebar page, mark and localized chrome ----------------------------------

// A host with scoped service injection (DSH 0.3.0+). Views render through the same vnode shim,
// with hook state supplied by index so a view can be rendered as a pure function.
function loadHost({ lang = 'zh', activePanelId = 'dsh-skywing', inject = true } = {}) {
  const slots = [], disposed = [], selected = [];
  let plugin, dict, index = 0, state = [];
  const react = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState(initial) { const i = index++; return [state[i] ?? (typeof initial === 'function' ? initial() : initial), () => {}]; },
    useEffect() {}, useRef: () => ({}),
  };
  const window = { crypto: { randomUUID: () => owner.tabId }, addEventListener() {}, __ModuleLoader__: { load({ factory }) { plugin = factory(() => react); } } };
  runInNewContext(readFileSync(new URL('../client.js', import.meta.url), 'utf8'), { window, setTimeout, clearTimeout, AbortController,
    fetch: async () => Response.json({ ok: true }) });
  const layout = { panelInfo: { getSnapshot: () => ({ activePanelId }) }, selectPanel: id => selected.push(id) };
  const cleanups = [];
  plugin.apply({ effect: fn => fn(), ...(inject && { inject: (names, fn) => { assert.equal(String(names), 'layout'); fn({ layout }); } }),
    locale: { register: (_, d) => { dict = d; }, bind: () => key => dict[lang][key] },
    slots: { inject: (name, fn) => { const off = fn(); if (typeof off === 'function') cleanups.push([name, off]); },
      register(props, render) { slots.push({ ...props, render }); return () => disposed.push(props.name); } } });
  const slot = name => slots.find(s => s.name === name);
  // Expand function components so assertions see the final element tree.
  const expand = node => Array.isArray(node) ? node.map(expand) : !node || typeof node !== 'object' ? node
    : typeof node.type === 'function' ? expand(node.type(node.props)) : { ...node, children: expand(node.children) };
  const render = (name, props, hooks = []) => { index = 0; state = hooks; return expand(slot(name).render(props)); };
  const text = node => Array.isArray(node) ? node.map(text).join('') : !node || node === true ? '' : typeof node === 'object' ? text(node.children) : String(node);
  const find = (node, test, out = []) => {
    if (Array.isArray(node)) node.forEach(n => find(n, test, out));
    else if (node && typeof node === 'object') { if (test(node)) out.push(node); find(node.children, test, out); }
    return out;
  };
  return { slots, slot, render, text, find, dict, disposed, selected, cleanups };
}
const pageData = {
  config: { subBrain: { provider: 'chatgpt', model: 'gpt-6.1-terra', reasoningEffort: 'none', maxBatchActions: 5, defaultMaxSteps: 15 }, safety: { mode: 'tiered' }, uia: { enabled: true },
    actuator: { kind: 'deskdive', binaryPath: 'C:\\Tools\\deskdive.exe', defaultMonitorId: null, fallbackMode: 'flash-borrow', virtualCursor: true, pauseOnCursorEnter: true },
    voice: { kind: 'dashscope-qwen-omni-realtime', model: 'qwen3.8-omni-flash-realtime', region: 'beijing', voice: 'Tina', audioOnly: true, routeMode: 'realtime_butler',
      speechOutputMode: 'realtime', inputMode: 'toggle', bargeInMode: 'auto', silenceMs: 1500, autoSend: true, proxyUrl: '', mimoVoice: '', mimoBaseUrl: '', mimoModel: '' } },
  providers: [{ id: 'chatgpt', name: 'ChatGPT' }], models: { chatgpt: [{ id: 'gpt-6.1-terra' }] }, monitors: [],
  voiceCredentials: { dashscope: { configured: true, source: 'secrets' }, gemini: { configured: false } }, mimoCredential: { configured: true, source: 'voice-mode' },
};
const liveLock = { ...clientLock, paused: false, sessionTitle: 'Quarterly report', routeMode: 'realtime_butler', speechOutputMode: 'realtime', inputMode: 'toggle', bargeInMode: 'auto', silenceMs: 1500 };
// Panel hook order: tab, data, patch, secrets, notice, status, runtime snapshot, utterance.
const panelState = (tab, runtime) => [tab, pageData, {}, undefined, '', { actuator: { kind: 'deskdive', running: true }, uia: { supported: true, enabled: true } }, runtime];

test('client: sidebar「更多」page, its panel and the settings mark register after the four original slots', () => {
  const c = loadHost();
  assert.deepEqual(c.slots.map(s => s.name), ['plugins.bundle.config', 'settings.section', 'conversation.input.right', 'conversation.input.dock',
    'settings.section.icon', 'main', 'sidebar.panellist']);
  const { render: _page, ...page } = c.slot('main'), { render: _row, label, ...row } = c.slot('sidebar.panellist'), { render: _icon, ...icon } = c.slot('settings.section.icon');
  assert.deepEqual({ ...page, inject: page.inject().t('nav') }, { name: 'main', key: 'dsh-skywing', locale: 'dsh-skywing', inject: 'Skywing 控屏与语音' });
  assert.deepEqual(row, { name: 'sidebar.panellist', id: 'dsh-skywing', order: 55, locale: 'dsh-skywing' });
  assert.equal(label(), 'Skywing 控屏与语音');
  assert.deepEqual(icon, { name: 'settings.section.icon', id: 'skywing', locale: 'dsh-skywing' });
  // The mark is one currentColor SVG that follows the size the host asks for.
  for (const name of ['sidebar.panellist', 'settings.section.icon']) {
    const svg = c.render(name, { size: 20 });
    assert.deepEqual([svg.type, svg.props.viewBox, svg.props.width, svg.props.height], ['svg', '0 0 16 16', 20, 20]);
    assert.equal(c.render(name).props.width, 16);
    const paints = c.find(svg, n => n.props.fill || n.props.stroke).flatMap(n => [n.props.fill, n.props.stroke]).filter(v => v && v !== 'none');
    assert.ok(paints.length >= 3 && paints.every(v => v === 'currentColor'));
  }
});

test('client: hosts without scoped injection keep exactly the four original slots', () => {
  const c = loadHost({ inject: false });
  assert.deepEqual(c.slots.map(s => s.name), ['plugins.bundle.config', 'settings.section', 'conversation.input.right', 'conversation.input.dock']);
});

test('client: removing the sidebar entry leaves the page only when it is the active panel', () => {
  for (const [activePanelId, expected] of [['dsh-skywing', [null]], ['plugins', []]]) {
    const c = loadHost({ activePanelId });
    const [, off] = c.cleanups.find(([name]) => name === 'sidebar.panellist');
    off();
    assert.deepEqual(c.selected, expected, activePanelId);
    assert.deepEqual(c.disposed.sort(), ['main', 'sidebar.panellist']);
  }
});

test('client: the standalone page is a full workbench: hero, status pills, tabs, grouped cards, credentials, console', () => {
  const c = loadHost();
  const idle = { lock: { locked: false }, state: 'idle', entries: [], main: 'idle' };
  const page = c.render('main', {}, panelState('desktop', idle));
  assert.equal(page.props.className, 'sky-standalone-page');
  const [root] = page.children;
  assert.equal(root.props.className, 'sky standalone');
  assert.equal(c.render('settings.section', {}, panelState('desktop', idle)).props.className, 'sky', 'the settings section stays compact');
  const hero = root.children.find(n => n?.props?.className === 'hero');
  assert.equal(c.find(hero, n => n.type === 'svg').length, 1);
  assert.equal(c.text(c.find(hero, n => n.type === 'h2')), 'Skywing 控屏与语音');
  assert.deepEqual(c.find(hero, n => n.props.className === 'badge').map(n => [c.text(n), n.props['data-tone']]), [['空闲', undefined], ['未锁定', undefined]]);
  assert.deepEqual(c.find(hero, n => n.type === 'button').map(n => [c.text(n), n.props.className]), [['新建控屏对话', 'primary'], ['停止并释放', 'danger']]);
  const tabs = root.children.find(n => n?.props?.role === 'tablist');
  assert.deepEqual(tabs.children.map(n => [c.text(n), n.props['aria-selected']]), [['桌面与双屏', true], ['实时语音', false], ['状态与诊断', false]]);
  assert.deepEqual(c.find(root, n => n.type === 'h3').map(c.text), ['视觉小脑', '执行器与屏幕']);
  // A listed ID needs no second input; an unlisted one gets its own.
  const provider = c.find(root, n => n.type === 'label' && n.children[0] === '小脑渠道')[0];
  assert.equal(c.find(provider, n => n.type === 'input').length, 0);
  const custom = structuredClone(pageData); custom.config.subBrain.provider = 'my-proxy';
  const odd = c.render('main', {}, ['desktop', custom, {}, undefined, '', {}, idle]);
  assert.equal(c.find(c.find(odd, n => n.type === 'label' && n.children[0] === '小脑渠道')[0], n => n.type === 'input')[0].props.value, 'my-proxy');

  const entries = [{ role: 'user', text: '打开表格', final: true }, { role: 'assistant', text: '好的' }, { type: 'action', text: 'run_desktop_task: done' }];
  const live = { lock: liveLock, state: 'listening', entries, main: 'idle' };
  const voice = c.render('main', {}, panelState('voice', live)).children[0];
  assert.deepEqual(c.find(voice, n => n.props.className === 'cred').map(n => [c.text(n.children[0]), n.props['data-on'], c.text(n.children[1])]),
    [['百炼 Key', 'true', '已配置 · secrets'], ['Gemini Key', 'false', '未配置'], ['小米 MiMo', 'true', '已复用 voice-mode']]);
  const [state, binding] = c.find(voice.children.find(n => n?.props?.className === 'hero'), n => n.props.className === 'badge');
  assert.deepEqual([c.text(state), state.props['data-tone']], ['聆听中', 'live'], 'animated dot while listening');
  assert.deepEqual([c.text(binding), binding.props['data-tone']], ['已锁定 · Quarterly report', 'on']);
  assert.ok(c.find(voice, n => n.type === 'button' && c.text(n) === '回到控屏对话').length, 'a locked page offers the way back instead of a second session');
  const log = c.find(voice, n => n.props.role === 'log')[0];
  assert.deepEqual([...log.children[0]].map(n => [n.props['data-role'], c.text(n.children[0]), n.children[1]]),
    [['user', '你', '打开表格'], ['assistant', '管家', '好的'], ['action', '系统', 'run_desktop_task: done']]);
  assert.match(c.text(c.find(c.render('main', {}, panelState('voice', idle)), n => n.props.role === 'log')), /暂无记录/);
});

test('client: every label on the page, dock and composer button is localized (no Chinese in the English UI)', () => {
  const c = loadHost({ lang: 'en' });
  const live = { lock: liveLock, state: 'listening', entries: [], main: 'idle', subtitle: '' };
  const views = [
    ...['desktop', 'voice', 'status'].map(tab => c.render('main', {}, panelState(tab, live))),
    c.render('main', {}, ['desktop', undefined, {}, undefined, '', {}, live]),
    c.render('conversation.input.dock', { sessionId: 'B' }, [live]),
    c.render('conversation.input.dock', { sessionId: 'A' }, [{ ...live, lock: { ...liveLock, paused: true, inputMode: 'hold' } }]),
    c.render('conversation.input.dock', { sessionId: 'A' }, [{ ...live, lock: { ...liveLock, inputMode: 'hold' } }]),
    ...[live, { ...live, lock: { ...liveLock, paused: true } }, { ...live, lock: { ...liveLock, ownerTabId: 'other' } }, { ...live, lock: { locked: false } }]
      .map(rt => c.render('conversation.input.right', { sessionId: 'A' }, [rt])),
  ];
  const attrs = node => Array.isArray(node) ? node.flatMap(attrs) : !node || typeof node !== 'object' ? []
    : [node.props.title, node.props['aria-label'], node.props.placeholder, ...attrs(node.children)].filter(v => typeof v === 'string');
  // Visible text only: the stylesheet is not copy.
  const visible = node => Array.isArray(node) ? node.map(visible) : node && typeof node === 'object' ? (node.type === 'style' ? null : { ...node, children: visible(node.children) }) : node;
  for (const view of views) {
    const copy = c.text(visible(view));
    assert.ok(copy.trim(), 'the view rendered');
    assert.doesNotMatch(copy, /[\u4e00-\u9fff]/);
    assert.doesNotMatch(attrs(view).join('\n'), /[\u4e00-\u9fff]/);
  }
  assert.match(c.text(visible(views[1])), /Voice session[\s\S]*Xiaomi MiMo speech output[\s\S]*Voice console/);
  assert.deepEqual(Object.keys(c.dict.zh).sort(), Object.keys(c.dict.en).sort());
  assert.ok(Object.values(c.dict.en).every(v => typeof v === 'string' && v.trim() && !/[\u4e00-\u9fff]/.test(v)));
});

test('client: standalone ASR settings are bilingual, support custom IDs and stay out of Gemini', () => {
  for (const lang of ['zh', 'en']) {
    const c = loadHost({ lang });
    const state = panelState('voice', { lock: { locked: false }, state: 'idle', entries: [], main: 'idle' });
    const render = voice => c.render('settings.section', {}, state.map((value, i) => i === 2 ? { voice } : value));
    const label = view => c.find(view, n => n.type === 'label' && n.children[0] === c.dict[lang].asrModel)[0];
    const view = render({ ...conversation, asrModel: 'fun-asr-realtime' });
    const select = c.find(label(view), n => n.type === 'select')[0];
    assert.deepEqual(Array.from(select.children, n => n.props.value), ['', 'paraformer-realtime-v2', 'fun-asr-realtime', 'gummy-realtime-v1']);
    assert.equal(select.props.value, 'fun-asr-realtime');
    assert.ok(c.text(view).includes(c.dict[lang].asrHint));
    const custom = render({ asrModel: 'custom-id' });
    assert.equal(c.find(label(custom), n => n.type === 'input')[0].props.value, 'custom-id');
    assert.equal(label(render({ kind: 'gemini-live' })), undefined);
    if (lang === 'en') {
      assert.match(c.text(view), /DashScope real-time ASR model.*separately billed/);
      assert.doesNotMatch(c.text(view) + c.text(custom), /\p{Script=Han}/u);
      const client = loadClient({ lang });
      client.stream.onopen(); client.slots[3].render({ sessionId: 'A' });
      client.stream.send('action', { type: 'action', text: '语音服务提示：ASR finish-task failed' });
      assert.equal(client.state().subtitle, 'Voice service notice: ASR finish-task failed');
      client.stream.send('action', { type: 'action', text: '语音服务错误：InvalidParameter: Model unavailable' });
      client.stream.send('state', { state: 'error' });
      assert.equal(client.state().error, 'Voice service error: InvalidParameter: Model unavailable');
      assert.doesNotMatch(JSON.stringify(client.state().entries), /\p{Script=Han}/u);
    } else assert.match(c.text(view), /百炼实时语音识别模型.*计费/);
  }
});

test('client: composer button is a single control with the mark, lit only while it controls; dock dot follows state', () => {
  const c = loadHost();
  const button = rt => c.render('conversation.input.right', { sessionId: 'A' }, [rt]).children[0];
  const base = { state: 'listening', entries: [], main: 'idle' };
  const lit = button({ ...base, lock: liveLock }), paused = button({ ...base, lock: { ...liveLock, paused: true } });
  const other = button({ ...base, lock: { ...liveLock, ownerTabId: 'other' } }), off = button({ ...base, lock: { locked: false } });
  for (const b of [lit, paused, other, off]) {
    assert.equal(typeof b.children[0], 'string', 'label first');
    assert.equal(b.children[1].type, 'svg');
    assert.equal(b.children.length, 2, 'no extra + control');
  }
  assert.match(lit.props.style.boxShadow, /rgba\(20,184,166/);
  assert.equal(lit.props.style.background, '#0d9488');
  for (const quiet of [paused, other, off]) { assert.equal(quiet.props.style.boxShadow, undefined); assert.equal(quiet.props.style.background, 'transparent'); }
  assert.equal(other.props.style.opacity, .4); assert.equal(other.props.disabled, true);
  const tone = rt => c.render('conversation.input.dock', { sessionId: 'A' }, [rt]).children[1].children[0].props['data-tone'];
  assert.equal(tone({ ...base, lock: liveLock }), 'live');
  assert.equal(tone({ ...base, lock: liveLock, state: 'executing' }), 'live');
  assert.equal(tone({ ...base, lock: { ...liveLock, paused: true } }), 'warn');
  assert.equal(tone({ ...base, lock: liveLock, state: 'error' }), 'bad');
  assert.equal(tone({ ...base, lock: liveLock, state: 'idle' }), undefined);
});

test('butler + MiMo: an ask_main_brain answer is spoken once, as the realtime summary, never as the raw main-brain stream', { timeout: 5000 }, async t => {
  const { voice, receive, ask } = socketFixture(t, { mainBrain: { asyncDispatch: false } });
  const captions = [];
  const { hooks, post, home } = await host(t, { sessionController: { prompt: () => {} } },
    { voice, fetch: (_, req) => { captions.push(JSON.parse(req.body).messages[0].content); return response(); } });
  writeFileSync(join(home, 'voice-mode.settings.json'), JSON.stringify({ mimoApiKey: randomUUID() }));
  await post('lock/acquire', { ...owner, speechOutputMode: 'mimo' }); await post('voice/start', owner);
  const stream = (...texts) => Array.fromAsync(hooks.get('llm/stream')(owner, async function* () {
    for (const text of texts) yield { type: 'text-delta', text };
    yield { type: 'finish', reason: { kind: 'stop' } };
  }));
  ask('one'); await tick();
  await stream('主脑原文第一句。', '主脑原文第二句。'); await delay(20);
  assert.deepEqual(captions, [], 'the realtime model summarizes a delegated answer, so the raw stream stays silent');
  receive({ type: 'response.created', response: { id: 'sum' } });
  receive({ type: 'response.text.delta', response_id: 'sum', delta: '主脑已完成。' });
  receive({ type: 'response.done', response: { id: 'sum', status: 'completed' } }); await delay(20);
  assert.deepEqual(captions, ['主脑已完成。']);
  // Without a pending ask the main-brain tap still narrates in butler mode, as before.
  await stream('直接对话。'); await delay(20);
  assert.deepEqual(captions, ['主脑已完成。', '直接对话。']);
});

test('client media: slow audio uploads drop stale PCM instead of killing the voice session, and empty chunks are skipped', async () => {
  let processor, releaseFirst;
  const node = () => ({ connect() {}, disconnect() {} });
  class AudioContext { sampleRate = 48000; createMediaStreamSource() { return node(); } createScriptProcessor() { return processor = node(); } }
  let audioCalls = 0;
  const c = loadClient({ AudioContext, fetch: async url => {
    if (/voice\/audio/.test(url) && ++audioCalls === 1) {
      await new Promise(resolve => { releaseFirst = resolve; });
    }
    return Response.json({ ok: true });
  } });
  c.stream.onopen();
  c.slots[3].render({ sessionId: 'A' });
  c.stream.send('lock', { ...clientLock, inputMode: 'toggle' }); await tick(); await tick();
  // One 48 kHz sample does not yield a 16 kHz output sample: must never upload a 0-byte audio frame.
  processor.onaudioprocess({ inputBuffer: { getChannelData: () => [.1] } });
  assert.equal(audioCalls, 0);
  // Flood > 30 chunks while upload #1 is slow: drops stale audio instead of calling voice/stop or showing an error.
  for (let i = 0; i < 32; i++) {
    processor.onaudioprocess({ inputBuffer: { getChannelData: () => [.1, .2, .3, .4, .5, .6] } });
  }
  assert.equal(c.state().error, '');
  assert.equal(c.posts.some(([u]) => /voice\/stop/.test(u)), false);
  releaseFirst();
  await delay(15);
  assert.equal(c.state().error, '');
  assert.equal(c.posts.some(([u]) => /voice\/stop/.test(u)), false);
});

test('client media: real pump errors surface server details and track.onended reports a specific reason', async () => {
  let processor;
  const node = () => ({ connect() {}, disconnect() {} });
  class AudioContext { sampleRate = 16000; createMediaStreamSource() { return node(); } createScriptProcessor() { return processor = node(); } }
  const c = loadClient({ AudioContext, fetch: async url => /voice\/audio/.test(url)
    ? Response.json({ ok: false, error: 'Voice session not ready' }, { status: 400 })
    : Response.json({ ok: true }) });
  c.stream.onopen();
  c.slots[3].render({ sessionId: 'A' });
  c.stream.send('lock', { ...clientLock, inputMode: 'toggle' }); await tick(); await tick();
  processor.onaudioprocess({ inputBuffer: { getChannelData: () => [.25, .5] } });
  for (let i = 0; i < 10 && !c.state().error; i++) await tick();
  assert.match(c.state().error, /Voice session not ready/);
});

async function conversationClient(t, options) {
  const prompts = [];
  const c = loadClient({ sessions: { binding: () => ({ session: { prompt: parts => prompts.push(parts[0].text) } }) } });
  const lock = { ...clientLock, ...options };
  c.stream.onopen(); c.stream.send('lock', lock); await tick();
  const { voice, receive, sent } = socketFixture(t, { voice: lock });
  t.after(() => voice.stop());
  voice.subscribe(e => c.stream.send(e.type === 'user_utterance' ? 'utterance' : e.type, e));
  await voice.start();
  if (sent[0].header?.action === 'run-task') receive({ header: { event: 'task-started' } });
  return { voice, receive, prompts, sent };
}

test('ASR client sends one prompt for multiple hold clauses plus the post-release final', async t => {
  const { voice, receive, prompts } = await conversationClient(t, { inputMode: 'hold', bargeInMode: 'manual', silenceMs: 1500 });
  voice.audio('AQI='); receive(asrSentence('打开')); receive(asrSentence('项目')); receive(asrSentence('read', false));
  assert.deepEqual(prompts, []);
  voice.commit(); receive(asrSentence('read')); receive(asrSentence('me'));
  assert.deepEqual(prompts, [], 'wait for the entire tail, not just key-up');
  receive({ header: { event: 'task-finished' } });
  assert.deepEqual(prompts, ['打开项目read me']);
});

test('ASR client waits full silenceMs on forced 60s cuts, credits observed pause (<=800ms), and Omni keeps 600ms credit', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const config = { inputMode: 'toggle', silenceMs: 2500 };
  // 1. Forced segment cut (final text grows with 0ms real silence) -> full 2500ms client wait.
  const para = await conversationClient(t, config);
  assert.equal(para.sent[0].payload.parameters.max_sentence_silence, 800);
  para.receive(asrSentence('前半句', false)); t.mock.timers.tick(50);
  para.receive(asrSentence('前半句刚好说到六十秒。')); // grew -> observedSilenceMs = 0
  t.mock.timers.tick(2499); assert.deepEqual(para.prompts, []);
  para.receive(asrSentence('后半', false)); t.mock.timers.tick(1000);
  assert.deepEqual(para.prompts, [], 'resumed speech within 2.5s stitches instead of cutting off');
  // 2. Normal pause (800ms unchanged core text, trailing punctuation added on final) -> 2500 - 800 = 1700ms client wait.
  para.receive(asrSentence('后半句说完', false)); t.mock.timers.tick(800);
  para.receive(asrSentence('后半句说完。'));
  t.mock.timers.tick(1699); assert.deepEqual(para.prompts, []);
  t.mock.timers.tick(1); assert.deepEqual(para.prompts, ['前半句刚好说到六十秒。后半句说完。']);
  // 3. Gummy toggle caps server silence at 800ms; older backend sending 2000ms is still capped to 800ms client-side.
  const gummy = await conversationClient(t, { ...config, asrModel: 'gummy-realtime-v1', silenceMs: 2500 });
  assert.equal(gummy.sent[0].payload.parameters.max_end_silence, 800);
  gummy.receive(asrSentence('hello', false)); t.mock.timers.tick(800);
  gummy.receive(asrSentence('hello'));
  t.mock.timers.tick(1699); assert.deepEqual(gummy.prompts, []);
  t.mock.timers.tick(1); assert.deepEqual(gummy.prompts, ['hello']);
  // 4. Omni realtime keeps its 600ms credit (2500 - 600 = 1900ms).
  const omni = await conversationClient(t, { ...config, speechOutputMode: 'realtime' });
  omni.receive({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'Omni' });
  t.mock.timers.tick(1899); assert.deepEqual(omni.prompts, []);
  t.mock.timers.tick(1); assert.deepEqual(omni.prompts, ['Omni']);
});

test('client conversation stitch: waits out silenceMs, freezes while user speaks, stitches clauses, recovers from cough, cancels on stop/pause, immediate on hold', async () => {
  const sent = [];
  const c = loadClient({ sessions: { binding: () => ({ session: { prompt: async (parts) => { sent.push(parts[0].text); return { ok: true }; } } }) } });
  c.stream.onopen();
  c.slots[3].render({ sessionId: 'A' });
  const toggleLock = { ...clientLock, inputMode: 'toggle', silenceMs: 680 }; // wait = 80ms
  c.stream.send('lock', toggleLock); await tick();

  // 1. Clause 1 arrives -> buffered (not sent immediately), subtitle shows stitching preview.
  c.stream.send('utterance', { sessionId: 'A', final: true, text: '我打算把项目' });
  assert.deepEqual(sent, []);
  assert.match(c.state().subtitle, /等待停顿拼接… 我打算把项目/);

  // 2. User resumes speaking before 80ms -> timer freezes even past 110ms.
  await delay(30);
  c.stream.send('speech_state', { active: true });
  c.stream.send('transcript', { role: 'user', final: false, text: '推到GitHub' });
  assert.match(c.state().subtitle, /我打算把项目推到GitHub/);
  await delay(110);
  assert.deepEqual(sent, [], 'must never send mid-sentence while user is speaking');

  // 3. Clause 2 arrives -> stitched cleanly, then delivered once after 80ms quiet window.
  c.stream.send('utterance', { sessionId: 'A', final: true, text: '推到 GitHub' });
  c.stream.send('utterance', { sessionId: 'A', final: true, text: 'now' });
  assert.deepEqual(sent, []);
  await delay(120);
  assert.deepEqual(sent, ['我打算把项目推到 GitHub now']);
  assert.equal(c.state().subtitle, '');

  // 4. Stray cough (speech_state true -> false without new utterance) re-arms timer so buffer never stalls.
  c.stream.send('utterance', { sessionId: 'A', final: true, text: '帮我查一下' });
  await delay(20);
  c.stream.send('speech_state', { active: true });
  await delay(100);
  assert.equal(sent.length, 1);
  c.stream.send('speech_state', { active: false });
  await delay(120);
  assert.deepEqual(sent, ['我打算把项目推到 GitHub now', '帮我查一下']);

  // 5. Explicit spoken stop (barge_in with stop:true) or pause discards buffered speech.
  c.stream.send('utterance', { sessionId: 'A', final: true, text: '先别发这段' });
  c.stream.send('barge_in', { stop: true });
  await delay(120);
  assert.equal(sent.length, 2, 'spoken stop cancels buffered utterance');

  c.stream.send('utterance', { sessionId: 'A', final: true, text: '暂停前的话' });
  c.stream.send('lock', { ...toggleLock, paused: true });
  await delay(120);
  assert.equal(sent.length, 2, 'pause discards buffered utterance');

  // 6. Hold-to-talk sends immediately with 0ms stitch delay.
  c.stream.send('lock', { ...toggleLock, paused: false, inputMode: 'hold', silenceMs: 2500 }); await tick();
  c.stream.send('utterance', { sessionId: 'A', final: true, text: '按住说话秒发' });
  assert.deepEqual(sent.at(-1), '按住说话秒发');
});

test('voice emits lightweight speech_state even in manual barge-in without polluting status().events, and flags stop barge_in', async t => {
  const { voice, receive } = socketFixture(t, { voice: { routeMode: 'conversation', bargeInMode: 'manual', silenceMs: 2500 } });
  const seen = [];
  voice.subscribe(e => seen.push(e));
  await voice.start({ sessionId: 'A', routeMode: 'conversation', speechOutputMode: 'realtime', bargeInMode: 'manual', silenceMs: 2500 });
  receive({ type: 'input_audio_buffer.speech_started' });
  receive({ type: 'input_audio_buffer.speech_stopped' });
  receive({ type: 'conversation.item.input_audio_transcription.completed', transcript: '停止' });
  assert.deepEqual(seen.filter(e => e.type === 'speech_state').map(e => e.active), [true, false]);
  assert.equal(voice.status().events.some(e => e.type === 'speech_state'), false);
  assert.equal(seen.find(e => e.type === 'barge_in')?.stop, true);
  await voice.stop();
});
