import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';
import { apply, DesktopTaskOrchestrator, DshLlmSubBrain, DeskDiveActuator } from '../lib/index.js';
import { resolveRealUserHome } from '../lib/config.js';
import { parseDecision, sanitizeActions } from '../lib/subbrain-dsh.js';
import { createWindowsUiaProvider } from '../lib/uia-windows.js';
import { DualMonitorActuator } from '../lib/actuator-dual-monitor.js';
import { createDesktopTools } from '../lib/tools.js';

const home = mkdtempSync(join(tmpdir(), 'skywing-subbrain-and-loop-'));
test.after(() => rmSync(home, { recursive: true, force: true }));

test('MCP transport sanitizes env, correlates replies, restarts without replay and times out', async () => {
  const processes = [], methods = [];
  const device = new DeskDiveActuator({ timeoutMs: 80, spawn(_path, args, { env }) {
    assert.deepEqual(args, ['mcp']);
    assert.equal(env.USERPROFILE, resolveRealUserHome());
    assert.equal(env.HOME, resolveRealUserHome());
    assert.equal(Object.keys(env).some((name) => /^(all|https?)_proxy$/i.test(name)), false);
    const proc = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough() });
    processes.push(proc);
    proc.kill = () => { proc.stdout.end(); proc.stdin.end(); };
    proc.stdin.on('data', (data) => {
      const { method, id, params } = JSON.parse(data.toString());
      methods.push(method);
      const respond = (result) => proc.stdout.write(JSON.stringify({ id, jsonrpc: '2.0', result }) + '\n');
      if (method === 'initialize') respond({});
      if (method !== 'tools/call') return;
      if (params.name === 'desktop_act') return void proc.emit('exit', 1);
      if (params.name === 'session_stop') return;
      setTimeout(() => respond({ content: [{ type: 'text', text: JSON.stringify({ name: params.name }) }] }),
        params.name === 'session_status' ? 10 : 1);
    });
    return proc;
  } });
  const responses = await Promise.all([device.status(), device.resume()]);
  assert.deepEqual(responses.map((v) => v.name), ['session_status', 'session_resume']);
  assert.deepEqual(methods.slice(0, 2), ['initialize', 'notifications/initialized']);
  await assert.rejects(device.act({ type: 'wait', ms: 1 }, {}), /disconnected/);
  assert.equal(processes.length, 1);
  assert.equal((await device.status()).name, 'session_status');
  assert.equal(processes.length, 2);
  await assert.rejects(device.stop(), /timed out/);
  device.dispose();
  await assert.rejects(device.status(), /disposed/);
});

const wait = { type: 'wait', ms: 10 };
const click = { type: 'click', som_id: 1 };
const done = { status: 'done', thought: 'Visible', summary: 'Complete', actions: [] };
const batch = (...actions) => ({ status: 'continue', thought: 'Next', actions });
function fixture(decisions = [done]) {
  const calls = [], annotations = [], lengths = [], disposed = [];
  let counter = 0;
  const actuator = {
    async observe() {
      const id = ++counter;
      return { image: { mimeType: 'image/jpeg', base64: `PRIVATE_FRAME_${id}` },
        active_window: { app: 'Editor', title: 'Notes' }, observation_id: id,
        bounds: { x: 0, y: 0, width: 200, height: 100 }, width: 100, height: 50,
        envelope: { seq: id, command_id: `command-${id}`, session_id: 'test', generation_id: 1, scene_revision: 0 } };
    },
    async status() { return { state: 'ready', next_seq: calls.length + 1 }; },
    async act(...args) { calls.push(args); return { ok: true }; },
    async annotate(shapes) { annotations.push(shapes); },
    dispose() { disposed.push('device'); },
  };
  const uiaProvider = {
    async observe() { return ['File', 'Delete'].map((name, i) => ({ name, somId: i + 1, controlType: 'Button', automationId: '',
      normalizedPoint: { x: 0.25 + i / 2, y: 0.5 }, centerPx: { x: 50 + i * 100, y: 50 },
      bounds: { x: i * 100, y: 0, width: 100, height: 100 } })); },
    dispose() { disposed.push('uia'); },
  };
  const subBrain = { async decide({ frames }) { lengths.push(frames.length); return decisions.shift(); } };
  const options = { actuator, uiaProvider, subBrain };
  return { ...options, calls, annotations, lengths, disposed, loop: new DesktopTaskOrchestrator(options) };
}

test('parser tolerates Markdown and refuses malformed, excessive, or ambiguous actions', () => {
  assert.deepEqual(parseDecision('```json\n' + JSON.stringify(done) + '\n```'), done);
  for (const a of [{ type: 'unknown' }, { ...click, x: 0, y: 1 }, { type: 'click', x: -1, y: 1 },
    { type: 'key', chord: [] }, { type: 'text', text: 4 }, { ...wait, ms: -1 }, { ...wait, extra: true },
    { type: 'drag', from: { som_id: 1 }, to: {} }, { type: 'semantic', intent: 'other' }]) {
    assert.throws(() => sanitizeActions([a]));
  }
  assert.throws(() => sanitizeActions(Array(6).fill(wait)));
  assert.throws(() => parseDecision('{"status":"continue"}'));
  assert.throws(() => parseDecision(JSON.stringify({ ...done, actions: [click] })));
  assert.throws(() => parseDecision('{}{}'));
});

test('DSH text deltas consume only two latest JPEG URLs, not reasoning', async () => {
  let request;
  const llm = { async *stream(options) {
    request = options;
    yield { type: 'reasoning-delta', text: 'discard' };
    for (const text of JSON.stringify(done)) yield { type: 'text-delta', text };
    yield { type: 'finish', reason: { kind: 'stop' } };
  } };
  const frames = ['old', 'previous', 'current'].map((base64) => ({ image: { mimeType: 'image/jpeg', base64 } }));
  const signal = new AbortController().signal;
  assert.deepEqual(await new DshLlmSubBrain({ llm }).decide({ goal: 'Inspect', frames, signal }), done);
  assert.equal(request.provider, 'chatgpt');
  assert.equal(request.model, 'gpt-6.1-terra');
  assert.equal(request.reasoningEffort, 'none');
  assert.equal(request.signal, signal);
  assert.deepEqual(request.messages[0].content.filter((b) => b.type === 'image').map((b) => b.url),
    ['data:image/jpeg;base64,previous', 'data:image/jpeg;base64,current']);
  llm.stream = async function* () {
    yield { type: 'text-delta', text: JSON.stringify(done) };
    yield { type: 'finish', reason: { kind: 'error' } };
  };
  await assert.rejects(new DshLlmSubBrain({ llm }).decide({ frames }), /incomplete/);
});

test('macro batches advance command identity, bound history and return metadata only', async () => {
  const f = fixture([batch(click, { type: 'text', text: 'hello' }, wait), batch(wait), done]);
  const result = await f.loop.runTask({ goal: 'Edit document' });
  assert.equal(result.status, 'done');
  assert.equal(result.stepsExecuted, 3);
  assert.equal(result.actionsExecuted, 4);
  assert.equal(result.finalObservation.observationId, 3);
  assert.deepEqual(f.lengths, [1, 2, 2]);
  assert.equal(new Set(f.calls.slice(0, 3).map((c) => c[1].command_id)).size, 3);
  assert.deepEqual(f.annotations, [[]]);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_FRAME|base64|envelope/);
  assert.equal(f.loop.mutex.status().locked, false);
});

test('high-risk SoM, coordinate and model confirmation all pause before any input', async () => {
  for (const decision of [batch(wait, { type: 'click', som_id: 2 }), batch(wait, { type: 'click', x: 0.75, y: 0.5 }),
    { status: 'needs_confirmation', confirmationReason: 'Review first', actions: [] }]) {
    const f = fixture([decision]);
    const result = await f.loop.runTask({ goal: 'Inspect' });
    assert.equal(result.status, 'needs_confirmation');
    assert.ok(result.pendingConfirmation.reason);
    assert.equal(f.calls.length, 0);
  }
});

test('direct API requires confirmation; invalid tail ID rejects entire macro', async () => {
  const f = fixture();
  const actions = [{ type: 'key', chord: ['Alt', 'F4'] }];
  assert.equal((await f.loop.actDirect({ actions })).status, 'needs_confirmation');
  assert.equal((await f.loop.actDirect({ actions: [wait, { type: 'move', som_id: 90 }] })).status, 'blocked');
  assert.equal(f.calls.length, 0);
  assert.equal((await f.loop.actDirect({ actions, confirmedHighRisk: true })).ok, true);
  assert.equal(f.calls.length, 1);
});

test('user pause and cancellation interrupt between actions and release mutex', async () => {
  for (const mode of ['pause', 'abort', 'changed']) {
    const f = fixture([batch(wait, click)]);
    const controller = new AbortController();
    f.actuator.status = async () => {
      if (!f.calls.length) return { state: 'ready' };
      if (mode === 'abort') controller.abort();
      return mode === 'pause' ? { state: 'paused' } : { state: 'ready', generation_id: 2 };
    };
    const result = await f.loop.runTask({ goal: 'Edit', signal: controller.signal });
    assert.equal(result.status, 'interrupted');
    assert.equal(f.calls.length, 1);
    assert.equal(f.loop.mutex.status().locked, false);
  }
});

test('contention cannot displace an active task or overwrite its observation', async () => {
  const f = fixture();
  const first = f.loop.runTask({ goal: 'Read', ownerId: 'A' });
  const second = await f.loop.actDirect({ actions: [click], ownerId: 'B' });
  assert.equal(second.status, 'busy');
  await assert.rejects(f.loop.observeOnce(), /busy/);
  assert.equal((await first).ok, true);
  assert.equal(f.calls.length, 0);
});

test('limits, cleanup failure, and aborted initial request fail closed', async () => {
  const f = fixture([batch(wait)]);
  f.actuator.annotate = async () => { throw new Error('no overlay'); };
  assert.equal((await f.loop.runTask({ goal: 'View', maxSteps: 1 })).status, 'max_steps');
  assert.equal((await f.loop.actDirect({ actions: [click], signal: AbortSignal.abort() })).status, 'interrupted');
  assert.equal(f.calls.length, 1);
  assert.equal(f.loop.mutex.status().locked, false);
});

test('disabled UIA and disposed provider return empty controls', async () => {
  const uia = createWindowsUiaProvider({ enabled: false });
  assert.deepEqual(await uia.observe({ width: 100, height: 100 }), []);
  uia.dispose();
  assert.deepEqual(await uia.observe({}), []);
});

test('Cordis registers all handlers, returns a durable observe attachment and disposes workers', async () => {
  const f = fixture(), registry = new Map(), effects = [];
  const ctx = {
    inject(names, fn) { assert.deepEqual(names, ['tools']); fn(this); },
    provide(name, api) { this[name] = api; return () => delete this[name]; },
    effect(fn) { effects.push(fn()); },
    tools: { register(tool) { registry.set(tool.name, tool); return () => registry.delete(tool.name); } },
    attachments: { async saveImage({ data, mediaType }) { return { attachmentId: 'sample', bytes: data.length, mediaType, width: 100, height: 50 }; } },
  };
  const api = apply(ctx, {}, { ...f, dshHome: home });
  assert.equal(api, ctx.skywing);
  assert.deepEqual([...registry.keys()], ['desktop_task', 'desktop_observe', 'desktop_act']);
  const observe = registry.get('desktop_observe');
  const value = await observe.execute({});
  assert.equal(value.controls.length, 2);
  assert.equal(observe.output.render({}, value)[1].attachment.attachmentId, 'sample');
  assert.doesNotMatch(JSON.stringify(value), /PRIVATE_FRAME/);
  assert.equal((await registry.get('desktop_task').execute({ goal: 'Read' })).status, 'done');
  assert.equal((await registry.get('desktop_act').execute({ actions: [click] })).status, 'done');
  assert.equal((await registry.get('desktop_act').execute({ actions: [{ ...click, som_id: 2 }], confirmedHighRisk: true })).status, 'needs_confirmation');
  assert.equal(f.calls.length, 1);
  for (const dispose of effects.reverse()) await dispose();
  assert.deepEqual(f.disposed, ['uia', 'device']);
  assert.equal(registry.size, 0);
  assert.equal(ctx.skywing, undefined);
});

test('DshLlmSubBrain uses durable attachment refs via attachments.saveImage and memoizes frames', async () => {
  const saved = [];
  const requests = [];
  const ctx = {
    get(key) {
      if (key === 'attachments') {
        return {
          async saveImage({ data, mediaType }) {
            const ref = { attachmentId: `att-${saved.length + 1}`, mediaType, bytes: data.length, width: 1280, height: 720 };
            saved.push(ref);
            return ref;
          },
        };
      }
      if (key === 'llm') {
        return {
          async *stream(req) {
            requests.push(req);
            yield { type: 'text-delta', text: '{"thought":"ok","status":"done","summary":"done","actions":[]}' };
            yield { type: 'finish', reason: { kind: 'stop' } };
          },
        };
      }
      return undefined;
    },
  };
  const brain = new DshLlmSubBrain(ctx);
  const frame1 = { image: { mimeType: 'image/jpeg', base64: Buffer.from('jpeg-1').toString('base64') } };
  const frame2 = { image: { mimeType: 'image/jpeg', base64: Buffer.from('jpeg-2').toString('base64') } };
  await brain.decide({ goal: 'Test 1', frames: [frame1], controls: [], sessionId: 'skywing-s1' });
  await brain.decide({ goal: 'Test 2', frames: [frame1, frame2], controls: [], sessionId: 'skywing-s1' });
  assert.equal(saved.length, 2, 'frame1 should be memoized and not re-saved');
  const imgBlocks = requests[1].messages[0].content.filter((b) => b.type === 'image');
  assert.equal(imgBlocks.length, 2);
  assert.equal(imgBlocks[0].attachment.attachmentId, 'att-1');
  assert.equal(imgBlocks[1].attachment.attachmentId, 'att-2');
  assert.equal(imgBlocks[0].url, undefined);
  assert.equal(requests[1].sessionId, 'skywing-s1');
  assert.equal(requests[1].purpose, 'skywing-subbrain');
});

test('orchestrator re-observes on async scene_revision change and recovers from transient DeskDive rejection', async () => {
  const f = fixture([batch(click), batch(wait), { status: 'done', summary: 'Typed after re-observe', actions: [] }]);
  const seenFrames = [];
  const origDecide = f.subBrain.decide;
  f.subBrain.decide = async (input) => {
    seenFrames.push(input.frames.map((fr) => ({ ...fr })));
    return origDecide(input);
  };
  let statusCalls = 0;
  f.actuator.status = async () => {
    statusCalls++;
    if (statusCalls === 1) return { session_id: 'test', generation_id: 1, state: 'ready', next_seq: 2, scene_revision: 99 };
    return { session_id: 'test', generation_id: 1, state: 'ready', next_seq: 10 + statusCalls, scene_revision: 0 };
  };
  let actAttempts = 0;
  const origAct = f.actuator.act;
  f.actuator.act = async (...args) => {
    actAttempts++;
    if (actAttempts === 1) throw new Error('DeskDive rejected desktop_act: stale scene_revision');
    return origAct(...args);
  };
  const res = await f.loop.runTask({ goal: 'Open and type', maxSteps: 5 });
  assert.equal(res.status, 'done');
  assert.equal(res.stepsExecuted, 3);
  assert.equal(res.actionsExecuted, 0);
  assert.equal(seenFrames[1][0].executed[0].skipped, 'scene_changed_before_act');
  assert.match(seenFrames[2][0].executed[0].rejected, /stale scene_revision/);
});

test('chained non-spatial action (click -> text) clears stale observation_id to match DeskDive post-act state', async () => {
  const f = fixture([
    batch(click, { type: 'text', text: 'Hello Skywing' }),
    { status: 'done', summary: 'Typed Hello Skywing', actions: [] },
  ]);
  const origObserve = f.actuator.observe;
  f.actuator.observe = async () => {
    const obs = await origObserve();
    obs.envelope.observation_id = obs.observation_id;
    return obs;
  };
  let statusIdx = 0;
  f.actuator.status = async () => {
    statusIdx++;
    // Before action[0] (click): observation_id=1, scene_revision=0
    if (statusIdx === 1) return { session_id: 'test', generation_id: 1, state: 'ready', next_seq: 1, scene_revision: 0, observation_id: 1 };
    // After action[0] (click): DeskDive increments scene_revision=1 and clears observation_id=null
    return { session_id: 'test', generation_id: 1, state: 'ready', next_seq: 2, scene_revision: 1, observation_id: null };
  };
  const res = await f.loop.runTask({ goal: 'Click and type', maxSteps: 3 });
  assert.equal(res.status, 'done');
  assert.equal(res.actionsExecuted, 2);
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[0][1].observation_id, 1);
  assert.equal(f.calls[1][1].observation_id, null);
  assert.equal(f.calls[1][1].scene_revision, 1);
  assert.equal(f.calls[1][1].seq, 2);
});

test('volatile rowConfig hot-switches subBrain provider/model/effort and per-call override takes precedence', async () => {
  const requests = [];
  const rowConfig = { subBrainProvider: 'chatgpt', subBrainModel: 'gpt-6.1-terra', subBrainReasoningEffort: 'none' };
  const f = fixture();
  const ctx = {
    get(key) {
      if (key === 'llm') {
        return {
          async *stream(req) {
            requests.push(req);
            yield { type: 'text-delta', text: JSON.stringify(done) };
            yield { type: 'finish', reason: { kind: 'stop' } };
          },
        };
      }
      return undefined;
    },
  };
  const api = apply(ctx, rowConfig, { actuator: f.actuator, uiaProvider: f.uiaProvider, dshHome: home });
  await api.runTask({ goal: 'Step A' });
  assert.equal(requests[0].provider, 'chatgpt');
  assert.equal(requests[0].model, 'gpt-6.1-terra');
  assert.equal(requests[0].reasoningEffort, 'none');

  // Hot-mutate volatile rowConfig (just like DSH Settings UI does without restarting plugin)
  rowConfig.subBrainProvider = 'codex-link';
  rowConfig.subBrainModel = 'gpt-6.1-terra';
  rowConfig.subBrainReasoningEffort = 'low';
  await api.runTask({ goal: 'Step B' });
  assert.equal(requests[1].provider, 'codex-link');
  assert.equal(requests[1].reasoningEffort, 'low');

  // Per-call override takes precedence over Settings UI
  await api.runTask({ goal: 'Step C', provider: 'qianwen', model: 'gui-plus', reasoningEffort: 'medium' });
  assert.equal(requests[2].provider, 'qianwen');
  assert.equal(requests[2].model, 'gui-plus');
  assert.equal(requests[2].reasoningEffort, 'medium');
  await api.dispose();
});

// ---- Full-repo audit regressions --------------------------------------------------------

function fakeProcess() {
  const proc = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), killed: 0 });
  proc.kill = () => { proc.killed++; };
  return proc;
}

test('an empty optional reason is dropped instead of voiding the whole decision', () => {
  const decision = parseDecision(JSON.stringify({ status: 'continue', thought: '', actions: [
    { type: 'click', som_id: 2, reason: '' }, { type: 'key', chord: ['Enter'], reason: 'confirm' }] }));
  assert.deepEqual(decision.actions, [{ type: 'click', som_id: 2, button: 'left', count: 1 }, { type: 'key', chord: ['Enter'], reason: 'confirm' }]);
  // Required text stays required, and a non-string reason is still rejected.
  assert.throws(() => sanitizeActions([{ type: 'text', text: '' }]));
  assert.throws(() => sanitizeActions([{ type: 'wait', ms: 1, reason: 7 }]));
});

test('UIA worker pipe errors reset the worker instead of crashing the host', async () => {
  const workers = [];
  const uia = createWindowsUiaProvider({ timeoutMs: 2000, spawn(command, args) {
    assert.equal(command, 'powershell.exe');
    assert.ok(args.includes('-EncodedCommand'));
    const proc = fakeProcess();
    workers.push(proc);
    proc.stdin.on('data', () => {
      // readline re-emits its input's 'error'. With no listener there, this would be an
      // uncaught exception in the DSH host process rather than an empty observation.
      // Asynchronous, as a real pipe failure is: nothing upstream can catch it.
      if (workers.length === 1) setImmediate(() => proc.stdout.emit('error', new Error('EPIPE')));
      else proc.stdout.write(JSON.stringify([{ somId: 1, controlType: 'Button', name: 'OK', automationId: '', bounds: { x: 10, y: 10, width: 20, height: 20 }, centerPx: { x: 20, y: 20 } }]) + '\n');
    });
    return proc;
  } });
  const bounds = { x: 0, y: 0, width: 100, height: 100 };
  assert.deepEqual(await uia.observe(bounds), []);
  assert.equal(workers[0].killed, 1);
  assert.equal(uia.running, false);
  // The next observation starts a fresh worker and works.
  const controls = await uia.observe(bounds);
  assert.equal(workers.length, 2);
  assert.deepEqual(controls.map(c => [c.name, c.normalizedPoint]), [['OK', { x: 0.2, y: 0.2 }]]);
  uia.dispose();
});

test('a missing DeskDive executable is reported as such, other spawn failures stay generic', async () => {
  const fail = code => new DeskDiveActuator({ timeoutMs: 500, spawn() {
    const proc = fakeProcess();
    queueMicrotask(() => proc.emit('error', Object.assign(new Error('spawn failed'), { code })));
    return proc;
  } });
  await assert.rejects(fail('ENOENT').status(), /DeskDive executable not found: set its path in Skywing settings or DESKDIVE_BINARY/);
  await assert.rejects(fail('EACCES').status(), /DeskDive unavailable or disconnected/);
});

// The DSH tool runtime validates every result against output.schema and supports only
// type / oneOf / properties / required / additionalProperties / items / enum / const.
function violations(schema, value, path = 'value') {
  const keys = Object.keys(schema).filter(key => !['type', 'oneOf', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const', 'description'].includes(key));
  if (keys.length) return [`${path}: unsupported keyword ${keys}`];
  if (schema.oneOf) return schema.oneOf.filter(option => !violations(option, value, path).length).length === 1 ? [] : [`${path}: oneOf`];
  if (typeof schema.type !== 'string') return [`${path}: type must be a single string`];
  const kind = Array.isArray(value) ? 'array' : value === null ? 'null' : Number.isInteger(value) ? 'integer' : typeof value;
  if (kind !== schema.type && !(schema.type === 'number' && kind === 'integer')) return [`${path}: expected ${schema.type}, got ${kind}`];
  if (schema.enum && !schema.enum.includes(value)) return [`${path}: enum`];
  if (kind === 'array') return value.flatMap((item, i) => violations(schema.items, item, `${path}[${i}]`));
  if (kind !== 'object') return [];
  return [...(schema.required ?? []).filter(key => !(key in value)).map(key => `${path}.${key}: required`),
    ...Object.entries(value).flatMap(([key, item]) => schema.properties?.[key] ? violations(schema.properties[key], item, `${path}.${key}`)
      : schema.additionalProperties === false ? [`${path}.${key}: unexpected`] : [])];
}

test('dual-monitor results (UUID observation IDs) satisfy every tool output schema', async t => {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough() });
  child.kill = () => child.emit('exit');
  const monitor = (id, x, primary) => ({ id, primary, bounds: { x, y: 0, width: 1920, height: 1080 } });
  child.stdin.on('data', data => {
    const req = JSON.parse(data);
    const result = { snapshot: { monitors: [monitor('main', 0, true), monitor('side', 1920, false)], cursor: { x: 5, y: 5 } }, hide: true,
      observe: { width: 1280, height: 720, base64: '/9j/2Q==', active_window: { app: 'notepad', title: 'Notes', hwnd: 42, className: 'Notepad' } },
      act: { ok: true, status: 'ok', delivery: 'uia' } }[req.method];
    queueMicrotask(() => child.stdout.write(JSON.stringify({ id: req.id, result }) + '\n'));
  });
  const actuator = new DualMonitorActuator({ spawn: () => child });
  const control = { somId: 1, controlType: 'Button', name: 'Save', automationId: 'save', bounds: { x: 1930, y: 10, width: 80, height: 30 },
    centerPx: { x: 1970, y: 25 }, normalizedPoint: { x: 0.02604, y: 0.02315 } };
  const loop = new DesktopTaskOrchestrator({ actuator, uiaProvider: { observe: async () => [control], dispose() {} },
    subBrain: { decide: async () => ({ status: 'done', thought: 'Visible', summary: 'Complete', actions: [] }) } });
  t.after(() => loop.dispose());
  const tools = Object.fromEntries(createDesktopTools(loop, {}).map(tool => [tool.name, tool]));
  const results = {
    desktop_observe: await tools.desktop_observe.execute({}),
    desktop_task: await tools.desktop_task.execute({ goal: 'Save the note' }),
    desktop_act: await tools.desktop_act.execute({ actions: [{ type: 'click', som_id: 1 }] }),
  };
  assert.match(results.desktop_observe.observationId, /^[0-9a-f-]{36}$/);
  assert.equal(results.desktop_act.status, 'done');
  for (const [name, value] of Object.entries(results)) {
    assert.deepEqual(violations(tools[name].output.schema, JSON.parse(JSON.stringify(value))), [], name);
    assert.deepEqual(violations(tools[name].parameters, {}).filter(v => !/required/.test(v)), [], `${name} parameters`);
  }
  // DeskDive's numeric observation IDs remain valid.
  assert.deepEqual(violations(tools.desktop_observe.output.schema, { ...results.desktop_observe, observationId: 7 }), []);
  assert.notDeepEqual(violations(tools.desktop_observe.output.schema, { ...results.desktop_observe, observationId: null }), []);
});
