import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { DEFAULT_CONFIG, createConfigStore, normalizeConfig } from '../lib/config.js';
import { connect, decoder } from '../lib/realtime-socket.js';
import { DashScopeRealtimeVoice } from '../lib/voice-dashscope.js';
import { registerWebApi } from '../lib/web-api.js';

const defaults = { routeMode: 'conversation', speechOutputMode: 'mute' };
const pcm = n => Buffer.from([n, 255 - n]);
const encoded = n => pcm(n).toString('base64');

// No network, credentials or desktop: drive the real adapter with per-connection event sources.
function fixture(t, config = {}, dial = socket => socket) {
  const sockets = [], events = [], key = randomUUID(), home = join(tmpdir(), randomUUID());
  let stops = 0;
  const voice = new DashScopeRealtimeVoice({ home, dshHome: home, env: { DASHSCOPE_API_KEY: key, GEMINI_API_KEY: key },
    config: { voice: { ...defaults, ...config } }, orchestrator: { emergencyStop() { stops++; } },
    connect(url, token, handlers) {
      assert.equal(token, key);
      const wire = [];
      const socket = { url, wire, handlers, closed: false,
        send: data => wire.push(data), sendBinary: bytes => wire.push(bytes),
        close() { this.closed = true; handlers?.closed?.(); },
        get id() { return wire[0]?.header.task_id; },
        event(event, payload, fields) { handlers.message(JSON.stringify({ header: { event, task_id: this.id, ...fields }, payload })); },
        result(text, sentence_end = true) { this.event('result-generated', { output: { sentence: { text, sentence_end } } }); },
      };
      sockets.push(socket);
      return dial(socket, sockets.length);
    } });
  voice.subscribe(e => events.push(e));
  t.after(() => voice.stop());
  return { voice, sockets, events, key, get stops() { return stops; }, of: type => events.filter(e => e.type === type) };
}

test('WebSocket sendBinary writes FIN + masked opcode 2, shares text send backpressure and close guards', async t => {
  const token = randomUUID(), written = [];
  const peer = Object.assign(new EventEmitter(), { writable: true, writableLength: 0,
    write: data => written.push(data), end: data => written.push(data), setTimeout() {} });
  // Exercise connect() through the actual upgrade, without opening even a loopback port.
  const request = t.mock.method(https, 'request', ({ headers, path }) => {
    assert.equal(headers.Authorization, `Bearer ${token}`);
    assert.equal(path, '/api-ws/v1/inference');
    const accept = createHash('sha1').update(headers['Sec-WebSocket-Key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    const req = new EventEmitter();
    req.end = () => req.emit('upgrade', { statusCode: 101, headers: { 'sec-websocket-accept': accept, connection: 'Upgrade', upgrade: 'websocket' } }, peer, Buffer.alloc(0));
    return req;
  });
  syncBuiltinESMExports();
  t.after(() => { request.mock.restore(); syncBuiltinESMExports(); });
  const socket = await connect('wss://unit.invalid/api-ws/v1/inference', token);
  socket.send({ test: true });
  const bytes = Buffer.alloc(3200, 255);
  socket.sendBinary(bytes);
  assert.deepEqual(written.map(frame => [frame[0], frame[1] & 128]), [[0x81, 128], [0x82, 128]]);
  const decoded = [];
  decoder((op, data) => decoded.push([op, data]), true)(Buffer.concat(written));
  assert.deepEqual(decoded, [[1, Buffer.from('{"test":true}')], [2, bytes]]);
  peer.writableLength = 9 * 1024 * 1024;
  assert.throws(() => socket.sendBinary(bytes), /unavailable/);
  peer.writableLength = 0;
  socket.close();
  assert.throws(() => socket.sendBinary(bytes), /unavailable/);
});

test('ASR model normalization and settings POST accept presets and custom IDs, reject invalid values', async t => {
  const base = 'paraformer-realtime-v2';
  assert.equal(DEFAULT_CONFIG.voice.asrModel, base);
  assert.equal(normalizeConfig().voice.asrModel, base);
  assert.equal(normalizeConfig({ voice: { asrModel: '  fun-asr-realtime  ' } }).voice.asrModel, 'fun-asr-realtime');
  const dshHome = mkdtempSync(join(tmpdir(), 'skywing-asr-'));
  t.after(() => rmSync(dshHome, { recursive: true, force: true }));
  const configStore = createConfigStore({ dshHome }), { voice } = fixture(t);
  let save;
  const close = registerWebApi({ webServer: { register({ path, handler }) { if (path === '/skywing/api/config') save = handler; } } },
    { configStore, dshHome, voice, env: {}, orchestrator: {} });
  t.after(close);
  async function post(asrModel) {
    const req = Object.assign(Readable.from([JSON.stringify({ config: { voice: { asrModel } } })]),
      { method: 'POST', url: '/skywing/api/config', headers: { host: 'localhost' } });
    const res = { writeHead(status) { this.status = status; }, end(body) { this.data = JSON.parse(body); } };
    await save(req, res);
    return res;
  }
  for (const model of [base, 'fun-asr-realtime', 'gummy-realtime-v1', 'org/custom_v1.0']) {
    const { status, data } = await post(model);
    assert.equal(status, 200);
    assert.equal(data.config.voice.asrModel, model);
    assert.equal(configStore.reload().voice.asrModel, model);
  }
  for (const model of ['', ' ', 1, null, {}, '../unsafe', 'not a model', 'a?b', 'x'.repeat(129)]) {
    assert.equal(normalizeConfig({ voice: { asrModel: model } }).voice.asrModel, base);
    assert.equal((await post(model)).status, 400);
  }
  assert.equal(configStore.get().voice.asrModel, 'org/custom_v1.0');
});

test('only DashScope conversation with mute/MiMo uses inference, including live route overrides', async t => {
  const { voice, sockets } = fixture(t, { routeMode: 'realtime_butler', speechOutputMode: 'realtime' });
  for (const routeMode of ['realtime_butler', 'direct_subbrain', 'vision_stream', 'conversation']) {
    for (const speechOutputMode of ['mute', 'mimo', 'realtime']) {
      await voice.start({ routeMode, speechOutputMode });
      const { url, wire } = sockets.at(-1);
      if (routeMode === 'conversation' && speechOutputMode !== 'realtime') {
        assert.equal(url, 'wss://dashscope.aliyuncs.com/api-ws/v1/inference');
        assert.equal(wire[0].header.action, 'run-task');
      } else {
        assert.equal(url, 'wss://dashscope.aliyuncs.com/api-ws/v1/realtime?model=qwen3.8-omni-flash-realtime');
        assert.equal(wire[0].type, 'session.update');
        assert.equal(wire[0].session.turn_detection.create_response, true);
      }
      await voice.stop();
    }
  }
  await voice.start({ routeMode: 'conversation' });
  assert.equal(sockets.at(-1).wire[0].header.action, 'run-task');
  await voice.stop();
  await voice.start({ routeMode: 'escort_only' });
  assert.equal(sockets.length, 13);
  const gemini = fixture(t, { kind: 'gemini-live', model: 'gemini-4-live' });
  await gemini.voice.start();
  assert.ok(gemini.sockets[0].handlers.google && gemini.sockets[0].wire[0].setup);
});

test('regional ASR endpoints, handshake only, model selection and sentence silence limits', async t => {
  const workspaceId = randomUUID();
  for (const [region, workspace, hostname, inputMode, silenceMs, expected] of [
    ['beijing', workspaceId, 'dashscope.aliyuncs.com', 'toggle', 4000, 2000],
    ['singapore', '', 'dashscope-intl.aliyuncs.com', 'toggle', 100, 500],
    ['singapore', workspaceId, `${workspaceId}.ap-southeast-1.maas.aliyuncs.com`, 'hold', 7000, 6000],
    ['beijing', '', 'dashscope.aliyuncs.com', 'hold', 1, 200],
  ]) {
    const { voice, sockets } = fixture(t, { region, workspaceId: workspace, asrModel: 'fun-asr-realtime', inputMode, silenceMs });
    await voice.testConnection();
    assert.equal(sockets[0].url, `wss://${hostname}/api-ws/v1/inference`);
    assert.ok(sockets[0].closed && !sockets[0].wire.length);
    await voice.start();
    assert.equal(sockets[1].url, sockets[0].url);
    assert.equal(sockets[1].wire[0].payload.model, 'fun-asr-realtime');
    assert.equal(sockets[1].wire[0].payload.parameters.max_sentence_silence, expected);
  }
});

test('standalone ASR negotiates duplex PCM, buffers until task-started, emits speech transitions, transcripts and spoken stop', async t => {
  const f = fixture(t, { bargeInMode: 'manual' }), { voice, sockets, of } = f;
  await voice.start({ sessionId: 'bound' });
  const s = sockets[0];
  assert.match(s.id, /^[a-f0-9]{32}$/);
  assert.deepEqual(s.wire, [{ header: { action: 'run-task', streaming: 'duplex', task_id: s.id },
    payload: { task_group: 'audio', task: 'asr', function: 'recognition', model: 'paraformer-realtime-v2', input: {},
      parameters: { format: 'pcm', sample_rate: 16000, heartbeat: true, semantic_punctuation_enabled: false, max_sentence_silence: 1500 } } }]);
  voice.audio(''); voice.audio(encoded(1)); voice.audio(encoded(2)); voice.speak('not a recognizer command');
  s.event('task-started', {}, { task_id: randomUUID() });
  assert.equal(s.wire.length, 1);
  s.event('task-started'); s.event('task-started'); voice.audio(encoded(3)); voice.audio('');
  assert.deepEqual(s.wire.slice(1), [pcm(1), pcm(2), pcm(3)]);
  s.event('result-generated', {}); s.result('  '); s.result(42); s.result('go', false); s.result('go on', false); s.result(' go on ');
  assert.deepEqual(of('speech_state').map(e => e.active), [true, false]);
  assert.ok(!voice.status().events.some(e => e.type === 'speech_state'));
  assert.deepEqual(of('transcript').map(e => [e.role, e.text, e.final]), [['user', 'go', false], ['user', 'go on', false], ['user', ' go on ', true]]);
  assert.deepEqual(of('user_utterance').map(e => [e.sessionId, e.text, e.final]), [['bound', 'go on', true]]);
  s.result('紧急停止！');
  assert.equal(f.stops, 1);
  assert.deepEqual(of('barge_in').map(e => e.stop), [true]);
  assert.equal(of('user_utterance').length, 1);
  await voice.stop();
  assert.deepEqual(s.wire.at(-1), { header: { action: 'finish-task', streaming: 'duplex', task_id: s.id }, payload: { input: {} } });
  s.event('task-finished'); s.result('late');
  assert.ok(s.closed); assert.equal(sockets.length, 1); assert.equal(voice.status().state, 'idle');
  assert.equal(of('user_utterance').length, 1);
});

test('PTT release drains exactly one task, queues rapid holds in order and only redials on demand', async t => {
  const { voice, sockets, of } = fixture(t, { inputMode: 'hold' });
  await voice.start();
  const first = sockets[0];
  voice.commit(); voice.audio(''); voice.commit(); assert.equal(first.wire.length, 1);
  voice.audio(encoded(1)); voice.commit(); voice.commit();
  assert.equal(first.wire.length, 1);
  first.event('task-started');
  assert.deepEqual(first.wire.slice(1), [pcm(1), { header: { action: 'finish-task', streaming: 'duplex', task_id: first.id }, payload: { input: {} } }]);
  voice.audio(encoded(2)); voice.commit(); voice.audio(encoded(3));
  assert.equal(sockets.length, 1); assert.equal(first.wire.length, 3);
  first.result('turn one'); first.event('task-finished'); await tick();
  first.handlers.closed(); first.result('stale');
  const second = sockets[1];
  assert.ok(first.closed); assert.notEqual(first.id, second.id); assert.equal(second.wire.length, 1);
  second.event('task-started');
  assert.deepEqual(second.wire[1], pcm(2)); assert.equal(second.wire[2].header.action, 'finish-task');
  second.result('turn two'); second.event('task-finished');
  voice.audio(encoded(4)); await tick();
  const third = sockets[2];
  third.event('task-started');
  assert.deepEqual(third.wire.slice(1), [pcm(3), pcm(4)]);
  third.result('turn three'); assert.equal(of('user_utterance').length, 2, 'do not submit while held');
  voice.commit(); voice.commit(); assert.equal(third.wire.length, 4);
  third.event('task-finished'); await tick();
  assert.equal(sockets.length, 3); assert.ok(third.closed);
  assert.deepEqual(of('user_utterance').map(e => e.text), ['turn one', 'turn two', 'turn three']);
  assert.deepEqual(of('state').map(e => e.state), ['connecting', 'listening']);
  voice.audio(encoded(5)); voice.audio(encoded(6)); await tick();
  sockets[3].event('task-started');
  assert.deepEqual(sockets[3].wire.slice(1), [pcm(5), pcm(6)]);
  voice.commit(); await voice.stop();
  assert.equal(sockets[3].wire.filter(p => p.header?.action === 'finish-task').length, 1);
});

test('clear cancels held clauses, late results and queued PCM without losing the preceding committed hold', async t => {
  const { voice, sockets, of } = fixture(t, { inputMode: 'hold' });
  await voice.start();
  const first = sockets[0]; first.event('task-started'); voice.audio(encoded(1));
  first.result('unreleased clause'); first.result('preview', false); voice.clear(); first.result('late');
  assert.ok(first.closed); assert.equal(first.wire.length, 2);
  assert.deepEqual(of('speech_state').map(e => e.active), [false, true, false]);
  assert.equal(of('barge_in').length, 1);
  assert.equal(of('user_utterance').length, 0);
  voice.audio(encoded(2)); await tick();
  const second = sockets[1]; second.event('task-started'); voice.commit();
  voice.audio(encoded(3)); voice.clear(); second.result('keep'); second.event('task-finished'); await tick();
  assert.deepEqual(of('user_utterance').map(e => e.text), ['keep']);
  assert.equal(sockets.length, 2); assert.equal(voice.status().state, 'listening');
});

test('ASR hold fallback waits for a stable final, skips partial text and never emits twice', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { voice, sockets, of } = fixture(t, { inputMode: 'hold' });
  await voice.start();
  const s = sockets[0]; s.event('task-started'); voice.audio(encoded(1));
  s.result('first'); s.result('second');
  t.mock.timers.tick(12000);
  assert.equal(of('user_utterance').length, 0, 'no timeout while held');
  voice.commit();
  t.mock.timers.tick(500); s.result('tai', false);
  t.mock.timers.tick(1500);
  assert.equal(of('user_utterance').length, 0, 'never dispatch while the tail is partial');
  s.result('tail'); t.mock.timers.tick(1500);
  assert.deepEqual(of('user_utterance').map(e => e.text), ['first second tail']);
  s.result('late'); s.event('task-finished'); t.mock.timers.tick(12000);
  assert.equal(of('user_utterance').length, 1);
  assert.equal(voice.status().state, 'listening');
});

test('ASR partial emergency stops immediately, absorbs the final and re-arms for ordinary speech', async t => {
  const f = fixture(t, { inputMode: 'toggle', bargeInMode: 'manual' });
  await f.voice.start();
  const s = f.sockets[0]; s.event('task-started');
  s.result('停', false); s.result('停车场'); assert.equal(f.stops, 0);
  s.result('别点了', false); assert.equal(f.stops, 1);
  s.result('别点了！', false); s.result('别点了！'); assert.equal(f.stops, 1);
  s.result('停止', false); assert.equal(f.stops, 2);
  s.result('识别结果被改写'); s.result('新一句');
  assert.deepEqual(f.of('barge_in').map(e => e.stop), [true, true]);
  assert.deepEqual(f.of('user_utterance').map(e => e.text), ['停车场', '新一句']);
});

test('ASR spoken stop discards the released hold including its tail without poisoning the next hold', async t => {
  const f = fixture(t, { inputMode: 'hold' });
  await f.voice.start();
  const first = f.sockets[0]; first.event('task-started'); f.voice.audio(encoded(1));
  first.result('do not submit'); f.voice.commit(); first.result('别点了', false);
  assert.equal(f.stops, 1);
  first.result('别点了'); first.result('late tail'); first.event('task-finished');
  f.voice.audio(encoded(2)); await tick();
  const second = f.sockets[1]; second.event('task-started'); second.result('停止', false); f.voice.clear();
  f.voice.audio(encoded(3)); await tick();
  const third = f.sockets[2]; third.event('task-started'); third.result('next'); f.voice.commit(); third.event('task-finished');
  assert.equal(f.stops, 2);
  assert.deepEqual(f.of('user_utterance').map(e => e.text), ['next']);
});

for (const event of ['task-started', 'task-finished']) test(`ASR ${event} watchdog fails a silent task and allows a clean restart`, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { voice, sockets, of } = fixture(t, { inputMode: 'hold' });
  await voice.start();
  const s = sockets[0]; voice.audio(encoded(1)); voice.commit();
  if (event === 'task-finished') {
    t.mock.timers.tick(7000);
    s.event('task-started');
    assert.equal(s.wire.at(-1).header.action, 'finish-task');
    voice.audio(encoded(2)); // The queued turn must not reconnect on failure.
  }
  s.event(event, {}, { task_id: randomUUID() });
  t.mock.timers.tick(event === 'task-started' ? 7999 : 4999);
  assert.equal(voice.status().state, 'listening');
  t.mock.timers.tick(3001);
  assert.equal(voice.status().state, 'error');
  assert.match(of('action').at(-1).text, new RegExp(event));
  assert.ok(s.closed && s.handlers.signal.aborted);
  s.event(event); assert.equal(sockets.length, 1);
  await voice.start(); sockets[1].event('task-started'); t.mock.timers.tick(12000);
  assert.equal(voice.status().state, 'listening');
  assert.equal(of('user_utterance').length, 0);
});

test('ASR failed finish-task send never flushes a truncated hold via the fallback', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { voice, sockets, of } = fixture(t, { inputMode: 'hold' });
  await voice.start();
  const s = sockets[0]; s.event('task-started'); voice.audio(encoded(1)); s.result('discard');
  s.send = () => { throw new Error('WebSocket unavailable'); };
  assert.throws(() => voice.commit(), /WebSocket unavailable/);
  assert.equal(voice.status().state, 'error');
  t.mock.timers.tick(12000);
  assert.equal(of('action').length, 1);
  assert.equal(of('user_utterance').length, 0);
});

test('ASR stop, clear and socket close disarm pending handshake and hold timers', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { voice, sockets, of } = fixture(t, { inputMode: 'hold' });
  await voice.start(); voice.clear();
  voice.audio(encoded(1)); await tick();
  sockets[1].event('task-started'); sockets[1].result('discard'); voice.commit(); await voice.stop();
  await voice.start(); sockets[2].handlers.closed();
  assert.equal(voice.status().state, 'error');
  await voice.start(); sockets[3].event('task-started'); t.mock.timers.tick(15000);
  assert.equal(voice.status().state, 'listening');
  assert.equal(of('action').length, 1);
  assert.equal(of('user_utterance').length, 0);
});

test('task-failed surfaces redacted code and message before error, never reconnects', async t => {
  const workspaceId = randomUUID();
  const { voice, sockets, key, events } = fixture(t, { workspaceId });
  await voice.start();
  const socket = sockets[0];
  socket.event('task-failed', {}, { error_code: 'InvalidParameter', error_message: `Access denied: ${key} ${workspaceId}` });
  assert.match(events.at(-2).text, /^语音服务错误：InvalidParameter: Access denied: \[redacted\] \[redacted\]$/);
  assert.equal(events.at(-1).state, 'error');
  assert.ok(socket.closed && socket.handlers.signal.aborted);
  assert.ok(!JSON.stringify(voice.status()).includes(key) && !JSON.stringify(events).includes(workspaceId));
  socket.event('task-finished'); assert.equal(sockets.length, 1);
});

test('ASR startup buffer fails closed instead of replaying truncated speech', async t => {
  const { voice, sockets } = fixture(t);
  await voice.start();
  for (let n = 0; n < 64; n++) voice.audio(encoded(n));
  assert.throws(() => voice.audio(encoded(64)), /Voice session not ready/);
  sockets[0].event('task-started');
  assert.ok(sockets[0].closed); assert.equal(sockets[0].wire.length, 1); assert.equal(voice.status().state, 'error');
});

test('stopping while a fresh ASR socket is opening fences pending audio and stale callbacks', async t => {
  const pending = Promise.withResolvers();
  const { voice, sockets } = fixture(t, { inputMode: 'hold' }, (socket, n) => n === 2 ? pending.promise : socket);
  await voice.start();
  const first = sockets[0]; first.event('task-started'); voice.audio(encoded(1)); voice.commit(); first.event('task-finished');
  voice.audio(encoded(2)); await voice.stop();
  pending.resolve(sockets[1]); await tick();
  assert.ok(sockets[1].closed); assert.equal(sockets[1].wire.length, 0);
  assert.equal(voice.status().state, 'idle');
});

test('gummy-realtime-v1 sends transcription_enabled and parses output.transcription payloads', async t => {
  const { voice, sockets, of } = fixture(t, { asrModel: 'gummy-realtime-v1', silenceMs: 2500 });
  await voice.start({ sessionId: 'sess-gummy' });
  const socket = sockets[0];
  const runTask = socket.wire[0];
  assert.equal(runTask.payload.model, 'gummy-realtime-v1');
  assert.equal(runTask.payload.parameters.transcription_enabled, true);
  assert.equal(runTask.payload.parameters.translation_enabled, false);
  assert.equal(runTask.payload.parameters.max_end_silence, 2000);
  socket.event('task-started');
  socket.event('result-generated', { output: { transcription: { text: '你好', sentence_end: false } } });
  socket.event('result-generated', { output: { transcription: { text: '你好世界', sentence_end: true } } });
  assert.deepEqual(of('transcript').map(e => [e.text, e.final]), [['你好', false], ['你好世界', true]]);
  assert.deepEqual(of('user_utterance').map(e => [e.text, e.final, e.sessionId]), [['你好世界', true, 'sess-gummy']]);
});
