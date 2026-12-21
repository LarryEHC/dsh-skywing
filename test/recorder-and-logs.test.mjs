import assert from 'node:assert/strict';
import fs, { linkSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createConfigStore, normalizeConfig, resolveRecorderDir } from '../lib/config.js';
import { DETAIL_LIMIT, SessionRecorder, TEXT_LIMIT } from '../lib/recorder.js';
import { DesktopTaskOrchestrator } from '../lib/orchestrator.js';
import { registerWebApi } from '../lib/web-api.js';

const invalid = ['relative/path', '//server/share', '\\\\server\\share', '/bad\0dir', 'C:\\bad\ndir'];
function fixture(t) {
  const dshHome = mkdtempSync(join(tmpdir(), 'skywing-history-'));
  const configStore = createConfigStore({ dshHome });
  const recorder = new SessionRecorder({ dshHome, getConfig: configStore.get, secrets: () => ['runtime-value'] });
  t.after(() => { recorder.closeSession(); rmSync(dshHome, { recursive: true, force: true }); });
  return { dshHome, configStore, recorder };
}

test('recorder defaults, flat volatile refs, invalid paths and partial persisted settings', t => {
  const { configStore, dshHome, recorder } = fixture(t);
  assert.deepEqual(normalizeConfig().recorder, { enabled: true, dir: '' });
  assert.deepEqual(normalizeConfig({ recorderEnabled: { value: false }, recorderDir: { get: () => dshHome } }).recorder, { enabled: false, dir: dshHome });
  for (const dir of invalid) {
    assert.equal(normalizeConfig({ recorder: { dir } }).recorder.dir, '');
    assert.equal(resolveRecorderDir(dir, dshHome), join(dshHome, 'skywing', 'logs'));
  }
  configStore.update({ recorder: { enabled: false } });
  configStore.update({ recorder: { dir: dshHome } });
  assert.equal(recorder.effectiveDir(), dshHome);
  recorder.record({ text: 'disabled' });
  assert.equal(recorder.list().total, 0);
});

test('JSONL and Markdown retain full sessions, paginate, recover missing Markdown and filter across logs', t => {
  const { recorder: r } = fixture(t);
  const id = r.openSession({ sessionId: '../../first', sessionTitle: 'Planning', routeMode: 'conversation' });
  assert.match(id, /^[\w-]+_[a-f0-9]{6}$/);
  for (let i = 1; i <= 65; i++) r.record({ kind: 'transcript', role: 'user', text: 'turn ' + i });
  r.record({ kind: 'action', title: 'Terra ground', detail: { terra: { found: true, x: 0.12, y: 0.56 }, target: 'Search box' } });
  r.closeSession('Released');
  r.record({ sessionId: 'second', kind: 'thought', text: 'Search box' });
  const list = r.list();
  assert.equal(list.total, 2);
  assert.equal(list.sessions[0].sessionId, 'second');
  assert.equal(r.list({ limit: 1 }).sessions.length, 1);
  const log = r.read(id, { offset: 60, limit: 2 });
  assert.equal(log.total, 67);
  assert.equal(log.entries[0].seq, 61);
  assert.equal(log.entries[1].text, 'turn 62');
  const md = r.readMarkdown(id);
  assert.match(md, /# Skywing Session.*Planning/);
  assert.match(md, /turn 65/);
  rmSync(log.mdPath);
  assert.equal(r.readMarkdown(id), md);
  const date = r.read(id).entries[65].at.slice(0, 10);
  assert.equal(r.search({ q: 'search BOX' }).total, 2);
  assert.equal(r.search({ kind: 'action', from: date, to: date, q: 'BOX', sessionId: '../../first' }).matches[0].logId, id);
  assert.equal(r.search({ to: '2001-01-01' }).total, 0);
  assert.equal(r.search({ from: '2999-01-01' }).total, 0);
  assert.equal(r.search({ q: 'planning', limit: 2 }).truncated, true);
  assert.equal(r.search({ q: 'turn', limit: 2 }).matches[0].entry.text, 'turn 65');
});

test('redaction includes nested details, metadata, binary data, raw media and both on-disk formats', t => {
  const { recorder: r } = fixture(t);
  const id = r.openSession({ sessionId: 'runtime-value', sessionTitle: 'sk-testvalue' });
  const hidden = 'hidden-content';
  r.record({ kind: 'action', text: 'runtime-value password="hidden-content" token=hidden-content api_key=hidden-content Bearer hidden-content\0 data:image/png;base64,AAAAAA==',
    detail: { image: { base64: hidden }, audio: hidden, pcm: [1, 2], screenshot: hidden, data: Buffer.from(hidden),
      action: { apiKey: hidden, text: 'sk-something' }, terra: { x: 0.1234 } } });
  for (const file of [id, readFileSync(join(r.effectiveDir(), id + '.jsonl'), 'utf8'), r.readMarkdown(id)]) {
    assert.doesNotMatch(file, /runtime-value|sk-|hidden-content|AAAAAA|base64|pcm|\\u0000/);
  }
  assert.equal(r.read(id).entries[0].detail.terra.x, 0.1234);
});

test('invalid IDs and foreign linked files are refused; failed writes do not throw', t => {
  const { recorder: r, dshHome, configStore } = fixture(t);
  r.record({ text: 'safe' });
  for (const id of [undefined, '', '../secret', 'a/b', 'a\\b', 'foo.md', 'x'.repeat(121)]) {
    assert.throws(() => r.read(id)); assert.throws(() => r.readMarkdown(id));
  }
  const other = join(dshHome, 'other');
  writeFileSync(other, JSON.stringify({ type: 'meta', id: 'linked', startedAt: '2020-01-01' }));
  linkSync(other, join(r.effectiveDir(), 'linked.jsonl'));
  assert.throws(() => r.read('linked'));
  assert.equal(r.list().total, 1);
  configStore.update({ recorder: { dir: other } });
  assert.doesNotThrow(() => r.record({ text: 'no directory' }));
});

test('orchestrator traces thoughts, Terra, delivery and pauses without trusting trace callbacks', async () => {
  const events = [], point = { found: true, x: 0.3, y: 0.45 };
  const action = { type: 'click', reason: 'Search box', x: 0.2, y: 0.4 };
  let reply = { ok: true, delivery: 'virtual' };
  const o = new DesktopTaskOrchestrator({ onTrace: e => events.push(e),
    subBrain: { decide: () => ({ thought: 'Select box', status: 'continue', actions: [action] }), groundPoint: () => point },
    actuator: { observe: () => ({ envelope: { seq: 1 }, active_window: { title: 'Fixture' }, bounds: { width: 100, height: 100 } }),
      status: () => ({ state: 'ready' }), act: () => reply, annotate() {} } });
  await o.runTask({ goal: 'Search', maxSteps: 1 });
  assert.equal(events.find(e => e.kind === 'thought').detail.step, 1);
  const run = () => o.actFast({ actions: [action] });
  assert.equal((await run()).ok, true);
  assert.deepEqual(events.find(e => e.title === 'Terra ground').detail.terra, point);
  assert.equal(events.find(e => e.title === 'fast_act').detail.delivery, 'virtual');
  reply = { paused: true };
  assert.equal((await run()).paused, true);
  assert.ok(events.some(e => e.detail.status === 'paused'));
  reply = { ok: true };
  o.onTrace = () => { throw Error('offline'); };
  assert.equal((await run()).ok, true);
});

function web(t) {
  const { configStore, dshHome } = fixture(t), routes = new Map();
  let emit;
  const voice = { subscribe(fn) { emit = fn; return () => {}; }, status: () => ({ state: 'idle' }), credentialStatus: () => ({}), stop() {}, speak() {} };
  const orchestrator = { mutex: { status: () => ({}) }, actuator: {}, emergencyStop() {} };
  const ctx = { webServer: { register({ path, handler }) { routes.set(path, handler); } }, sessionController: { prompt() {} } };
  const close = registerWebApi(ctx, { configStore, dshHome, voice, orchestrator, env: {} });
  t.after(close);
  async function request(path, value, headers = {}) {
    const url = '/skywing/api/' + path, req = Readable.from(value ? [Buffer.from(JSON.stringify(value))] : []);
    Object.assign(req, { url, method: value ? 'POST' : 'GET', headers: { host: 'localhost', ...headers } });
    let status, result;
    await routes.get(url.split('?')[0])(req, { writeHead(code) { status = code; }, end(body) { result = JSON.parse(body); } });
    return { ...result, http: status };
  }
  return { request, close, emit, dshHome, orchestrator };
}

test('authenticated logs endpoints record complete turns, private traces, main-brain results and lifecycle', async t => {
  const { request, close, emit, dshHome, orchestrator } = web(t);
  assert.equal((await request('config')).recorderDir, join(dshHome, 'skywing', 'logs'));
  assert.equal((await request('logs', undefined, { origin: 'https://external.invalid' })).http, 403);
  for (const id of ['', '../secret', 'a/b']) assert.equal((await request('logs/read?id=' + id)).http, 400);
  await request('lock/acquire', { tabId: 'tab', sessionId: 'one', sessionTitle: 'Project' });
  await request('voice/text?tabId=tab', { text: 'typed' });
  const say = (role, text, final) => emit({ type: 'transcript', role, text, final });
  say('user', 'partial', false); say('user', 'spoken', true);
  say('assistant', 'Hello '); say('assistant', 'world'); emit({ type: 'response_done' });
  say('assistant', 'cut'); emit({ type: 'barge_in' });
  say('assistant', 'last'); emit({ type: 'state', state: 'idle' });
  emit({ type: 'autopilot', active: true, goal: 'Search', step: 0 });
  emit({ type: 'main_brain_bg', state: 'running', request: 'compute' });
  const pending = close.mainBrain.ask({ sessionId: 'one', request: 'report' });
  const waiter = close.mainBrain.claim(); waiter.push({ type: 'text-delta', text: 'result text' }); waiter.finish(true); await pending;
  orchestrator.onTrace({ kind: 'thought', text: 'Inspect' });
  orchestrator.onTrace({ kind: 'action', detail: { terra: { found: true, x: 0.3 } } });
  await request('lock/pause', { tabId: 'tab' }); await request('lock/resume', { tabId: 'tab' });
  await request('lock/release', { tabId: 'tab' });
  const list = await request('logs'); assert.equal(list.total, 1);
  const id = list.sessions[0].id, log = await request('logs/read?id=' + id);
  assert.deepEqual(log.entries.filter(e => e.kind === 'transcript').map(e => e.text), ['typed', 'spoken', 'Hello world', 'cut', 'last']);
  for (const kind of ['system', 'thought', 'autopilot', 'main_brain', 'action']) assert.ok(log.entries.some(e => e.kind === kind));
  assert.equal((await request('logs?q=result&kind=main_brain')).matches[0].entry.detail.reply, 'result text');
  assert.equal((await request('logs/read?id=' + id + '&limit=2&offset=1')).entries.length, 2);
  assert.match((await request('logs/read?id=' + id + '&format=md')).markdown, /Hello world/);
});

test('live save directory rotation and opt out never resurrect disabled transcripts', async t => {
  const { request, emit, dshHome } = web(t);
  for (const dir of invalid) assert.equal((await request('config', { recorder: { dir } })).http, 400);
  const dir = join(dshHome, 'custom');
  await request('lock/acquire', { tabId: 'tab', sessionId: 'one' });
  assert.equal((await request('config', { recorder: { dir, enabled: false } })).recorderDir, dir);
  emit({ type: 'transcript', role: 'assistant', text: 'excluded' });
  await request('config', { recorder: { enabled: true } });
  emit({ type: 'transcript', role: 'assistant', text: 'included' }); emit({ type: 'response_done' });
  const list = await request('logs'); assert.equal(list.dir, dir); assert.equal(list.sessions[0].sessionId, 'one');
  assert.equal((await request('logs?q=excluded')).total, 0);
  assert.equal((await request('logs?q=included')).total, 1);
});

for (const lang of ['zh', 'en']) test(`${lang}: localized Logs tab, filters, viewer, export and 200-item live console`, async () => {
  let plugin, dict, state, index, download;
  const slots = {}, handlers = {}, refs = {};
  const react = { createElement: (type, props, ...children) => ({ type, props, children }), useEffect() {}, useRef: x => refs[index++] ??= { current: x },
    useState(initial) { const i = index++; return [state[i] ?? (typeof initial === 'function' ? initial() : initial), val => { state[i] = typeof val === 'function' ? val(state[i]) : val; }]; } };
  const window = { __ModuleLoader__: { load({ factory }) { plugin = factory(() => react); } } };
  class EventSource { addEventListener(name, fn) { handlers[name] = fn; } }
  runInNewContext(readFileSync(new URL('../client.js', import.meta.url), 'utf8'), { window, EventSource, URLSearchParams, URL, Blob,
    document: { createElement: () => ({ click() { download = this.download; } }) }, setTimeout: f => f(),
    fetch: async url => Response.json(url.includes('format=md') ? { id: 'abc', markdown: '# abc' }
      : { id: 'abc', meta: { sessionTitle: 'Project' }, entries: [{ kind: 'thought', text: 'Detail' }] }) });
  plugin.apply({ effect: f => f(), locale: { register: (_, d) => { dict = d; }, bind: () => k => dict[lang][k] },
    slots: { inject: (_, f) => f(), register: ({ name }, render) => { slots[name] = render; } } });
  assert.deepEqual(Object.keys(dict.zh).sort(), Object.keys(dict.en).sort());
  const { type, props } = slots['settings.section']();
  const panel = tab => { index = 0; state = [tab, { config: normalizeConfig(), recorderDir: '/private/logs' }]; return type(props); };
  const logs = panel('logs');
  assert.ok(JSON.stringify(logs).includes('/private/logs'));
  const history = logs.children.find(n => n?.type?.name === 'History');
  state = [{}, { sessions: [{ id: 'abc', sessionTitle: 'Project', count: 1 }] }];
  const render = () => { index = 0; return history.type(history.props); };
  const find = (tree, label) => Array.isArray(tree) ? tree.map(n => find(n, label)).find(Boolean) : tree?.type === 'button' && JSON.stringify(tree).includes(label) ? tree : tree?.children && find(tree.children, label);
  const list = render();
  assert.ok(find(list, dict[lang].logSearch));
  await find(list, 'Project').props.onClick();
  const detail = render();
  assert.match(JSON.stringify(detail), /Detail/);
  await find(detail, dict[lang].logExport).props.onClick();
  assert.equal(download, 'abc.md');
  if (lang === 'en') assert.doesNotMatch(JSON.stringify([logs, list, detail]), /\p{Script=Han}/u);
  for (let i = 0; i < 210; i++) handlers.action({ data: JSON.stringify({ text: 'entry ' + i }) });
  const consoleCard = panel('voice').children.find(n => n?.children?.[1]?.props?.role === 'log');
  const entries = consoleCard.children[1].children[0];
  assert.equal(entries.length, 200); assert.equal(entries[0].children[1], 'entry 10');
});


test('rows are bounded: 16000-char text and 4000-char strings inside details', t => {
  const { recorder: r } = fixture(t);
  const id = r.openSession({ sessionId: 'caps' }), long = 'word '.repeat(5000);
  r.record({ kind: 'main_brain', text: long, detail: { reply: long, nested: [{ note: long }] } });
  const [entry] = r.read(id).entries;
  assert.equal(entry.text.length, TEXT_LIMIT);
  assert.equal(entry.detail.reply.length, DETAIL_LIMIT);
  assert.equal(entry.detail.nested[0].note.length, DETAIL_LIMIT);
  const line = readFileSync(join(r.effectiveDir(), id + '.jsonl'), 'utf8').split('\n')[1];
  assert.ok(line.length < TEXT_LIMIT + 2 * DETAIL_LIMIT + 1000);
  assert.equal(r.read(id, { limit: 1e9 }).limit, 5000);
});

test('a still-recording session lists, reads, exports and searches; same-millisecond rows sort deterministically', t => {
  const { recorder: r } = fixture(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-01-02T03:04:05.000Z') });
  const older = r.openSession({ sessionId: 'older', sessionTitle: 'Same instant' });
  for (let i = 1; i <= 3; i++) r.record({ kind: 'transcript', role: 'user', text: 'tie ' + i });
  const live = r.openSession({ sessionId: 'live', sessionTitle: 'Live' });
  for (let i = 4; i <= 6; i++) r.record({ kind: 'transcript', role: 'user', text: 'tie ' + i });
  assert.equal(r.activeSessionId, 'live');
  const list = r.list();
  assert.equal(list.total, 2);
  assert.equal(list.sessions.find(s => s.id === live).count, 3);
  assert.deepEqual(r.read(live).entries.map(e => e.text), ['tie 4', 'tie 5', 'tie 6']);
  assert.match(r.readMarkdown(live), /tie 6/);
  const { matches, total } = r.search({ q: 'tie' });
  assert.equal(total, 6);
  for (let i = 1; i < matches.length; i++) {
    const [a, b] = [matches[i - 1], matches[i]];
    assert.ok(a.logId > b.logId || (a.logId === b.logId && a.entry.seq > b.entry.seq), 'stable newest-first order');
  }
  assert.deepEqual(new Set(matches.map(m => m.logId)), new Set([older, live]));
  r.record({ kind: 'system', text: 'appended while open' });
  assert.equal(r.read(live).total, 4);
  assert.equal(r.search({ q: '  APPENDED while  ' }).total, 1);
  assert.equal(r.search({ q: '   ', kind: ' system ' }).total, 2);
});

test('a failed Markdown create never leaves an orphan JSONL and recording recovers', t => {
  const { recorder: r } = fixture(t);
  const openSync = fs.openSync;
  fs.openSync = (path, ...rest) => {
    if (String(path).endsWith('.md')) throw Object.assign(Error('denied'), { code: 'EACCES' });
    return openSync(path, ...rest);
  };
  syncBuiltinESMExports();
  try { assert.equal(r.openSession({ sessionId: 'broken' }), undefined); }
  finally { fs.openSync = openSync; syncBuiltinESMExports(); }
  assert.equal(r.activeSessionId, undefined);
  assert.deepEqual(readdirSync(r.effectiveDir()), []);
  r.record({ sessionId: 'broken', text: 'recovered' });
  assert.equal(r.list().sessions[0].count, 1);
});

test('voice notices are saved once, main-brain request and reply once each, blank filters list, no orphan logs', async t => {
  const { request, close, emit, orchestrator } = web(t);
  // Without a lease nothing may open a stray log.
  emit({ type: 'action', text: '语音服务错误：unowned' });
  orchestrator.onTrace({ kind: 'system', text: 'unowned trace' });
  await request('emergency-stop', {});
  assert.equal((await request('logs')).total, 0);
  await request('lock/acquire', { tabId: 'tab', sessionId: 'one', sessionTitle: 'Project' });
  const notices = ['语音服务错误：quota exceeded', '语音服务提示：Unknown function call id', '急停失败'];
  for (const text of [...notices, 'main_brain: done', 'fast_act: ok']) emit({ type: 'action', text });
  const pending = close.mainBrain.ask({ sessionId: 'one', request: 'unique-request' });
  emit({ type: 'main_brain_bg', state: 'running', request: 'unique-request' });
  const waiter = close.mainBrain.claim();
  waiter.push({ type: 'text-delta', text: 'unique-reply' }); waiter.finish(true);
  assert.deepEqual(await pending, { status: 'done', reply: 'unique-reply' });
  emit({ type: 'main_brain_bg', state: 'idle', status: 'done' });
  await request('lock/release', { tabId: 'tab' });
  const blank = await request('logs?q=%20%20&kind=%20&from=&to=%20');
  assert.equal(blank.total, 1); assert.equal(blank.matches, undefined);
  const { entries } = await request('logs/read?id=' + blank.sessions[0].id);
  assert.deepEqual(entries.filter(e => e.title === 'Voice notice').map(e => e.text), notices);
  const containing = text => entries.filter(e => JSON.stringify(e).includes(text)).length;
  assert.equal(containing('main_brain: done'), 0);
  assert.equal(containing('fast_act'), 0);
  assert.equal(containing('unowned'), 0);
  assert.equal(containing('unique-request'), 1);
  assert.equal(containing('unique-reply'), 1);
  assert.deepEqual(entries.filter(e => e.title?.startsWith('Background')).map(e => e.text), ['running', 'done']);
  const found = await request('logs?q=%20unique-reply%20&kind=%20main_brain%20');
  assert.equal(found.matches.length, 1); assert.equal(found.matches[0].entry.title, 'Main brain result');
});

test('Logs viewer pages from current state, drops late pages and strips blank filters', async () => {
  let plugin, dict, index = 0, refs = {};
  const urls = [], slots = {}, state = [];
  const react = { createElement: (type, props, ...children) => ({ type, props, children }), useEffect() {}, useRef: x => refs[index++] ??= { current: x },
    useState(initial) { const i = index++; return [state[i] ?? (typeof initial === 'function' ? initial() : initial), val => { state[i] = typeof val === 'function' ? val(state[i]) : val; }]; } };
  const window = { __ModuleLoader__: { load({ factory }) { plugin = factory(() => react); } } };
  const meta = { sessionTitle: 'Project' }, entry = (seq, text) => ({ seq, kind: 'thought', text });
  runInNewContext(readFileSync(new URL('../client.js', import.meta.url), 'utf8'), { window, URLSearchParams, URL, Blob,
    EventSource: class { addEventListener() {} }, document: { createElement: () => ({ click() {} }) }, setTimeout: f => f(),
    fetch: async url => { urls.push(url); return Response.json(url.includes('logs/read') ? { id: 'abc', meta, total: 9, entries: [entry(3, 'three')] } : { total: 0, sessions: [] }); } });
  plugin.apply({ effect: f => f(), locale: { register: (_, d) => { dict = d; }, bind: () => k => dict.en[k] },
    slots: { inject: (_, f) => f(), register: ({ name }, render) => { slots[name] = render; } } });
  const { type, props } = slots['settings.section']();
  state.push('logs', { config: normalizeConfig(), recorderDir: '/private/logs' });
  const history = type(props).children.find(n => n?.type?.name === 'History');
  const render = () => { index = 0; return history.type(history.props); };
  const find = (tree, test) => Array.isArray(tree) ? tree.map(n => find(n, test)).find(Boolean) : tree && test(tree) ? tree : tree?.children && find(tree.children, test);
  const button = (tree, label) => find(tree, n => n.type === 'button' && JSON.stringify(n).includes(label));
  state.length = 0; refs = {};
  state[0] = { q: '   ', kind: '', from: ' ', to: '' };
  await find(render(), n => n.type === 'form').props.onSubmit({ preventDefault() {} });
  assert.match(urls.at(-1), /logs\?limit=100$/);
  state[0] = { q: '  Search box ', kind: 'action' };
  await find(render(), n => n.type === 'form').props.onSubmit({ preventDefault() {} });
  assert.match(urls.at(-1), /logs\?q=Search\+box&kind=action&limit=100$/);
  state[2] = { id: 'abc', meta, total: 9, entries: [entry(1, 'one')] };
  const more = button(render(), dict.en.logMore);
  state[2] = { ...state[2], entries: [entry(1, 'one'), entry(2, 'two')] }; // a newer render already appended a page
  await more.props.onClick();
  assert.deepEqual([...state[2].entries].map(e => e.text), ['one', 'two', 'three']); // vm-realm array, compared by value
  const view = render(), late = button(view, dict.en.logMore).props.onClick();
  button(view, dict.en.logBack).props.onClick();
  await late;
  assert.equal(state[2], undefined);
});
