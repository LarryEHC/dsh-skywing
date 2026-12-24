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
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { toDeskDiveCommand } from '../lib/actuator-deskdive.js';
import { DualMonitorActuator, SwitchingActuator } from '../lib/actuator-dual-monitor.js';
import { normalizeConfig } from '../lib/config.js';
import { assessActionRisk } from '../lib/safety.js';
import { DesktopTaskOrchestrator } from '../lib/orchestrator.js';
import { actionGuide, fastActions, sanitizeActions } from '../lib/subbrain-dsh.js';
import { DashScopeRealtimeVoice, GeminiLiveVoice } from '../lib/voice-dashscope.js';
import { registerWebApi } from '../lib/web-api.js';

const modes = ['flash-borrow', 'keep-focus', 'takeover', 'focusless-only'];
const plain = { type: 'text', text: 'hello' };
const atomic = { ...plain, reason: 'Search field', x: 0.1, y: 0.5, submit: true };
const bounds = { x: 100, y: 0, width: 100, height: 100 };
const home = mkdtempSync(join(tmpdir(), 'skywing-input-and-focus-'));
test.after(() => rmSync(home, { recursive: true, force: true }));

test('strict text schema: coordinates are paired, submit is boolean, clickFirst is internal', () => {
  for (const action of [plain, atomic, { ...plain, x: 0, y: 1, submit: false }]) {
    assert.deepEqual(sanitizeActions([action]), [action]);
    assert.deepEqual(fastActions([action], true), [action]);
  }
  for (const extra of [{ x: 0 }, { y: 0 }, { x: 2, y: 0 }, { x: null, y: 0 }, { x: 0, y: NaN },
    { submit: 1 }, { submit: 'true' }, { submit: null }, { clickFirst: true }, { som_id: 1 }]) {
    assert.throws(() => fastActions([{ ...plain, ...extra }], true));
  }
});

function desktop(kind = 'dual-monitor') {
  const targets = [], calls = [];
  const actuator = { kind, observe: () => ({ bounds, image: { base64: 'AA==' }, envelope: { seq: 1 } }),
    status: () => ({ state: 'ready', next_seq: calls.length + 1 }),
    act(action, envelope, controls, signal, options) { calls.push({ action, envelope, ...options }); return { ok: true }; } };
  const subBrain = { groundPoint(input) { targets.push(input); return { found: true, x: 0.4, y: 0.7 }; } };
  const orchestrator = new DesktopTaskOrchestrator({ actuator, subBrain, config: { actuator: { kind } } });
  return { targets, calls, orchestrator, run: (action, targeting) => orchestrator.actFast({ actions: [action], targeting }) };
}

test('Terra targets named and coordinate-only text, not untargeted text or direct input', async () => {
  const d = desktop();
  for (const a of [atomic, { ...plain, reason: 'Dialog' }, { ...plain, x: 0, y: 1 }]) {
    assert.equal((await d.run(a)).actionsExecuted, 1);
    assert.equal(d.calls.at(-1).sourceLabel, 'Terra');
    assert.deepEqual(d.calls.at(-1).action, { ...a, x: 0.4, y: 0.7, clickFirst: true });
  }
  assert.deepEqual(d.targets.map(t => t.hintPoint), [{ x: 0.1, y: 0.5 }, undefined, { x: 0, y: 1 }]);
  await d.run(plain); await d.run(atomic, 'direct');
  assert.deepEqual(d.calls.at(-2).action, plain);
  assert.equal(d.calls.at(-1).action.x, atomic.x);
  assert.equal(d.targets.length, 3);
  d.orchestrator.subBrain.groundPoint = () => ({ found: false });
  assert.equal((await d.run(atomic)).status, 'blocked');
  assert.equal(d.calls.length, 5);
});

test('DeskDive sends clean, separately sequenced click/text/Enter; no submit after rejection', async () => {
  const d = desktop('deskdive');
  assert.equal((await d.run(atomic)).actionsExecuted, 3);
  assert.deepEqual(d.calls.map(a => a.envelope.seq), [1, 2, 3]);
  assert.equal(d.calls[0].sourceLabel, 'Terra');
  assert.equal(d.calls[0].action.x, 0.4);
  assert.deepEqual(d.calls[1].action, plain);
  assert.deepEqual(d.calls.slice(1).map(a => toDeskDiveCommand(a.action)), [{ action: { text: 'hello' } }, { action: { key: { chord: ['Enter'] } } }]);
  const rejected = [];
  d.orchestrator.actuator.act = a => { rejected.push(a); return { status: 'blocked' }; };
  assert.equal((await d.run({ ...plain, submit: true })).status, 'blocked');
  assert.deepEqual(rejected, [plain]);
});

for (const kind of ['dashscope-qwen-omni-realtime', 'gemini-live']) test(`${kind}: real fast_act schema and atomic argument forwarding`, async t => {
  const d = desktop(), sent = [];
  let receive;
  const voice = new DashScopeRealtimeVoice({ home, dshHome: home, toml: join(home, 'empty'), config: { kind }, orchestrator: d.orchestrator,
    env: { DASHSCOPE_API_KEY: randomUUID(), GEMINI_API_KEY: randomUUID() },
    connect(_, __, handlers) { receive = e => handlers.message(JSON.stringify(e)); return { send: p => sent.push(p), close() {} }; } });
  t.after(() => voice.stop());
  await voice.start({ sessionId: 'test', tabId: 'tab', routeMode: 'vision_stream' });
  const gemini = kind === 'gemini-live';
  const tools = gemini ? sent[0].setup.tools[0].functionDeclarations : sent[0].session.tools;
  assert.equal(tools.find(t => t.name === 'fast_act').parameters.properties.submit.type, gemini ? 'BOOLEAN' : 'boolean');
  if (gemini) {
    receive({ setupComplete: {} });
    receive({ toolCall: { functionCalls: [{ id: 'one', name: 'fast_act', args: atomic }] } });
  } else {
    assert.match(sent[0].session.instructions, /fast_act\(\{ type: "text".*submit: true/);
    receive({ type: 'response.function_call_arguments.done', name: 'fast_act', arguments: JSON.stringify(atomic), call_id: 'one' });
  }
  await tick();
  assert.equal(d.calls.length, 1);
  assert.equal(d.calls[0].sourceLabel, 'Terra');
  assert.deepEqual(d.calls[0].action, { ...atomic, x: 0.4, y: 0.7, clickFirst: true });
});

function worker(t) {
  const requests = [];
  const snapshot = { monitors: [{ id: 'secondary', bounds }, { id: 'primary', primary: true, bounds: { ...bounds, x: 0 } }], cursor: { x: 5, y: 5 } };
  const dualMonitor = new DualMonitorActuator({ spawn() {
    const proc = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill() {} });
    proc.stdin.on('data', data => {
      const r = JSON.parse(data);
      requests.push(r);
      const result = r.method === 'snapshot' ? snapshot : r.method === 'observe' ? { base64: 'AA==' } : { ok: true };
      proc.stdout.write(JSON.stringify({ id: r.id, result }) + '\n');
    });
    return proc;
  } });
  t.after(() => dualMonitor.dispose());
  const device = new SwitchingActuator({ dualMonitor, getKind: () => 'dual-monitor' });
  return { device, requests, snapshot };
}

test('worker reuses text target; parked takeover survives status and capture but not buttons, movement, stop or mode change', async t => {
  const { device, requests, snapshot } = worker(t);
  device.configure({ fallbackMode: 'takeover' });
  const frame = await device.observe();
  assert.equal(requests.at(-1).mode, 'takeover');
  await device.act(atomic, frame.envelope);
  const first = requests.at(-1);
  assert.deepEqual(first.point, { x: 110, y: 50 });
  assert.deepEqual([first.mode, first.submit, first.clickFirst, first.borrow], ['takeover', true, true, true]);
  Object.assign(snapshot, { cursor: first.point, parked: true });
  const next = await device.observe();
  assert.equal(next.paused, false);
  await device.act(plain, next.envelope);
  assert.deepEqual(requests.at(-1).point, first.point);
  assert.equal(requests.at(-1).clickFirst, false);
  snapshot.held = true;
  assert.equal((await device.status()).pausedByCursor, true);
  snapshot.held = snapshot.parked = false;
  assert.equal((await device.status()).pausedByCursor, true);
  snapshot.cursor = { x: 0, y: 0 };
  const cached = await device.observe();
  device.configure({ fallbackMode: 'keep-focus' });
  assert.equal(requests.at(-1).method, 'hide');
  await device.act(atomic, cached.envelope);
  assert.equal(requests.at(-1).mode, 'keep-focus');
  device.configure({ fallbackMode: 'takeover' });
  await device.stop();
  assert.equal(requests.at(-1).method, 'hide');
  assert.equal(requests.at(-1).overlayOnly, false);
});

test('four modes validate and hot-switch on a cached frame; owner, origin and lease enforced without voice changes', async t => {
  const { device, requests } = worker(t);
  const handlers = {}, events = [];
  let config = normalizeConfig({ actuator: { kind: 'dual-monitor' } }), stops = 0;
  const configStore = { get: () => structuredClone(config), update: patch => { config = normalizeConfig({ actuator: { ...config.actuator, ...patch.actuator } }); } };
  const ctx = { webServer: { register: r => { handlers[r.path] = r.handler; return () => {}; } } };
  const orchestrator = new DesktopTaskOrchestrator({ actuator: device, config: configStore.get });
  const voice = { subscribe: () => () => {}, credentialStatus: () => ({}), status: () => ({}), stop() { stops++; } };
  const close = registerWebApi(ctx, { configStore, orchestrator, voice, env: {}, dshHome: home });
  t.after(close);
  async function api(path, body, origin = 'http://localhost') {
    const url = '/skywing/api/' + path;
    const req = Object.assign(Readable.from(body ? [JSON.stringify(body)] : []), { method: body ? 'POST' : 'GET', url, headers: { host: 'localhost', origin } });
    const res = Object.assign(new EventEmitter(), { writeHead(status) { this.status = status; this.headersSent = true; }, write(data) { events.push(data); }, end(data) { if (data) this.data = JSON.parse(data); } });
    await handlers[url.split('?')[0]](req, res);
    return res;
  }
  const { lock } = close.lock.acquire({ tabId: 'owner', sessionId: 'one' });
  const stream = await api('events?tabId=owner');
  t.after(() => stream.emit('close'));
  const url = `config?tabId=owner&lease=${lock.lockedAt}`;
  for (const fallbackMode of modes) {
    assert.equal(normalizeConfig({ dualMonitorFallback: { value: fallbackMode } }).actuator.fallbackMode, fallbackMode);
    const frame = await device.observe();
    assert.equal((await api(url, { actuator: { fallbackMode } })).status, 200);
    assert.equal((await api('status')).data.actuator.fallbackMode, fallbackMode);
    assert.ok(events.some(e => e.startsWith('event: actuator') && e.includes(fallbackMode)));
    await device.act(plain, frame.envelope);
    assert.equal(requests.at(-1).mode, fallbackMode);
    assert.equal(requests.at(-1).borrow, fallbackMode !== 'focusless-only');
  }
  const patch = { actuator: { fallbackMode: 'takeover' } };
  assert.equal((await api(url, { actuator: { fallbackMode: 'bad' } })).status, 400);
  assert.equal((await api('config?tabId=other', patch)).status, 409);
  assert.equal((await api('config?tabId=owner&lease=0', patch)).status, 409);
  assert.equal((await api(url, patch, 'https://foreign.invalid')).status, 403);
  assert.equal(config.actuator.fallbackMode, 'focusless-only');
  assert.equal(stops, 0);
});

const cs = fileURLToPath(new URL('../lib/dual-monitor.cs', import.meta.url));
test('PowerShell 5.1 compiles the native worker; pure parked-point helper honors 6px, territory and buttons', { skip: process.platform !== 'win32' }, () => {
  const refs = 'System.Drawing,System.Windows.Forms,UIAutomationClient,UIAutomationTypes,WindowsBase';
  const script = `$ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName ${refs}
    Add-Type -Path $env:SKYWING_CS -ReferencedAssemblies ${refs}
    $b = [Drawing.Rectangle]::new(100,0,100,100)
    $p = [Drawing.Point]::new(105,50)
    ConvertTo-Json -Compress @($PSVersionTable.PSVersion.ToString(),
      [SkywingNative]::Parked($p,$p,$b,$false),
      [SkywingNative]::Parked([Drawing.Point]::new(111,44),$p,$b,$false),
      [SkywingNative]::Parked([Drawing.Point]::new(112,50),$p,$b,$false),
      [SkywingNative]::Parked([Drawing.Point]::new(99,50),$p,$b,$false),
      [SkywingNative]::Parked($p,$null,$b,$false),
      [SkywingNative]::Parked($p,$p,$b,$true))`;
  const result = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    env: { ...process.env, SKYWING_CS: cs }, windowsHide: true, encoding: 'utf8', timeout: 60000,
  });
  const [version, ...checks] = JSON.parse(result);
  assert.match(version, /^5\.1\./);
  assert.deepEqual(checks, [true, true, false, false, false, false]);
});

test('native contracts guard capture, act, click, keyboard, submit and restoration', () => {
  const src = readFileSync(cs, 'utf8');
  const borrow = src.slice(src.indexOf('static object Borrow('), src.indexOf('public static object Act('));
  const act = src.slice(src.indexOf('public static object Act('));
  for (const section of [act, borrow]) {
    assert.match(section, /string mode = "flash-borrow", bool submit = false, bool clickFirst = false/);
    assert.match(section, /Interrupted\(area, guard, mode,/);
  }
  assert.match(src, /bool pausedByCursor = Interrupted\(area, guard, mode, CursorPosition\(\)\)/);
  assert.match(src, /public static void Hide\(\)\s*\{\s*lastSyntheticCursor = null;/);
  assert.match(act, /ignoresPost \|\| clickFirst \|\| submit[\s\S]*return Borrow\([\s\S]*&& Uia\(/);
  assert.match(borrow, /bool restoreCursor = mode != "takeover";\s*bool restoreFocus = mode == "flash-borrow";/);
  assert.match(borrow, /if \(restoreCursor && !returnedCursor\)/);
  assert.match(borrow, /if \(restoreFocus && \(!returnedCursor \|\| GetForegroundWindow\(\) == root\)\)/);
  assert.match(borrow, /clickFirst \|\| GetForegroundWindow\(\) != root \|\| !FocusInside[\s\S]*Send\(MouseEvent\(2, 0\)\);[\s\S]*Sleep\(28\)[\s\S]*MouseEvent\(4, 0\)[\s\S]*i < 7[\s\S]*Sleep\(20\)/);
  assert.match(borrow, /i < 4 && !FocusInside[\s\S]*Sleep\(15\)[\s\S]*Target does not own keyboard focus/);
  assert.match(borrow, /KeyEvent\(0, c, 4\)[\s\S]*KeyEvent\(0, c, 6\)[\s\S]*GetForegroundWindow\(\) != root[\s\S]*Send\(events.ToArray\(\)\);\s*if \(submit\)[\s\S]*Sleep\(25\)[\s\S]*GetForegroundWindow\(\) != root[\s\S]*Send\(KeyEvent\(13, 0, 0\), KeyEvent\(13, 0, 2\)\)/);
});

for (const lang of ['zh', 'en']) test(`${lang}: Settings and Dock render the same four localized policies only in dual mode`, () => {
  let plugin, dict, index, state;
  const slots = {};
  const react = { createElement: (type, props, ...children) => ({ type, props, children }), useRef: () => ({}), useEffect() {},
    useState(initial) { return [state[index++] ?? (typeof initial === 'function' ? initial() : initial), () => {}]; } };
  const window = { __ModuleLoader__: { load({ factory }) { plugin = factory(() => react); } } };
  runInNewContext(readFileSync(new URL('../client.js', import.meta.url), 'utf8'), { window });
  plugin.apply({ effect: f => f(), locale: { register: (_, d) => { dict = d; }, bind: () => k => dict[lang][k] },
    slots: { inject: (_, f) => f(), register: ({ name }, render) => { slots[name] = render; } } });
  assert.deepEqual(Object.keys(dict.zh).sort(), Object.keys(dict.en).sort());
  const labels = lang === 'zh' ? ['无感瞬借', '焦点驻留', '接管鼠标', '纯无焦点'] : ['Flash-borrow', 'Keep focus', 'Takeover', 'Focusless'];
  const { type, props } = slots['settings.section']();
  for (const kind of ['dual-monitor', 'deskdive']) {
    const config = normalizeConfig({ actuator: { kind, fallbackMode: 'keep-focus' } });
    index = 0; state = ['desktop', { config, providers: [], models: {} }];
    const panel = type(props);
    index = 0; state = [{ actuator: config.actuator, lock: { locked: true, routeMode: 'escort_only', sessionId: 's' } }];
    const dock = slots['conversation.input.dock']({ sessionId: 's' });
    for (const node of [panel, dock]) {
      const text = JSON.stringify(node);
      if (lang === 'en') assert.doesNotMatch(text, /\p{Script=Han}/u);
      for (const label of [...labels, ...modes]) assert.equal(text.includes(label), kind === 'dual-monitor', label);
    }
  }
});

// Audit #1 regressions: DPI tolerance, takeover re-arm, typing is not sending, caret settle.
test('audit: plain typing skips only the send category; submit, click and semantic keep it', () => {
  const send = [{ somId: 1, name: 'Send', bounds: { x: 100, y: 40, width: 40, height: 20 } }];
  const box = { ...plain, reason: 'Chat box next to Send' };
  for (const a of [box, { ...box, x: 0.1, y: 0.5 }, { ...box, submit: false }, { ...plain, som_id: 1 }]) {
    assert.equal(assessActionRisk(a, { uiaControls: send }).risk, 'low', JSON.stringify(a));
  }
  assert.equal(assessActionRisk({ ...box, submit: true }).category, 'send');
  assert.equal(assessActionRisk({ ...plain, som_id: 1, submit: true }, { uiaControls: send }).category, 'send');
  assert.equal(assessActionRisk({ type: 'click', reason: 'Send' }).category, 'send');
  assert.equal(assessActionRisk({ type: 'semantic', target: 'Send' }).category, 'send');
  for (const [reason, category] of [['Delete account confirmation', 'delete'], ['Pay now amount', 'payment'],
    ['Change password field', 'security']]) {
    for (const a of [{ ...plain, reason }, { ...plain, reason, x: 0.1, y: 0.5 }, { ...plain, reason, submit: false }]) {
      assert.equal(assessActionRisk(a).category, category, reason);
    }
  }
  assert.equal(assessActionRisk({ ...plain, text: 'please delete and send it' }).risk, 'low');
  assert.equal(assessActionRisk({ ...box, x: 0.1, y: 0.5 }, { safetyMode: 'step-confirm' }).risk, 'high');
});

test('audit: coordinate UIA preflight keeps the text type, so a Send-labelled box types but never submits unconfirmed', async () => {
  for (const kind of ['dual-monitor', 'deskdive']) {
    const calls = [];
    let controls = [{ somId: 1, name: 'Send message', bounds: { x: 100, y: 40, width: 40, height: 20 } }];
    const actuator = { kind, observe: () => ({ bounds, image: { base64: 'AA==' }, envelope: { seq: 1 } }),
      status: () => ({ state: 'ready', next_seq: calls.length + 1 }), act(action) { calls.push(action); return { ok: true }; } };
    const orchestrator = new DesktopTaskOrchestrator({ actuator, uiaProvider: { observe: () => controls },
      config: { actuator: { kind } } });
    const typed = { ...plain, x: 0.1, y: 0.5 };
    const run = action => orchestrator.actDirect({ actions: [action] });
    assert.equal((await run(typed)).status, 'done', kind);
    assert.equal(calls.length, kind === 'deskdive' ? 2 : 1);
    const submitted = await run({ ...typed, submit: true });
    assert.equal(submitted.status, 'needs_confirmation');
    assert.equal(submitted.pendingConfirmation.category, 'send');
    controls = [{ ...controls[0], name: 'Delete account' }];
    assert.equal((await run(typed)).pendingConfirmation.category, 'delete');
    assert.equal(calls.length, kind === 'deskdive' ? 2 : 1);
  }
});

test('audit: Terra-grounded DeskDive focus click inherits its text submit flag', async () => {
  const d = desktop('deskdive');
  const box = { ...plain, reason: 'Message box beside the Send button' };
  assert.equal((await d.run(box)).actionsExecuted, 2);
  assert.deepEqual(d.calls.map(c => c.action.type), ['click', 'text']);
  const blocked = await d.run({ ...box, submit: true });
  assert.equal(blocked.status, 'needs_confirmation');
  assert.equal(blocked.pendingConfirmation.category, 'send');
  assert.equal(d.calls.length, 2);
  const dual = desktop();
  assert.equal((await dual.run({ ...box, x: 0.1, y: 0.5 })).actionsExecuted, 1);
});

test('audit: native Borrow tolerates 2px DPI jitter, settles the caret and re-arms takeover after a benign block', () => {
  const src = readFileSync(cs, 'utf8');
  const borrow = src.slice(src.indexOf('static object Borrow('), src.indexOf('static bool FocusInside('));
  assert.doesNotMatch(borrow, /CursorPosition\(\) [!=]= /);
  const text = borrow.slice(borrow.search(/if \(type == "text"\)\s*\{\s*var events/));
  assert.match(text, /!NearPoint\(CursorPosition\(\), p, 2\)\) return pause\(true\);[\s\S]*Send\(events.ToArray\(\)\);/);
  assert.match(text, /if \(submit\)[\s\S]*!NearPoint\(CursorPosition\(\), p, 2\)\) return pause\(true\);[\s\S]*KeyEvent\(13, 0, 0\)/);
  assert.match(borrow, /finally \{ Send\(MouseEvent\(4, 0\)\); \}\s*(\/\/[^\n]*\s*)?Thread\.Sleep\(35\);\s*for \(int i = 0; i < 7 && !FocusInside/);
  assert.ok(borrow.indexOf('Thread.Sleep(35)') < borrow.indexOf('KeyEvent(0, c, 4)'));
  assert.match(borrow, /Func<bool, object> pause = cursor => \{ userPaused = true; return Pause\(cursor\); \};/);
  assert.match(borrow, /moved = true;\s*synthetic = p;/);
  assert.match(borrow, /if \(!restoreCursor\)\s*\{\s*parkedArea = area;[\s\S]*Point\? expected = completed && type == "drag" \? \(Point\?\)to : moved \? synthetic : entry;\s*lastSyntheticCursor = Rearm\(CursorPosition\(\), expected, area, Held\(\), userPaused\);/);
  assert.match(borrow, /completed = true;\s*\}\s*finally/);
});

test('audit: PowerShell 5.1 Rearm adopts only an unmoved, unheld, unpaused parked cursor', { skip: process.platform !== 'win32' }, () => {
  const refs = 'System.Drawing,System.Windows.Forms,UIAutomationClient,UIAutomationTypes,WindowsBase';
  const script = `$ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName ${refs}
    Add-Type -Path $env:SKYWING_CS -ReferencedAssemblies ${refs}
    $b = [Drawing.Rectangle]::new(100,0,100,100)
    $p = [Drawing.Point]::new(105,50)
    $j = [Drawing.Point]::new(107,48)
    function Probe($c, $s, $h, $u) { $r = [SkywingNative]::Rearm($c, $s, $b, $h, $u); if ($null -eq $r) { 'none' } else { "$($r.X),$($r.Y)" } }
    ConvertTo-Json -Compress @(
      (Probe $j $p $false $false),
      (Probe $p $p $false $true),
      (Probe $p $p $true $false),
      (Probe ([Drawing.Point]::new(140,50)) $p $false $false),
      (Probe ([Drawing.Point]::new(50,50)) ([Drawing.Point]::new(50,50)) $false $false),
      (Probe $p $null $false $false))`;
  const result = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    env: { ...process.env, SKYWING_CS: cs }, windowsHide: true, encoding: 'utf8', timeout: 60000,
  });
  assert.deepEqual(JSON.parse(result), ['107,48', 'none', 'none', 'none', 'none', 'none']);
});

test('batch focus hold keeps focus across click/key/text and releases on early stop or user pause', async () => {
  const makeEnv = (replyAt) => {
    const calls = [], releases = [];
    const actuator = {
      kind: 'dual-monitor',
      observe: () => ({ bounds, image: { base64: 'AA==' }, envelope: { seq: 1, session_id: 's', generation_id: 1, scene_revision: 1, observation_id: 'o1' } }),
      status: () => ({ state: 'ready', next_seq: calls.length + 1, session_id: 's', generation_id: 1, scene_revision: 1, observation_id: 'o1' }),
      act(action, envelope, controls, signal, options) {
        const idx = calls.length;
        calls.push({ action, holdFocus: !!options?.holdFocus });
        return replyAt(idx);
      },
      releaseBatchFocus(restore) { releases.push(restore); },
    };
    const subBrain = {
      async decide() {
        return {
          status: 'continue', thought: 'type and submit',
          actions: [
            { type: 'click', x: 0.2, y: 0.2, button: 'left', count: 1 },
            { type: 'key', chord: ['CTRL', 'A'] },
            { type: 'text', text: 'Skywing', submit: true },
          ],
        };
      },
    };
    const orch = new DesktopTaskOrchestrator({
      actuator, subBrain, config: normalizeConfig({ actuator: { kind: 'dual-monitor', fallbackMode: 'flash-borrow' } }),
    });
    return { calls, releases, orch };
  };

  // Normal completion: holdFocus true on steps 0 & 1, false on final step 2 (which restores focus in C#).
  const ok = makeEnv(() => ({ ok: true, delivery: 'flash-borrow' }));
  await ok.orch.runTask({ goal: 'search', maxSteps: 1 });
  assert.deepEqual(ok.calls.map(c => [c.action.type, c.holdFocus]), [['click', true], ['key', true], ['text', false]]);
  assert.deepEqual(ok.releases, []);

  // Mid-batch block: releaseBatchFocus(true) restores primary focus.
  const blk = makeEnv(i => (i === 1 ? { ok: false, status: 'blocked', reason: 'Target changed' } : { ok: true, delivery: 'flash-borrow' }));
  await blk.orch.runTask({ goal: 'search', maxSteps: 1 });
  assert.deepEqual(blk.releases, [true]);

  // Mid-batch user cursor pause: releaseBatchFocus(false) clears saved handle without stealing focus from user.
  const pau = makeEnv(i => (i === 1 ? { ok: false, status: 'paused', pausedByCursor: true } : { ok: true, delivery: 'flash-borrow' }));
  await pau.orch.runTask({ goal: 'search', maxSteps: 1 });
  assert.deepEqual(pau.releases, [false]);
});

test('native worker settles sent keystrokes before restoring focus and skips PostMessage on Win11 Notepad / WinUI / WeChat', () => {
  const src = readFileSync(cs, 'utf8');
  assert.match(src, /static IntPtr batchSavedFg = IntPtr\.Zero;/);
  assert.match(src, /public static void ReleaseBatchFocus\(bool restore\)/);
  assert.match(src, /if \(restoreFocus\) Thread\.Sleep\(holdFocus \? 25 : submit \? 65 : 35\);/);
  assert.match(src, /if \(restoreFocus && holdMs == 0\) Thread\.Sleep\(holdFocus \? 25 : 55\);/);
  assert.match(src, /"RichEditD2DPT"[\s\S]*"DesktopWindowXamlSource"[\s\S]*"WeChatMainWndForPC"/);
  if (process.platform === 'win32') {
    const refs = 'System.Drawing,System.Windows.Forms,UIAutomationClient,UIAutomationTypes,WindowsBase';
    const script = `$ErrorActionPreference = 'Stop'
      Add-Type -AssemblyName ${refs}
      Add-Type -Path $env:SKYWING_CS -ReferencedAssemblies ${refs}
      $cls = @('RichEditD2DPT', 'NotepadTextBox', 'DesktopWindowXamlSource', 'Windows.UI.Composition.DesktopWindowContentBridge', 'WeChatMainWndForPC', 'ChatWnd', 'UnityWndClass')
      ConvertTo-Json -Compress ($cls | ForEach-Object { [SkywingNative]::IgnoresPostedInput($_) })`;
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      env: { ...process.env, SKYWING_CS: cs }, windowsHide: true, encoding: 'utf8', timeout: 60000,
    });
    assert.deepEqual(JSON.parse(out.trim().split(/\r?\n/).at(-1)), [true, true, true, true, true, true, true]);
  }
});

test('scroll sign is explicit in SubBrain actionGuide and live voice identity injects real config without vendor hallucinations', async () => {
  assert.match(actionGuide(5), /positive=scroll up, negative=scroll down/i);
  const sent = [];
  const fullConfig = normalizeConfig({
    subBrain: { provider: 'mag-chat', model: 'chatgpt-api/gpt-6.1-terra', reasoningEffort: 'low' },
    actuator: { kind: 'dual-monitor', fallbackMode: 'keep-focus' },
    voice: { kind: 'dashscope-qwen-omni-realtime', model: 'qwen3.8-omni-flash-realtime', routeMode: 'realtime_butler' },
  });
  for (const routeMode of ['vision_stream', 'realtime_butler', 'direct_subbrain']) {
    sent.length = 0;
    const voice = new DashScopeRealtimeVoice({
      config: () => fullConfig,
      env: { DASHSCOPE_API_KEY: 'sk-test-key', DASHSCOPE_WORKSPACE_ID: 'ws-test' },
      connect: async () => ({ send: frame => sent.push(frame), close() {} }),
      orchestrator: { actFast: async () => ({ ok: true }) },
    });
    await voice.start({ routeMode });
    const { instructions, tools } = sent[0].session;
    assert.match(instructions, /东亚重工/);
    assert.match(instructions, /绝不属于阶跃星辰\/StepFun/);
    assert.match(instructions, /qwen3\.8-omni-flash-realtime/);
    assert.match(instructions, /mag-chat\/chatgpt-api\/gpt-6\.1-terra\(low\)/);
    assert.match(instructions, /焦点驻留/);
    if (routeMode === 'vision_stream') {
      const fast = tools.find(t => t.name === 'fast_act');
      assert.match(fast.parameters.properties.delta.description, /positive scrolls up, negative scrolls down/i);
    }
    voice.stop();
  }
});

// Audit of the batch focus hold. A fake backend records holds and releases; no desktop input.
function batchDesktop({ delivery = () => 'flash-borrow', reply, release = () => {} } = {}) {
  const calls = [], releases = [];
  const actuator = {
    kind: 'dual-monitor',
    observe: () => ({ bounds, image: { base64: 'AA==' }, envelope: { seq: 1, session_id: 's', generation_id: 1 } }),
    status: () => ({ state: 'ready', next_seq: calls.length + 1, session_id: 's', generation_id: 1, observation_id: 'o' }),
    act(action, envelope, controls, signal, options) {
      calls.push([action.type, !!options?.holdFocus]);
      return reply?.(calls.length - 1) ?? { ok: true, delivery: delivery(action) };
    },
    releaseBatchFocus(restore) { releases.push(restore); return release(); },
  };
  const subBrain = { groundPoint: () => ({ found: true, x: 0.4, y: 0.7 }) };
  const orchestrator = new DesktopTaskOrchestrator({ actuator, subBrain, config: { actuator: { kind: 'dual-monitor' } } });
  return { calls, releases, orchestrator, direct: actions => orchestrator.actDirect({ actions }) };
}
const press = { type: 'click', x: 0.2, y: 0.2, button: 'left', count: 1 };
const enter = { type: 'key', chord: ['ENTER'] };

test('audit: focus cleanup never replaces the batch outcome, whatever the backend returns', async () => {
  const blocked = i => (i === 1 ? { ok: false, status: 'blocked', reason: 'Target changed' } : undefined);
  for (const release of [() => undefined, () => { throw new Error('worker gone'); }, () => Promise.reject(new Error('worker gone'))]) {
    const d = batchDesktop({ reply: blocked, release });
    const out = await d.direct([press, enter, enter]);
    assert.deepEqual([out.status, out.summary], ['blocked', 'Target changed']);
    assert.deepEqual(d.releases, [true]);
  }
});

test('audit: focus is held only while the next input follows at once', async () => {
  const wait = ms => ({ type: 'wait', ms });
  const drag = { type: 'drag', from: { x: 0.1, y: 0.1 }, to: { x: 0.2, y: 0.2 } };
  const scroll = { type: 'scroll', x: 0.5, y: 0.5, delta: -3 };
  const holds = async actions => { const d = batchDesktop(); assert.equal((await d.direct(actions)).status, 'done'); return d.calls.map(c => c[1]); };
  // The user keeps typing on the primary screen during a long wait: never hold across it.
  assert.deepEqual(await holds([press, wait(2000), enter]), [false, false, false]);
  assert.deepEqual(await holds([press, wait(200), wait(200), enter]), [false, false, false, false]);
  assert.deepEqual(await holds([press, wait(100), enter]), [true, false, false]);
  assert.deepEqual(await holds([press, enter, wait(2000)]), [true, false, false]);
  // Drag-select then copy, and a borrowed scroll in mid-batch, keep the hold too.
  assert.deepEqual(await holds([drag, { type: 'key', chord: ['CTRL', 'C'] }]), [true, false]);
  assert.deepEqual(await holds([press, scroll, enter]), [true, true, false]);
  // Terra takes seconds to locate the next target.
  const d = batchDesktop();
  await d.orchestrator.actFast({ actions: [{ ...press, reason: 'Search box' }, { ...plain, reason: 'Search box' }], targeting: 'terra' });
  assert.deepEqual(d.calls, [['click', false], ['text', false]]);
});

test('audit: a last step delivered without borrowing releases the hold, but keeps a right-click menu open', async () => {
  const last = type => ({ delivery: a => (a.type === type || a.button === 'right' ? 'postmessage' : 'flash-borrow') });
  const typed = batchDesktop(last('text'));
  await typed.direct([press, plain, { type: 'wait', ms: 1 }]);
  assert.deepEqual(typed.releases, [true]);
  const menu = batchDesktop(last());
  await menu.direct([press, { ...press, button: 'right' }]);
  assert.deepEqual(menu.releases, [false]);
  const borrowed = batchDesktop();
  await borrowed.direct([press, { ...press, button: 'right' }]);
  assert.deepEqual(borrowed.releases, []);
  // Only the physical cursor entering the territory proves the user is there; other pauses restore.
  const paused = batchDesktop({ reply: i => (i === 1 ? { ok: false, status: 'paused', paused: true } : undefined) });
  await paused.direct([press, enter]);
  assert.deepEqual(paused.releases, [true]);
});

test('audit: stopping or switching backend in mid-batch hands focus back before the worker forgets it', async t => {
  const { device, requests } = worker(t);
  const methods = () => requests.map(r => r.method).filter(m => ['act', 'releaseFocus', 'hide'].includes(m));
  let frame = await device.observe();
  await device.act(press, frame.envelope, [], undefined, { holdFocus: true });
  assert.equal(requests.at(-1).holdFocus, true);
  await device.stop();
  assert.deepEqual(methods(), ['act', 'releaseFocus', 'hide']);
  assert.equal(requests.find(r => r.method === 'releaseFocus').restore, true);
  // Nothing is held any more: a late cleanup is a no-op that still returns a promise.
  await device.releaseBatchFocus(true).catch(assert.fail);
  assert.equal(methods().filter(m => m === 'releaseFocus').length, 1);
  await device.resume();
  frame = await device.observe();
  await device.act(press, frame.envelope);
  await device.stop();
  assert.equal(methods().filter(m => m === 'releaseFocus').length, 1);
});

test('audit: native batch state cannot go stale, respects the user and lets owned popups cover the input', () => {
  const src = readFileSync(cs, 'utf8');
  const borrow = src.slice(src.indexOf('static object Borrow('), src.indexOf('static bool FocusInside('));
  const settle = borrow.slice(borrow.lastIndexOf('finally'));
  // The last step clears the saved window unconditionally, before the held-key focus check.
  assert.match(settle, /if \(restoreFocus && !holdFocus\)\s*\{\s*if \(batchSavedFg != IntPtr\.Zero\) fg = batchSavedFg;\s*batchSavedFg = batchRoot = IntPtr\.Zero;\s*\}[\s\S]*if \(restoreFocus && \(!returnedCursor/);
  assert.match(borrow, /batchSavedFg != IntPtr\.Zero && UserHasFocus\(fg\)\)\s*batchSavedFg = fg;/);
  assert.equal(borrow.match(/covered\(\)/g).length, 2);
  // Clicks stay strict: a popup over the point must never be clicked instead of the input.
  assert.equal(borrow.match(/!SameTopLevel\(WindowFromPoint\(p\), hwnd, root\)\)/g).length, 2);
  const act = src.slice(src.indexOf('public static object Act('));
  assert.match(act, /if \(ModernNotepad\(hwnd\)\) ignoresPost = true;\s*bool uiaClick/);
  assert.match(act, /if \(type != "scroll" && ignoresPost\)\s*postable = false;/);
  const js = readFileSync(new URL('../lib/actuator-dual-monitor.js', import.meta.url), 'utf8');
  assert.match(js, /\[SkywingNative\]::ReleaseBatchFocus\(\$true\)`;/, 'worker exit hands focus back');
  if (process.platform !== 'win32') return;
  // ModernNotepad, OwnedBy and UserHasFocus only read window relations. The probe windows are
  // created hidden and never activated.
  const refs = 'System.Drawing,System.Windows.Forms,UIAutomationClient,UIAutomationTypes,WindowsBase';
  const script = `$ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName ${refs}
    Add-Type -Path $env:SKYWING_CS -ReferencedAssemblies ${refs}
    Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class Probe {
      delegate IntPtr Proc(IntPtr h, uint m, IntPtr w, IntPtr l);
      [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct Cls { public uint style; public Proc proc; public int a, b; public IntPtr inst, icon, cursor, brush; public string menu, name; }
      [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern ushort RegisterClassW(ref Cls c);
      [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr DefWindowProcW(IntPtr h, uint m, IntPtr w, IntPtr l);
      [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr CreateWindowExW(uint ex, string c, string t, uint s, int x, int y, int w, int h, IntPtr p, IntPtr m, IntPtr i, IntPtr d);
      static readonly Proc proc = DefWindowProcW;
      public static void Register(string n) { var c = new Cls { proc = proc, name = n }; RegisterClassW(ref c); }
      public static IntPtr Make(string c, uint s, IntPtr p) { return CreateWindowExW(0x08000000, c, "", s, 0, 0, 10, 10, p, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero); } }'
    [Probe]::Register('Notepad'); [Probe]::Register('RichEditD2DPT')
    $popup = [uint32]2147483648; $child = [uint32]1073741824; $z = [IntPtr]::Zero
    $modern = [Probe]::Make('Notepad', $popup, $z); $page = [Probe]::Make('RichEditD2DPT', $child, $modern)
    $classic = [Probe]::Make('Notepad', $popup, $z); $edit = [Probe]::Make('Edit', $child, $classic)
    $list = [Probe]::Make('Static', $popup, $modern); $nested = [Probe]::Make('Static', $popup, $list)
    $flags = [Reflection.BindingFlags]'NonPublic,Static'
    function Call($name) { [SkywingNative].GetMethod($name, $flags).Invoke($null, [object[]]$args) }
    ConvertTo-Json -Compress @(
      (Call ModernNotepad $modern), (Call ModernNotepad $page), (Call ModernNotepad $classic), (Call ModernNotepad $edit), (Call ModernNotepad $list),
      (Call OwnedBy $list $modern), (Call OwnedBy $nested $modern), (Call OwnedBy $page $modern), (Call OwnedBy $classic $modern), (Call OwnedBy $classic $z),
      [SkywingNative]::MovedByUser([IntPtr]7, [IntPtr]9, $false), [SkywingNative]::MovedByUser([IntPtr]7, [IntPtr]9, $true),
      [SkywingNative]::MovedByUser([IntPtr]9, [IntPtr]9, $false), [SkywingNative]::MovedByUser($z, [IntPtr]9, $false))`;
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    env: { ...process.env, SKYWING_CS: cs }, windowsHide: true, encoding: 'utf8', timeout: 60000,
  });
  assert.deepEqual(JSON.parse(out.trim().split(/\r?\n/).at(-1)), [
    true, true, false, false, false,
    true, true, false, false, false,
    true, false, false, false]);
});

test('audit: voice identity names the real Gemini model and backend and never presents defaults as facts', async t => {
  const start = async (Voice, config) => {
    const sent = [];
    const voice = new Voice({ home, dshHome: home, toml: join(home, 'empty'), config,
      env: { DASHSCOPE_API_KEY: 'secret-dash-key', GEMINI_API_KEY: 'secret-gem-key', DASHSCOPE_WORKSPACE_ID: 'ws' },
      connect: async () => ({ send: p => sent.push(p), close() {} }) });
    t.after(() => voice.stop());
    await voice.start({});
    const prompt = sent[0]?.setup?.systemInstruction.parts[0].text ?? sent[0]?.session.instructions;
    if (prompt) assert.doesNotMatch(prompt, /secret-/);
    return prompt;
  };
  const gemini = normalizeConfig({ actuator: { kind: 'dual-monitor', fallbackMode: 'takeover' },
    subBrain: { provider: 'p', model: 'm' }, voice: { kind: 'gemini-live', model: 'gemini-test-live' } });
  for (const Voice of [DashScopeRealtimeVoice, GeminiLiveVoice]) {
    const prompt = await start(Voice, () => gemini);
    assert.match(prompt, /语音模型=gemini-test-live，/);
    assert.match(prompt, /视觉小脑=p\/m\(none\)，控屏模式=接管鼠标/);
    // Both can be switched in Settings without restarting the voice session.
    assert.match(prompt, /会话开始时的设置/);
  }
  // Standalone DashScope ASR has no prompt. Check the two conversation paths that still have one.
  const deskdive = await start(GeminiLiveVoice, () => normalizeConfig({ voice: { kind: 'gemini-live', model: 'gemini-test-live', routeMode: 'conversation' } }));
  assert.match(deskdive, /路由=对话\+控屏，播报=小米 MiMo，.*控屏模式=DeskDive。/);
  assert.match(deskdive, /你是听写助手/);
  const omni = await start(DashScopeRealtimeVoice, () => normalizeConfig({ voice: { routeMode: 'conversation', speechOutputMode: 'realtime' } }));
  assert.match(omni, /路由=对话\+控屏，播报=Realtime 原生，.*控屏模式=DeskDive。/);
  assert.match(omni, /你是听写助手/);
  assert.doesNotMatch(await start(DashScopeRealtimeVoice, { kind: 'dashscope-qwen-omni-realtime' }), /无感瞬借/);
  assert.equal(await start(DashScopeRealtimeVoice, () => normalizeConfig({ voice: { routeMode: 'escort_only' } })), undefined);
});

test('audit: wheel units keep their sign through the posted wParam and the native event', { skip: process.platform !== 'win32' }, () => {
  const refs = 'System.Drawing,System.Windows.Forms,UIAutomationClient,UIAutomationTypes,WindowsBase';
  const script = `$ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName ${refs}
    Add-Type -Path $env:SKYWING_CS -ReferencedAssemblies ${refs}
    Add-Type -TypeDefinition 'using System; public static class Wheel { public static int High(int wheel) { long w = new IntPtr(wheel << 16).ToInt64(); return (w & 0xffff) != 0 ? 99999 : (short)((w >> 16) & 0xffff); } }'
    ConvertTo-Json -Compress @(-3, 3, -303, 572, -10000, 10000, -119, 119 | ForEach-Object { [Wheel]::High([SkywingNative]::WheelDelta($_)) })`;
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    env: { ...process.env, SKYWING_CS: cs }, windowsHide: true, encoding: 'utf8', timeout: 60000,
  });
  assert.deepEqual(JSON.parse(out.trim().split(/\r?\n/).at(-1)), [-360, 360, -303, 572, -10000, 10000, -14280, 14280]);
});
