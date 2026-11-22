import { expect, it } from 'vitest';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { LOCALE_SOURCES } from '../localization/bundles';
import { withEdgeLogging } from './security/edge-logging.mjs';

// The Caddy image builds from deploy/caddy alone. Regenerate its tiny catalogue
// from the game's translations with: pnpm exec vitest run deploy/caddy-hsts.test.mjs -u
it('ships the game translations for every edge waiting page', async () => {
  const copy = Object.fromEntries(Object.entries(LOCALE_SOURCES).map(([lang, messages]) => [lang, {
    'startup.server.unavailable': messages['startup.server.unavailable'],
    'startup.server.retrying': messages['startup.server.retrying'],
  }]));
  await expect(JSON.stringify(copy, null, 2) + '\n').toMatchFileSnapshot(
    fileURLToPath(new URL('./caddy/server-wait.json', import.meta.url)),
  );
});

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
  for (const asset of ['server-wait.html', 'server-wait.json']) {
    writeFileSync(join(dir, asset), readFileSync(new URL('./caddy/' + asset, import.meta.url)));
  }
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
    for (const [lang, messages] of Object.entries(LOCALE_SOURCES)) {
      const translated = await fetch(base + '/', { headers: { accept: 'text/html', 'accept-language': lang + '-XX,en;q=0.8' } });
      const document = await translated.text();
      expect(translated.status).toBe(503);
      expect(document).toContain('<html lang="' + lang + '">');
      expect(document).toContain(messages['startup.server.unavailable']);
    }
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
