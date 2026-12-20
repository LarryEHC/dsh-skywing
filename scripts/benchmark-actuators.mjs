// Read-only: no task runner, annotations, input, or remote model calls.
// Only observe() captures and UIA tree reads; DeskDive may get one
// session_resume (a session-state RPC, not input) if it starts paused.
import { DeskDiveActuator } from '../lib/actuator-deskdive.js';
import { DualMonitorActuator } from '../lib/actuator-dual-monitor.js';
import { createWindowsUiaProvider } from '../lib/uia-windows.js';

const rounds = 10;
const short = error => String(error?.message ?? error).replace(/\s+/g, ' ').replace(/\|/g, '/').slice(0, 120);

async function secondaryId() {
  // Keep monitor discovery out of both cold-start measurements.
  const probe = new DualMonitorActuator();
  try {
    const monitors = await probe.listMonitors();
    const secondary = monitors.find(m => !m.primary);
    if (!secondary) throw new Error('Connect a secondary monitor before benchmarking');
    return secondary.id;
  } finally {
    probe.dispose();
  }
}

async function sample(actuator, uia, monitorId) {
  const start = performance.now();
  const frame = await actuator.observe({ monitorId });
  const captured = performance.now();
  const items = await uia.observe(frame.bounds, { hwnd: frame.active_window?.hwnd });
  return {
    capture: captured - start,
    total: performance.now() - start,
    bytes: Buffer.byteLength(frame.image.base64, 'base64'),
    controls: items.length,
  };
}

const stats = values => {
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  return {
    min: sorted[0],
    median: n % 2 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2,
    p95: sorted[Math.ceil(n * 0.95) - 1],
    mean: sorted.reduce((sum, v) => sum + v, 0) / n,
  };
};

// DeskDive pauses itself on recent user activity and may not know the
// secondary monitor's GDI name. Resume once, then fall back to its default
// monitor, and label the row so the comparison stays honest.
async function deskDiveCold(actuator, uia, monitorId) {
  const notes = [];
  const attempt = id => sample(actuator, uia, id);
  try {
    return { cold: await attempt(monitorId), monitorId, notes };
  } catch (error) {
    if (/paused|-32001/i.test(short(error))) {
      notes.push(`resumed after: ${short(error)}`);
      await actuator.resume();
      try {
        return { cold: await attempt(monitorId), monitorId, notes };
      } catch (retry) {
        if (/paused|-32001/i.test(short(retry))) throw retry;
        error = retry;
      }
    }
    if (monitorId == null) throw error;
    notes.push(`default monitor after: ${short(error)}`);
    return { cold: await attempt(undefined), monitorId: undefined, notes };
  }
}

async function benchmark(name, actuator, monitorId) {
  const uia = createWindowsUiaProvider({ timeoutMs: 5000 });
  try {
    const first = actuator instanceof DeskDiveActuator
      ? await deskDiveCold(actuator, uia, monitorId)
      : { cold: await sample(actuator, uia, monitorId), monitorId, notes: [] };
    const warm = [];
    for (let i = 0; i < rounds; i++) warm.push(await sample(actuator, uia, first.monitorId));
    const capture = stats(warm.map(r => r.capture)), total = stats(warm.map(r => r.total));
    const mean = key => warm.reduce((sum, r) => sum + r[key], 0) / rounds;
    const label = first.monitorId === monitorId ? name : `${name} (default monitor)`;
    const cells = [first.cold.total, capture.min, capture.median, capture.p95, total.min, total.median, total.p95, total.mean]
      .map(v => v.toFixed(1));
    return { row: [label, ...cells, Math.round(mean('bytes')), mean('controls').toFixed(1)], notes: first.notes };
  } finally {
    uia.dispose();
    actuator.dispose();
  }
}

const monitorId = await secondaryId();
const deskOptions = process.env.DESKDIVE_BINARY ? { binaryPath: process.env.DESKDIVE_BINARY } : {};
console.log(`Observe (capture) vs observe + UIA · ${monitorId} · ${rounds} warm samples\n`);
console.log('| Actuator | Cold ms | Capture min | Capture median | Capture p95 | +UIA min | +UIA median | +UIA p95 | +UIA mean | Mean JPEG bytes | Mean controls |');
console.log('|:--|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|');
const notes = [];
for (const [name, actuator] of [
  ['DeskDive', new DeskDiveActuator(deskOptions)],
  ['Dual monitor', new DualMonitorActuator({ virtualCursor: false })],
]) {
  try {
    const { row, notes: extra } = await benchmark(name, actuator, monitorId);
    console.log(`| ${row.join(' | ')} |`);
    for (const note of extra) notes.push(`${name}: ${note}`);
  } catch (error) {
    console.log(`| ${name} | unavailable: ${short(error)} | — | — | — | — | — | — | — | — | — |`);
    process.exitCode = 1;
  }
}
if (notes.length) console.log(`\n${notes.map(n => `- ${n}`).join('\n')}`);
