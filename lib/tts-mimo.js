import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { resolveDshHome } from './config.js';

function read(path) {
  try { return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')) ?? {}; }
  catch { return {}; }
}
// URL.parse is Node 22.1+; engines allows 22.0.
export function parseUrl(raw) { try { return new URL(raw); } catch { return null; } }
const string = x => typeof x === 'string' ? x.trim() : '';
function credentials({ dshHome, env = process.env } = {}) {
  const root = resolveDshHome(dshHome);
  const settings = read(join(root, 'voice-mode.settings.json'));
  const [source, apiKey] = [['secrets', read(join(root, 'skywing', 'secrets.json')).mimoApiKey],
    ['voice-mode', settings.mimoApiKey], ['env', env.MIMO_API_KEY]].find(([, key]) => string(key)) ?? ['none', ''];
  const cfg = read(join(root, 'skywing', 'config.json')).voice ?? {};
  const defaults = 'https://api.xiaomimimo.com/v1';
  const inherited = source === 'voice-mode' && string(settings.mimoBaseUrl) || defaults;
  const baseUrl = (string(cfg.mimoBaseUrl) || inherited).replace(/\/+$/, '');
  // Never forward an inherited key to a different origin selected in Skywing.
  const endpoint = parseUrl(baseUrl);
  const allowed = endpoint && !endpoint.username && !endpoint.password && !endpoint.search && !endpoint.hash &&
    (endpoint.protocol === 'https:' || (endpoint.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname))) &&
    (source === 'secrets' || endpoint.origin === parseUrl(inherited)?.origin);
  return { apiKey: allowed ? string(apiKey) : '', source: allowed ? source : 'none',
    voice: string(cfg.mimoVoice) || string(settings.voice) || 'mimo_default',
    model: string(cfg.mimoModel) || string(settings.mimoModel) || 'mimo-v2.5-tts', baseUrl };
}
export function mimoCredentialStatus(options) {
  const { apiKey, source, voice } = credentials(options);
  return { configured: !!apiKey, source, voice };
}

export async function synthesizeMimo(sentence, options = {}) {
  const { apiKey, model, baseUrl, voice } = credentials(options);
  if (!apiKey) throw new Error('MiMo credential missing');
  const res = await (options.fetch ?? fetch)(`${baseUrl}/chat/completions`, {
    method: 'POST', redirect: 'error', signal: options.signal,
    headers: { 'content-type': 'application/json', 'api-key': apiKey },
    body: JSON.stringify({ model, messages: [{ role: 'assistant', content: sentence }], audio: { voice, format: 'wav' }, stream: false }),
  });
  if (!res.ok) throw new Error('MiMo synthesis failed');
  const data = (await res.json())?.choices?.[0]?.message?.audio?.data;
  if (typeof data !== 'string' || !Buffer.from(data, 'base64').length) throw new Error('Missing MiMo audio');
  return data;
}

// Keep incomplete lines buffered across deltas, including split fence markers.
export class SentenceSegmenter {
  #buffer = '';
  #fence = false;
  push(delta, final = false) {
    this.#buffer += delta;
    const result = [];
    while (this.#buffer) {
      const boundary = this.#buffer.search(/[。！？!?\n；;]/);
      if (boundary < 0 && !final) break;
      const end = boundary < 0 ? this.#buffer.length : boundary + 1;
      const part = this.#buffer.slice(0, end);
      this.#buffer = this.#buffer.slice(end);
      let out = '';
      for (const piece of part.split(/(```|~~~)/)) {
        if (piece === '```' || piece === '~~~') this.#fence = !this.#fence;
        else if (!this.#fence) out += piece;
      }
      const clean = out.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*#`_~>]/g, '').trim();
      if (clean && !/^[。！？!?；;]+$/.test(clean)) result.push(clean);
    }
    return result;
  }
  flush() { return this.push('', true); }
}

export class MimoNarrator {
  #options;
  #queue = Promise.resolve();
  #controller = new AbortController();
  #turn;
  constructor(options = {}) { this.#options = options; }
  cancel() {
    this.#controller.abort();
    this.#controller = new AbortController();
    this.#queue = Promise.resolve();
    this.#turn = undefined;
  }
  begin(sessionId, emit) {
    const { signal } = this.#controller, turnId = this.#turn = randomUUID(), self = this;
    const segmenter = new SentenceSegmenter();
    const state = state => { if (!signal.aborted && this.#turn === turnId) emit('main_turn', { sessionId, state }); };
    state('thinking');
    let seq = 0;
    const enqueue = sentences => {
      for (const caption of sentences) {
        this.#queue = this.#queue.then(async () => {
          if (signal.aborted) return;
          try {
            const data = await synthesizeMimo(caption, { ...this.#options, signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]) });
            if (signal.aborted) return;
            state('speaking');
            emit('tts_audio', { sessionId, turnId, seq: ++seq, mime: 'audio/wav', data, caption });
          } catch { if (!signal.aborted) emit('action', { sessionId, text: 'MiMo 播报失败，请检查凭据和连接' }); }
        });
      }
    };
    return {
      // False once cancel() aborted this turn or a newer begin() took over the narrator.
      get active() { return !signal.aborted && self.#turn === turnId; },
      push: text => { if (!signal.aborted) enqueue(segmenter.push(text)); },
      abort: () => {
        if (signal.aborted || this.#turn !== turnId) return;
        emit('main_turn', { sessionId, state: 'idle' });
        this.cancel();
      },
      finish: () => {
        if (signal.aborted) return;
        enqueue(segmenter.flush());
        return this.#queue.then(() => state('idle'));
      },
    };
  }
}
