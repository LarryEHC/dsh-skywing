import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { DualMonitorActuator, SwitchingActuator } from '../lib/actuator-dual-monitor.js';
import { normalizeConfig } from '../lib/config.js';
import { DesktopTaskOrchestrator } from '../lib/orchestrator.js';
import { registerWebApi } from '../lib/web-api.js';

function monitor(id, x, primary = false) {
  const bounds = { x, y: 0, width: 3840, height: 2160 };
  return { id, primary, bounds, workArea: { ...bounds, height: 2076 } };
}
const primary = monitor('main', 0, true);
const secondary = monitor('right', 3840);
const click = { type: 'click', x: 0.5, y: 0.5 };

// Only this in-memory worker sees act requests. No powershell.exe is started.
function fixture(t, options = {}) {
  const state = {
    monitors: [primary, secondary],
    cursor: { x: 10, y: 10 },
    requests: [],
    starts: 0,
    actions: () => state.requests.filter(r => r.method === 'act'),
  };
  function respond(req) {
    switch (req.method) {
      case 'snapshot': return { monitors: state.monitors, cursor: state.cursor };
      case 'hide': return true;
      case 'observe': return { width: 1280, height: 720, base64: '/9j/2Q==', active_window: { hwnd: 321 } };
      case 'act': return state.reply ?? { ok: true, delivery: 'virtual' };
      default: throw new Error(`Unexpected method ${req.method}`);
    }
  }
  function spawn() {
    state.starts++;
    const child = new EventEmitter();
    state.child = child;
    child.stdout = new PassThrough();
    child.stdin = new PassThrough();
    child.kill = () => child.emit('exit');
    child.stdin.on('data', data => {
      const req = JSON.parse(data);
      state.requests.push(req);
      const result = respond(req);
      queueMicrotask(() => child.stdout.write(JSON.stringify({ id: req.id, result }) + '\n'));
    });
    return child;
  }
  state.actuator = new DualMonitorActuator({ ...options, spawn });
  t.after(() => state.actuator.dispose());
  return state;
}

test('one warm worker selects secondary, respects explicit IDs and detects a single display', async t => {
  const f = fixture(t);
  const a = f.actuator;
  assert.deepEqual(await a.listMonitors(), f.monitors);
  const frame = await a.observe();
  assert.equal(frame.monitor_id, secondary.id);
  assert.equal(frame.envelope.observation_id, frame.observation_id);
  assert.equal(frame.image.mimeType, 'image/jpeg');
  assert.deepEqual(f.requests.at(-1).maxSize, [1280, 720]);
  assert.equal(frame.singleMonitorFallback, false);
  a.configure({ defaultMonitorId: primary.id });
  assert.equal((await a.observe()).monitor_id, primary.id);
  assert.equal((await a.observe({ monitorId: secondary.id })).monitor_id, secondary.id);
  await assert.rejects(a.observe({ monitorId: 'missing' }), /unavailable/);
  f.monitors = [primary];
  assert.equal((await a.observe()).singleMonitorFallback, true);
  assert.equal(f.starts, 1);
});

test('territory blocks primary, out-of-range points, stale UIA centers and either invalid drag endpoint', async t => {
  const f = fixture(t);
  const a = f.actuator;
  const main = await a.observe({ monitorId: primary.id });
  assert.equal((await a.act(click, main.envelope)).status, 'blocked');
  const { envelope } = await a.observe();
  const invalid = { x: -0.1, y: 0 };
  for (const action of [
    { ...click, x: 4000 }, { ...click, y: 1.01 }, { ...click, x: NaN },
    { type: 'drag', from: invalid, to: click }, { type: 'drag', from: click, to: invalid },
  ]) await assert.rejects(a.act(action, envelope), /coordinates/);
  const stale = { somId: 7, centerPx: { x: 100, y: 10 }, normalizedPoint: { x: 0, y: 0 } };
  await assert.rejects(a.act({ type: 'click', som_id: 7 }, envelope, [stale]), /territory/);
  f.monitors = [primary, monitor('right', -3840)];
  assert.equal((await a.act(click, envelope)).status, 'blocked');
  assert.equal(f.actions().length, 0);
});

test('negative origins and normalized edges stay inside the last physical pixel', async t => {
  const f = fixture(t);
  f.monitors = [primary, monitor('left', -3840)];
  const { envelope } = await f.actuator.observe();
  await f.actuator.act({ type: 'move', x: 1, y: 1 }, envelope);
  assert.deepEqual(f.actions()[0].point, { x: -1, y: 2159 });
});

test('cursor guard interrupts without dispatch, auto-resumes on exit but never overrides stop', async t => {
  const f = fixture(t);
  const a = f.actuator;
  f.cursor.x = 3840;
  const frame = await a.observe();
  assert.equal(frame.pausedByCursor, true);
  assert.equal((await a.status()).state, 'paused');
  const result = await a.act(click, frame.envelope);
  assert.equal(result.status, 'paused');
  assert.equal(result.user_interrupted, true);
  assert.match(result.reason, /Physical cursor/);
  assert.equal(f.actions().length, 0);
  assert.ok(f.requests.some(r => r.method === 'hide'));
  f.cursor.x--;
  assert.equal((await a.status()).state, 'ready');
  await a.stop();
  assert.equal((await a.status()).state, 'stopped');
  assert.equal((await a.resume()).pausedByCursor, false);
  assert.equal((await a.act(click, frame.envelope)).status, 'blocked');
});

test('UIA point scaling, last-target text, virtual move and optional native borrow', async t => {
  const f = fixture(t, { virtualCursor: false, pauseOnCursorEnter: false });
  f.cursor.x = 5000;
  const controls = [{ somId: 1, normalizedPoint: { x: .25, y: .5 } }];
  for (const [action, delivery] of [
    [{ type: 'click', som_id: 1 }, 'uia'],
    [{ type: 'text', text: 'hello' }, 'postmessage'],
    [{ type: 'move', x: .25, y: .5 }, 'virtual'],
    [{ type: 'key', chord: ['Ctrl', 'A'] }, 'flash-borrow'],
  ]) {
    const frame = await f.actuator.observe();
    f.reply = { ok: true, delivery };
    const result = await f.actuator.act(action, frame.envelope, controls);
    assert.equal(result.delivery, delivery);
    const request = f.actions().at(-1);
    assert.deepEqual(request.point, { x: 4800, y: 1080 });
    assert.equal(request.guard, false);
    assert.equal(request.virtualCursor, false);
    assert.equal(request.borrow, true);
    assert.equal((await f.actuator.act(action, frame.envelope, controls)).status, 'blocked');
  }
});

test('focusless-only refuses drag and chords before IPC; sends native guard for other controls', async t => {
  const f = fixture(t, { fallbackMode: 'focusless-only' });
  const { envelope } = await f.actuator.observe();
  for (const action of [{ type: 'drag', from: click, to: click }, { type: 'key', chord: ['Ctrl', 'A'] }]) {
    const result = await f.actuator.act(action, envelope);
    assert.equal(result.status, 'blocked');
    assert.match(result.reason, /focusless-only/);
  }
  assert.equal(f.actions().length, 0);
  f.reply = { ok: false, status: 'paused', paused: true, user_interrupted: true, reason: 'Primary mouse button active' };
  assert.deepEqual(await f.actuator.act(click, envelope), f.reply);
  assert.equal(f.actions()[0].borrow, false);
  assert.equal(f.actions()[0].guard, true);
});

test('worker exit invalidates old observations and aborted waits never dispatch', async t => {
  const f = fixture(t);
  const frame = await f.actuator.observe();
  const controller = new AbortController();
  const pending = f.actuator.act({ type: 'wait', ms: 5000 }, frame.envelope, [], controller.signal);
  setImmediate(() => controller.abort());
  await assert.rejects(pending, { name: 'AbortError' });
  f.child.emit('exit');
  assert.equal(f.actuator.running, false);
  assert.equal((await f.actuator.act(click, frame.envelope)).status, 'blocked');
  assert.equal(f.starts, 2);
  assert.equal(f.actions().length, 0);
});

test('switching waits for old backend stop and pins actions to the observed backend', async () => {
  let kind = 'deskdive';
  const log = [];
  const backend = name => ({
    observe: () => log.push(name + ' observe'),
    act: () => log.push(name + ' act'),
    stop: async () => log.push(name + ' stop'),
    resume: () => log.push(name + ' resume'),
    dispose() {},
  });
  const a = new SwitchingActuator({ deskdive: backend('d'), dualMonitor: backend('n'), getKind: () => kind });
  await a.observe();
  kind = 'dual-monitor';
  await a.act();
  await a.observe();
  kind = 'deskdive';
  await a.observe();
  assert.deepEqual(log, ['d observe', 'd act', 'd stop', 'n observe', 'n stop', 'd resume', 'd observe']);
});

test('orchestrator passes HWND to UIA and reports cursor interruption before a model call', async t => {
  const f = fixture(t);
  const observed = [];
  const desktop = new DesktopTaskOrchestrator({
    actuator: f.actuator,
    uiaProvider: { observe: (bounds, opts) => { observed.push([bounds, opts]); return []; } },
  });
  await desktop.observeOnce();
  assert.deepEqual(observed, [[secondary.bounds, { hwnd: 321 }]]);
  f.cursor.x = 4000;
  const result = await desktop.runTask({ goal: 'observe' });
  assert.equal(result.status, 'interrupted');
  assert.match(result.summary, /Physical cursor/);
  assert.equal(f.actions().length, 0);
});

test('chained actions refresh a cleared snapshot and stop on a native late pause', async t => {
  const f = fixture(t);
  const desktop = new DesktopTaskOrchestrator({ actuator: f.actuator });
  const move = { type: 'move', x: 0.25, y: 0.25 };
  const result = await desktop.actDirect({ actions: [move, { type: 'wait', ms: 1 }, move] });
  assert.equal(result.status, 'done');
  assert.equal(result.actionsExecuted, 3);
  assert.equal(f.actions().length, 2);
  f.reply = { ok: false, status: 'paused', reason: 'Primary mouse button active' };
  const paused = await desktop.actDirect({ actions: [move, move] });
  assert.equal(paused.status, 'interrupted');
  assert.equal(paused.summary, f.reply.reason);
  assert.equal(f.actions().length, 3);
});

test('volatile actuator settings normalize with safe defaults', () => {
  const defaults = normalizeConfig().actuator;
  assert.equal(defaults.kind, 'deskdive');
  assert.equal(defaults.fallbackMode, 'flash-borrow');
  assert.ok(defaults.virtualCursor && defaults.pauseOnCursorEnter);
  const live = normalizeConfig({
    actuatorKind: { value: 'dual-monitor' }, dualMonitorFallback: { get: () => 'focusless-only' },
    virtualCursor: { value: false }, pauseOnCursorEnter: false,
  }).actuator;
  assert.deepEqual(live, { ...defaults, kind: 'dual-monitor', fallbackMode: 'focusless-only', virtualCursor: false, pauseOnCursorEnter: false });
});

test('web API validates actuator fields and returns monitor and cursor diagnostics', async t => {
  const handlers = new Map();
  const server = createServer((req, res) => handlers.get(req.url)(req, res));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const origin = `http://127.0.0.1:${server.address().port}`;
  const ctx = {
    get: name => name === 'connection' ? { requestRejection: () => false } : { listProviders: () => [] },
    inject: (_, fn) => fn({ webServer: {
      getOrigin: () => origin,
      register: route => { handlers.set(route.path, route.handler); return () => handlers.delete(route.path); },
    } }),
  };
  const f = fixture(t);
  let config = normalizeConfig();
  const configStore = {
    get: () => structuredClone(config),
    update: patch => { config = normalizeConfig(patch); },
  };
  const orchestrator = new DesktopTaskOrchestrator({ actuator: f.actuator });
  const voice = { subscribe: () => () => {}, status: () => ({}), credentialStatus: () => ({}), stop() {} };
  t.after(registerWebApi(ctx, { configStore, orchestrator, voice, env: {}, dshHome: process.cwd() + '/test/nonexistent-profile' }));
  const api = (path, actuator) => fetch(`${origin}/skywing/api/${path}`, actuator && {
    method: 'POST', body: JSON.stringify({ actuator }),
  });
  for (const invalid of [{ kind: 'bad' }, { fallbackMode: 'bad' }, { virtualCursor: 0 }, { pauseOnCursorEnter: 'false' }]) {
    assert.equal((await api('config', invalid)).status, 400);
  }
  const valid = { kind: 'dual-monitor', fallbackMode: 'focusless-only', virtualCursor: true, pauseOnCursorEnter: true };
  assert.equal((await api('config', valid)).status, 200);
  for (const path of ['config', 'monitors']) assert.deepEqual((await (await api(path)).json()).monitors, f.monitors);
  f.cursor.x = 5000;
  const { actuator } = await (await api('status')).json();
  assert.equal(actuator.kind, valid.kind);
  assert.equal(actuator.pausedByCursor, true);
  f.actuator.listMonitors = () => { throw new Error('offline'); };
  assert.deepEqual((await (await api('monitors')).json()).monitors, []);
});

test('settings render localized dual controls, dynamic monitor labels and diagnostics with dictionary parity', () => {
  let plugin, dict, panel, index;
  const data = { config: normalizeConfig(), providers: [], models: {}, monitors: [secondary] };
  const state = ['desktop', data];
  const react = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState(initial) {
      const i = index++;
      const value = state[i] ?? (typeof initial === 'function' ? initial() : initial);
      return [value, next => { state[i] = typeof next === 'function' ? next(value) : next; }];
    },
    useEffect() {}, useRef: () => ({}),
  };
  const window = { __ModuleLoader__: { load({ factory }) { plugin = factory(() => react); } } };
  runInNewContext(readFileSync(new URL('../client.js', import.meta.url), 'utf8'), { window });
  plugin.apply({
    effect: fn => fn(),
    locale: { register: (_, value) => { dict = value; }, bind: () => key => dict.zh[key] },
    slots: { inject: (_, fn) => fn(), register(props, render) { if (props.name === 'settings.section') panel = render(); } },
  });
  assert.deepEqual(Object.keys(dict.zh).sort(), Object.keys(dict.en).sort());
  function render() {
    index = 0;
    return panel.type(panel.props);
  }
  const tree = render();
  assert.doesNotMatch(JSON.stringify(tree), /顽固控件兜底策略/);
  const fields = tree.children.find(node => node?.props?.className === 'fields');
  const mode = fields.children.find(node => node?.children?.[0] === '执行器模式');
  mode.children[1].props.onChange({ target: { value: 'dual-monitor' } });
  const dual = JSON.stringify(render());
  for (const label of ['顽固控件兜底策略', '显示副屏 AI 虚拟光标', '物理鼠标进入副屏自动暂停', 'right · 副屏 · 3840×2160']) assert.ok(dual.includes(label));
  state[0] = 'status';
  state[5] = { actuator: { kind: 'dual-monitor', pausedByCursor: true } };
  assert.match(JSON.stringify(render()), /物理鼠标在副屏，已暂停/);
});

test('virtual-cursor-off frames skip the hide round trip unless an overlay may still be visible', async t => {
  const f = fixture(t, { virtualCursor: false });
  const hides = () => f.requests.filter(r => r.method === 'hide').length;
  for (let i = 0; i < 3; i++) await f.actuator.observe();
  assert.equal(hides(), 0);
  f.actuator.configure({ virtualCursor: true });
  const frame = await f.actuator.observe();
  await f.actuator.act({ type: 'move', x: 0.5, y: 0.5 }, frame.envelope);
  f.actuator.configure({ virtualCursor: false });
  await f.actuator.observe();
  assert.equal(hides(), 1, 'stale overlay hidden once after the setting turns off');
  await f.actuator.observe();
  assert.equal(hides(), 1);
  f.cursor.x = 4000;
  await f.actuator.observe();
  assert.equal(hides(), 2, 'cursor entry always hides');
});

test('flash-borrow focus restoration outcome is reported instead of failing the action', async t => {
  const f = fixture(t);
  const frame = await f.actuator.observe();
  f.reply = { ok: true, status: 'ok', delivery: 'flash-borrow', focusRestored: false };
  const result = await f.actuator.act(click, frame.envelope);
  assert.equal(result.status, 'ok');
  assert.equal(result.delivery, 'flash-borrow');
  assert.equal(result.focusRestored, false);
});

test('settings status polling never cold-spawns an idle dual-monitor worker', async t => {
  const handlers = new Map();
  const server = createServer((req, res) => handlers.get(req.url)(req, res));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const origin = `http://127.0.0.1:${server.address().port}`;
  const ctx = {
    get: name => name === 'connection' ? { requestRejection: () => false } : { listProviders: () => [] },
    inject: (_, fn) => fn({ webServer: {
      getOrigin: () => origin,
      register: route => { handlers.set(route.path, route.handler); return () => handlers.delete(route.path); },
    } }),
  };
  const f = fixture(t);
  f.cursor.x = 5000;
  let config = normalizeConfig({ actuator: { kind: 'dual-monitor' } });
  const configStore = { get: () => structuredClone(config), update: patch => { config = normalizeConfig(patch); } };
  const orchestrator = new DesktopTaskOrchestrator({ actuator: f.actuator });
  const voice = { subscribe: () => () => {}, status: () => ({}), credentialStatus: () => ({}), stop() {} };
  t.after(registerWebApi(ctx, { configStore, orchestrator, voice, env: {}, dshHome: process.cwd() + '/test/nonexistent-profile' }));
  const status = async () => (await (await fetch(`${origin}/skywing/api/status`)).json()).actuator;
  for (let i = 0; i < 3; i++) {
    const idle = await status();
    assert.equal(idle.kind, 'dual-monitor');
    assert.equal(idle.running, false);
    assert.equal(idle.pausedByCursor, false);
  }
  assert.equal(f.starts, 0);
  assert.equal(f.requests.length, 0);
  await f.actuator.observe();
  const live = await status();
  assert.equal(live.running, true);
  assert.equal(live.pausedByCursor, true);
  assert.equal(f.starts, 1);
});

// ---- Full-repo audit regressions --------------------------------------------------------

test('an emergency stop halts the task in flight but the next task resumes the dual-monitor worker', async t => {
  const f = fixture(t);
  const deskdive = { observe() { throw new Error('unused'); }, stop() {}, dispose() {} };
  const actuator = new SwitchingActuator({ deskdive, dualMonitor: f.actuator, getKind: () => 'dual-monitor' });
  const decisions = [];
  const desktop = new DesktopTaskOrchestrator({ actuator, uiaProvider: { observe: async () => [], dispose() {} },
    subBrain: { decide: async () => { decisions.push(1); return { status: 'done', thought: '', summary: 'ok', actions: [] }; } } });
  assert.equal((await desktop.runTask({ goal: 'first' })).status, 'done');
  await desktop.emergencyStop();
  assert.equal((await f.actuator.status()).state, 'stopped', 'the stop itself still latches the worker');
  // Before the fix every later task returned "interrupted" until the lock was paused and resumed.
  const next = await desktop.runTask({ goal: 'second' });
  assert.equal(next.status, 'done');
  assert.equal(decisions.length, 2);
  assert.equal((await f.actuator.status()).state, 'ready');
  // An explicit resume clears the same latch, and a stop with no backend selected is a no-op.
  await actuator.stop();
  await actuator.resume();
  assert.equal((await f.actuator.status()).state, 'ready');
  const idle = new SwitchingActuator({ deskdive, dualMonitor: f.actuator, getKind: () => 'deskdive' });
  assert.equal(await idle.stop(), undefined);
  assert.equal(await idle.resume(), undefined);
});

test('a backend that detaches on stop is not resumed on the next observation', async () => {
  const log = [];
  const deskdive = { running: true, observe: () => log.push('observe'), resume: () => log.push('resume'),
    async stop() { log.push('stop'); this.running = false; }, dispose() {} };
  const actuator = new SwitchingActuator({ deskdive, dualMonitor: { dispose() {} }, getKind: () => 'deskdive' });
  await actuator.observe();
  await actuator.stop();
  deskdive.running = false;
  await actuator.observe();
  assert.deepEqual(log, ['observe', 'stop', 'observe']);
});

test('web API accepts only an absolute deskdive.exe path, or empty to restore the machine default', async t => {
  const handlers = new Map();
  const server = createServer((req, res) => handlers.get(req.url)(req, res));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const origin = `http://127.0.0.1:${server.address().port}`;
  const ctx = {
    get: name => name === 'connection' ? { requestRejection: () => false } : { listProviders: () => [] },
    inject: (_, fn) => fn({ webServer: { getOrigin: () => origin,
      register: route => { handlers.set(route.path, route.handler); return () => handlers.delete(route.path); } } }),
  };
  let config = normalizeConfig();
  const patches = [];
  const configStore = { get: () => structuredClone(config), update: patch => { patches.push(patch); config = normalizeConfig({ ...config, actuator: { ...config.actuator, ...patch.actuator } }); } };
  const orchestrator = new DesktopTaskOrchestrator({ actuator: { listMonitors: () => [], stop() {}, dispose() {} } });
  const voice = { subscribe: () => () => {}, status: () => ({}), credentialStatus: () => ({}), stop() {} };
  t.after(registerWebApi(ctx, { configStore, orchestrator, voice, env: {}, dshHome: process.cwd() + '/test/nonexistent-profile' }));
  const save = binaryPath => fetch(`${origin}/skywing/api/config`, { method: 'POST', body: JSON.stringify({ actuator: { binaryPath } }) });
  // A bare name would be resolved through the working directory and PATH.
  for (const bad of ['deskdive.exe', '.\\deskdive.exe', 'C:\\Tools\\other.exe', 'C:\\Tools\\deskdive.exe.cmd', '\\\\server\\share\\deskdive.exe', 'C:\\Tools\\x\u0000\\deskdive.exe', 7, null]) {
    assert.equal((await save(bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal(patches.length, 0);
  for (const good of ['C:\\Tools\\DeskDive\\deskdive.exe', 'd:/apps/DeskDive.EXE', 'C:\\deskdive.exe']) {
    assert.equal((await save(good)).status, 200, good);
    assert.equal(config.actuator.binaryPath, good);
  }
  assert.equal((await save('')).status, 200);
  assert.equal(config.actuator.binaryPath, normalizeConfig().actuator.binaryPath);
});
