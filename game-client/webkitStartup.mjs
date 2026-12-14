/* global localStorage */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const playwright = createRequire(require.resolve('@playwright/mcp/package.json'));
if (process.argv.includes('--install')) {
  const cli = join(dirname(playwright.resolve('playwright-core/package.json')), 'cli.js');
  const result = spawnSync(process.execPath, [cli, 'install', '--with-deps', 'webkit'], { stdio: 'inherit' });
  assert.equal(result.status, 0);
}


await build({
  entryPoints: ['packages/server/src/wsServer.ts', 'packages/server/src/staticAssets.ts'],
  outdir: 'packages/server/dist',
  outExtension: { '.js': '.cjs' },
  bundle: true,
  platform: 'node',
  external: ['fastify', 'ws', 'pg', 'web-push', 'nodemailer'],
});
const { createMultiplayerServer } = require('../packages/server/dist/wsServer.cjs');
const { readAssetDir } = require('../packages/server/dist/staticAssets.cjs');
const server = createMultiplayerServer({
  registry: { ids: () => [], get: () => undefined },
  indexHtml: readFileSync('game-client/dist/served/player.html', 'utf8')
    .replace('<head>', '<head><meta name="void-game-server" content="same-origin">'),
  assets: readAssetDir('game-client/dist/served/assets'),
  httpRoutes: app => {
    app.get('/auth/status', async () => ({ enabled: false }));
    app.post('/telemetry', async (_, reply) => reply.code(204).send());
  },
});
const url = new URL(await server.listen()).origin.replace('ws:', 'http:');
try {
  const browser = await playwright('playwright-core').webkit.launch({
    executablePath: process.env.VOID_WEBKIT,
  });
  try {
    for (const language of ['ru', 'en']) {
      const page = await browser.newPage({
        viewport: { width: 414, height: 896 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
      });
      const errors = [];
      const locales = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('response', response => {
        if (response.url().includes('/assets/locale-')) locales.push(response.url());
        if (response.url().includes('/assets/game-') && !response.headers()['cache-control']?.includes('immutable'))
          errors.push('Uncached module ' + response.url());
        if (response.url().includes('/assets/') && !response.ok()) errors.push(response.url());
      });
      await page.goto(url + '/ready');
      await page.evaluate(id => localStorage.setItem('vd.locale', id), language);
      const response = await page.goto(url);
      assert.match(response.headers()['cache-control'], /no-store/);
      await page.locator('body:not(.app-starting):not(.app-booting) #cnew').waitFor();
      assert.equal(await page.locator('#startup-error').isVisible(), false);
      assert.equal(locales.length, 1);
      assert.ok(locales.pop().includes('/locale-' + language + '-'));
      await page.locator('#cnew').tap();
      await page.locator('#cnew').waitFor({ state: 'hidden' });
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally {
    await browser.close();
  }
} finally {
  await server.close();
}
