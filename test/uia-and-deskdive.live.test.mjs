import test from 'node:test';
import assert from 'node:assert/strict';
import { createWindowsUiaProvider } from '../lib/uia-windows.js';
import { DeskDiveActuator } from '../lib/actuator-deskdive.js';

// No act, overlay, resume or stop commands. Never print window titles, labels or pixels.
test('read-only real DeskDive MCP JPEG and concurrent status', async (t) => {
  const device = new DeskDiveActuator();
  t.after(() => device.dispose());
  const [frame, status] = await Promise.all([device.observe(), device.status()]);
  assert.ok(frame.width > 0 && frame.height > 0 && frame.bounds.width >= frame.width);
  assert.equal(frame.image.mimeType, 'image/jpeg');
  assert.ok(Buffer.from(frame.image.base64, 'base64').readUInt16BE(0) === 0xffd8);
  assert.ok(Number.isInteger(frame.observation_id));
  assert.ok(frame.envelope.session_id === status.session_id && typeof status.state === 'string');
  t.diagnostic(`JPEG ${frame.width}x${frame.height}; source ${frame.bounds.width}x${frame.bounds.height}`);
});

test('read-only foreground UIA cold and warm responses', { skip: process.platform !== 'win32' }, async (t) => {
  const provider = createWindowsUiaProvider({ timeoutMs: 10000 });
  t.after(() => provider.dispose());
  for (let i = 0; i < 2; i++) {
    const start = Date.now();
    const controls = await provider.observe({ x: -16384, y: -16384, width: 32768, height: 32768 });
    assert.equal(provider.running, true, 'PowerShell failed or timed out');
    assert.ok(controls.length <= 80);
    t.diagnostic(`${i ? 'warm' : 'cold'}: ${controls.length} controls in ${Date.now() - start} ms`);
    for (const [index, c] of controls.entries()) {
      assert.equal(c.somId, index + 1);
      assert.ok(c.controlType && c.bounds.width > 0 && c.bounds.height > 0);
      assert.ok(typeof c.name === 'string' && typeof c.automationId === 'string');
      for (const key of ['x', 'y']) {
        assert.equal(Math.round(c.normalizedPoint[key] * 32768) - 16384, c.centerPx[key]);
      }
    }
  }
  provider.dispose();
  assert.equal(provider.running, false);
});
