/**
 * Trinity decoupled interfaces and normalized data structures for `dsh-skywing`:
 *   1. Planner (DSH host LLM)   -> invokes desktop_task / desktop_observe / desktop_act
 *   2. SubBrainAdapter (Eye)    -> grounded multi-step decision + batch action macros
 *   3. ActuatorAdapter (Hand)   -> low-latency screen capture, overlay, input, stop/pause
 *   4. VoiceAdapter (Ear+Mouth) -> realtime voice loop (DashScope Qwen Omni or Gemini Live)
 */

export const SUPPORTED_ACTION_TYPES = Object.freeze([
  'click',
  'move',
  'drag',
  'scroll',
  'key',
  'text',
  'wait',
  'semantic',
]);

export const SUPPORTED_SEMANTIC_INTENTS = Object.freeze([
  'open_url',
  'launch_app',
  'focus_window',
  'clipboard_paste',
]);

export function pixelToNormalized(px, py, bounds) {
  const w = Math.max(1, Number(bounds?.width) || 1);
  const h = Math.max(1, Number(bounds?.height) || 1);
  const bx = Number(bounds?.x) || 0;
  const by = Number(bounds?.y) || 0;
  const x = Math.min(1, Math.max(0, (px - bx) / w));
  const y = Math.min(1, Math.max(0, (py - by) / h));
  return { x: Number(x.toFixed(5)), y: Number(y.toFixed(5)) };
}
