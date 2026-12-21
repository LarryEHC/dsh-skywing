import { randomBytes } from 'node:crypto';
import { closeSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveRecorderDir } from './config.js';

const SAFE_ID = /^[A-Za-z0-9_-]{1,120}$/;
const media = /audio|image|screenshot|base64|pcm|^data$|^pixels$|^bytes$/i;
const privateField = /password|token|api[_-]?key|authorization|secret/i;
// Bounded rows: a full multi-paragraph answer fits, a runaway tool output cannot write megabytes per line.
export const TEXT_LIMIT = 16000, DETAIL_LIMIT = 4000, PAGE_LIMIT = 5000;
const page = (value, fallback, min = 1, max = PAGE_LIMIT) => {
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= min ? Math.min(n, max) : fallback;
};
const term = value => typeof value === 'string' ? value.trim() : '';
const heading = meta => `# Skywing Session · ${meta.sessionTitle || meta.sessionId}\n\n${meta.startedAt} · ${meta.sessionId} · ${meta.routeMode}\n\n`;
function section({ at, kind, role, title, text, detail }) {
  const info = detail ? '\n\n' + JSON.stringify(detail, null, 2).replace(/^/gm, '    ') : '';
  return `## ${at} · ${kind} ${role || title}\n\n${text}${info}\n\n`;
}

// Never follow a substituted file (including a Windows junction or hard link).
function load(path) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1) throw Error('Invalid log file');
  const fd = openSync(path, 'r');
  try {
    const actual = fstatSync(fd);
    if (actual.ino !== stat.ino || actual.dev !== stat.dev) throw Error('Log changed');
    return readFileSync(fd, 'utf8');
  } finally { closeSync(fd); }
}
function parse(dir, id) {
  if (typeof id !== 'string' || !SAFE_ID.test(id)) throw Error('Invalid log ID');
  const raw = load(join(dir, id + '.jsonl'));
  const [first, ...lines] = raw.split('\n');
  const meta = JSON.parse(first);
  if (meta?.type !== 'meta' || meta.id !== id || typeof meta.startedAt !== 'string') throw Error('Invalid log metadata');
  const entries = [];
  for (const line of lines) {
    if (!line) continue;
    try {
      const entry = JSON.parse(line);
      if (typeof entry?.at === 'string' && typeof entry.kind === 'string') entries.push(entry);
    } catch { /* A torn last line does not invalidate the preceding history. */ }
  }
  return { meta, entries, bytes: Buffer.byteLength(raw), mdPath: join(dir, id + '.md') };
}
function* scan(dir) {
  let files;
  try { files = readdirSync(dir, { withFileTypes: true }); }
  catch (e) { if (e.code === 'ENOENT') return; throw e; }
  for (const file of files) {
    if (!file.isFile() || !file.name.endsWith('.jsonl')) continue;
    try { yield parse(dir, file.name.slice(0, -6)); } catch { /* unrelated or damaged file */ }
  }
}

export class SessionRecorder {
  #active;
  #config;
  #home;
  #secrets;
  #redact;
  constructor({ dshHome, getConfig, secrets = () => [], redact = text => text }) {
    this.#redact = redact;
    this.#home = dshHome;
    this.#config = getConfig;
    this.#secrets = secrets;
  }
  effectiveDir() { return resolveRecorderDir(this.#config()?.recorder?.dir, this.#home); }
  get activeSessionId() { return this.#active?.sessionId; }
  scrub(value, maxLen = 4000) {
    let text = String(value ?? '').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
    for (const secret of this.#secrets()) if (secret) text = text.replaceAll(secret, '[redacted]');
    return this.#redact(text.replace(/data:[^\s,]*;base64,[\w+/=]+|\b[A-Za-z0-9+/]{256,}={0,2}/gi, '[media]')
      .replace(/sk-[\w.-]+|Bearer\s+\S+|(?:password|token|api[_-]?key)["']?\s*[:=]\s*(?:"[^"]*"|'[^']*'|\S+)/gi, '[redacted]')
      ).slice(0, maxLen);
  }
  #clean(value, depth = 0) {
    if (typeof value === 'string') return this.scrub(value, DETAIL_LIMIT);
    if (value == null || typeof value !== 'object') return value;
    if (depth > 10 || ArrayBuffer.isView(value) || value instanceof ArrayBuffer || value.type === 'Buffer') return undefined;
    if (Array.isArray(value)) return value.map(v => this.#clean(v, depth + 1));
    return Object.fromEntries(Object.entries(value).filter(([key]) => !media.test(key)).map(([key, item]) =>
      [this.scrub(key), privateField.test(key) ? '[redacted]' : this.#clean(item, depth + 1)]));
  }
  configure() {
    try {
      const rec = this.#config()?.recorder;
      if (this.#active && (rec?.enabled === false || this.#active.dir !== resolveRecorderDir(rec?.dir, this.#home))) this.closeSession('Settings changed');
      return rec?.enabled !== false;
    } catch { return false; }
  }
  openSession({ sessionId, sessionTitle, routeMode } = {}) {
    this.closeSession('New session');
    if (!this.configure()) return;
    try {
      const dir = this.effectiveDir(), startedAt = new Date().toISOString();
      sessionId = this.scrub(sessionId || 'skywing');
      const prefix = sessionId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 36);
      const id = `${startedAt.slice(0, 19).replace('T', '_').replaceAll(':', '-')}_${prefix}_${randomBytes(3).toString('hex')}`;
      const meta = { type: 'meta', id, startedAt, sessionId, sessionTitle: this.scrub(sessionTitle), routeMode: this.scrub(routeMode) };
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      // Exclusive creation + retained descriptors prevent path substitution between appends.
      const log = { dir, id, sessionId, seq: 0 }, created = [];
      try {
        for (const [key, ext] of [['json', '.jsonl'], ['md', '.md']]) {
          log[key] = openSync(join(dir, id + ext), 'ax', 0o600);
          created.push(join(dir, id + ext));
        }
        writeFileSync(log.json, JSON.stringify(meta) + '\n');
        writeFileSync(log.md, heading(meta));
      } catch (e) {
        // Never leave a half-created pair behind; only files this attempt created exclusively are removed.
        for (const fd of [log.json, log.md]) if (fd != null) try { closeSync(fd); } catch { /* best effort */ }
        for (const path of created) try { unlinkSync(path); } catch { /* best effort */ }
        throw e;
      }
      this.#active = log;
      return id;
    } catch { /* Recording is optional: retry on the next event. */ }
  }
  #release() {
    const log = this.#active;
    this.#active = undefined;
    for (const fd of [log?.json, log?.md]) if (fd != null) try { closeSync(fd); } catch { /* best effort */ }
  }
  #append(entry) {
    const log = this.#active;
    if (!log) return;
    try {
      const row = { seq: log.seq + 1, at: new Date().toISOString(), kind: this.scrub(entry.kind || 'system'),
        role: this.scrub(entry.role), title: this.scrub(entry.title), text: this.scrub(entry.text, TEXT_LIMIT), detail: this.#clean(entry.detail) ?? null };
      writeFileSync(log.json, JSON.stringify(row) + '\n');
      log.seq++;
      writeFileSync(log.md, section(row));
    } catch { this.#release(); } // Retry on the next event, never interrupt voice or desktop work.
  }
  record(entry) {
    if (!this.configure()) return;
    if (!this.#active || (entry.sessionId && this.scrub(entry.sessionId) !== this.#active.sessionId)) this.openSession(entry);
    this.#append(entry);
  }
  closeSession(reason = 'Closed') {
    this.#append({ kind: 'system', title: 'Session ended', text: reason });
    this.#release();
  }
  list({ limit } = {}) {
    const dir = this.effectiveDir(), sessions = [];
    for (const { meta, entries, bytes, mdPath } of scan(dir)) {
      const { id, startedAt, sessionId, sessionTitle, routeMode } = meta;
      sessions.push({ id, startedAt, sessionId, sessionTitle, routeMode, updatedAt: entries.at(-1)?.at ?? startedAt, count: entries.length, bytes, mdPath });
    }
    sessions.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    return { dir, total: sessions.length, sessions: sessions.slice(0, page(limit, 100)) };
  }
  read(id, { offset, limit } = {}) {
    const { meta, entries, mdPath } = parse(this.effectiveDir(), id);
    offset = page(offset, 0, 0, Infinity);
    limit = page(limit, 500);
    return { id, meta, offset, limit, total: entries.length, entries: entries.slice(offset, offset + limit), mdPath };
  }
  readMarkdown(id) {
    const { meta, entries, mdPath } = parse(this.effectiveDir(), id);
    try {
      const md = load(mdPath);
      if (!md.startsWith(heading(meta))) throw Error('Invalid Markdown');
      return md;
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      return heading(meta) + entries.map(section).join('');
    }
  }
  search({ q, kind, sessionId, from, to, limit } = {}) {
    const dir = this.effectiveDir(), matches = [];
    let total = 0;
    limit = page(limit, 100);
    [q, kind, sessionId, from, to] = [term(q).toLowerCase(), term(kind), term(sessionId), term(from), term(to)];
    for (const { meta, entries } of scan(dir)) {
      if (sessionId && sessionId !== meta.sessionId) continue;
      const { id: logId, startedAt, sessionTitle } = meta;
      let added = 0;
      for (const entry of entries.reverse()) {
        const date = entry.at.slice(0, 10);
        if ((kind && entry.kind !== kind) || (from && date < from) || (to && date > to)) continue;
        if (q && ![entry.title, entry.text, sessionTitle, JSON.stringify(entry.detail)].some(v => String(v ?? '').toLowerCase().includes(q))) continue;
        total++;
        if (added++ < limit) matches.push({ logId, startedAt, sessionId: meta.sessionId, sessionTitle, entry });
      }
      matches.sort((a, b) => b.startedAt.localeCompare(a.startedAt) || b.logId.localeCompare(a.logId) || b.entry.at.localeCompare(a.entry.at) ||
        (b.entry.seq ?? 0) - (a.entry.seq ?? 0));
      if (matches.length > limit) matches.length = limit;
    }
    return { dir, total, truncated: total > matches.length, matches };
  }
}
