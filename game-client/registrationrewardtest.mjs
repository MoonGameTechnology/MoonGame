#!/usr/bin/env node
/* global localStorage, document */
/** Actual registration → hub → award, on the playable host. Run after pnpm run build:game. */
import assert from 'node:assert/strict';
import { testMailbox } from '../scripts/testMailbox.mjs';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { launchBrowser, waitForApp, withDiagnostics } from './harnessKit.mjs';
import { bundleNetserver } from './bundle-netserver.mjs';

// Медаль «Вклад» III за регистрацию платит и сама (с 2026-10-30 `medals.sovereignsOnly` пуст,
// `docs/meta-economy.md`): в профиле — опыт квитанции плюс опыт третьей степени медали.
const MEDAL_XP = JSON.parse(readFileSync('data/metaEconomy.json', 'utf8')).medals.contributionIII.xp;

async function closeDocument(page, touch) {
  const dialog = page.locator('dialog:modal');
  const close = dialog.getByRole('button');
  if (touch) {
    const { width, height } = page.viewportSize();
    const button = await close.boundingBox();
    const body = dialog.locator('.legal-body');
    const text = await body.boundingBox();
    assert(
      button && button.x >= 0 && button.y >= 0 &&
        button.x + button.width <= width && button.y + button.height <= height,
      'Close is fully on screen at opening',
    );
    assert(text && text.y >= 0 && text.y + text.height <= button.y, 'text fits above Close');
    assert.equal(await body.evaluate(el => el.scrollTop), 0);
    const session = await page.context().newCDPSession(page);
    await body.evaluate(el => {
      el.addEventListener('scrollend', () => { el.dataset.swipeEnded = 'true'; }, { once: true });
    });
    const x = text.x + text.width / 2;
    for (let step = 0; step <= 6; step++) {
      const y = text.y + text.height * (.8 - step * .1);
      await session.send('Input.dispatchTouchEvent', {
        type: step === 0 ? 'touchStart' : 'touchMove',
        touchPoints: [{ x, y }],
      });
    }
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await session.detach();
    await dialog.locator('.legal-body[data-swipe-ended]').waitFor({ timeout: 5000 });
    assert(await body.evaluate(el => el.scrollTop > 0), 'a finger swipe scrolls the document');
    assert.deepEqual(await close.boundingBox(), button, 'Close stays in place during a swipe');
    // Tap the screen coordinates: a locator click can scroll an unreachable control into view.
    await page.touchscreen.tap(button.x + button.width / 2, button.y + button.height / 2);
  } else {
    await close.click();
  }
  await dialog.waitFor({ state: 'hidden' });
}

await bundleNetserver();
const picker = createServer();
await new Promise((resolve) => picker.listen(0, '127.0.0.1', resolve));
const port = picker.address().port;
await new Promise((resolve) => picker.close(resolve));
const base = `http://127.0.0.1:${port}`;
const mailbox = await testMailbox();
const env = {
  ...process.env, ...mailbox.env,
  PORT: String(port),
  HOST: '127.0.0.1',
  PROD: '0',
  PUBLIC_RELEASE: '1',
  AUTH_JWT_SECRET: randomBytes(32).toString('hex'),
  ALLOWED_ORIGINS: base,
  AUTH_RATE_MAX: '200',
  MATCHES: '1',
};
delete env.DATABASE_URL;
const server = spawn(process.execPath, ['packages/server/dist/proto-server.mjs'], {
  env,
  stdio: ['ignore', 'pipe', 'pipe'],
});
process.on('exit', () => server.kill());
let log = '';
await new Promise((resolve, reject) => {
  const timeout = setTimeout(() => {
    server.kill();
    reject(new Error(`host startup failed: ${log}`));
  }, 45_000);
  const read = (chunk) => {
    log = (log + chunk).slice(-15_000);
    if (/game\s*:\s*http:/.test(log)) {
      clearTimeout(timeout);
      resolve();
    }
  };
  server.stdout.on('data', read);
  server.stderr.on('data', read);
  server.on('exit', (code) => {
    clearTimeout(timeout);
    reject(new Error(`host exited ${code}: ${log}`));
  });
});
const browser = await launchBrowser();
mkdirSync('.playwright-mcp', { recursive: true });
const results = [];
try {
  for (const [locale, width, height] of [
    ['ru', 1366, 900],
    ['en', 360, 720],
  ]) {
    for (const action of ['accept', 'equip']) {
      const context = await browser.newContext({
        viewport: { width, height },
        isMobile: width < 600,
        hasTouch: width < 600,
      });
      const page = await context.newPage();
      page.setDefaultTimeout(20_000);
      const errors = [];
      const storeBuild = action === 'accept';
      const telemetryRequests = [];
      if (storeBuild) {
        await page.addInitScript(() => { globalThis.__BUILD__ = { channel: 'rustore', privacyUrl: 'privacy.html' }; });
        const policy = 'Synthetic policy for the release drill\n'.repeat(50);
        await page.route(base + '/privacy.html', route => route.fulfill({ contentType: 'text/html', body: `<pre>${policy}</pre>` }));
        page.on('request', request => { if (new URL(request.url()).pathname === '/telemetry') telemetryRequests.push(request.method()); });
      }
      page.on('pageerror', (error) => errors.push(error.message));
      await page.addInitScript((lang) => localStorage.setItem('vd.locale', lang), locale);
      await withDiagnostics(page, `registration-reward-${locale}-${action}`, async () => {
        await page.goto(base);
        await waitForApp(page);
        await page.click('#cnew');
        const login = `Welcome${locale}${action}`;
        const password = randomBytes(24).toString('base64url');
        assert.equal(await page.locator('#crnick').count(), 0);
        await page.fill('#crmail', login + '@example.test');
        await page.fill('#crpass', password);
        await page.fill('#crpass2', password);
        assert.equal(await page.isChecked('#cr-accept'), false);
        await page.click('#crgo');
        await page.waitForFunction(() => document.activeElement?.id === 'cr-accept');
        for (const id of ['legal-terms', 'legal-rules']) {
          await page.click(`#cregister a[href="#${id}"]`);
          const body = page.locator(`#${id}:modal .legal-body`);
          assert.equal(await body.getAttribute('lang'), locale);
          const file = id === 'legal-terms' ? 'terms' : 'community';
          assert.equal((await body.innerText()).trim(), readFileSync(`localization/legal/${file}-${locale}.txt`, 'utf8').trim());
          await closeDocument(page, width < 600);
        }
        assert.equal(await page.isChecked('#cr-accept'), false);
        if (storeBuild) {
          await page.click('#cr-privacy');
          await page.locator('dialog:modal').getByText('Synthetic policy for the release drill').waitFor();
          await closeDocument(page, width < 600);
        }
        await page.check('#cr-accept');
        assert.equal(await page.isChecked('#cr-age'), false);
        await page.click('#crgo');
        await page.waitForFunction(() => document.activeElement?.id === 'cr-age');
        await page.check('#cr-age');
        const codeResponse = page.waitForResponse(r => r.url() === base + '/auth/registration/code');
        await page.click('#crsend');
        assert.equal((await codeResponse).status(), 200);
        const wire = mailbox.delivered.at(-1);
        const body = wire.split(/\n\n/).slice(1).join('\n\n');
        const text = /Content-Transfer-Encoding: base64/i.test(wire) ? Buffer.from(body, 'base64').toString() : body;
        const code = text.match(/^([0-9]{6})/m)?.[1];
        assert(code, 'confirmation code delivered over SMTP');
        await page.fill('#crcode', code);
        const registration = page.waitForResponse(
          (r) => r.url() === base + '/auth/register' && r.request().method() === 'POST',
        );
        await page.click('#crgo');
        const picker = page.locator('dialog.commander-setup:modal');
        await picker.locator('label').filter({ has: page.locator('input[value="7"]') }).click();
        await picker.locator('[name=login]').fill(login + '7');
        await page.screenshot({path: `.playwright-mcp/commander-setup-${locale}.png`});
        await picker.locator('[type=submit]').click();
        const response = await registration;
        assert.equal(response.status(), 201);
        const account = await response.json();
        const headers = { authorization: `Bearer ${account.token}` };
        const profile = async () => (await fetch(base + '/profiles', { headers })).json();
        assert.equal(account.login, login + '7');
        assert.equal((await profile()).portrait, 7);
        const receipt = async () =>
          (await fetch(base + '/profiles/rewards/registration', { headers })).json();
        // Remember-me (AC-0.2): a reload renews the stored session and lands in the hub
        // without the password being typed again.
        const signBackIn = async () => {
          await page.locator('#hub').waitFor({ state: 'visible' });
          assert.equal(await page.locator('#cwpass').isVisible(), false, 'no password after reload');
        };
        const dialog = page.locator('#registration-reward');
        await dialog.waitFor({ state: 'visible' });
        assert.equal(await page.locator('#hub').isVisible(), true);
        assert.match(
          await dialog.innerText(),
          locale === 'ru' ? /Поздравляем! 🎉/ : /Congratulations! 🎉/,
        );
        assert.match(await dialog.locator('.rw-grade').innerText(), /III/);
        const xp = (await receipt()).reward.xp;
        assert.equal(xp, 25);
        assert.match(await dialog.locator('.rw-xp').innerText(), /\+25/);
        // Медаль оплачивает свой запрос (окно наград медалей), и он может прийти раньше или позже.
        assert([xp, xp + MEDAL_XP].includes((await profile()).xp), 'the welcome award credits its XP once');
        await dialog.locator('img').evaluate((img) => img.decode());
        assert.equal(await dialog.locator('img').evaluate((img) => img.naturalWidth > 0), true);
        const fits = await dialog.evaluate((el) => {
          const box = el.getBoundingClientRect();
          return (
            el.scrollWidth <= el.clientWidth + 1 &&
            box.left >= 0 &&
            box.right <= document.documentElement.clientWidth + 1
          );
        });
        assert.equal(fits, true, 'modal fits the viewport without horizontal overflow');
        assert.equal(
          await page.evaluate(() => document.activeElement?.getAttribute('data-reward')),
          'accept',
        );
        await page.keyboard.press('Tab');
        assert.equal(
          await page.evaluate(() => document.activeElement?.getAttribute('data-reward')),
          'equip',
        );
        await page.screenshot({
          path: `.playwright-mcp/registration-reward-${locale}-${action}.png`,
        });

        // Closing is not acceptance; a reload restores the pending award with no extra XP.
        await dialog.locator('[data-reward="later"]').click();
        // Medal rewards: the window waits for the welcome award, then lists what the medal
        // paid. «За вклад в развитие» pays all three since 2026-10-30 (`docs/meta-economy.md`).
        const medals = page.locator('#medal-rewards');
        await medals.waitFor({ state: 'visible' });
        const paid = await medals.innerText();
        assert.match(paid, /\+5000 ◆/);
        assert.match(paid, /\+20 ⌖/);
        assert.match(paid, new RegExp(`\\+${MEDAL_XP} `));
        assert.equal(
          (await (await fetch(base + '/meta-economy/me', { headers })).json()).sovereigns,
          5000,
        );
        await page.screenshot({ path: `.playwright-mcp/medal-rewards-${locale}-${action}.png` });
        await medals.locator('[data-mreward="ok"]').click();
        await medals.waitFor({ state: 'hidden' });
        assert.equal((await receipt()).reward.accepted, false);
        await page.reload();
        await waitForApp(page);
        await signBackIn();
        await dialog.waitFor({ state: 'visible' });
        assert.equal((await profile()).xp, xp + MEDAL_XP);

        // The server commits, but the browser loses the response: retry must not pay/equip twice.
        const lostResponse = locale === 'en' && action === 'equip';
        const acceptRoute = '**/profiles/rewards/registration/accept';
        if (lostResponse)
          await page.route(acceptRoute, async (route) => {
            await route.fetch();
            await route.fulfill({
              status: 503,
              contentType: 'application/json',
              body: '{"error":"E_TEST_RESPONSE_LOST"}',
            });
          });
        await dialog.locator(`[data-reward="${action}"]`).click();
        if (lostResponse) {
          await dialog
            .locator('.rw-notice')
            .filter({ hasText: /Could not save/ })
            .waitFor();
          assert.equal((await receipt()).reward.accepted, true);
          await page.unroute(acceptRoute);
          await dialog.locator(`[data-reward="${action}"]`).click();
        }
        await dialog.waitFor({ state: 'hidden' });
        const saved = await profile();
        assert.equal(saved.xp, xp + MEDAL_XP);
        assert.equal(saved.progress.registered, 1);
        assert.equal(
          saved.slots.filter((id) => id === 'contribution').length,
          action === 'equip' ? 1 : 0,
        );
        const checked = page.waitForResponse(
          (r) => r.url() === base + '/profiles/rewards/registration',
        );
        await page.reload();
        await waitForApp(page);
        await signBackIn();
        await checked;
        assert.equal(
          await dialog.isVisible(),
          false,
          'accepted award stays dismissed after reload',
        );

        await page.click('#hubav');
        await page.locator('#profile.show').waitFor();
        await page.click('[data-pstab="medals"]');
        const medal = page.locator('[data-medal="contribution"]');
        await medal.waitFor();
        await page.waitForFunction(
          () => !document.querySelector('[data-medal="contribution"]')?.disabled,
        );
        assert.match(await medal.innerText(), /III/);
        assert.equal(await medal.isEnabled(), true, 'medal remains in the profile collection');
        if (storeBuild) {
          assert.equal(await page.evaluate(() => localStorage.getItem('void.telemetry.install')), null);
          assert.deepEqual(telemetryRequests, []);
        }
        assert.deepEqual(errors, []);
        results.push({
          locale,
          width,
          action,
          xp,
          degree: 'III',
          reload: true,
          responseLossRetried: lostResponse,
          errors,
        });
      });
      await context.close();
    }
  }
  writeFileSync(
    '.playwright-mcp/registration-reward-results.json',
    JSON.stringify(results, null, 2),
  );
  console.log(JSON.stringify(results, null, 2));
} finally {
  await browser.close();
  server.kill();
  await mailbox.close();
}
