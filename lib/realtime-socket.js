import { Agent, request as httpsRequest } from 'node:https';
import { connect as tlsConnect } from 'node:tls';
import { request as httpRequest } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { isUtf8 } from 'node:buffer';

const LIMIT = 8 * 1024 * 1024;
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export function frame(opcode, data, masked = true, fin = true) {
  const payload = Buffer.from(data), n = payload.length;
  const offset = n < 126 ? 2 : n <= 65535 ? 4 : 10;
  const out = Buffer.allocUnsafe(offset + (masked ? 4 : 0) + n);
  out[0] = (fin ? 128 : 0) | opcode;
  out[1] = (masked ? 128 : 0) | (offset === 2 ? n : offset === 4 ? 126 : 127);
  if (offset === 4) out.writeUInt16BE(n, 2);
  if (offset === 10) out.writeBigUInt64BE(BigInt(n), 2);
  if (masked) {
    const key = randomBytes(4);
    key.copy(out, offset);
    for (let i = 0; i < n; i++) out[offset + 4 + i] = payload[i] ^ key[i % 4];
  } else payload.copy(out, offset);
  return out;
}

// Deliver control frames immediately, including in the middle of a fragmented message.
export function decoder(receive, masked = false) {
  let pending = Buffer.alloc(0), parts = [], kind = 0, size = 0, closed = false;
  function invalid() { throw new Error('Invalid WebSocket frame'); }
  return (chunk) => {
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    while (!closed && pending.length >= 2) {
      const a = pending[0], b = pending[1], fin = !!(a & 128), op = a & 15;
      let n = b & 127, start = n < 126 ? 2 : n === 126 ? 4 : 10;
      if ((a & 112) || !!(b & 128) !== masked || ![0, 1, 2, 8, 9, 10].includes(op)) invalid();
      if (op >= 8 && (!fin || n > 125)) invalid();
      if (pending.length < start) return;
      if (n === 126 && (n = pending.readUInt16BE(2)) < 126) invalid();
      if (start === 10 && (n = Number(pending.readBigUInt64BE(2))) < 65536) invalid();
      if (n > LIMIT || (op < 8 && size + n > LIMIT)) invalid();
      if (masked) start += 4;
      if (pending.length < start + n) return;
      let data = Buffer.from(pending.subarray(start, start + n));
      if (masked) for (let i = 0; i < n; i++) data[i] ^= pending[start - 4 + i % 4];
      pending = pending.subarray(start + n);
      if (op >= 8) {
        if (op === 8) {
          closed = true;
          if (n === 1 || !isUtf8(data.subarray(2))) invalid();
          if (n) {
            const code = data.readUInt16BE();
            if (code < 1000 || [1004, 1005, 1006].includes(code) || (code > 1014 && code < 3000) || code >= 5000) invalid();
          }
        }
        receive(op, data);
        continue;
      }
      if (!!op === !!kind || parts.length >= 4096) invalid();
      kind ||= op;
      size += n;
      parts.push(data);
      if (!fin) continue;
      data = Buffer.concat(parts, size);
      if (kind === 1 && !isUtf8(data)) invalid();
      receive(kind, data);
      parts = []; kind = size = 0;
    }
  };
}

export function proxyAddress(value) {
  const url = new URL(value);
  if (url.protocol !== 'http:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('Invalid HTTP proxy');
  return url;
}

export function tunnel(proxy, hostname, signal) {
  const url = proxyAddress(proxy);
  return new Promise((resolve, reject) => {
    const target = `${hostname}:443`;
    const req = httpRequest(url, { agent: false, method: 'CONNECT', path: target, headers: { Host: target }, signal });
    const timer = setTimeout(() => req.destroy(), 8000);
    const fail = () => { clearTimeout(timer); reject(new Error('HTTP CONNECT failed')); };
    req.once('error', fail);
    req.once('connect', (response, socket, head) => {
      clearTimeout(timer);
      if (response.statusCode !== 200 || head.length) { socket.destroy(); fail(); return; }
      resolve(socket);
    });
    req.end();
  });
}

// Do not use the host's global agent. Explicit tunnels are fail-closed; ws is loopback-only.
export async function connect(url, token, { signal, message, closed, proxy, google } = {}) {
  const endpoint = new URL(url);
  const secure = endpoint.protocol === 'wss:';
  if (!secure && !(endpoint.protocol === 'ws:' && endpoint.hostname === '127.0.0.1')) throw new Error('Invalid endpoint');
  let agent = false;
  if (proxy) {
    if (!secure) throw new Error('TLS required');
    const socket = await tunnel(proxy, endpoint.hostname, signal);
    if (signal?.aborted) { socket.destroy(); signal.throwIfAborted(); }
    agent = new Agent({ keepAlive: false });
    agent.createConnection = () => tlsConnect({ socket, servername: endpoint.hostname });
  }
  const key = randomBytes(16).toString('base64');
  const accept = createHash('sha1').update(key + GUID).digest('base64');
  return new Promise((resolve, reject) => {
    const req = (secure ? httpsRequest : httpRequest)({
      hostname: endpoint.hostname, port: endpoint.port || undefined, path: endpoint.pathname + endpoint.search,
      agent, signal, headers: { ...(google ? { 'x-goog-api-key': token } : { Authorization: `Bearer ${token}` }), Connection: 'Upgrade', Upgrade: 'websocket',
        'Sec-WebSocket-Key': key, 'Sec-WebSocket-Version': '13' },
    });
    const timeout = setTimeout(() => req.destroy(), 10000);
    const fail = (code) => {
      clearTimeout(timeout);
      reject(new Error(code ? `WebSocket HTTP ${code}` : 'WebSocket handshake failed'));
    };
    req.on('error', () => fail());
    req.on('response', res => { fail(res.statusCode); res.destroy(); });
    req.once('upgrade', (res, socket, head) => {
      clearTimeout(timeout);
      if (res.statusCode !== 101 || res.headers['sec-websocket-accept'] !== accept ||
          res.headers.upgrade?.toLowerCase() !== 'websocket' || !/\bupgrade\b/i.test(res.headers.connection) ||
          res.headers['sec-websocket-extensions'] || res.headers['sec-websocket-protocol']) {
        socket.destroy(); return fail();
      }
      let closing = false;
      function close(body = Buffer.from([3, 232])) {
        if (closing) return;
        closing = true;
        socket.end(frame(8, body));
        socket.setTimeout(1000, () => socket.destroy());
      }
      const parse = decoder((op, data) => {
        if (closing) return;
        if (op === 8) close(data);
        else if (op === 9) socket.write(frame(10, data));
        else if (op === 1 || op === 2) message?.(data);
      });
      const read = bytes => { try { parse(bytes); } catch { close(Buffer.from([3, 234])); } };
      socket.on('error', () => socket.destroy());
      socket.once('close', () => closed?.());
      socket.on('data', read);
      function sendFrame(opcode, data) {
        if (closing || !socket.writable || socket.writableLength > LIMIT) throw new Error('WebSocket unavailable');
        socket.write(frame(opcode, data));
      }
      resolve({ close, send: event => sendFrame(1, JSON.stringify(event)), sendBinary: buffer => sendFrame(2, buffer) });
      if (head.length) read(head);
    });
    req.end();
  });
}
