import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { normalizeConfig } from '../lib/config.js';
import { DesktopTaskOrchestrator } from '../lib/orchestrator.js';
import { SessionLock } from '../lib/session-lock.js';
import { DshLlmSubBrain, sanitizeActions } from '../lib/subbrain-dsh.js';
import { DashScopeRealtimeVoice } from '../lib/voice-dashscope.js';
import { registerWebApi } from '../lib/web-api.js';

const owner = { sessionId: 'test', tabId: 'tab', routeMode: 'vision_stream' };
const home = mkdtempSync(join(tmpdir(), 'skywing-autopilot-and-terra-'));
test.after(() => rmSync(home, { recursive: true, force: true }));
const frame = { image: { base64: '/9j/2Q==' }, envelope: { seq: 1, scene_revision: 1 }, bounds: { x: 0, y: 0, width: 100, height: 100 } };
const click = { type: 'click', x: 0.2, y: 0.3, reason: 'Start' };
const aim = { found: true, x: 0.1, y: 0.9 };
const drag = { found: true, from: { x: 0, y: 1 }, to: { x: 1, y: 0 } };

test('Terra takes one frame with live provider, none effort and strict JSON only', async () => {
  let output, saved = 0;
  const calls = [];
  const brain = new DshLlmSubBrain({ attachments: { saveImage() { saved++; return 'ref'; } },
    llm: { async *stream(args) { calls.push(args); yield { type: 'text-delta', text: output }; } } },
  () => ({ provider: 'fixture', model: 'terra-test', reasoningEffort: 'high' }));
  const input = { frame: { ...frame }, target: 'Start', hintPoint: { x: 0, y: 1 } };
  output = JSON.stringify(aim);
  assert.deepEqual(await brain.groundPoint(input), aim);
  const { provider, model, reasoningEffort, maxTokens, messages } = calls[0];
  assert.deepEqual([provider, model, reasoningEffort, maxTokens], ['fixture', 'terra-test', 'none', 256]);
  assert.equal(messages[0].content.length, 2); assert.equal(messages[0].content[1].attachment, 'ref');
  output = JSON.stringify(drag);
  assert.deepEqual(await brain.groundPoint({ ...input, isDrag: true }), drag);
  // gpt-6.1-terra often fences its JSON or adds a short preamble: accept exactly one object.
  for (output of ['```' + JSON.stringify(aim) + '```', '```json\n' + JSON.stringify(aim) + '\n```',
    'Here is the target:\n```json\n' + JSON.stringify(aim, null, 2) + '\n```\nDone.', 'Found it: ' + JSON.stringify(aim)]) {
    assert.deepEqual(await brain.groundPoint(input), aim, output);
  }
  output = '```json\n' + JSON.stringify(drag) + '\n```';
  assert.deepEqual(await brain.groundPoint({ ...input, isDrag: true }), drag);
  for (output of ['not JSON', '{"found":true,"x":0,"y":1e999}', '```json\n{"found":true,"x":0.1,"y":0.9', '{"found":true,"x":0.1,"y":0.9}}',
    'x } then {"found":true,"x":0.1,"y":0.9', JSON.stringify(aim) + ' or ' + JSON.stringify({ ...aim, x: 0.5 }), '```json\n```',
    ...[{ ...aim, x: '0' }, { ...aim, y: -0.1 }, { ...aim, x: 2 }, { ...aim, found: 1 }, { ...aim, extra: 1 },
      { found: false, reason: 'hidden' }].map(x => JSON.stringify(x))]) {
    assert.equal((await brain.groundPoint(input)).found, false);
  }
  assert.equal((await brain.groundPoint(input)).reason, 'hidden');
  output = JSON.stringify({ ...drag, to: { x: 0 } });
  assert.equal((await brain.groundPoint({ ...input, isDrag: true })).found, false);
  assert.equal(saved, 1);
});

test('Terra adapts when a provider rejects reasoningEffort none and surfaces real LLM errors', async () => {
  // 1. Provider metadata lists efforts without 'none' (e.g. mag-chat) -> picks 'low' directly with generous maxTokens.
  const calls1 = [];
  const brain1 = new DshLlmSubBrain({
    attachments: { saveImage: () => 'ref' },
    llm: {
      listModels: async () => [{ id: 'chatgpt-api/gpt-6.1-terra', reasoningEfforts: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }] }],
      async *stream(args) { calls1.push(args); yield { type: 'text-delta', text: JSON.stringify(aim) }; },
    },
  }, () => ({ provider: 'mag-chat', model: 'chatgpt-api/gpt-6.1-terra', reasoningEffort: 'high', maxTokens: 1024 }));
  assert.deepEqual(await brain1.groundPoint({ frame: { ...frame }, target: 'System' }), aim);
  assert.equal(calls1.length, 1);
  assert.equal(calls1[0].reasoningEffort, 'low');
  assert.equal(calls1[0].maxTokens, 1024);

  // 2. Provider throws UNSUPPORTED_REASONING_EFFORT on 'none' -> retries with fallback, caches working effort.
  const calls2 = [];
  const brain2 = new DshLlmSubBrain({
    attachments: { saveImage: () => 'ref' },
    llm: {
      async *stream(args) {
        calls2.push(args.reasoningEffort);
        if (args.reasoningEffort === 'none' || args.reasoningEffort === 'minimal') {
          const e = new Error(`provider does not support reasoning effort "${args.reasoningEffort}"`);
          e.code = 'UNSUPPORTED_REASONING_EFFORT';
          throw e;
        }
        yield { type: 'text-delta', text: JSON.stringify(aim) };
      },
    },
  }, () => ({ provider: 'mag-chat', model: 'chatgpt-api/gpt-6.1-terra', reasoningEffort: 'high' }));
  assert.deepEqual(await brain2.groundPoint({ frame: { ...frame }, target: 'Start' }), aim);
  assert.deepEqual(calls2, ['none', 'minimal', 'low']);
  assert.deepEqual(await brain2.groundPoint({ frame: { ...frame }, target: 'Start' }), aim);
  assert.deepEqual(calls2, ['none', 'minimal', 'low', 'low'], 'cached working effort skips retries');

  // 3. Real non-effort LLM error is surfaced honestly instead of claiming target not visible.
  const brain3 = new DshLlmSubBrain({
    attachments: { saveImage: () => 'ref' },
    llm: {
      async *stream() {
        yield { type: 'error', error: { message: 'quota exceeded' } };
        yield { type: 'finish', reason: { kind: 'error' } };
      },
    },
  }, () => ({ provider: 'mag-chat', model: 'chatgpt-api/gpt-6.1-terra', reasoningEffort: 'high' }));
  const failed = await brain3.groundPoint({ frame: { ...frame }, target: 'Start' });
  assert.equal(failed.found, false);
  assert.match(failed.reason, /Terra model error:.*quota exceeded/);

  // 4. Opaque { type: 'finish', reason: { kind: 'error' } } on 'none' falls back to configured effort and caches it.
  const calls4 = [];
  const brain4 = new DshLlmSubBrain({
    attachments: { saveImage: () => 'ref' },
    llm: {
      async *stream(args) {
        calls4.push(args.reasoningEffort);
        if (args.reasoningEffort !== 'high') { yield { type: 'finish', reason: { kind: 'error' } }; return; }
        yield { type: 'text-delta', text: JSON.stringify(aim) };
      },
    },
  }, () => ({ provider: 'mag-chat', model: 'chatgpt-api/gpt-6.1-terra', reasoningEffort: 'high' }));
  assert.deepEqual(await brain4.groundPoint({ frame: { ...frame }, target: 'Account' }), aim);
  assert.deepEqual(calls4, ['none', 'minimal', 'low', 'high']);
  assert.deepEqual(await brain4.groundPoint({ frame: { ...frame }, target: 'Account' }), aim);
  assert.deepEqual(calls4, ['none', 'minimal', 'low', 'high', 'high'], 'cached working effort used on next call');
});

function desktop() {
  const acts = [], targets = [];
  const orchestrator = new DesktopTaskOrchestrator({
    subBrain: { groundPoint(args) { targets.push(args); return args.isDrag ? drag : aim; } },
    actuator: { observe: () => frame, status: () => ({ state: 'ready' }), stop() {},
      act(action, envelope, controls, signal, options) { acts.push({ action, ...options }); return { ok: true }; } },
  });
  return { acts, targets, orchestrator };
}

test('actFast grounds named clicks and drags, never keys, scroll or explicit direct input', async () => {
  const { acts, targets, orchestrator: o } = desktop();
  const run = (action, targeting) => o.actFast({ actions: [action], targeting });
  assert.equal((await run(click)).ok, true);
  assert.deepEqual(targets[0].hintPoint, { x: 0.2, y: 0.3 });
  assert.deepEqual(acts[0], { sourceLabel: 'Terra', action: { ...click, x: aim.x, y: aim.y, count: 1, button: 'left' } });
  assert.equal((await run({ type: 'drag', target: 'A to B' })).ok, true);
  assert.deepEqual(acts[1].action.to, drag.to); assert.deepEqual(acts[1].action.from, drag.from);
  for (const action of [{ type: 'key', chord: ['w'], hold_ms: 200 }, { ...click, type: 'scroll', delta: 1 },
    { ...click, type: 'move' }, { type: 'wait', ms: 1 }, { type: 'text', text: 'abc' }]) assert.equal((await run(action)).ok, true);
  await run(click, 'direct'); assert.equal(acts.at(-1).action.x, click.x);
  assert.ok(acts.slice(2).every(a => a.sourceLabel === 'Fast')); assert.equal(targets.length, 2);
  assert.throws(() => sanitizeActions([{ ...click, sourceLabel: 'Terra' }]));
  const count = acts.length;
  o.subBrain.groundPoint = () => ({ found: false, reason: 'hidden' });
  assert.equal((await run(click)).summary, 'hidden');
  assert.equal((await run({ type: 'click', reason: 'Delete' })).status, 'needs_confirmation');
  o.subBrain.groundPoint = () => { o.actuator.status = () => ({ state: 'ready', scene_revision: 2 }); return aim; };
  assert.equal((await run(click)).status, 'interrupted'); assert.equal(acts.length, count);
});

function fixture(t, { orchestrator = desktop().orchestrator, onAutopilotPulse, config = {} } = {}) {
  let receive;
  const sent = [], events = [];
  const voice = new DashScopeRealtimeVoice({ config, orchestrator, onAutopilotPulse, home, dshHome: home, toml: join(home, 'empty'),
    env: { DASHSCOPE_API_KEY: randomUUID(), GEMINI_API_KEY: randomUUID() },
    connect(_, __, handlers) { receive = handlers.message; return { send: p => sent.push(p), close() {} }; } });
  voice.subscribe(e => events.push(e)); t.after(() => voice.stop());
  const message = e => receive(JSON.stringify(e));
  const done = (id = randomUUID()) => message({ type: 'response.done', response: { id, status: 'completed' } });
  async function call(name, args = {}, batch = false) {
    const call_id = randomUUID(), response_id = batch ? randomUUID() : undefined;
    if (batch) message({ type: 'response.created', response: { id: response_id } });
    message({ type: 'response.function_call_arguments.done', name, call_id, response_id, arguments: JSON.stringify(args) });
    if (batch) done(response_id);
    await tick(); return JSON.parse(sent.find(p => p.item?.call_id === call_id).item.output);
  }
  const start = max_steps => call('start_autopilot', { goal: 'Complete the flow', max_steps });
  const advance = async (ms = 300) => { t.mock.timers.tick(ms); await tick(); };
  const pulses = () => sent.filter(p => p.item?.content?.[0].text.includes('自动驾驶 第'));
  return { voice, sent, events, message, done, call, start, advance, pulses, orchestrator };
}

test('completed response and DashScope tool batch pulse without speech; finish cancels the timer', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const d = desktop(); let frames = 0;
  const f = fixture(t, { ...d, onAutopilotPulse: () => { frames++; } }); await f.voice.start(owner);
  assert.deepEqual(f.sent[0].session.tools.filter(x => x.name.includes('autopilot')).map(x => x.name), ['start_autopilot', 'finish_autopilot']);
  const started = await f.start();
  assert.equal(started.maxSteps, 0); assert.equal(started.unlimited, true);
  f.done(); await f.advance(299); assert.equal(frames, 0); await f.advance(1);
  assert.equal(frames, 1); assert.equal(f.pulses().length, 1);
  assert.match(f.pulses()[0].item.content[0].text, /自动驾驶 第1步/);
  assert.equal((await f.call('fast_act', { type: 'double_click', reason: 'Start' }, true)).executed, true);
  assert.equal(d.acts[0].action.count, 2); assert.equal(d.acts[0].sourceLabel, 'Terra');
  await f.advance(); assert.equal(f.pulses().length, 2);
  f.done(); assert.equal((await f.call('finish_autopilot', { summary: 'Done' })).status, 'finished');
  await f.advance(5000); assert.equal(f.pulses().length, 2); assert.equal(f.voice.autopilotStatus().active, false);
  // Default unlimited runs past 35 steps without stopping until finished; spoken max_steps caps that single run.
  f.message({ type: 'input_audio_buffer.speech_stopped' });
  await f.start(); f.done();
  for (let s = 1; s <= 35; s++) { await f.advance(); assert.equal(f.voice.autopilotStatus().step, s); f.done(); }
  assert.equal(f.voice.autopilotStatus().active, true); assert.equal(f.voice.autopilotStatus().step, 36);
  assert.equal((await f.call('finish_autopilot', { summary: 'Won level' })).status, 'finished');
  f.message({ type: 'input_audio_buffer.speech_stopped' });
  assert.equal((await f.start(30)).maxSteps, 30);
});

for (const reason of ['speech_started', 'stop_desktop_task', 'stop_command', 'needs_confirmation', 'paused', 'cursor_entered', 'failures', 'max_steps', 'error']) {
  test('autopilot stops: ' + reason, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let acted = 0;
    const orchestrator = { emergencyStop() {}, actFast: () => (acted++, { status: reason === 'failures' ? 'blocked' : reason }) };
    const f = fixture(t, { orchestrator, onAutopilotPulse: () => (reason === 'cursor_entered' ? { pausedByCursor: true } : {}) });
    await f.voice.start(owner);
    await f.start(reason === 'max_steps' ? 1 : 10); f.done();
    if (reason === 'speech_started') f.message({ type: 'input_audio_buffer.speech_started' });
    if (reason === 'stop_command') f.message({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'stop' });
    if (reason === 'stop_desktop_task') await f.call('stop_desktop_task');
    if (reason === 'error') f.message({ type: 'error', message: 'fatal' });
    if (reason === 'cursor_entered') await f.advance();
    if (reason === 'max_steps') {
      // max_steps: 1 must still pulse and execute step 1 before the budget stops the run.
      await f.advance(); assert.equal(f.pulses().length, 1); assert.match(f.pulses()[0].item.content[0].text, /第1\/1步/);
      assert.equal(f.voice.autopilotStatus().active, true);
      await f.call('fast_act', click, true); assert.equal(acted, 1);
    }
    if (reason === 'failures') {
      for (let i = 0; i < 2; i++) await f.call('fast_act', click);
      assert.equal(f.voice.autopilotStatus().active, true);
    }
    if (['needs_confirmation', 'paused', 'failures'].includes(reason)) await f.call('fast_act', click);
    assert.equal(f.events.filter(e => e.type === 'autopilot').at(-1).reason, reason);
    const pulsed = f.pulses().length;
    assert.equal(pulsed, reason === 'max_steps' ? 1 : 0);
    await f.advance(5000); assert.equal(f.pulses().length, pulsed);
    if (reason === 'max_steps') assert.equal(f.sent.filter(p => p.item?.content?.[0].text.includes('步数上限')).length, 1);
  });
}

test('stop during frame capture discards late continuation and queued autonomous calls', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const gate = Promise.withResolvers(), d = desktop();
  const f = fixture(t, { ...d, onAutopilotPulse: () => gate.promise }); await f.voice.start(owner);
  await f.start(); f.done(); await f.advance(); f.voice.stopAutopilot(); gate.resolve({ active: true }); await tick();
  assert.equal(f.pulses().length, 0); assert.equal((await f.call('fast_act', click)).status, 'interrupted');
  assert.equal((await f.start()).status, 'interrupted'); assert.equal(d.acts.length, 0);
});

test('user speech aborts in-flight grounding and fences the remainder of a pending turn', async t => {
  const d = desktop(), gate = Promise.withResolvers(); let signal;
  d.orchestrator.subBrain.groundPoint = args => { signal = args.signal; return gate.promise; };
  const f = fixture(t, d); await f.voice.start(owner); await f.start();
  for (const call_id of ['a', 'b']) f.message({ type: 'response.function_call_arguments.done', call_id,
    response_id: 'turn', name: 'fast_act', arguments: JSON.stringify(click) });
  f.done('turn'); await tick(); assert.equal(signal.aborted, false);
  const n = f.sent.length;
  f.message({ type: 'input_audio_buffer.speech_started' }); assert.equal(signal.aborted, true);
  gate.resolve(aim); await tick();
  assert.equal(d.acts.length, 0); assert.equal(f.sent.slice(n).some(p => p.type === 'response.create'), false);
  assert.equal(f.sent.filter(p => ['a', 'b'].includes(p.item?.call_id)).length, 2);
});

test('Gemini Live turns receive fresh autonomous text pulses and yield on interruption', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = fixture(t, { config: { kind: 'gemini-live' } }); await f.voice.start(owner);
  f.message({ setupComplete: {} });
  f.message({ toolCall: { functionCalls: [{ id: 'start', name: 'start_autopilot', args: { goal: 'Navigate' } }] } }); await tick();
  f.message({ serverContent: { turnComplete: true } }); await f.advance();
  assert.match(f.sent.at(-1).realtimeInput.text, /自动驾驶 第1步/);
  f.message({ serverContent: { interrupted: true } }); assert.equal(f.voice.autopilotStatus().active, false);
});

test('max_steps N pulses and executes exactly steps 1..N, then stops once', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const d = desktop(), f = fixture(t, { ...d, onAutopilotPulse: () => ({}) }); await f.voice.start(owner);
  assert.equal((await f.start(2)).maxSteps, 2); f.done();
  for (const step of [1, 2]) {
    await f.advance(); assert.equal(f.pulses().length, step);
    assert.match(f.pulses().at(-1).item.content[0].text, new RegExp(`第${step}/2步`));
    assert.deepEqual(f.voice.autopilotStatus(), { active: true, goal: 'Complete the flow', step, maxSteps: 2 });
    assert.equal((await f.call('fast_act', click, true)).executed, true);
  }
  assert.equal(d.acts.length, 2); assert.equal(f.voice.autopilotStatus().active, false);
  assert.equal(f.events.filter(e => e.type === 'autopilot').at(-1).reason, 'max_steps');
  await f.advance(5000); assert.equal(f.pulses().length, 2);
  assert.equal(f.sent.filter(p => p.item?.content?.[0].text.includes('步数上限')).length, 1);
  // A pulse that produced no action still consumes its step.
  f.message({ type: 'input_audio_buffer.speech_stopped' });
  await f.start(1); f.done(); await f.advance(); assert.equal(f.pulses().length, 3);
  f.done(); assert.equal(f.voice.autopilotStatus().active, false);
  assert.equal(f.events.filter(e => e.type === 'autopilot').at(-1).reason, 'max_steps'); assert.equal(d.acts.length, 2);
});

for (const path of ['pulse', 'max_steps']) {
  test('failed autopilot send frees the update slot: ' + path, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const d = desktop(), f = fixture(t, { ...d, onAutopilotPulse: () => ({}) }); await f.voice.start(owner);
    let fail = false;
    f.sent.push = function (p) {
      if (fail && p.item?.type === 'message') { fail = false; throw new Error('socket closed'); }
      return Array.prototype.push.call(this, p);
    };
    await f.start(1); f.done();
    if (path === 'max_steps') { await f.advance(); fail = true; await f.call('fast_act', click, true); } else { fail = true; await f.advance(); }
    assert.equal(f.events.filter(e => e.type === 'autopilot').at(-1).reason, path === 'pulse' ? 'pulse_error' : 'max_steps');
    assert.equal(fail, false);
    // The next background result must still be spoken instead of waiting behind the failed send.
    f.voice.setMainBrain({ ask: async () => ({ status: 'done', reply: 'Background answer' }) });
    f.message({ type: 'input_audio_buffer.speech_stopped' });
    assert.equal((await f.call('ask_main_brain', { request: 'Look it up' })).status, 'dispatched');
    await tick();
    assert.equal(f.sent.filter(p => p.item?.content?.[0].text.includes('Background answer')).length, 1);
  });
}

test('typed commands and VAD boundaries re-arm dispatch; stale calls of the stopped reply stay fenced', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const d = desktop(), f = fixture(t, { ...d, onAutopilotPulse: () => ({}) }); await f.voice.start(owner);
  // A typed command after a stop is a new user turn, not a stale autonomous call.
  await f.start(); f.done(); f.voice.stopAutopilot();
  assert.equal((await f.call('fast_act', click)).status, 'interrupted');
  f.voice.speak('Click Start'); assert.equal((await f.call('fast_act', click)).executed, true);
  // A typed command also ends a running run.
  await f.start(); f.voice.speak('Something else');
  assert.equal(f.voice.autopilotStatus().active, false);
  assert.equal(f.events.filter(e => e.type === 'autopilot').at(-1).reason, 'user_text');
  assert.equal(f.sent.at(-2).item.content[0].text, 'Something else'); assert.equal(f.sent.at(-1).type, 'response.create');
  // Server VAD: the reply's tool call may arrive before gummy transcription completes.
  for (const boundary of ['input_audio_buffer.speech_stopped', 'input_audio_buffer.committed']) {
    await f.start(); f.done();
    f.message({ type: 'response.created', response: { id: 'old-' + boundary } });
    f.message({ type: 'input_audio_buffer.speech_started' }); assert.equal(f.voice.autopilotStatus().active, false);
    f.message({ type: 'response.function_call_arguments.done', name: 'fast_act', call_id: 'late-' + boundary,
      response_id: 'old-' + boundary, arguments: JSON.stringify(click) });
    f.message({ type: 'response.function_call_arguments.done', name: 'fast_act', call_id: 'during-' + boundary,
      response_id: 'old-' + boundary, arguments: JSON.stringify(click) });
    f.message({ type: boundary });
    f.done('old-' + boundary); await tick();
    for (const id of ['late-', 'during-']) {
      assert.equal(JSON.parse(f.sent.find(p => p.item?.call_id === id + boundary).item.output).status, 'interrupted');
    }
    const acts = d.acts.length;
    assert.equal((await f.call('fast_act', click, true)).executed, true, boundary); assert.equal(d.acts.length, acts + 1);
    f.message({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'Click Start' });
  }
});

test('superseded DashScope tool calls skip stale function_call_output and response.create; benign notices keep autopilot alive', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const gate = Promise.withResolvers(), d = desktop();
  d.orchestrator.subBrain.groundPoint = () => gate.promise;
  const f = fixture(t, { ...d, onAutopilotPulse: () => ({}) }); await f.voice.start(owner);
  // 1. Slow Terra grounding in flight when server_vad commits a newer user turn -> DashScope drops the old call_id.
  f.message({ type: 'response.created', response: { id: 'r1' } });
  f.message({ type: 'response.function_call_arguments.done', name: 'fast_act', call_id: 'old-call', response_id: 'r1', arguments: JSON.stringify(click) });
  f.done('r1'); await tick();
  const before = f.sent.length;
  f.message({ type: 'input_audio_buffer.committed' });
  f.message({ type: 'response.created', response: { id: 'r2' } });
  gate.resolve(aim); await tick();
  assert.equal(f.sent.slice(before).some(p => p.item?.type === 'function_call_output' || p.type === 'response.create'), false);
  f.done('r2');
  // 2. Non-superseded call right after still replies normally.
  d.orchestrator.subBrain.groundPoint = () => aim;
  assert.equal((await f.call('fast_act', click, true)).executed, true);
  // 3. Recoverable notices (e.g. audio-before-image primer) must not kill an active autopilot run.
  await f.start(); f.done();
  f.message({ type: 'error', error: { message: 'Error append image before append audio.' } });
  assert.equal(f.voice.autopilotStatus().active, true);
  assert.equal(f.voice.status().state, 'listening');
  // 4. Leading corrective stop phrase ("先停止。啊，我告诉你...") halts autopilot & running task cleanly.
  f.message({ type: 'conversation.item.input_audio_transcription.completed', transcript: '先停止。啊，我告诉你啊，右键新建一个文本文档。' });
  assert.equal(f.voice.autopilotStatus().active, false);
});

test('Gemini closes a pending transcript before a tool call and declares M6 tool schemas', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const d = desktop(), f = fixture(t, { ...d, config: { kind: 'gemini-live' } }); await f.voice.start(owner);
  const { functionDeclarations } = f.sent[0].setup.tools[0];
  const decl = name => functionDeclarations.find(x => x.name === name);
  assert.deepEqual(decl('fast_act').parameters.required, ['type']);
  assert.deepEqual(decl('fast_act').parameters.properties.x, { minimum: 0, maximum: 1, type: 'NUMBER' });
  assert.deepEqual(decl('fast_act').parameters.properties.chord, { type: 'ARRAY', items: { type: 'STRING' } });
  assert.deepEqual(decl('fast_act').parameters.properties.type.enum.length, 8);
  assert.deepEqual(decl('start_autopilot').parameters.properties.max_steps, {
    minimum: 1, maximum: 10000, description: 'Optional step limit. Omit unless the user explicitly requested a maximum number of steps.', type: 'INTEGER',
  });
  assert.deepEqual([decl('start_autopilot').parameters.required, decl('finish_autopilot').parameters.required], [['goal'], ['summary']]);
  assert.equal(JSON.stringify(functionDeclarations).includes('additionalProperties'), false);
  f.message({ setupComplete: {} });
  f.message({ toolCall: { functionCalls: [{ id: 'start', name: 'start_autopilot', args: { goal: 'Navigate', max_steps: 5 } }] } }); await tick();
  f.message({ serverContent: { turnComplete: true } });
  f.message({ serverContent: { interrupted: true } }); assert.equal(f.voice.autopilotStatus().active, false);
  f.message({ serverContent: { inputTranscription: { text: 'click start' } } });
  f.message({ toolCall: { functionCalls: [{ id: 'act', name: 'fast_act', args: { type: 'click', reason: 'Start' } }] } }); await tick();
  const reply = f.sent.find(p => p.toolResponse?.functionResponses[0].id === 'act').toolResponse.functionResponses[0].response;
  assert.equal(reply.executed, true); assert.equal(d.acts.length, 1); assert.equal(d.acts[0].sourceLabel, 'Terra');
  assert.ok(f.events.some(e => e.type === 'transcript' && e.role === 'user' && e.final && e.text === 'click start'));
});

test('autopilot tools refuse workspace restrictions and non-video sessions', async t => {
  const f = fixture(t, { orchestrator: { config: { allowedWorkspaces: ['private'] }, actFast() {} } });
  await f.voice.start(owner); assert.equal((await f.start()).status, 'blocked'); await f.voice.stop();
  await f.voice.start({ ...owner, routeMode: 'realtime_butler' });
  assert.equal(f.sent.at(-1).session.tools.some(x => x.name.includes('autopilot')), false);
  assert.equal((await f.start()).status, 'blocked');
});

test('targeting and run limits validate persisted and session settings', () => {
  const cfg = normalizeConfig({ voice: { visionTargeting: 'bad', autopilotMaxSteps: 20000, autopilotIntervalMs: 1 } });
  assert.deepEqual([cfg.voice.visionTargeting, cfg.voice.autopilotMaxSteps, cfg.voice.autopilotIntervalMs], ['terra', 10000, 150]);
  assert.equal(normalizeConfig().voice.autopilotMaxSteps, 0);
  const lock = new SessionLock(); lock.acquire(owner);
  for (const patch of [{ visionTargeting: 'bad' }, { autopilotMaxSteps: -1 }, { autopilotMaxSteps: 10001 }, { autopilotIntervalMs: 149 }]) {
    assert.throws(() => lock.updateOptions({ ...owner, ...patch }), /Invalid lock/);
  }
  assert.equal(lock.updateOptions({ ...owner, visionTargeting: 'direct', autopilotMaxSteps: 0 }).lock.visionTargeting, 'direct');
});

test('owner-only SSE, fresh video, targeting hot switch, stop without voice teardown and lease hard stops', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  const d = desktop(), f = fixture(t, d), routes = new Map();
  const close = registerWebApi({ webServer: { register({ path, handler }) { routes.set(path, handler); } } },
    { voice: f.voice, orchestrator: d.orchestrator, dshHome: home, env: {}, configStore: { get: () => normalizeConfig() } });
  t.after(close);
  async function request(path, body = {}, tab = 'tab', code = 200) {
    const url = '/skywing/api/' + path;
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]),
      { headers: { host: 'localhost' }, method: path === 'events' ? 'GET' : 'POST', url: url + '?tabId=' + tab });
    const res = Object.assign(new EventEmitter(), { data: '', writeHead(n) { this.code = n; this.headersSent = true; },
      write(data) { this.data += data; }, end(data) { this.data += data || ''; this.emit('close'); } });
    await routes.get(url)(req, res); assert.equal(res.code, code, path); return res.data;
  }
  for (const voice of [{ visionTargeting: 'unknown' }, { autopilotMaxSteps: -1 }, { autopilotMaxSteps: 10001 }, { autopilotIntervalMs: 2001 }]) {
    await request('config', { voice }, 'tab', 400);
  }
  await request('lock/acquire', owner); await request('voice/start'); await f.advance(0);
  await request('lock/options', { visionTargeting: 'direct' }); await f.call('fast_act', click);
  assert.equal(d.acts[0].sourceLabel, 'Fast'); assert.equal(d.targets.length, 0);
  await request('lock/options', { visionTargeting: 'terra' }); await f.call('fast_act', click);
  assert.equal(d.acts[1].sourceLabel, 'Terra'); assert.equal(f.sent.filter(p => p.session).length, 1);
  await f.start(); f.done(); await f.advance();
  assert.equal(f.sent.at(-3).type, 'input_image_buffer.append'); assert.equal(f.pulses().length, 1);
  assert.match(await request('events'), /event: autopilot\ndata: .*"active":true/);
  assert.doesNotMatch(await request('events', {}, 'other'), /Complete the flow/);
  await request('autopilot/stop', {}, 'other', 409); assert.equal(f.voice.autopilotStatus().active, true);
  await request('autopilot/stop'); assert.equal(f.voice.autopilotStatus().active, false);
  assert.equal(f.voice.status().state, 'listening');
  for (const path of ['lock/pause', 'lock/release', 'lock/options', 'emergency-stop', 'voice/stop']) {
    await request('voice/start'); await f.start(); assert.equal(f.voice.autopilotStatus().active, true);
    await request(path, path === 'lock/options' ? { routeMode: 'conversation' } : {});
    assert.equal(f.voice.autopilotStatus().active, false, path);
    if (path === 'lock/pause') await request('lock/resume');
    if (path === 'lock/options') await request('lock/options', owner);
    if (['emergency-stop', 'lock/release'].includes(path)) await request('lock/acquire', owner);
  }
});

test('English and Chinese Dock and Voice Settings render targeting, step limit and stop controls', () => {
  let plugin, dict, hooks, i, lang = 'en';
  const slots = [];
  const react = { createElement: (type, props, ...children) => ({ type, props, children }),
    useState(initial) { return [hooks[i++] ?? (typeof initial === 'function' ? initial() : initial), () => {}]; }, useRef: () => ({}), useEffect() {} };
  const window = { crypto: { randomUUID: () => owner.tabId }, addEventListener() {}, __ModuleLoader__: { load({ factory }) { plugin = factory(() => react); } } };
  runInNewContext(readFileSync(new URL('../client.js', import.meta.url), 'utf8'), { window, AbortController, setTimeout, clearTimeout });
  plugin.apply({ effect: fn => fn(), locale: { register: (_, data) => { dict = data; }, bind: () => k => dict[lang][k] },
    slots: { inject: (_, fn) => fn(), register: (_, render) => slots.push(render) } });
  assert.deepEqual(Object.keys(dict.zh).sort(), Object.keys(dict.en).sort());
  assert.doesNotMatch(JSON.stringify(dict.en), /\p{Script=Han}/u);
  const runtime = { lock: { ...owner, locked: true, ownerTabId: 'tab', visionTargeting: 'terra' }, entries: [],
    autopilot: { active: true, step: 3, maxSteps: 9 } };
  const unlimitedRuntime = { ...runtime, autopilot: { active: true, step: 3, maxSteps: 0 } };
  for (lang of ['en', 'zh']) {
    hooks = [runtime]; i = 0; const dock = slots[3](owner), text = JSON.stringify(dock);
    assert.match(text, lang === 'en' ? /Autopilot · Step 3\/9/ : /自动驾驶 · 第 3\/9 步/);
    hooks = [unlimitedRuntime]; i = 0; const uText = JSON.stringify(slots[3](owner));
    assert.match(uText, lang === 'en' ? /Autopilot · Step 3"/ : /自动驾驶 · 第 3 步"/);
    assert.ok(dock.children[1].children.some(x => x?.children?.[0] === dict[lang].stopPilot && typeof x.props.onClick === 'function'));
    assert.ok(text.includes(dict[lang].aimTerra) && text.includes(dict[lang].aimDirect));
    hooks = ['voice', { config: normalizeConfig(), models: {}, providers: [], monitors: [], voiceCredentialStatus: {} }, {}, undefined, '', {}, runtime]; i = 0;
    const expand = node => Array.isArray(node) ? node.map(expand) : !node || typeof node !== 'object' ? node :
      typeof node.type === 'function' ? expand(node.type(node.props)) : { ...node, children: expand(node.children) };
    const panel = JSON.stringify(expand(slots[0]({})));
    assert.ok(panel.includes(dict[lang].aimTerra) && panel.includes(dict[lang].autopilotMaxSteps));
    assert.match(panel, /"min":0,"max":10000/);
    if (lang === 'en') assert.doesNotMatch(text + uText + panel, /\p{Script=Han}/u);
  }
});

// Offscreen bitmap only: no Init(), window, desktop capture or physical input.
test('Windows PowerShell 5.1 renders centered Terra reticle without saturated fringe or growing GDI count',
  { skip: process.platform !== 'win32' && 'Windows only' }, () => {
    const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing,System.Windows.Forms,UIAutomationClient,UIAutomationTypes,WindowsBase
Add-Type -Path $env:SKYWING_CS -ReferencedAssemblies System.Drawing,System.Windows.Forms,UIAutomationClient,UIAutomationTypes,WindowsBase
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class Counts { [DllImport("user32.dll")] public static extern int GetGuiResources(IntPtr process, int flag); }'
$process = [Diagnostics.Process]::GetCurrentProcess()
$png = [SkywingNative]::CursorPreview('click', 1, 16, 16, 20, 'Terra')
$stream = [IO.MemoryStream]::new([Convert]::FromBase64String($png))
$image = [Drawing.Bitmap]::new($stream)
$fringe = 0
try {
  $hits = @(3,8,13,18,23) | ForEach-Object { $image.GetPixel($_,13).G; $image.GetPixel(13,$_).G }
  for ($x = 0; $x -lt $image.Width; $x++) { for ($y = 0; $y -lt $image.Height; $y++) {
    $c = $image.GetPixel($x,$y); if ($c.R -gt ($c.G + 12)) { $fringe++ }
  } }
} finally { $image.Dispose(); $stream.Dispose() }
$before = [Counts]::GetGuiResources($process.Handle,0)
for ($i = 0; $i -lt 100; $i++) { $null = [SkywingNative]::CursorPreview('click', 1, 16, 16, 20, 'Terra') }
$after = [Counts]::GetGuiResources($process.Handle,0)
$label = [SkywingNative].GetMethod('CursorLabel', [Reflection.BindingFlags]'NonPublic,Static')
$labels = @(@('click','Terra'), @('click','UIA'), @('click','Fast'), @('move',''), @('move',$null)) | ForEach-Object { $label.Invoke($null, [object[]]$_) -replace [char]183,'|' }
$same = ([SkywingNative]::CursorPreview('click', 1, 16, 16, 20, 'Terra') -eq $png) -and ([SkywingNative]::CursorPreview('click', 1, 16, 16, 20, 'Terra') -eq $png)
$plain = [SkywingNative]::CursorPreview('move', 1, 16, 16, 20, '').Length -gt 0
ConvertTo-Json -Compress @{ version=$PSVersionTable.PSVersion.ToString(); hits=$hits; fringe=$fringe; delta=($after-$before); labels=$labels; same=$same; plain=$plain }`;
    const result = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      env: { ...process.env, SKYWING_CS: fileURLToPath(new URL('../lib/dual-monitor.cs', import.meta.url)) },
      encoding: 'utf8', windowsHide: true, timeout: 60000,
    }).trim());
    assert.match(result.version, /^5\.1\./); assert.equal(result.labels[0], 'Skywing | Terra | click');
    assert.deepEqual(result.labels, ['Skywing | Terra | click', 'Skywing | UIA | click', 'Skywing | Fast | click', 'Skywing | move', 'Skywing | move']);
    assert.equal(result.same, true); assert.equal(result.plain, true);
    assert.equal(result.fringe, 0); assert.ok(result.hits.every(g => g > 60), JSON.stringify(result.hits));
    assert.ok(result.delta <= 0, 'GDI handle delta: ' + result.delta);
  });


test('virtual move and semantic cursors carry no source badge; only known sources reach the overlay', () => {
  const cs = readFileSync(new URL('../lib/dual-monitor.cs', import.meta.url), 'utf8');
  assert.match(cs, /Show\(type == "click" \? p : to, type == "semantic" \? intent : type, area, guard, type == "move" \|\| type == "semantic" \? "" : sourceLabel\);/);
  assert.match(cs, /overlay\.Draw\(p, text, area, guard, BadgeSource\(sourceLabel\)\)/);
  assert.match(cs, /String\.IsNullOrEmpty\(sourceLabel\) \? "Skywing \\u00b7 " \+ text :/);
});
