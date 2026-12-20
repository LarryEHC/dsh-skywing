import test from 'node:test';
import assert from 'node:assert/strict';
import { DesktopMutex } from '../lib/mutex.js';
import { assessActionRisk, inspectActionBatch } from '../lib/safety.js';
import { pixelToNormalized } from '../lib/contracts.js';
import { resolveActionPoint, formatUiaSoMPrompt } from '../lib/uia-windows.js';
import { toDeskDiveCommand } from '../lib/actuator-deskdive.js';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { createConfigStore, DEFAULT_CONFIG, defaultDeskDivePath, normalizeConfig, resolveRealUserHome } from '../lib/config.js';
import { createDesktopTools } from '../lib/tools.js';

const normalizedPoint = pixelToNormalized(-480, 540, { x: -1920, y: 0, width: 1920, height: 1080 });
const uiaControls = [{ somId: 4, name: '立即购买', controlType: 'Button', automationId: 'Buy', normalizedPoint }];

test('UIA point resolution uses source bounds, not JPEG dimensions or a fallback point', () => {
  assert.deepEqual(normalizedPoint, { x: 0.75, y: 0.5 });
  assert.deepEqual(resolveActionPoint({ som_id: 4 }, uiaControls), normalizedPoint);
  assert.throws(() => resolveActionPoint({ som_id: 42, x: 0, y: 0 }, uiaControls));
  assert.match(formatUiaSoMPrompt(uiaControls), /立即购买/);
});

test('tiered risk detects control labels and blocks the entire macro', () => {
  const risk = inspectActionBatch([{ type: 'wait', ms: 30 }, { type: 'click', som_id: 4 }], { uiaControls });
  assert.equal(risk.index, 1);
  assert.equal(risk.category, 'payment');
  for (const [target, category] of [['Send', 'send'], ['卸载', 'delete'], ['change password', 'security']]) {
    assert.equal(assessActionRisk({ type: 'semantic', target }).category, category);
  }
});

test('key aliases and contextual send detection, explicit policy modes', () => {
  const chord = (...chord) => ({ type: 'key', chord });
  assert.equal(assessActionRisk(chord('del', 'SHIFT')).category, 'delete');
  assert.equal(assessActionRisk(chord('Menu', 'f4')).category, 'close');
  assert.equal(assessActionRisk(chord('Ctrl', 'Enter'), { activeWindow: { title: 'Outlook' } }).category, 'send');
  assert.equal(assessActionRisk(chord('Ctrl', 'Enter')).risk, 'low');
  assert.equal(assessActionRisk(chord('a'), { safetyMode: 'step-confirm' }).risk, 'high');
  assert.equal(assessActionRisk(chord('Alt', 'F4'), { safetyMode: 'unrestricted' }).risk, 'low');
});

test('mutex rejects reentry and stale release cannot unlock another holder', () => {
  const m = new DesktopMutex();
  const first = m.tryAcquire({ ownerId: 'one' });
  assert.equal(m.tryAcquire({ ownerId: 'one' }).ok, false);
  first.release();
  const second = m.tryAcquire({ ownerId: 'two' });
  first.release();
  assert.equal(m.status().holder.ownerId, 'two');
  second.release();
  assert.equal(m.status().locked, false);
});

test('DeskDive serializers preserve single-key actions and nested semantic updates', () => {
  const cmd = (type, args) => toDeskDiveCommand({ type, ...args }, uiaControls);
  const at = { som_id: 4 }, target = { point: normalizedPoint };
  assert.deepEqual(cmd('click', at), { action: { click: { button: 'left', count: 1, target } } });
  assert.deepEqual(cmd('move', at), { action: { move: { target } } });
  assert.deepEqual(cmd('scroll', { ...at, delta: -3 }), { action: { scroll: { target, delta: -3 } } });
  assert.deepEqual(cmd('drag', { from: at, to: normalizedPoint }), { action: { drag: { from: target, to: target } } });
  assert.deepEqual(cmd('wait', { ms: 1205 }), { action: { wait: { secs: 1, nanos: 205000000 } } });
  assert.deepEqual(cmd('key', { chord: ['a'] }), { action: { key: { chord: ['a'] } } });
  assert.deepEqual(cmd('text', { text: '一' }), { action: { text: '一' } });
  const semantic_action = { intent: 'focus_window', target: 'Notes', expected_effect: 'Focused' };
  assert.deepEqual(cmd('semantic', semantic_action), { update: { semantic_action } });
});

test('isolated account profile resolves to real user home', () => {
  assert.equal(resolveRealUserHome({ USERPROFILE: 'C:\\Users\\Sample\\.dsh\\agy-accounts\\isolated' }), 'C:\\Users\\Sample');
});

// ---- Full-repo audit regressions --------------------------------------------------------

function configHome(t) {
  const home = mkdtempSync(join(tmpdir(), 'skywing-config-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, 'skywing'), { recursive: true });
  return home;
}

test('a config.json saved with a UTF-8 BOM is read, not silently replaced by defaults', t => {
  const home = configHome(t);
  const saved = { actuator: { kind: 'dual-monitor', binaryPath: 'C:\\Tools\\DeskDive\\deskdive.exe' }, subBrain: { provider: 'saved-provider' } };
  // Windows PowerShell 5.1 `Set-Content -Encoding UTF8` and Notepad both write this prefix.
  writeFileSync(join(home, 'skywing', 'config.json'), '\uFEFF' + JSON.stringify(saved));
  const config = createConfigStore({ dshHome: home }).get();
  assert.equal(config.actuator.kind, 'dual-monitor');
  assert.equal(config.actuator.binaryPath, 'C:\\Tools\\DeskDive\\deskdive.exe');
  assert.equal(config.subBrain.provider, 'saved-provider');
});

test('config saves atomically, leaves no temp file and never rewrites a BOM', t => {
  const home = configHome(t);
  const store = createConfigStore({ dshHome: home });
  writeFileSync(store.path, '\uFEFF' + JSON.stringify({ subBrain: { model: 'kept' } }));
  store.update({ safety: { mode: 'step-confirm' } });
  const raw = readFileSync(store.path, 'utf8');
  assert.notEqual(raw.charCodeAt(0), 0xFEFF);
  assert.equal(JSON.parse(raw).subBrain.model, 'kept');
  assert.equal(JSON.parse(raw).safety.mode, 'step-confirm');
  assert.deepEqual(readdirSync(join(home, 'skywing')), ['config.json']);
});

test('empty numeric settings fall back to defaults instead of clamping to the minimum', () => {
  for (const empty of [null, '', '  ', false, [], {}]) {
    const config = normalizeConfig({ uia: { maxControls: empty, timeoutMs: empty }, subBrain: { maxBatchActions: empty, defaultMaxSteps: empty, maxTokens: empty },
      voice: { silenceMs: empty } });
    assert.deepEqual([config.uia.maxControls, config.uia.timeoutMs, config.subBrain.maxBatchActions, config.subBrain.defaultMaxSteps, config.subBrain.maxTokens, config.voice.silenceMs],
      [80, 1500, 5, 15, 1024, 1500], JSON.stringify(empty));
  }
  // Real numbers and numeric strings still clamp.
  assert.equal(normalizeConfig({ uia: { maxControls: 5000 } }).uia.maxControls, 200);
  assert.equal(normalizeConfig({ subBrain: { maxBatchActions: '3' } }).subBrain.maxBatchActions, 3);
  assert.equal(normalizeConfig({ maxBatchActions: { value: 0 } }).subBrain.maxBatchActions, 1);
});

test('the default DeskDive path is per machine: DESKDIVE_BINARY, else the private Skywing folder', () => {
  assert.equal(defaultDeskDivePath({ DESKDIVE_BINARY: '  C:\\Tools\\deskdive.exe ' }), 'C:\\Tools\\deskdive.exe');
  const fallback = defaultDeskDivePath({});
  assert.ok(isAbsolute(fallback), 'never resolved through the working directory or PATH');
  assert.match(fallback.replace(/\\/g, '/'), /\/skywing\/bin\/deskdive\.exe$/);
  assert.equal(normalizeConfig().actuator.binaryPath, DEFAULT_CONFIG.actuator.binaryPath);
  assert.equal(normalizeConfig({ actuator: { binaryPath: '  ' } }).actuator.binaryPath, DEFAULT_CONFIG.actuator.binaryPath);
});

test('no shipped file hardcodes a developer drive or user profile path', () => {
  const root = new URL('../', import.meta.url);
  const files = ['client.js', 'config.example.json', 'README.md', 'package.json',
    ...['lib', 'scripts', 'docs'].flatMap(dir => { try { return readdirSync(new URL(dir + '/', root)).map(name => `${dir}/${name}`); } catch { return []; } })];
  assert.ok(files.length > 20);
  for (const file of files.filter(name => /\.(js|mjs|cs|json|md|yml)$/.test(name))) {
    const text = readFileSync(new URL(file, root), 'utf8');
    assert.doesNotMatch(text, /DSHDownload|[A-Za-z]:[\\/]+Users[\\/]+(?!Sample\b|<)[A-Za-z0-9._-]+/, file);
  }
});

test('config.example.json only uses real settings and survives normalization unchanged', () => {
  const example = JSON.parse(readFileSync(new URL('../config.example.json', import.meta.url), 'utf8'));
  const normalized = normalizeConfig(example);
  for (const [group, values] of Object.entries(example)) {
    if (typeof values !== 'object' || Array.isArray(values)) { assert.deepEqual(normalized[group], values, group); continue; }
    for (const [key, value] of Object.entries(values)) assert.deepEqual(normalized[group][key], value, `${group}.${key}`);
  }
});

test('trusted workspaces match Windows paths case-insensitively and stay exact elsewhere', async () => {
  const calls = [];
  const orchestrator = { config: { allowedWorkspaces: ['D:\\Projects\\Demo'], subBrain: { maxBatchActions: 5 } },
    async runTask(args) { calls.push(args.goal); return { ok: true, status: 'done', summary: 'ok' }; } };
  const task = createDesktopTools(orchestrator).find(tool => tool.name === 'desktop_task');
  const run = cwd => task.execute({ goal: cwd }, { agent: { session: { id: 's', cwd } } });
  await assert.rejects(run('D:\\Projects\\Other'), /not enabled for this workspace/);
  await assert.rejects(task.execute({ goal: 'none' }, {}), /not enabled for this workspace/);
  if (process.platform === 'win32') {
    // Editors and shells disagree on drive-letter case for the same folder.
    assert.equal((await run('d:\\projects\\demo\\')).status, 'done');
    assert.equal((await run('D:/Projects/Demo')).status, 'done');
    assert.deepEqual(calls, ['d:\\projects\\demo\\', 'D:/Projects/Demo']);
  }
});
