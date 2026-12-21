import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { setImmediate as tick, setTimeout as delay } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import { DEFAULT_CONFIG, normalizeConfig } from '../lib/config.js';
import { apply } from '../lib/index.js';
import { DashScopeRealtimeVoice } from '../lib/voice-dashscope.js';

const owner = { tabId: 'test-tab', sessionId: 'bound' };
function fixture(t, services = {}, options = {}) {
  const home = mkdtempSync(join(process.cwd(), 'skywing-m5-'));
  const opts = { dshHome: home, home, toml: join(home, 'unused.toml'), env: { DASHSCOPE_API_KEY: randomUUID(), GEMINI_API_KEY: randomUUID(), ...options.env } };
  const routes = new Map(), hooks = new Map(), sent = [], actions = [];
  let api, receive;
  const voice = options.voice ?? new DashScopeRealtimeVoice({ ...opts, config: () => api.getConfig(),
    orchestrator: { emergencyStop() {}, actFast(args) { actions.push(args); return { status: 'done' }; }, ...options.desktop },
    connect(_, __, handlers) {
      receive = packet => handlers.message(JSON.stringify(packet));
      return { send(packet) { sent.push(packet); }, close() {} };
    } });
  api = apply({
    get: key => services[key],
    on(name, handler, flags) {
      if (name === 'session/event') assert.deepEqual(flags, { global: true });
      hooks.set(name, handler); return () => hooks.delete(name);
    },
    webServer: { register(route) { routes.set(route.path, route.handler); } },
  }, {}, { ...opts, voice, fetch: options.fetch, actuator: { stop() {}, dispose() {} }, uiaProvider: { dispose() {} } });
  t.after(async () => {
    await api.dispose();
    rmSync(home, { recursive: true, force: true });
    assert.equal(hooks.size, 0);
  });
  async function request(path, body, expected = 200) {
    const url = '/skywing/api/' + path;
    let result, status;
    await routes.get(url)({ url, method: body ? 'POST' : 'GET', headers: { host: 'localhost' },
      async *[Symbol.asyncIterator]() { if (body) yield Buffer.from(JSON.stringify(body)); } },
    { writeHead(code) { status = code; }, end(data) { result = JSON.parse(data); } });
    assert.equal(status, expected, path); return result;
  }
  const call = (name, call_id, args) => receive({ type: 'response.function_call_arguments.done', name, call_id, arguments: JSON.stringify(args) });
  async function subscribe(tabId) {
    const events = [], path = '/skywing/api/events';
    let close;
    await routes.get(path)({ url: path + '?tabId=' + tabId, method: 'GET', headers: { host: 'localhost' } }, {
      headersSent: true, writeHead() {}, once(_, fn) { close = fn; }, end() { close(); },
      write(data) { if (data.startsWith('event: main_brain_bg\n')) events.push(JSON.parse(data.split('data: ')[1])); },
    });
    return events;
  }
  return { api, voice, sent, actions, hooks, request, call, subscribe, receive: packet => receive(packet),
    start: async (routeMode = 'realtime_butler') => { await request('lock/acquire', { ...owner, routeMode }); await request('voice/start', owner); },
    ask: id => call('ask_main_brain', id, { request: '查询游戏攻略' }),
    output: id => JSON.parse(sent.find(e => e.item?.call_id === id).item.output),
    updates: () => sent.filter(e => e.item?.type === 'message').map(e => e.item.content[0].text),
  };
}

test('main brain defaults, volatile overrides, normalization and strict API validation', async t => {
  const defaults = { workspaceId: '', cwd: '', provider: '', model: '', reasoningEffort: '', sessionTitle: 'Skywing · 后台参谋部', asyncDispatch: true, timeoutSec: 300 };
  assert.deepEqual(DEFAULT_CONFIG.mainBrain, defaults);
  assert.deepEqual(normalizeConfig().mainBrain, defaults);
  assert.deepEqual(normalizeConfig({ mainBrainWorkspaceId: { value: 'ws' }, mainBrainCwd: { get: () => '/projects' },
    mainBrainProvider: ' acp ', mainBrainModel: 'model', mainBrainAsyncDispatch: { value: false }, mainBrainReasoningEffort: 'xhigh',
    mainBrain: { timeoutSec: 2000, sessionTitle: '' } }).mainBrain,
  { workspaceId: 'ws', cwd: '/projects', provider: 'acp', model: 'model', reasoningEffort: 'xhigh', asyncDispatch: false, sessionTitle: '', timeoutSec: 1800 });
  assert.equal(normalizeConfig({ mainBrain: { timeoutSec: -5 } }).mainBrain.timeoutSec, 10);
  const { request, api } = fixture(t, { workspaceRegistry: { list() { throw Error('offline'); } } });
  assert.deepEqual((await request('config')).workspaces, []);
  for (const patch of [{ cwd: '\\\\server\\share' }, { cwd: '//host/path' }, { cwd: '/a\nb' }, { cwd: 'relative' }, { provider: 2 }, { model: false },
    { workspaceId: {} }, { timeoutSec: 9 }, { timeoutSec: 1801 }, { timeoutSec: 12.5 }, { asyncDispatch: 1 }, { reasoningEffort: 'max' }, { sessionTitle: 'x'.repeat(81) }]) {
    await request('config', { mainBrain: patch }, 400);
  }
  await request('config', { mainBrain: { workspaceId: 'ws', asyncDispatch: false }, voice: { mainBrainTimeoutMs: 15 } });
  await request('config', { mainBrain: { model: 'model', timeoutSec: 1800 } });
  assert.deepEqual(api.getConfig().mainBrain, { ...defaults, workspaceId: 'ws', asyncDispatch: false, model: 'model', timeoutSec: 1800 });
  assert.equal(api.getConfig().voice.mainBrainTimeoutMs, undefined);
});

test('workspace catalog projects public fields; create uses exactly one location and tolerates model failure', async t => {
  const locations = [], models = [], titles = [];
  const { request } = fixture(t, { workspaceRegistry: { list: () => [{ id: 'first', name: 'First', path: '/first', private: true }] },
    sessionController: {
      create(input) { locations.push(input); return { id: 'bound', title: 'Original' }; },
      selectModel(input) { models.push(input); if (models.length === 1) throw Error('offline'); },
      rename(input) { titles.push(input); },
    } });
  assert.deepEqual((await request('config')).workspaces, [{ id: 'first', name: 'First', path: '/first' }]);
  await request('config', { mainBrain: { cwd: '/projects', workspaceId: 'saved', provider: 'acp', model: 'expert', reasoningEffort: 'high' } });
  const create = async input => {
    const result = await request('lock/create-and-acquire', { tabId: owner.tabId, ...input });
    assert.equal(result.sessionId, 'bound'); await request('lock/release', owner); return result.lock.sessionTitle;
  };
  assert.equal(await create(), 'Skywing · 后台参谋部');
  assert.deepEqual(models[0], { sessionId: 'bound', provider: 'acp', model: 'expert', reasoningEffort: 'high' });
  assert.deepEqual(titles[0], { sessionId: 'bound', title: 'Skywing · 后台参谋部' });
  await create({ workspaceId: 'explicit' });
  await request('config', { mainBrain: { cwd: '', sessionTitle: '', reasoningEffort: '' } });
  assert.equal(await create(), 'Original'); assert.equal(titles.length, 2);
  assert.ok(!('reasoningEffort' in models[2]));
  await request('config', { mainBrain: { workspaceId: '', provider: '' } }); await create();
  assert.deepEqual(locations, [{ cwd: '/projects' }, { workspaceId: 'explicit' }, { workspaceId: 'saved' }, { workspaceId: 'first' }]);
  assert.equal(models.length, 3);
});

test('global ACP receipt handles both content formats, abort/error, native claim precedence and legacy timeout', { timeout: 3000 }, async t => {
  const { api, hooks, request } = fixture(t, { sessionController: { prompt() {} } });
  await request('lock/acquire', owner);
  const ask = () => api.mainBrain.ask({ sessionId: 'bound', request: 'research' });
  const emit = (type, data, id = 'bound') => hooks.get('session/event')({ id }, { type, ...data });
  const first = ask();
  emit('assistant/message', { content: 'wrong' }, 'other'); emit('turn/end', {}, 'other');
  emit('assistant/message', { message: { content: [{ type: 'text', text: '**hello** ' }, { type: 'reasoning', text: 'hidden' }] } });
  emit('assistant/message', { content: '[world](https://example.org)' }); emit('turn/end');
  assert.deepEqual(await first, { status: 'done', reply: 'hello world' });
  for (const type of ['turn/abort', 'turn/error']) {
    const pending = ask(); emit(type); assert.deepEqual(await pending, { status: 'interrupted' });
  }
  const native = ask(); emit('assistant/message', { content: 'preamble' });
  const stream = hooks.get('llm/stream')(owner, async function* () { yield { type: 'text-delta', text: 'native' }; });
  emit('assistant/message', { content: 'duplicate' }); emit('turn/complete'); emit('turn/error');
  await Array.fromAsync(stream); assert.deepEqual(await native, { status: 'done', reply: 'native' });
  await request('config', { voice: { mainBrainTimeoutMs: 15 } });
  assert.deepEqual(await ask(), { status: 'timeout' });
});

test('vision dispatch is immediate, keeps fast_act and chat usable, refuses duplicates, pushes one bounded update', async t => {
  const f = fixture(t, { sessionController: { prompt: () => new Promise(() => {}) } });
  await f.start('vision_stream');
  f.ask('a'); await tick();
  assert.equal(f.output('a').status, 'dispatched'); assert.equal(f.output('a').background, true);
  assert.equal(f.voice.status().state, 'listening');
  f.ask('b'); await tick(); assert.equal(f.output('b').status, 'busy');
  f.call('fast_act', 'click', { type: 'click', x: 0.1, y: 0.2 }); await tick();
  assert.equal(f.output('click').status, 'done'); assert.equal(f.actions.length, 1);
  f.receive({ type: 'response.text.delta', delta: 'chat' });
  assert.equal(f.voice.status().events.at(-1).text, 'chat');
  const event = f.hooks.get('session/event');
  event({ id: 'bound' }, { type: 'assistant/message', content: 'result token=private ' + 'x'.repeat(2000) });
  event({ id: 'bound' }, { type: 'turn/complete' }); await tick();
  assert.equal(f.updates().length, 1); assert.match(f.updates()[0], /^\[后台主脑结果\] result/);
  assert.doesNotMatch(f.updates()[0], /private/); assert.ok(f.updates()[0].length <= 1200);
  assert.equal(f.sent.at(-1).type, 'response.create');
  assert.deepEqual(f.voice.status().events.filter(x => x.type === 'main_brain_bg').map(x => x.state), ['running', 'idle']);
});

test('speech, model response and foreground tool independently defer push; immediate rejection stays ordered', async t => {
  const task = Promise.withResolvers();
  const f = fixture(t, {}, { desktop: { runTask: () => task.promise } });
  await f.start();
  const pending = Promise.withResolvers(); let signal;
  f.voice.setMainBrain({ ask(args) { signal = args.signal; return pending.promise; } });
  f.ask('a'); await tick();
  f.receive({ type: 'response.created', response: { id: 'reply' } });
  f.receive({ type: 'input_audio_buffer.speech_started' });
  pending.resolve({ status: 'done', reply: 'queued' }); await tick();
  assert.equal(signal.aborted, false); assert.deepEqual(f.updates(), []);
  f.receive({ type: 'response.done', response: { id: 'reply' } }); assert.deepEqual(f.updates(), []);
  f.receive({ type: 'input_audio_buffer.speech_stopped' }); assert.equal(f.updates().length, 1);
  f.voice.setMainBrain({ ask: async () => { throw Error('private detail'); } });
  f.receive({ type: 'response.created', response: { id: 'active' } });
  f.ask('b'); await tick(); assert.equal(f.updates().length, 1);
  f.call('run_desktop_task', 'task', { goal: 'test' });
  f.receive({ type: 'response.done', response: { id: 'active' } }); assert.equal(f.updates().length, 1);
  task.resolve({ status: 'done' }); await tick();
  assert.match(f.updates()[1], /unavailable/); assert.doesNotMatch(f.updates()[1], /private/);
  assert.equal(f.sent.at(-3).item.call_id, 'task'); assert.equal(f.sent.at(-1).type, 'response.create');
});

for (const stop of ['lock/pause', 'lock/release', 'stop_desktop_task']) {
  test(`${stop} aborts background and discards late results`, async t => {
    const f = fixture(t); await f.start();
    const pending = Promise.withResolvers(); let signal;
    f.voice.setMainBrain({ ask(args) { signal = args.signal; return pending.promise; } });
    f.ask('a'); await tick();
    if (stop.startsWith('lock/')) await f.request(stop, owner); else f.call(stop, 'stop', {});
    await tick(); assert.equal(signal.aborted, true);
    pending.resolve({ status: 'done', reply: 'late' }); await tick(); assert.deepEqual(f.updates(), []);
  });
}

test('background SSE is owner-only and restores state after reconnect without replaying requests', async t => {
  const f = fixture(t); await f.start();
  const ownerEvents = await f.subscribe(owner.tabId), other = await f.subscribe('other');
  const pending = Promise.withResolvers(); f.voice.setMainBrain({ ask: () => pending.promise });
  f.ask('a'); await tick();
  const reconnected = await f.subscribe(owner.tabId);
  assert.deepEqual(reconnected, [{ state: 'running' }]);
  pending.resolve({ status: 'timeout' }); await tick();
  assert.deepEqual(ownerEvents.map(e => e.state), ['idle', 'running', 'idle']);
  assert.equal(reconnected.at(-1).status, 'timeout'); assert.deepEqual(other, []);
  assert.match(f.updates()[0], /后台主脑状态.*timeout/);
});

test('queued updates keep five newest and drain once per quiet response boundary', async t => {
  const f = fixture(t); await f.start();
  let n = 0; f.voice.setMainBrain({ ask: async () => ({ status: 'done', reply: 'task-' + ++n }) });
  f.receive({ type: 'input_audio_buffer.speech_started' });
  for (let i = 0; i < 6; i++) { f.ask(String(i)); await tick(); }
  assert.deepEqual(f.updates(), []);
  f.receive({ type: 'input_audio_buffer.speech_stopped' });
  f.receive({ type: 'input_audio_buffer.committed' });
  f.receive({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'hello' });
  assert.equal(f.updates().length, 1);
  for (let i = 0; i < 5; i++) f.receive({ type: 'response.done' });
  assert.deepEqual(f.updates().map(x => x.match(/task-\d/)[0]), ['task-2', 'task-3', 'task-4', 'task-5', 'task-6']);
});

test('Gemini defers background input through a live model turn and honors live sync switch', async t => {
  const f = fixture(t); await f.request('config', { voice: { kind: 'gemini-live' } }); await f.start();
  f.receive({ setupComplete: {} });
  f.voice.setMainBrain({ ask: async () => ({ status: 'done', reply: 'ready' }) });
  const ask = id => f.receive({ toolCall: { functionCalls: [{ id, name: 'ask_main_brain', args: { request: 'plan' } }] } });
  f.receive({ serverContent: { modelTurn: { parts: [{ text: 'speaking' }] } } });
  ask('first'); await tick(); assert.equal(f.sent.at(-1).toolResponse.functionResponses[0].response.status, 'dispatched');
  f.receive({ serverContent: { turnComplete: true } }); assert.match(f.sent.at(-1).realtimeInput.text, /后台主脑结果.*ready/);
  await f.request('config', { mainBrain: { asyncDispatch: false } });
  ask('second'); await tick(); assert.equal(f.sent.at(-1).toolResponse.functionResponses[0].response.status, 'done');
});

test('both realtime prompts and tool descriptions explicitly route research and explain push-back', async t => {
  for (const route of ['vision_stream', 'realtime_butler']) {
    const f = fixture(t); await f.start(route);
    const { instructions, tools } = f.sent[0].session;
    for (const text of [instructions, tools.find(x => x.name === 'ask_main_brain').description]) {
      for (const term of ['联网搜索', '游戏攻略', '读写工作区文件', '写代码', 'DSH 插件/MCP/技能', '多智能体研究规划', 'ask_main_brain', 'dispatched', '[后台主脑结果]']) assert.ok(text.includes(term), term);
    }
  }
});

test('desktop settings card renders real workspace and model choices, toggle, bounds and localized English', () => {
  let plugin, dict, panel, index, lang = 'zh';
  const data = { config: normalizeConfig({ mainBrain: { provider: 'acp', model: 'expert' } }), providers: [{ id: 'acp' }], models: { acp: [{ id: 'expert' }] }, workspaces: [{ id: 'ws', name: 'Projects' }] };
  const state = ['desktop', data];
  const react = { createElement: (type, props, ...children) => ({ type, props, children }), useEffect() {}, useRef: () => ({}),
    useState(initial) {
      const i = index++, value = state[i] ?? (typeof initial === 'function' ? initial() : initial);
      return [value, next => { state[i] = typeof next === 'function' ? next(value) : next; }];
    } };
  const window = { __ModuleLoader__: { load({ factory }) { plugin = factory(() => react); } } };
  runInNewContext(readFileSync(new URL('../client.js', import.meta.url), 'utf8'), { window });
  plugin.apply({ effect: fn => fn(), locale: { register: (_, value) => { dict = value; }, bind: () => key => dict[lang][key] },
    slots: { inject: (_, fn) => fn(), register(props, render) { if (props.name === 'settings.section') panel = render(); } } });
  function card() { index = 0; return panel.type(panel.props).children.find(node => node?.props?.className?.includes('mainBrainCard')); }
  const zh = card(); assert.match(JSON.stringify(zh), /后台主脑与工作区/);
  const workspace = zh.children[1].children[1]; assert.equal(workspace.type, 'select'); assert.match(JSON.stringify(workspace), /Projects/);
  workspace.props.onChange({ target: { value: 'ws' } });
  assert.equal(zh.children[4].children[1].props.value, 'expert');
  assert.equal(zh.children[6].children[2].props.min, 10); assert.equal(zh.children[6].children[2].props.max, 1800);
  const toggle = card().children[7].children[0].children[0]; assert.equal(toggle.props.checked, true);
  toggle.props.onChange({ target: { checked: false } });
  assert.equal(state[2].mainBrain.workspaceId, 'ws'); assert.equal(state[2].mainBrain.asyncDispatch, false);
  // Switching provider back to '' keeps mainModel as a clean dropdown without a stray custom-ID text input.
  card().children[3].children[1].props.onChange({ target: { value: '' } });
  const cleared = card();
  assert.equal(cleared.children[4].children[1].type, 'select');
  assert.equal(cleared.children[4].children[2], false);
  // Picking a provider again auto-selects its first model from the dropdown with no stray text input.
  cleared.children[3].children[1].props.onChange({ target: { value: 'acp' } });
  const picked = card();
  assert.equal(picked.children[4].children[1].props.value, 'expert');
  assert.equal(picked.children[4].children[2], false);
  lang = 'en'; assert.deepEqual(Object.keys(dict.zh).sort(), Object.keys(dict.en).sort());
  assert.doesNotMatch(JSON.stringify([dict.en, card()]), /[\u4e00-\u9fff]/);
});

test('real DSH 0.3 session/event envelopes: user/message anchors, tool preambles drop, aborted/error finish cleanly', { timeout: 3000 }, async t => {
  const { api, hooks, request } = fixture(t, { sessionController: { prompt() {} } });
  await request('lock/acquire', owner);
  let seq = 0;
  const emit = (type, data) => hooks.get('session/event')({ id: 'bound' }, { type, seq: ++seq, time: Date.now(), data });
  const user = text => emit('user/message', { message: { role: 'user', content: [{ type: 'text', text }] } });
  const say = (...content) => emit('assistant/message', { message: { role: 'assistant', content } });
  const ask = text => api.mainBrain.ask({ sessionId: 'bound', request: text });
  const first = ask('research');
  // A turn already in flight before the queued prompt finishes first: never our answer.
  say({ type: 'text', text: 'older answer' }); emit('turn/end', { reason: { kind: 'stop' } });
  assert.equal(api.mainBrain.claim(), undefined, 'an unanchored stream must not claim the waiter');
  user('research');
  say({ type: 'text', text: 'Let me search first. ' }, { type: 'tool-call', toolCallId: 'c1', toolName: 'web_search', input: {} });
  say({ type: 'reasoning', text: 'hidden' }, { type: 'text', text: '**Final** answer' });
  emit('turn/end', { reason: { kind: 'stop' } });
  assert.deepEqual(await first, { status: 'done', reply: 'Final answer' });
  for (const [kind, status] of [['aborted', 'interrupted'], ['error', 'unavailable']]) {
    const pending = ask('again ' + kind);
    user('again ' + kind); say({ type: 'text', text: 'partial' });
    emit('turn/end', { reason: { kind, ...(kind === 'error' && { message: 'upstream' }) } });
    assert.deepEqual(await pending, { status });
  }
  // Neither failure leaves a wedged waiter behind.
  const last = ask('final'); user('final'); say({ type: 'text', text: 'ok' }); emit('turn/end', { reason: { kind: 'stop' } });
  assert.deepEqual(await last, { status: 'done', reply: 'ok' });
});

test('Gemini interruption closes the open turn and clears speech so queued background results still flush once', async t => {
  const f = fixture(t); await f.request('config', { voice: { kind: 'gemini-live' } }); await f.start();
  f.receive({ setupComplete: {} });
  const texts = () => f.sent.filter(p => typeof p.realtimeInput?.text === 'string').map(p => p.realtimeInput.text);
  const background = id => {
    const pending = Promise.withResolvers(); f.voice.setMainBrain({ ask: () => pending.promise });
    f.receive({ toolCall: { functionCalls: [{ id, name: 'ask_main_brain', args: { request: 'plan' } }] } });
    return pending;
  };
  const first = background('one'); await tick();
  f.receive({ serverContent: { modelTurn: { parts: [{ text: 'talking' }] } } });
  first.resolve({ status: 'done', reply: 'ready' }); await tick();
  assert.deepEqual(texts(), [], 'held behind the live model turn');
  f.receive({ serverContent: { interrupted: true } });
  assert.equal(f.voice.status().events.filter(e => e.type === 'response_done').at(-1).status, 'cancelled');
  assert.deepEqual(texts(), [], 'held while the user is talking');
  f.receive({ serverContent: { inputTranscription: { text: 'wait', finished: true } } });
  assert.equal(texts().length, 1); assert.match(texts()[0], /^\[后台主脑结果\] ready/);
  f.receive({ serverContent: { modelTurn: { parts: [{ text: 'summary' }] } } });
  f.receive({ serverContent: { turnComplete: true } });
  assert.equal(texts().length, 1, 'never pushed twice');
  // An interruption with no transcript (noise) must not leave speech gating forever.
  const second = background('two'); await tick();
  f.receive({ serverContent: { interrupted: true } });
  second.resolve({ status: 'done', reply: 'later' }); await tick();
  assert.equal(texts().length, 1);
  f.receive({ serverContent: { modelTurn: { parts: [{ text: 'reply' }] } } });
  f.receive({ serverContent: { turnComplete: true } });
  assert.equal(texts().length, 2); assert.match(texts()[1], /^\[后台主脑结果\] later/);
});

test('background badge resets on pause, voice error and release so reconnecting tabs never see stale running', async t => {
  let listener, state = 'listening';
  const voice = { subscribe(fn) { listener = fn; return () => { listener = undefined; }; }, status: () => ({ state, events: [] }),
    start() {}, stop() {}, dispose() {}, credentialStatus: () => ({ configured: false }) };
  const f = fixture(t, {}, { voice });
  const run = () => listener({ type: 'main_brain_bg', at: Date.now(), state: 'running', request: 'plan' });
  const reconnect = async () => (await f.subscribe(owner.tabId)).map(e => e.state);
  await f.request('lock/acquire', owner);
  const live = await f.subscribe(owner.tabId);
  run(); assert.deepEqual(await reconnect(), ['running']);
  await f.request('lock/pause', owner); assert.deepEqual(await reconnect(), ['idle']);
  await f.request('lock/resume', owner); run();
  state = 'error'; listener({ type: 'state', at: Date.now(), state: 'error' });
  assert.deepEqual(await reconnect(), ['idle']);
  state = 'listening'; run();
  await f.request('lock/release', owner); await f.request('lock/acquire', owner);
  assert.deepEqual(await reconnect(), ['idle']);
  assert.deepEqual(live.map(e => [e.state, e.status]),
    [['idle', undefined], ['running', undefined], ['idle', 'interrupted'], ['running', undefined], ['idle', 'interrupted'], ['running', undefined]]);
});

test('async ask_main_brain + MiMo: raw background stream stays silent and the realtime summary is narrated exactly once', { timeout: 5000 }, async t => {
  const captions = [];
  const f = fixture(t, { sessionController: { prompt() {} } }, { env: { MIMO_API_KEY: randomUUID() },
    fetch: async (_, req) => {
      captions.push(JSON.parse(req.body).messages[0].content);
      return { ok: true, json: async () => ({ choices: [{ message: { audio: { data: Buffer.from('RIFF').toString('base64') } } }] }) };
    } });
  await f.request('lock/acquire', { ...owner, routeMode: 'realtime_butler', speechOutputMode: 'mimo' });
  await f.request('voice/start', owner);
  const reply = (id, text) => {
    f.receive({ type: 'response.created', response: { id } });
    f.receive({ type: 'response.text.delta', response_id: id, delta: text });
    f.receive({ type: 'response.done', response: { id, status: 'completed' } });
  };
  f.ask('a'); await tick();
  assert.equal(f.output('a').status, 'dispatched');
  reply('ack', '已交给后台处理。'); await delay(20);
  assert.deepEqual(captions, ['已交给后台处理。'], 'the dispatch acknowledgement is spoken: no silence');
  const chunks = await Array.fromAsync(f.hooks.get('llm/stream')(owner, async function* () {
    yield { type: 'text-delta', text: '主脑原文第一句。' }; yield { type: 'text-delta', text: '主脑原文第二句。' };
    yield { type: 'finish', reason: { kind: 'stop' } };
  }));
  assert.equal(chunks.length, 3, 'the tap stays transparent');
  f.hooks.get('session/event')({ id: 'bound' }, { type: 'turn/end', seq: 9, time: Date.now(), data: { reason: { kind: 'stop' } } });
  await delay(20);
  assert.deepEqual(captions, ['已交给后台处理。'], 'the raw main-brain stream is never narrated');
  assert.equal(f.updates().length, 1); assert.match(f.updates()[0], /^\[后台主脑结果\] 主脑原文第一句。主脑原文第二句。/);
  reply('sum', '后台查到了攻略。'); await delay(20);
  assert.deepEqual(captions, ['已交给后台处理。', '后台查到了攻略。']);
  assert.equal(f.updates().length, 1, 'the result is injected once');
  assert.deepEqual(f.voice.status().events.filter(x => x.type === 'main_brain_bg').map(x => x.state), ['running', 'idle']);
});

test('DSH 0.3 sessionController.prompt(request, signal): always supplies an AbortSignal to both mainBrain and session/dispatch', async t => {
  const calls = [];
  const f = fixture(t, {
    sessionController: {
      async prompt(request, signal) {
        // Mirrors real DSH 0.3 SessionController.prompt which calls signal.throwIfAborted() unconditionally.
        signal.throwIfAborted();
        calls.push({ request, signal });
        return { accepted: true };
      },
    },
  });
  await f.request('lock/acquire', { ...owner, routeMode: 'realtime_butler' });
  await f.request('voice/start', owner);
  f.ask('sig1', '联网查攻略'); await tick();
  assert.equal(f.output('sig1').status, 'dispatched');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].request.sessionId, 'bound');
  assert.equal(calls[0].request.mode, 'queue');
  assert.equal(typeof calls[0].signal?.throwIfAborted, 'function');
  // Also verify conversation session/dispatch supplies a valid AbortSignal.
  await f.request('lock/options', { ...owner, routeMode: 'conversation' });
  await f.request('session/dispatch', { ...owner, text: '直接发送' });
  assert.equal(calls.length, 2);
  assert.equal(typeof calls[1].signal?.throwIfAborted, 'function');
});

test('DSH 0.3 WorkspaceEntity getters (title/path, no name) render human workspace labels and attach matching cwd to workspace', async t => {
  const locations = [];
  const entity = { id: 'ws-uuid-1234', get title() { return 'Work'; }, get path() { return 'C:/Projects/Work'; } };
  const f = fixture(t, {
    workspaceRegistry: { list: () => [entity] },
    sessionController: { create(input) { locations.push(input); return { id: 'bound' }; } },
  });
  const cfg = await f.request('config');
  assert.deepEqual(cfg.workspaces, [{ id: 'ws-uuid-1234', name: 'Work', path: 'C:/Projects/Work' }]);
  // A custom folder matching a registered workspace resolves to its workspaceId so DSH attaches the session inside it.
  await f.request('config', { mainBrain: { cwd: 'C:/Projects/Work' } });
  await f.request('lock/create-and-acquire', { tabId: owner.tabId });
  assert.deepEqual(locations, [{ workspaceId: 'ws-uuid-1234' }]);
});
