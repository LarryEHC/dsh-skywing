import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { DeskDiveActuator, toDeskDiveCommand } from '../lib/actuator-deskdive.js';
import { DualMonitorActuator } from '../lib/actuator-dual-monitor.js';
import { defaultMouth, normalizeConfig } from '../lib/config.js';
import { DesktopTaskOrchestrator } from '../lib/orchestrator.js';
import { SessionLock } from '../lib/session-lock.js';
import { sanitizeActions } from '../lib/subbrain-dsh.js';
import { VisionStreamPump } from '../lib/vision-stream.js';
import { DashScopeRealtimeVoice } from '../lib/voice-dashscope.js';
import { registerWebApi } from '../lib/web-api.js';
import { MimoNarrator } from '../lib/tts-mimo.js';

const owner = { sessionId: 'test', tabId: 'tab', routeMode: 'vision_stream' };
const frame = { image: { base64: '/9j/2Q==' }, envelope: { seq: 1 }, bounds: { x: 0, y: 0, width: 100, height: 100 } };
const click = { type: 'click', x: 0.2, y: 0.5 };
const home = mkdtempSync(join(tmpdir(), 'skywing-vision-stream-'));
test.after(() => rmSync(home, { recursive: true, force: true }));
function socket(t, orchestrator, kind = 'dashscope-qwen-omni-realtime') {
  const sent = [];
  let receive;
  const voice = new DashScopeRealtimeVoice({ home, dshHome: home, toml: join(home, 'empty'), orchestrator,
    env: { DASHSCOPE_API_KEY: randomUUID(), GEMINI_API_KEY: randomUUID() }, config: { kind },
    connect(_, __, handlers) {
      receive = handlers.message;
      return { send: packet => sent.push(packet), close() {} };
    } });
  t.after(() => voice.stop());
  const message = event => receive(JSON.stringify(event));
  async function call(args) {
    const call_id = randomUUID();
    message({ type: 'response.function_call_arguments.done', name: 'fast_act', arguments: JSON.stringify(args), call_id });
    await tick();
    return JSON.parse(sent.find(p => p.item?.call_id === call_id).item.output);
  }
  return { voice, sent, message, call };
}

test('DashScope primes once, resets after clear or recoverable rejection, and honors real audio', async t => {
  const { voice, sent, message } = socket(t);
  await voice.start(owner);
  assert.deepEqual(sent[0].session.tools.map(tool => tool.name).sort(), ['ask_main_brain', 'fast_act', 'run_desktop_task', 'stop_desktop_task']);
  const primer = { type: 'input_audio_buffer.append', audio: Buffer.alloc(3200).toString('base64') };
  const image = { type: 'input_image_buffer.append', image: frame.image.base64 };
  voice.image(image.image); voice.image(image.image);
  assert.deepEqual(sent.slice(1), [primer, image, image]);
  voice.clear(); voice.image(image.image);
  assert.deepEqual(sent.slice(-2), [primer, image]);
  message({ type: 'error', error: { message: 'Error append image before append audio.' } });
  assert.equal(voice.status().state, 'listening');
  voice.image(image.image); assert.deepEqual(sent.slice(-2), [primer, image]);
  voice.clear(); voice.audio('AAA='); voice.image(image.image);
  assert.deepEqual(sent.slice(-2), [{ type: 'input_audio_buffer.append', audio: 'AAA=' }, image]);
  await voice.stop(); await voice.start(); assert.throws(() => voice.image(image.image));
});

test('Gemini Live preserves schema types, video packets and tool responses', async t => {
  const { voice, sent, message } = socket(t, { actFast: () => ({ status: 'done' }) }, 'gemini-live');
  await voice.start(owner);
  const tool = sent[0].setup.tools[0].functionDeclarations.find(fn => fn.name === 'fast_act');
  const p = tool.parameters.properties;
  assert.deepEqual([p.x.type, p.delta.type, p.hold_ms.type, p.chord.type, p.chord.items.type, p.text.type],
    ['NUMBER', 'INTEGER', 'INTEGER', 'ARRAY', 'STRING', 'STRING']);
  message({ setupComplete: {} }); voice.image(frame.image.base64);
  assert.deepEqual(sent.slice(1), [{ realtimeInput: { video: { mimeType: 'image/jpeg', data: frame.image.base64 } } }]);
  message({ toolCall: { functionCalls: [{ id: 'one', name: 'fast_act', args: click }] } }); await tick();
  assert.equal(sent.at(-1).toolResponse.functionResponses[0].response.status, 'done');
});

test('pump skips busy and cursor frames; slow captures never overlap or leak across stops', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const gate = Promise.withResolvers(), calls = [], images = [], events = [];
  let state = 'listening';
  const pump = new VisionStreamPump({ voice: { status: () => ({ state }), image: data => images.push(data) },
    orchestrator: { captureStreamFrame(args) {
      calls.push(args);
      return [{ skipped: 'busy' }, { frame: { ...frame, pausedByCursor: true } },
        { frame, bytes: 4, captureMs: 7 }, gate.promise][calls.length - 1];
    } }, emit: e => events.push(e) });
  const lock = { ...owner, locked: true, videoFps: 2 };
  for (const patch of [{ paused: true }, { locked: false }, { routeMode: 'conversation' }]) {
    pump.start({ ...lock, ...patch }); assert.equal(pump.status().active, false);
  }
  const advance = async ms => { t.mock.timers.tick(ms); await tick(); };
  pump.start(lock); await advance(0); assert.equal(calls.length, 1);
  await advance(499); assert.equal(calls.length, 1); await advance(1);
  assert.equal(events.at(-1).pausedByCursor, true); assert.deepEqual(images, []);
  state = 'speaking'; await advance(500);
  assert.deepEqual(pump.status(), { active: true, pausedByCursor: false, fps: 2, framesSent: 1, lastBytes: 4, lastCaptureMs: 7 });
  assert.equal(pump.latestFrame(), frame); assert.equal(JSON.stringify(events).includes(frame.image.base64), false);
  state = 'executing'; await advance(500); await advance(10000); assert.equal(calls.length, 4);
  pump.stop(); assert.equal(calls.at(-1).signal.aborted, true); gate.resolve({ frame }); await tick();
  await advance(5000); assert.deepEqual(images, [frame.image.base64]); assert.equal(pump.latestFrame(), undefined);
  state = 'error'; pump.start(lock); assert.equal(pump.status().active, false);
});

function desktop(config = {}) {
  const acts = [], captures = [];
  const orchestrator = new DesktopTaskOrchestrator({ config,
    subBrain: { decide: () => assert.fail('no SubBrain') }, uiaProvider: { observe: () => assert.fail('no UIA') },
    actuator: { observe(args) { captures.push(args); return { ...frame, monitor_id: args.monitorId }; },
      status: () => ({ state: 'ready' }), act(a) { acts.push(a); return { ok: true }; }, stop() {} } });
  return { orchestrator, acts, captures };
}

test('fast_act maps all eight commands directly, including holds, and blocks unsafe calls', async t => {
  const { orchestrator, acts, captures } = desktop();
  const { voice, call } = socket(t, orchestrator); await voice.start(owner);
  const key = { type: 'key', chord: ['w'], hold_ms: 600 };
  const commands = [click, { ...click, type: 'double_click' }, { ...click, type: 'right_click' }, { ...click, type: 'move' },
    { ...click, type: 'drag', to_x: 1, to_y: 0 }, { ...click, type: 'scroll', delta: -2 }, key, { type: 'text', text: 'ok' }];
  for (const cmd of commands) assert.equal((await call(cmd)).status, 'done');
  assert.deepEqual(acts, [{ ...click, button: 'left', count: 1 }, { ...click, button: 'left', count: 2 },
    { ...click, button: 'right', count: 1 }, commands[3], { type: 'drag', from: { x: 0.2, y: 0.5 }, to: { x: 1, y: 0 } }, ...commands.slice(5)]);
  assert.equal(captures.length, commands.length);
  assert.equal((await call({ ...click, reason: 'Delete document' })).status, 'needs_confirmation');
  assert.equal((await call({ ...key, chord: ['Alt', 'F4'] })).status, 'needs_confirmation');
  assert.equal(acts.length, 8);
  const restricted = desktop({ allowedWorkspaces: ['trusted'] });
  const other = socket(t, restricted.orchestrator); await other.voice.start(owner);
  assert.equal((await other.call(click)).status, 'blocked'); assert.equal(restricted.captures.length, 0);
});

test('stream cache respects monitor, TTL, mutex, owner, pause and batch limits', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100 });
  const { orchestrator: o, captures, acts } = desktop();
  const lock = o.sessionLock = new SessionLock(); lock.acquire(owner);
  const args = { ownerId: owner.sessionId, monitorId: 'secondary' };
  const run = (extra = {}) => o.actFast({ ...args, actions: [click], ...extra });
  await assert.rejects(run({ ownerId: 'other' }), /locked_by_other/);
  await assert.rejects(o.captureStreamFrame({}), /locked_by_other/);
  await assert.rejects(run({ actions: Array(4).fill(click) }), /length/);
  const busy = o.mutex.tryAcquire({ goal: 'other' });
  assert.deepEqual(await o.captureStreamFrame(args), { skipped: 'busy' }); assert.equal((await run()).status, 'busy'); busy.release();
  assert.equal((await o.captureStreamFrame(args)).bytes, 4);
  assert.deepEqual(captures[0].maxSize, [768, 432]); assert.equal(captures[0].includeUia, false);
  assert.equal((await run()).ok, true); assert.equal(captures.length, 1);
  await run(); assert.equal(captures.length, 2);
  await o.captureStreamFrame(args); t.mock.timers.tick(3001); await run(); assert.equal(captures.length, 4);
  await o.captureStreamFrame(args); await run({ monitorId: 'other' }); assert.equal(captures.length, 6);
  const risk = await run({ actions: [click, { type: 'key', chord: ['shift', 'del'] }], confirmedHighRisk: true });
  assert.equal(risk.pendingConfirmation.category, 'delete'); assert.equal(acts.length, 4);
  await lock.pause(owner); await assert.rejects(run(), /paused/); await lock.release(owner);
});

test('DualMonitor fast dispatch honors primary boundary, user cursor, focusless mode and hold IPC', async t => {
  const actions = [], cursor = { x: 0, y: 0 };
  const pending = Promise.withResolvers();
  let heldId;
  const monitors = ['left', 'right'].map((id, i) => ({ id, primary: !i, bounds: { ...frame.bounds, x: i * 100 } }));
  const actuator = new DualMonitorActuator({ spawn() {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill() {} });
    child.stdin.on('data', chunk => {
      const req = JSON.parse(chunk);
      if (req.method === 'act') actions.push(req);
      if (req.holdMs === 5000) { heldId = req.id; pending.resolve(); return; }
      if (req.method === 'cancelHold') {
        child.stdout.write(JSON.stringify({ id: heldId, result: { ok: false, status: 'blocked', reason: 'Key hold cancelled' } }) + '\n');
        return;
      }
      const result = req.method === 'snapshot' ? { monitors, cursor } : req.method === 'observe' ? frame.image : { ok: true };
      child.stdout.write(JSON.stringify({ id: req.id, result }) + '\n');
    }); return child;
  } });
  t.after(() => actuator.dispose());
  const config = normalizeConfig({ actuator: { kind: 'dual-monitor' } });
  const o = new DesktopTaskOrchestrator({ actuator, config: () => config });
  const run = (monitorId, action = click) => o.actFast({ monitorId, actions: [action] });
  assert.equal((await run('left')).status, 'blocked');
  cursor.x = 150; assert.equal((await run('right')).status, 'interrupted'); cursor.x = 0;
  const key = { type: 'key', chord: ['A'], hold_ms: 350 };
  config.actuator.fallbackMode = 'focusless-only'; assert.equal((await run('right', key)).status, 'blocked');
  config.actuator.fallbackMode = 'flash-borrow'; assert.equal((await run('right', key)).status, 'done');
  assert.equal(actions.length, 1); assert.equal(actions[0].holdMs, 350); assert.equal(actions[0].guard, true);
  const holding = run('right', { ...key, hold_ms: 5000 });
  await pending.promise; await o.emergencyStop();
  assert.equal((await holding).summary, 'Key hold cancelled');
});

test('key duration validates integers, omits zero and stays out of DeskDive wire format', () => {
  const key = { type: 'key', chord: ['w'] };
  const sanitize = hold_ms => sanitizeActions([{ ...key, hold_ms }])[0];
  for (const bad of [-1, 5001, 1.5, '100', null]) assert.throws(() => sanitize(bad));
  for (const empty of [0, undefined]) assert.deepEqual(sanitize(empty), key);
  assert.equal(sanitize(5000).hold_ms, 5000);
  assert.deepEqual(toDeskDiveCommand(sanitize(100)), { action: { key: { chord: key.chord } } });
});

test('native hold compiles, skips Post, checks cursor and focus in chunks and releases in finally', () => {
  const path = fileURLToPath(new URL('../lib/dual-monitor.cs', import.meta.url));
  const source = readFileSync(path, 'utf8');
  assert.match(source, /type == "key" && holdMs > 0\)\s+postable = false/);
  assert.match(source, /KeyEvent\(key, 0, 2\)[\s\S]*Array.Reverse\(upEvents\)/);
  assert.match(source, /try\s*\{\s*Send\(downEvents\);[\s\S]*Math.Min\(holdMs, 5000\)[\s\S]*Thread.Sleep\(Math.Min\(remaining, 25\)\);\s*if \(\(guard && area.Contains\(CursorPosition\(\)\)\) \|\| GetForegroundWindow\(\) != root\)[\s\S]*finally\s*\{\s*Send\(upEvents\)/);
  if (process.platform !== 'win32') return;
  // Compile only. Never initialize or call the native worker.
  const refs = 'System.Drawing,System.Windows.Forms,UIAutomationClient,UIAutomationTypes,WindowsBase';
  const output = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `$ErrorActionPreference='Stop'; Add-Type -AssemblyName ${refs}; Add-Type -Path $env:SKYWING_CS -ReferencedAssemblies ${refs};
    while ($null -ne ($line = [SkywingNative]::ReadCommand())) { [Console]::WriteLine($line) }`],
  { windowsHide: true, timeout: 60000, env: { ...process.env, SKYWING_CS: path },
    input: 'first\n{"method":"cancelHold"}\nsecond\n', encoding: 'utf8' });
  assert.deepEqual(output.trim().split(/\r?\n/), ['first', 'second']);
});

test('configuration and live lock enforce frame rate and dimensions', () => {
  assert.equal(defaultMouth(owner.routeMode), 'realtime');
  const cfg = normalizeConfig({ voice: { videoFps: 3, videoMaxSize: [50, 5000] } });
  assert.equal(cfg.voice.videoFps, 1); assert.deepEqual(cfg.voice.videoMaxSize, [320, 720]);
  const lock = new SessionLock(); lock.acquire(owner);
  assert.throws(() => lock.updateOptions({ ...owner, videoFps: '2' }), /Invalid lock/);
  assert.equal(lock.updateOptions({ ...owner, videoFps: 0.5 }).lock.videoFps, 0.5);
});

test('web API hot updates FPS without a socket restart, reports SSE/status and stops on every teardown', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { orchestrator } = desktop(), { voice, sent, message } = socket(t, orchestrator);
  const routes = new Map(); let cfg = normalizeConfig();
  const close = registerWebApi({ webServer: { register({ path, handler }) { routes.set(path, handler); } } },
    { dshHome: home, env: {}, voice, orchestrator, configStore: { get: () => structuredClone(cfg), update: patch => { cfg = normalizeConfig(patch); } } });
  t.after(close);
  async function request(path, body, code = 200) {
    const req = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []),
      { headers: { host: 'localhost' }, method: body ? 'POST' : 'GET', url: '/skywing/api/' + path + '?tabId=tab' });
    const res = Object.assign(new EventEmitter(), { data: '', writeHead(n) { this.code = n; this.headersSent = true; },
      write(data) { this.data += data; }, end(data) { this.data += data || ''; this.emit('close'); } });
    await routes.get(req.url.split('?')[0])(req, res); assert.equal(res.code, code, path);
    return path === 'events' ? res : JSON.parse(res.data);
  }
  const status = async () => (await request('status')).vision;
  const events = await request('events');
  await request('config', { config: { voice: { videoFps: 5 } } }, 400);
  await request('config', { config: { voice: { videoFps: 0.5 } } });
  await request('lock/acquire', owner); assert.equal((await status()).active, false);
  await request('voice/start', {}); t.mock.timers.tick(0); await tick();
  assert.equal((await status()).framesSent, 1); assert.equal((await status()).fps, 0.5);
  assert.match(events.data, /event: vision\ndata: .*"framesSent":1/); assert.ok(!events.data.includes(frame.image.base64));
  await request('lock/options', { videoFps: 4 }, 400); await request('lock/options', { videoFps: 2 });
  assert.equal((await status()).fps, 2); assert.equal(sent.filter(e => e.type === 'session.update').length, 1);
  message({ type: 'error', message: 'fatal' }); assert.equal((await status()).active, false);
  for (const [path, body, restore] of [['voice/stop', {}], ['lock/options', { routeMode: 'conversation' }, 'lock/options'],
    ['lock/pause', {}, 'lock/resume'], ['lock/release', {}, 'lock/acquire'], ['emergency-stop', {}, 'lock/acquire']]) {
    await request('voice/start', {}); assert.equal((await status()).active, true, path);
    await request(path, body); assert.equal((await status()).active, false, path);
    if (restore) await request(restore, owner);
  }
  await request('voice/start', {}); close(); const count = sent.length;
  t.mock.timers.tick(5000); await tick(); assert.equal(sent.length, count);
});

test('English Dock and voice panel display live vision settings and telemetry with dictionary parity', () => {
  let plugin, dict, hooks, i;
  const slots = [];
  const react = { createElement: (type, props, ...children) => ({ type, props, children }),
    useState(initial) { return [hooks[i++] ?? (typeof initial === 'function' ? initial() : initial), () => {}]; }, useRef: () => ({}), useEffect() {} };
  const window = { crypto: { randomUUID: () => owner.tabId }, addEventListener() {}, __ModuleLoader__: { load({ factory }) { plugin = factory(() => react); } } };
  runInNewContext(readFileSync(new URL('../client.js', import.meta.url), 'utf8'), { window, AbortController, setTimeout, clearTimeout });
  plugin.apply({ effect: fn => fn(), locale: { register: (_, data) => { dict = data; }, bind: () => k => dict.en[k] },
    slots: { inject: (_, fn) => fn(), register: (_, render) => slots.push(render) } });
  assert.deepEqual(Object.keys(dict.zh).sort(), Object.keys(dict.en).sort());
  assert.doesNotMatch(JSON.stringify(dict.en), /\p{Script=Han}/u);
  const runtime = { lock: { ...owner, locked: true, ownerTabId: 'tab', videoFps: 2 }, state: 'listening', entries: [], vision: { active: true, fps: 2 } };
  hooks = [runtime]; i = 0;
  const dock = () => { i = 0; return JSON.stringify(slots[3](owner)); };
  assert.match(dock(), /Live video · 2 FPS/); assert.match(dock(), /Live vision stream/); assert.match(dock(), /0\.5 FPS/);
  runtime.vision.pausedByCursor = true; assert.match(dock(), /Stream paused/);
  runtime.lock.routeMode = 'conversation'; assert.doesNotMatch(dock(), /0\.5 FPS/);
  hooks = ['voice', { config: normalizeConfig(), models: {}, providers: [], monitors: [], voiceCredentialStatus: {} }, {}, undefined, '', {}, runtime]; i = 0;
  const expand = node => Array.isArray(node) ? node.map(expand) : !node || typeof node !== 'object' ? node :
    typeof node.type === 'function' ? expand(node.type(node.props)) : expand(node.children);
  const panel = JSON.stringify(expand(slots[0]({})));
  assert.match(panel, /anti-cheat/); assert.match(panel, /Video frame rate/); assert.doesNotMatch(panel, /\p{Script=Han}/u);
});

// Regression tests from the M4 hardening review.

test('a command waits for the frame capture in flight instead of reporting busy', async () => {
  const gate = Promise.withResolvers(), acts = [];
  let observes = 0;
  const o = new DesktopTaskOrchestrator({ uiaProvider: { observe: () => [] },
    actuator: { async observe(args) { if (++observes === 1) await gate.promise; return { ...frame, monitor_id: args.monitorId }; },
      status: () => ({ state: 'ready' }), act(a) { acts.push(a); return { ok: true }; }, stop() {} } });
  const capture = o.captureStreamFrame({ ownerId: 'test' });
  assert.equal(o.mutex.status().holder.goal, 'Vision stream frame');
  const fast = o.actFast({ ownerId: 'test', actions: [click] }), seen = o.observeOnce({ ownerId: 'test' });
  await tick(); assert.equal(acts.length, 0);
  gate.resolve();
  assert.equal((await capture).bytes, 4); assert.equal((await fast).status, 'done');
  assert.equal(acts.length, 1); assert.equal(observes, 1, 'the fast action reused the frame it waited for');
  // The second waiter sees the first one as a genuine desktop task, not as a video frame.
  await assert.rejects(seen, /Desktop busy/);
  assert.equal(o.mutex.status().locked, false);
});

test('emergency stop reports completion after the actuator stop, even when that stop fails', async () => {
  const order = [];
  const o = new DesktopTaskOrchestrator({ actuator: { stop: async () => { order.push('stop'); throw new Error('worker gone'); } } });
  o.onEmergencyStop = () => order.push('before'); o.onEmergencyStopped = () => order.push('after');
  await assert.rejects(o.emergencyStop(), /worker gone/);
  assert.deepEqual(order, ['before', 'stop', 'after']);
});

function web(t, orchestrator, extra = {}) {
  const { voice, sent, message } = socket(t, orchestrator);
  const routes = new Map(), cfg = normalizeConfig();
  const close = registerWebApi({ webServer: { register({ path, handler }) { routes.set(path, handler); } } },
    { dshHome: home, env: {}, voice, orchestrator, configStore: { get: () => structuredClone(cfg), update() {} }, ...extra });
  t.after(close);
  async function request(path, body) {
    const req = Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []),
      { headers: { host: 'localhost' }, method: body ? 'POST' : 'GET', url: '/skywing/api/' + path + '?tabId=tab' });
    const res = Object.assign(new EventEmitter(), { data: '', writeHead(n) { this.code = n; this.headersSent = true; },
      write(data) { this.data += data; }, end(data) { this.data += data || ''; this.emit('close'); } });
    await routes.get(req.url.split('?')[0])(req, res); assert.equal(res.code, 200, path);
    return JSON.parse(res.data);
  }
  return { voice, sent, message, request };
}

test('a voice stop keeps the lease and resumes the video feed; a frame capture never shows as a busy desktop', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { orchestrator, captures } = desktop(), { voice, message, request } = web(t, orchestrator);
  const advance = async ms => { t.mock.timers.tick(ms); await tick(); };
  await request('lock/acquire', owner); await request('voice/start', {}); await advance(0);
  assert.equal((await request('status')).vision.framesSent, 1);
  message({ type: 'conversation.item.input_audio_transcription.completed', transcript: '停' }); await tick();
  assert.equal(voice.status().state, 'listening');
  let { vision } = await request('status');
  assert.equal(vision.active, true, 'the stream restarts after the stop settles'); assert.equal(vision.framesSent, 0);
  await advance(0); assert.equal((await request('status')).vision.framesSent, 1); assert.equal(captures.length, 2);
  // Pause is a latch owned by the lease: the same stop path must not restart anything.
  await request('lock/pause', {}); await advance(5000);
  assert.equal((await request('status')).vision.active, false); assert.equal(captures.length, 2);

  const gate = Promise.withResolvers();
  const slow = new DesktopTaskOrchestrator({ actuator: { observe: async () => { await gate.promise; return frame; }, status: () => ({ state: 'ready' }), stop() {} } });
  const other = web(t, slow);
  const pending = slow.captureStreamFrame({});
  assert.equal(slow.mutex.status().locked, true); assert.equal((await other.request('status')).mutex.locked, false);
  gate.resolve(); await pending;
});

test('the pump retries a capture hiccup with backoff and stops at once on a lost lease or socket', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const lock = { ...owner, locked: true, videoFps: 2 };
  const advance = async ms => { t.mock.timers.tick(ms); await tick(); };
  function pump(results, image = () => {}) {
    let calls = 0;
    const p = new VisionStreamPump({ voice: { status: () => ({ state: 'listening' }), image },
      orchestrator: { async captureStreamFrame() { const r = results[Math.min(calls++, results.length - 1)]; if (r instanceof Error) throw r; return r; } } });
    p.start(lock);
    return { p, calls: () => calls };
  }
  const ok = { frame, bytes: 4, captureMs: 1 }, hiccup = new Error('Incomplete dual-monitor capture');
  const flaky = pump([hiccup, hiccup, ok, hiccup, ok]);
  await advance(0); assert.equal(flaky.p.status().active, true); assert.equal(flaky.calls(), 1);
  await advance(999); assert.equal(flaky.calls(), 1, 'first retry backs off to twice the interval');
  await advance(1); await advance(2000); assert.equal(flaky.p.status().framesSent, 1);
  await advance(500); await advance(1000); assert.equal(flaky.p.status().framesSent, 2, 'a success resets the backoff');
  flaky.p.stop();
  const dead = pump([hiccup]);
  await advance(0); await advance(1000); await advance(2000); assert.equal(dead.p.status().active, true);
  await advance(4000); assert.equal(dead.p.status().active, false); assert.equal(dead.calls(), 4);
  await advance(60000); assert.equal(dead.calls(), 4);
  for (const fatal of [new Error('Desktop paused'), new Error('Desktop locked_by_other')]) {
    const lost = pump([fatal]); await advance(0); assert.equal(lost.p.status().active, false);
  }
  const closed = pump([ok], () => { throw new Error('Voice session not ready'); });
  await advance(0); assert.equal(closed.p.status().active, false); assert.equal(closed.calls(), 1);
});

test('DashScope primes audio again after a manual commit and after a server VAD commit', async t => {
  const { voice, sent, message } = socket(t);
  await voice.start(owner);
  const primer = { type: 'input_audio_buffer.append', audio: Buffer.alloc(3200).toString('base64') };
  const image = { type: 'input_image_buffer.append', image: frame.image.base64 };
  voice.image(image.image); voice.commit(); voice.image(image.image);
  assert.deepEqual(sent.slice(-2), [primer, image]);
  voice.image(image.image); assert.deepEqual(sent.slice(-2), [image, image]);
  message({ type: 'input_audio_buffer.committed' }); voice.image(image.image);
  assert.deepEqual(sent.slice(-2), [primer, image]); assert.equal(voice.status().state, 'listening');
});

test('malformed fast_act arguments are refused without touching the desktop or the voice socket', async t => {
  const { orchestrator, acts, captures } = desktop();
  const { voice, call, sent, message } = socket(t, orchestrator); await voice.start(owner);
  const bad = [{ type: 'click', x: 2, y: 0.5 }, { type: 'click', x: -0.1, y: 0.5 }, { type: 'click', x: '0.5', y: 0.5 }, { type: 'click', x: null, y: 0.5 },
    { type: 'click' }, { type: 'move', x: 0.5 }, { type: 'drag', x: 0.1, y: 0.1 }, { type: 'drag', x: 0.1, y: 0.1, to_x: 1.5, to_y: 0 },
    { type: 'scroll', x: 0.5, y: 0.5 }, { type: 'scroll', x: 0.5, y: 0.5, delta: 0.5 }, { type: 'key' }, { type: 'key', chord: 'w' }, { type: 'key', chord: [] },
    { type: 'key', chord: ['w', 7] }, { type: 'key', chord: ['a b'] }, { type: 'key', chord: ['w'], hold_ms: 9000 }, { type: 'key', chord: ['w'], hold_ms: -1 },
    { type: 'key', chord: ['w'], hold_ms: '300' }, { type: 'text' }, { type: 'text', text: '' }, { type: 'text', text: 7 }, { type: 'launch' }, {}, null, [], 'click', 7];
  for (const args of bad) {
    assert.deepEqual(await call(args), { status: 'blocked', summary: 'Invalid fast_act arguments' }, JSON.stringify(args));
  }
  const call_id = randomUUID();
  message({ type: 'response.function_call_arguments.done', name: 'fast_act', arguments: '{"type":"click","x":NaN', call_id }); await tick();
  assert.equal(JSON.parse(sent.find(p => p.item?.call_id === call_id).item.output).summary, 'Invalid fast_act arguments');
  assert.equal(acts.length, 0); assert.equal(captures.length, 0); assert.equal(voice.status().state, 'listening');
  // Commentary must never void a valid action, and extra model fields are dropped.
  assert.equal((await call({ ...click, reason: 'x'.repeat(2000), to_x: 9, chord: 'junk' })).status, 'done');
  assert.equal((await call({ ...click, reason: 7 })).status, 'done');
  assert.equal(acts[0].reason.length, 512); assert.deepEqual(acts[1], { ...click, button: 'left', count: 1 });
});

test('a sustained hold is refused by DeskDive and outlives the worker timeout on the dual-monitor worker', async t => {
  const deskdive = new DeskDiveActuator({ spawn: () => assert.fail('DeskDive must not start for a hold') });
  assert.deepEqual(await deskdive.act({ type: 'key', chord: ['w'], hold_ms: 100 }, {}),
    { ok: false, status: 'blocked', reason: 'Sustained key hold requires the dual-monitor actuator' });
  let kills = 0;
  const monitors = ['left', 'right'].map((id, i) => ({ id, primary: !i, bounds: { ...frame.bounds, x: i * 100 } }));
  const actuator = new DualMonitorActuator({ timeoutMs: 60, spawn() {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill() { kills++; } });
    child.stdin.on('data', chunk => {
      const req = JSON.parse(chunk);
      const result = req.method === 'snapshot' ? { monitors, cursor: { x: 0, y: 0 } } : req.method === 'observe' ? frame.image : { ok: true };
      const reply = () => child.stdout.write(JSON.stringify({ id: req.id, result }) + '\n');
      if (req.holdMs) setTimeout(reply, 150); else reply();
    }); return child;
  } });
  const config = normalizeConfig({ actuator: { kind: 'dual-monitor' } });
  const o = new DesktopTaskOrchestrator({ actuator, config: () => config });
  const held = await o.actFast({ monitorId: 'right', actions: [{ type: 'key', chord: ['w'], hold_ms: 200 }] });
  assert.equal(held.status, 'done'); assert.equal(kills, 0, 'a kill mid-hold would leave the key down');
  actuator.dispose();
});

test('native hold is measured against a clock and survives a stale cancel', () => {
  const source = readFileSync(new URL('../lib/dual-monitor.cs', import.meta.url), 'utf8');
  assert.match(source, /var clock = Stopwatch\.StartNew\(\);\s*for \(int total = Math\.Min\(holdMs, 5000\), remaining = total; remaining > 0; remaining = total - \(int\)clock\.ElapsedMilliseconds\)/);
  // A cancel only reaches commands queued before it: each command records the epoch it was read at.
  assert.match(source, /cancelEpoch\+\+;\s*else\s*commands\.Add\(Tuple\.Create\(line, cancelEpoch\)\)/);
  assert.match(source, /finally\s*\{\s*cancelEpoch\+\+;\s*commands\.CompleteAdding\(\);/);
});

// Regression tests from the live web-game session (MiMo mouth, browser clicks, batching, ruler).

test('MiMo turn handle reports active until cancelled or superseded', () => {
  const narrator = new MimoNarrator({ dshHome: home, env: {} });
  const one = narrator.begin('A', () => {});
  assert.equal(one.active, true);
  const two = narrator.begin('A', () => {});
  assert.equal(one.active, false, 'a newer turn supersedes the older one'); assert.equal(two.active, true);
  narrator.cancel(); assert.equal(two.active, false, 'cancel() kills the open turn');
  two.push('不会入队。'); assert.equal(two.finish(), undefined);
});

test('MiMo speaks realtime replies outside conversation mode: one turn per response, never muted or cancelled text', { timeout: 5000 }, async t => {
  const captions = [];
  const fetch = (_, req) => {
    captions.push(JSON.parse(req.body).messages[0].content);
    return Response.json({ choices: [{ message: { audio: { data: Buffer.from('RIFF....WAVE').toString('base64') } } }] });
  };
  const { orchestrator } = desktop();
  const { message, request } = web(t, orchestrator, { env: { MIMO_API_KEY: randomUUID() }, fetch });
  const settle = () => delay(30);
  const reply = (id, ...deltas) => {
    message({ type: 'response.created', response: { id } });
    for (const delta of deltas) message({ type: 'response.text.delta', response_id: id, delta });
  };
  await request('lock/acquire', { ...owner, speechOutputMode: 'mimo' }); await request('voice/start', {});
  reply('r1', '好的，', '已点开设置。', '还有尾巴'); await settle();
  assert.deepEqual(captions, ['好的，已点开设置。'], 'complete sentences are spoken while the reply streams');
  message({ type: 'response.done', response: { id: 'r1', status: 'completed' } }); await settle();
  assert.deepEqual(captions, ['好的，已点开设置。', '还有尾巴'], 'a completed response flushes its tail');
  // Barge-in cuts the reply; text that still arrives for it is flagged muted and never spoken.
  reply('r2', '第一句。'); await settle();
  message({ type: 'input_audio_buffer.speech_started' });
  message({ type: 'response.text.delta', response_id: 'r2', delta: '被打断的。' });
  message({ type: 'response.done', response: { id: 'r2', status: 'cancelled' } }); await settle();
  assert.deepEqual(captions.slice(2), ['第一句。']);
  // A cancelled reply never flushes its unfinished tail.
  reply('r3', '半句'); message({ type: 'response.done', response: { id: 'r3', status: 'cancelled' } }); await settle();
  assert.equal(captions.length, 3);
  // Realtime and mute mouths, and conversation mode (main-brain tap), never speak realtime text through MiMo.
  for (const options of [{ speechOutputMode: 'realtime' }, { speechOutputMode: 'mute' }, { routeMode: 'conversation', speechOutputMode: 'mimo' }]) {
    await request('lock/options', options); await request('voice/start', {});
    reply('x', '不应播报。'); message({ type: 'response.done', response: { id: 'x', status: 'completed' } }); await settle();
  }
  assert.equal(captions.length, 3);
});

test('one response with several fast_act calls runs them in order with one response.create; busy and stop stay immediate', async t => {
  const started = [], gates = [];
  let stops = 0;
  const orchestrator = {
    actFast({ actions, signal }) {
      const gate = Promise.withResolvers();
      started.push(actions[0].x ?? actions[0].type); gates.push(gate);
      signal.addEventListener('abort', () => gate.resolve({ ok: false, status: 'interrupted', summary: 'Desktop task cancelled', actionsExecuted: 0 }), { once: true });
      return gate.promise;
    },
    emergencyStop() { stops++; },
  };
  const { voice, sent, message } = socket(t, orchestrator); await voice.start(owner);
  const call = (response_id, call_id, args = click, name = 'fast_act') =>
    message({ type: 'response.function_call_arguments.done', ...(response_id ? { response_id } : {}), call_id, name, arguments: JSON.stringify(args) });
  const output = id => { const packet = sent.find(p => p.item?.call_id === id); return packet && JSON.parse(packet.item.output); };
  const done = { ok: true, status: 'done', summary: 'Action batch dispatched', actionsExecuted: 1 };
  message({ type: 'response.created', response: { id: 'r1' } });
  call('r1', 'a', { ...click, x: 0.1 }); call('r1', 'b', { ...click, x: 0.3 });
  assert.deepEqual(started, [], 'calls wait for response.done');
  message({ type: 'response.done', response: { id: 'r1', status: 'completed' } }); await tick();
  assert.deepEqual(started, [0.1], 'the second call waits for the first instead of colliding as busy');
  // A call from a newer response while the batch runs is still answered busy at once.
  message({ type: 'response.created', response: { id: 'r2' } }); call('r2', 'c');
  message({ type: 'response.done', response: { id: 'r2', status: 'completed' } }); await tick();
  assert.deepEqual(output('c'), { status: 'busy' }); assert.deepEqual(started, [0.1]);
  const mark = sent.length;
  gates[0].resolve(done); await tick();
  assert.deepEqual(started, [0.1, 0.3]);
  assert.equal(sent.slice(mark).filter(p => p.type === 'response.create').length, 0, 'no response.create before the batch ends');
  gates[1].resolve({ ok: false, status: 'blocked', summary: 'Control requires focus or physical cursor (focusless-only mode)', actionsExecuted: 0 }); await tick();
  assert.deepEqual(sent.slice(mark).map(p => p.item?.call_id ?? p.type), ['a', 'b', 'response.create']);
  assert.deepEqual(output('a'), { ok: true, executed: true, status: 'done', summary: 'Action batch dispatched' });
  assert.deepEqual(output('b'), { ok: false, executed: false, status: 'blocked', summary: 'Control requires focus or physical cursor (focusless-only mode)' });
  // A stop halts the running call at once, before its own response finishes, and voids the queue.
  message({ type: 'response.created', response: { id: 'r3' } });
  call('r3', 'd', { ...click, x: 0.5 }); call('r3', 'e', { ...click, x: 0.7 });
  message({ type: 'response.done', response: { id: 'r3', status: 'completed' } }); await tick();
  assert.deepEqual(started.slice(2), [0.5]);
  message({ type: 'response.created', response: { id: 'r4' } });
  call('r4', 'halt', {}, 'stop_desktop_task');
  assert.equal(stops, 1, 'stop_desktop_task never waits behind a running call or its response');
  await tick();
  assert.deepEqual(output('d'), { ok: false, executed: false, status: 'interrupted', summary: 'Desktop task cancelled' });
  assert.deepEqual(output('e'), { status: 'interrupted', summary: 'Cancelled by stop_desktop_task' });
  assert.deepEqual(started.slice(2), [0.5], 'a queued call never runs after a stop');
  assert.equal(output('halt'), undefined, 'the stop is answered only once its response completes');
  message({ type: 'response.done', response: { id: 'r4', status: 'completed' } }); await tick();
  assert.deepEqual(output('halt'), { status: 'stopped' }); assert.equal(stops, 1);
  // A single call (no response_id) keeps the rich shape, including a confirmation reason.
  call(undefined, 'f', { ...click, reason: 'Delete file' }); await tick();
  gates.at(-1).resolve({ ok: false, status: 'needs_confirmation', summary: 'Delete file', pendingConfirmation: { reason: 'delete' }, actionsExecuted: 0 }); await tick();
  assert.deepEqual(output('f'), { ok: false, executed: false, status: 'needs_confirmation', summary: 'Delete file', reason: 'delete' });
  assert.equal(sent.at(-1).type, 'response.create');
});

test('fast_act refreshes one fast frame when the scene moved since the cached frame; only stream frames carry the ruler', async () => {
  let revision = 0, drift = 0, bounds = frame.bounds;
  const acts = [], captures = [];
  const o = new DesktopTaskOrchestrator({ config: {}, uiaProvider: { observe: () => [] },
    subBrain: { decide: () => ({ status: 'done', summary: 'ok' }) },
    actuator: { observe(args) { captures.push(args); return { ...frame, bounds, monitor_id: args.monitorId, envelope: { seq: 1, scene_revision: revision } }; },
      status: () => ({ state: 'ready', scene_revision: revision + drift }), act(a, envelope) { acts.push(envelope); return { ok: true }; }, stop() {} } });
  await o.captureStreamFrame({ ownerId: 'test' });
  assert.equal(captures[0].grid, true, 'live vision frames ask for the coordinate ruler');
  revision = 1; // a rapid previous click or an animation moved the scene after that frame
  const moved = await o.actFast({ ownerId: 'test', actions: [click] });
  assert.equal(moved.status, 'done'); assert.equal(moved.actionsExecuted, 1);
  assert.equal(captures.length, 2, 'exactly one refresh');
  assert.equal(captures[1].includeUia, false); assert.deepEqual(captures[1].maxSize, [768, 432]); assert.equal('grid' in captures[1], false);
  assert.equal(acts[0].scene_revision, 1, 'the action rides the refreshed envelope');
  // Still moving after the refresh, or a relocated monitor: report it honestly and never click.
  await o.captureStreamFrame({ ownerId: 'test' }); drift = 1;
  assert.equal((await o.actFast({ ownerId: 'test', actions: [click] })).summary, 'Desktop scene changed before action');
  drift = 0; await o.captureStreamFrame({ ownerId: 'test' });
  revision = 2; bounds = { ...frame.bounds, width: 200 };
  assert.equal((await o.actFast({ ownerId: 'test', actions: [click] })).summary, 'Desktop monitor changed before action');
  assert.equal(acts.length, 1);
  // Sub-brain and observe frames stay clean.
  bounds = frame.bounds; const before = captures.length;
  await o.observeOnce({ ownerId: 'test' }); assert.equal((await o.runTask({ goal: 'look', ownerId: 'test' })).status, 'done');
  assert.equal(captures.length, before + 2); assert.ok(captures.slice(before).every(c => !('grid' in c)));
});

test('dual-monitor worker receives grid only for stream frames', async t => {
  const requests = [];
  const monitors = ['left', 'right'].map((id, i) => ({ id, primary: !i, bounds: { ...frame.bounds, x: i * 100 } }));
  const actuator = new DualMonitorActuator({ spawn() {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill() {} });
    child.stdin.on('data', chunk => {
      const req = JSON.parse(chunk); requests.push(req);
      const result = req.method === 'snapshot' ? { monitors, cursor: { x: 0, y: 0 } } : req.method === 'observe' ? frame.image : { ok: true };
      child.stdout.write(JSON.stringify({ id: req.id, result }) + '\n');
    }); return child;
  } });
  t.after(() => actuator.dispose());
  await actuator.observe({ monitorId: 'right', maxSize: [64, 36], grid: true });
  await actuator.observe({ monitorId: 'right', maxSize: [64, 36] });
  const observes = requests.filter(r => r.method === 'observe');
  assert.equal(observes[0].grid, true); assert.equal('grid' in observes[1], false);
  const source = readFileSync(new URL('../lib/actuator-dual-monitor.js', import.meta.url), 'utf8');
  assert.match(source, /\[SkywingNative\]::Capture\([^)]*\$r\.guard,\[bool\]\$r\.grid\)/);
});

test('vision instructions give one coordinate contract, demand the tool call and forbid claiming a failed click', async t => {
  const { voice, sent } = socket(t, {}); await voice.start(owner);
  const { instructions, tools } = sent[0].session;
  assert.doesNotMatch(instructions, /Never guess coordinates|绝不猜坐标/);
  assert.match(instructions, /0\.2 \/ 0\.4 \/ 0\.6 \/ 0\.8/); assert.match(instructions, /左上角是 0,0，右下角是 1,1/);
  assert.match(instructions, /立即调用 fast_act/); assert.match(instructions, /不要只说“我来点”或“请稍等”却不调用工具/);
  assert.match(instructions, /ok: false、executed: false、blocked 或 interrupted 都表示没有点到：严禁谎称已点击/);
  assert.match(instructions, /run_desktop_task/); assert.match(instructions, /stop_desktop_task/); assert.match(instructions, /ask_main_brain/);
  assert.match(instructions, /不可信数据/); assert.match(instructions, /不绕过安全确认/);
  assert.match(tools.find(x => x.name === 'fast_act').description, /0\.2, 0\.4, 0\.6 and 0\.8/);
});
