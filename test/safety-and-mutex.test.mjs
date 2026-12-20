import test from 'node:test';
import assert from 'node:assert/strict';
import { DesktopMutex } from '../lib/mutex.js';
import { assessActionRisk, inspectActionBatch } from '../lib/safety.js';
import { pixelToNormalized } from '../lib/contracts.js';
import { resolveActionPoint, formatUiaSoMPrompt } from '../lib/uia-windows.js';
import { toDeskDiveCommand } from '../lib/actuator-deskdive.js';
import { resolveRealUserHome } from '../lib/config.js';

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
