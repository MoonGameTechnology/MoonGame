import { expect, it } from 'vitest';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { withEdgeLogging } from './security/edge-logging.mjs';

it.skipIf(!process.env.CADDY_BIN)('replaces upstream HSTS with one proxy policy, including proxy-generated responses', async () => {
  let available = true;
  const upstream = createServer((_req, res) => {
    res.setHeader('Strict-Transport-Security', 'max-age=60');
    if (!available) res.statusCode = 503;
    res.end('ok');
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const slot = createServer();
  slot.listen(0, '127.0.0.1');
  await once(slot, 'listening');
  const port = slot.address().port;
  await new Promise((resolve) => slot.close(resolve));
  const dir = mkdtempSync(join(tmpdir(), 'caddy-hsts-'));
  const file = join(dir, 'Caddyfile');
  const source = readFileSync(new URL('./Caddyfile', import.meta.url), 'utf8');
  writeFileSync(join(dir, 'server-wait.html'), readFileSync(new URL('./caddy/server-wait.html', import.meta.url)));
  writeFileSync(file, withEdgeLogging(source
    .replace('reverse_proxy server:8788', `reverse_proxy 127.0.0.1:${upstream.address().port}`)
    .replace('log default {', 'admin off\n\tlog default {'), join(dir, 'access.log')).replace('/usr/share/moongame', dir));
  const child = spawn(process.env.CADDY_BIN, ['run', '--config', file], {
    env: { ...process.env, DOMAIN: `http://127.0.0.1:${port}` },
    stdio: 'ignore',
  });
  try {
    let response;
    for (let n = 0; n < 50; n++) {
      try {
        response = await fetch(`http://127.0.0.1:${port}/health`);
        break;
      } catch { await new Promise((resolve) => setTimeout(resolve, 50)); }
    }
    expect(response?.status).toBe(200);
    expect(response.headers.get('strict-transport-security')).toBe('max-age=31536000; includeSubDomains');
    const blocked = await fetch(`http://127.0.0.1:${port}/metrics`);
    expect(blocked.status).toBe(404);
    expect(blocked.headers.get('strict-transport-security')).toBe('max-age=31536000; includeSubDomains');
    available = false;
    const html = { headers: { accept: 'text/html' } };
    const base = `http://127.0.0.1:${port}`;
    const wait = await fetch(base + '/game/123?slot=2', html);
    expect(wait.status).toBe(503);
    expect(wait.headers.get('cache-control')).toBe('no-store');
    expect(await wait.text()).toContain('<meta http-equiv="refresh" content="10">');
    expect(await (await fetch(base + '/ready', html)).text()).toBe('ok');
    expect(await (await fetch(base + '/auth/status', html)).text()).toBe('ok');
    available = true;
    expect(await (await fetch(base + '/game/123?slot=2', html)).text()).toBe('ok');
    await new Promise((resolve) => upstream.close(resolve));
    const down = await fetch(base + '/', html);
    expect(down.status).toBe(502);
    expect(await down.text()).toContain('Сервер недоступен');
    expect((await fetch(base + '/ready')).status).toBe(502);
  } finally {
    child.kill();
    await once(child, 'exit');
    if (upstream.listening) await new Promise((resolve) => upstream.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
}, 10_000);
