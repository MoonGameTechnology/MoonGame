import { setInterval, clearInterval } from 'node:timers';
import { createServer } from 'node:http';
import { chmodSync, lstatSync, readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import {
  openCases,
  ownCases,
  submit,
  pending,
  acknowledge,
  reasons,
  queue,
  details,
  transition,
  states,
  expire,
  refuse,
  Refusal,
} from './cases.mjs';
import { login, identity, logout } from './identity.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const bounded = (s, n) => typeof s === 'string' && s.length > 0 && s.length <= n;
const pageOffset = (n) =>
  Number.isSafeInteger(n) && n >= 0 && n <= 100000 ? n : refuse(400, 'E_BAD_REQUEST');
function output(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(JSON.stringify(data));
}
async function body(req) {
  if (req.headers['content-type'] !== 'application/json') refuse(415, 'E_BAD_REQUEST');
  let bytes = 0;
  const chunks = [];
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 8192) refuse(413, 'E_BAD_REQUEST');
    chunks.push(chunk);
  }
  let parsed;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    refuse(400, 'E_BAD_REQUEST');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) refuse(400, 'E_BAD_REQUEST');
  return parsed;
}
function intake(db, path, data) {
  if (path === '/pending') return { actions: pending(db) };
  if (
    path === '/ack' &&
    Array.isArray(data.ids) &&
    data.ids.length <= 25 &&
    data.ids.every(
      (item) =>
        item &&
        uuid.test(item.id) &&
        ['warning', 'mute1h', 'mute24h', 'withdrawn'].includes(item.measure),
    )
  ) {
    acknowledge(db, data.ids);
    return { ok: true };
  }
  if (!bounded(data.reporter, 128)) refuse(400, 'E_BAD_REQUEST');
  if (path === '/mine') return { reports: ownCases(db, data.reporter, pageOffset(data.offset)) };
  if (path !== '/submit') refuse(404, 'E_NOT_FOUND');
  if (
    !bounded(data.target, 128) ||
    !bounded(data.match, 128) ||
    !bounded(data.nick, 80) ||
    !uuid.test(data.request) ||
    !/^[a-f0-9]{64}$/.test(data.fingerprint) ||
    !reasons.includes(data.reason) ||
    typeof data.detail !== 'string' ||
    data.detail.length > 600 ||
    (!data.detail.trim() && !data.evidence)
  )
    refuse(400, 'E_BAD_REQUEST');
  if (
    data.evidence &&
    (!bounded(data.evidence.id, 160) ||
      !bounded(data.evidence.text, 240) ||
      !['session', 'coalition', 'dm'].includes(data.evidence.channel) ||
      !Number.isFinite(data.evidence.at))
  )
    refuse(400, 'E_BAD_REQUEST');
  return submit(db, data);
}
const assets = new Map([
  ['/', ['console.html', 'text/html; charset=utf-8']],
  ['/console.js', ['console.js', 'text/javascript']],
  ['/console.css', ['console.css', 'text/css']],
]);
function web(db) {
  let attempts = 0,
    windowStart = 0;
  return async (req, res, path) => {
    if (req.method === 'GET' && assets.has(path)) {
      const [file, type] = assets.get(path);
      res.writeHead(200, {
        'Content-Type': type,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy':
          "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      });
      res.end(readFileSync(new URL(file, import.meta.url)));
      return;
    }
    if (req.method !== 'POST') refuse(404, 'E_NOT_FOUND');
    const data = await body(req);
    if (path === '/login') {
      const now = Date.now();
      if (now - windowStart >= 60_000) {
        attempts = 0;
        windowStart = now;
      }
      if (attempts >= 20) refuse(429, 'E_RATE_LIMIT');
      attempts++;
      const token = login(db, data, now);
      attempts--;
      return { token };
    }
    const staff = identity(db, req.headers.authorization);
    if (path === '/logout') {
      logout(db, req.headers.authorization);
      return { ok: true };
    }
    if (path === '/queue' && states.includes(data.state))
      return { reports: queue(db, staff, data.state, pageOffset(data.offset)) };
    if (!uuid.test(data.id)) refuse(400, 'E_BAD_REQUEST');
    if (path === '/case') return details(db, staff, data.id);
    if (
      path === '/act' &&
      ['claim', 'upheld', 'dismissed', 'release', 'overturn', 'take-review'].includes(
        data.action,
      ) &&
      Number.isSafeInteger(data.version)
    ) {
      const note = typeof data.note === 'string' ? data.note.trim() : '';
      if (
        ['upheld', 'dismissed', 'overturn'].includes(data.action)
          ? !bounded(note, 500)
          : note !== ''
      )
        refuse(400, 'E_BAD_REQUEST');
      return transition(
        db,
        staff,
        data.id,
        data.version,
        data.action,
        note,
        data.measure ?? 'none',
      );
    }
    refuse(404, 'E_NOT_FOUND');
  };
}
function server(handle) {
  const http = createServer(
    { requestTimeout: 5000, headersTimeout: 5000, maxHeaderSize: 8192 },
    async (req, res) => {
      try {
        const result = await handle(req, res, req.url);
        if (!res.writableEnded) output(res, 200, result);
      } catch (e) {
        if (!res.writableEnded)
          output(res, e instanceof Refusal ? e.status : 503, {
            error: e instanceof Refusal ? e.message : 'E_UNAVAILABLE',
          });
      }
    },
  );
  http.timeout = 8000;
  http.keepAliveTimeout = 2000;
  return http;
}
const listen = (server, ...args) =>
  new Promise((ok, fail) => {
    server.once('error', fail);
    server.listen(...args, () => {
      server.off('error', fail);
      ok();
    });
  });
export async function start({ file, socket, port, host }) {
  const db = openCases(file);
  expire(db);
  const old = lstatSync(socket, { throwIfNoEntry: false });
  if (old) {
    if (!old.isSocket()) throw Error('E_INTAKE_PATH');
    unlinkSync(socket);
  }
  const game = server(async (req, _res, path) => {
    if (req.method !== 'POST') refuse(404, 'E_NOT_FOUND');
    return intake(db, path, await body(req));
  });
  const staff = server(web(db));
  await listen(game, socket);
  chmodSync(socket, 0o600);
  await listen(staff, port, host);
  const sweep = setInterval(() => expire(db), 15 * 60_000);
  sweep.unref();
  const close = async () => {
    clearInterval(sweep);
    await Promise.all([staff, game].map((s) => new Promise((done) => s.close(done))));
    db.close();
  };
  return { port: staff.address().port, close };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.umask(0o077);
  const svc = await start({
    file: '/app/report-data/cases.sqlite',
    socket: '/app/report-intake/game.sock',
    port: 8798,
    host: '0.0.0.0',
  });
  process.once('SIGTERM', () => void svc.close());
}
