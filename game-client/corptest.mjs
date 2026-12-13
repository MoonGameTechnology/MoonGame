#!/usr/bin/env node
/* global localStorage, document */
/** Real playable host + the hub «Корпорация» tab (CORP-3): auth, creation, construction and reload. */
import { testRegistrationMail } from '../scripts/testRegistrationMail.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { launchBrowser, waitForApp, withDiagnostics } from './harnessKit.mjs';
import { bundleNetserver } from './bundle-netserver.mjs';

const names = JSON.parse(readFileSync('data/corpNames.json', 'utf8'));
const allowedNames = new Set(names.prefixes.flatMap(prefix => names.nouns.map(noun => `${prefix} ${noun}`)));
const buildingCount = JSON.parse(readFileSync('data/corpBuildings.json', 'utf8')).buildings.length;
const identityOnly = process.argv.includes('--identity-only');

// Run after pnpm run build:game. Bind only loopback with disposable accounts/storage.
// Only the disposable smoke host starts its accounts at level 10. Premium and Founder
// still have to be bought from the live store with the welcome medal's Sovereigns.
const registration = 'const onRegistered = async (accountId: string) => {';
const binary = await bundleNetserver({
  serverOutfile: `packages/server/dist/corp-smoke-${process.pid}.mjs`,
  plugins: [{
    name: 'corp-smoke-commander-xp',
    setup(build) {
      build.onLoad({ filter: /[/\\]game-client[/\\]netserver\.ts$/ }, (args) => {
        const source = readFileSync(args.path, 'utf8');
        assert.equal(source.split(registration).length, 2);
        return { loader: 'ts', resolveDir: dirname(args.path), contents: source.replace(registration,
          registration + '\nawait commanderStore.creditMatch("smoke-" + accountId, [{ accountId, xp: 2700 }]);') };
      });
    },
  }],
});
const portPicker = createServer();
await new Promise((resolve) => portPicker.listen(0, '127.0.0.1', resolve));
const port = portPicker.address().port;
await new Promise((resolve) => portPicker.close(resolve));
const base = `http://127.0.0.1:${port}`;
const env = { ...process.env, PORT: String(port), HOST: '127.0.0.1', PROD: '0',
  AUTH_JWT_SECRET: randomBytes(32).toString('hex'), ALLOWED_ORIGINS: base, MATCHES: '1' };
delete env.DATABASE_URL;
const inbox = await testRegistrationMail();
Object.assign(env, inbox.env);
const server = spawn(process.execPath, [binary], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
process.on('exit', () => { server.kill(); rmSync(binary, { force: true }); });
await new Promise((resolve, reject) => {
  const timeout = setTimeout(() => { server.kill(); reject(new Error(`host startup failed: ${log}`)); }, 45_000);
  const read = (chunk) => {
    log = (log + chunk).slice(-15_000);
    if (/game\s*:\s*http:/.test(log)) { clearTimeout(timeout); resolve(); }
  };
  server.stdout.on('data', read);
  server.stderr.on('data', read);
  server.on('exit', (code) => { clearTimeout(timeout); reject(new Error(`host exited ${code}: ${log}`)); });
});
const browser = await launchBrowser();
mkdirSync('.playwright-mcp', { recursive: true });
try {
  for (const [locale, width, height, visitor] of [['ru', 1280, 900], ['en', 390, 844], ['ru', 360, 800, true]]) {
    const login = visitor ? 'Navigator' : `Builder${locale}`;
    const password = randomBytes(24).toString('base64url');
    const registered = await fetch(`${base}/auth/register`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...await inbox.verification(base), ageConfirmed: true, login, password }),
    });
    assert.equal(registered.status, 201);
    const { token } = await registered.json();
    const context = await browser.newContext({ viewport: { width, height }, isMobile: width < 600, hasTouch: width < 600 });
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.addInitScript((lang) => localStorage.setItem('vd.locale', lang), locale);
    await withDiagnostics(page, `corporation-${locale}`, async () => {
      await page.goto(base);
      await waitForApp(page);
      const signIn = async () => {
        if (await page.locator('#hub').isVisible()) return;
        await page.locator('#cwpass').waitFor({ state: 'visible' });
        if (!(await page.locator('#cwnick').isVisible())) await page.click('#clogin');
        await page.fill('#cwnick', login);
        await page.fill('#cwpass', password);
        await page.click('#cwgo');
        await page.locator('#hub').waitFor({ state: 'visible' });
      };
      await signIn();
      // New accounts acknowledge their welcome award before navigating the hub.
      await page.locator('#registration-reward[open]').waitFor();
      await page.click('#registration-reward [data-reward="accept"]');
      await page.locator('#registration-reward').waitFor({ state: 'hidden' });
      // Then the medal reward window: the welcome medal pays its Sovereigns.
      await page.locator('#medal-rewards[open]').waitFor();
      await page.click('#medal-rewards [data-mreward="ok"]');
      await page.locator('#medal-rewards').waitFor({ state: 'hidden' });
      const openTab = async () => {
        await page.click('[data-hub="corp"]');
        if (await page.locator('#intro .in-ok').isVisible()) await page.click('#intro .in-ok');
      };
      await openTab();
      await page.locator('#hp-corp .cb-rlist, #hp-corp .cb-card .cb-note').first().waitFor();
      if (visitor) {
        const rows = page.locator('#hp-corp .cb-rlist [data-corpact="inspect"]');
        const action = id => page.locator(`#profile [data-public-act="${id}"]`);
        assert.equal(await rows.count(), 2);
        const first = await rows.first().getAttribute('data-corparg');
        const query = page.locator('#hp-corp [data-corpquery]');
        const name = await rows.first().locator('b').textContent();
        await query.fill(name);
        await rows.first().click();
        await page.locator('#profile .pf-letter img').waitFor();
        await page.waitForFunction(() => document.querySelector('#profile .pf-corp-stats .pf-cell:last-child b')?.textContent === '0');
        assert.match(await page.locator('#profile .pf-terms').innerText(), /19–22/);
        await page.screenshot({ path: '.playwright-mcp/corporation-visitor.png' });
        await action('apply').click();
        const pinned = page.locator('#hp-corp .cb-pending');
        await pinned.waitFor();
        assert.equal(await pinned.getAttribute('data-corparg'), first);
        assert.equal(await query.inputValue(), name);
        assert.equal(await rows.first().isVisible(), false);
        await query.clear();
        await query.blur();
        await rows.first().waitFor();
        assert.equal(await rows.count(), 1);
        await page.screenshot({ path: '.playwright-mcp/corporation-pending.png' });
        await rows.first().click();
        await action('mine').waitFor();
        assert.equal(await action('apply').count(), 0);
        await action('mine').click();
        await action('ask').click();
        await action('back').click();
        await action('ask').click();
        await action('cancel').click();
        await pinned.waitFor({ state: 'detached' });
        assert.equal(await rows.count(), 2);
        assert.deepEqual(errors, []);
        console.log('PASS public profile → apply → browse another corporation → confirm withdrawal');
        return;
      }
      const create = page.locator('#hp-corp [data-corpact="create"]');
      assert.equal(await create.count(), 0, 'without premium the create control is absent');
      for (const offerId of ['premium_30', 'founder_30']) {
        const bought = await fetch(`${base}/meta-economy/store/buy`, {
          method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ offerId, requestId: 'smoke-' + offerId }),
        });
        assert.equal(bought.status, 200);
        await page.click('[data-hub="home"]');
        await openTab();
        await create.waitFor();
        if (offerId === 'premium_30') {
          assert.ok(await create.isDisabled(), 'the Founder add-on is also required');
          assert.ok(await page.locator('#corp-founding-reason-hub').isVisible());
        }
      }
      await page.locator('#hp-corp [data-ce-part="mark"][data-corpdraft="falcon"]').waitFor();
      assert.equal(await page.locator('#corp-hub-name').count(), 0, 'creation has no free-text name');
      assert.equal(await page.locator('#hp-corp [data-corpdraft]').count(), 27);
      await page.locator('#hp-corp [data-corpdraft="wolf"]').focus();
      await page.keyboard.press('Enter');
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-corpdraft')), 'wolf');
      await page.screenshot({ path: `.playwright-mcp/corporation-${locale}-identity-create.png` });
      await page.click('#hp-corp [data-corpact="create"]');
      await page.locator('#hp-corp .cb-id h2').waitFor();
      const corporationName = (await page.locator('#hp-corp .cb-id h2').textContent()).trim();
      assert.ok(allowedNames.has(corporationName), 'name comes from the server catalogue');
      await page.locator('#hp-corp .cb-head [data-corp-emblem="wolf"]').waitFor();
      await page.click('#hp-corp [data-corpjump="settings"]');
      await page.locator('#hp-corp .cb-settings').waitFor();
      await page.screenshot({ path: `.playwright-mcp/corporation-${locale}-settings.png` });
      await page.click('#hp-corp [data-corphub="emblem"]');
      await page.locator('#corp-sheet.open').waitFor();
      assert.equal(await page.locator('#corp-sheet [data-corpact="emblem"]').count(), 27);
      assert.equal(await page.locator('#corp-sheet .cb-emblem-choice.locked').count(), 15);
      assert.equal(await page.locator('#corp-sheet [data-ce-part="mark"][data-corparg="wolf"]').getAttribute('aria-pressed'), 'true');
      await page.waitForFunction(() => document.querySelector('#corp-sheet .cb-sheet')
        .getAnimations().every(animation => animation.playState !== 'running'));
      await page.screenshot({ path: `.playwright-mcp/corporation-${locale}-identity-picker.png` });
      await page.locator('#corp-sheet [data-corpact="emblem"][data-corparg="phoenix"]').focus();
      await page.keyboard.press('Enter');
      await page.locator('#hp-corp .cb-head [data-corp-emblem="phoenix"]').waitFor();
      await page.waitForFunction(() => document.activeElement?.getAttribute('data-corparg') === 'phoenix');
      await page.keyboard.press('Escape');
      await page.locator('#corp-sheet.open').waitFor({ state: 'detached' });
      // Public corporation card reached from a player has one back action, with focus restored.
      // The profile header (avatar, wallet) lives on «Домой» only.
      await page.click('[data-hub="home"]');
      await page.click('#hubav');
      await page.locator('#profile.show').waitFor();
      await page.click('#profile [data-pstab="career"]');
      const corporation = page.locator('#profile [data-profile-corp]');
      await corporation.click();
      await page.locator('#profile .pf-corp-roster summary').click();
      await page.locator('#profile .pf-corp-members li.head').waitFor();
      await page.click('#profile [data-public-act="edit"]');
      const draft = page.locator('#profile .pf-recruit');
      await draft.locator('textarea').fill('Ищем напарника на битву 2 на 2. Поможем собрать флот и разобраться в игре.');
      await draft.locator('[name=language]').selectOption('ru');
      await draft.locator('[name=experience]').selectOption('new');
      await draft.locator('[name=from]').selectOption('19');
      await draft.locator('[name=to]').selectOption('22');
      await page.click('#profile [data-public-act="save"]');
      await page.locator('#profile .pf-letter img').waitFor();
      assert.equal(await page.locator('#profile .pf-close').count(), 0);
      assert.equal(await page.locator('#profile [data-profile-corp-back]').count(), 1);
      assert.equal(await page.locator('#profile .pf-corp-stats .pf-cell').count(), 3);
      assert.equal(await page.$eval('#profile .pf-corp-card', el => el.scrollWidth > el.clientWidth + 1), false);
      await page.screenshot({ path: `.playwright-mcp/corporation-${locale}-public-card.png` });
      await page.click('#profile [data-profile-corp-back]');
      await page.waitForFunction(() => document.activeElement?.hasAttribute('data-profile-corp'));
      await corporation.click();
      await page.locator('#profile .pf-corp-roster summary').click();
      await page.locator('#profile .pf-corp-members li.head').waitFor();
      await page.keyboard.press('Escape');
      await corporation.waitFor();
      await page.keyboard.press('Escape');
      await page.locator('#profile.show').waitFor({ state: 'detached' });
      await openTab();
      if (identityOnly) {
        await page.reload();
        await waitForApp(page);
        await page.locator('#hub').waitFor({ state: 'visible' });
        await openTab();
        await page.locator('#hp-corp .cb-head [data-corp-emblem="phoenix"]').waitFor();
        assert.equal((await page.locator('#hp-corp .cb-id h2').textContent()).trim(), corporationName);
        assert.equal(await page.$eval('#hp-corp', el => el.scrollWidth > el.clientWidth + 1), false);
        await page.screenshot({ path: `.playwright-mcp/corporation-${locale}-identity-restored.png` });
        assert.deepEqual(errors, []);
        console.log(`PASS identity ${locale} ${width}x${height}: 24 emblems + 3 frames → generated name → head selection → reload, no overflow/errors`);
        return;
      }
      await page.click('#hp-corp [data-corpsec="base"]');
      assert.equal(await page.locator('#hp-corp .cb-bc').count(), buildingCount);
      assert.equal(await page.locator('#hp-corp .cb-lot').count(), buildingCount);
      await page.screenshot({ path: `.playwright-mcp/corporation-${locale}-base.png` });
      await page.click('#hp-corp [data-corp-list]');
      await page.locator('#hp-corp .cb-directory[open]').waitFor();
      // A locked building's sheet explains the lock instead of offering an order.
      await page.click('#hp-corp .cb-bc[data-corpbld="supply_center"]');
      await page.locator('#corp-sheet.open').waitFor();
      assert.equal(await page.locator('#corp-sheet [data-corpact="build"]').count(), 0);
      await page.keyboard.press('Escape');
      await page.locator('#corp-sheet.open').waitFor({ state: 'detached' });
      await page.click('#hp-corp .cb-bc[data-corpbld="headquarters"]');
      const build = page.locator('#corp-sheet [data-corpact="build"][data-corparg="headquarters"]');
      assert.equal(await build.isVisible(), false);
      await page.click('#corp-sheet .cb-check summary');
      await build.waitFor();
      assert.equal(await build.isEnabled(), true);
      // The phone sheet rises with a fade; capture it settled, not mid-animation.
      await page.waitForFunction(() => document.querySelector('#corp-sheet .cb-sheet')
        .getAnimations().every((a) => a.playState !== 'running'));
      await page.screenshot({ path: `.playwright-mcp/corporation-${locale}-sheet.png` });
      await build.click();
      await page.locator('#corp-sheet .cb-sheet-job').waitFor();
      await page.click('#corp-sheet .cb-scrim', { position: { x: 5, y: 5 } });
      await page.locator('#hp-corp .cb-hud:not(.idle)').waitFor();
      const overflow = await page.$eval('#hp-corp', (el) => el.scrollWidth > el.clientWidth + 1);
      assert.equal(overflow, false, 'the corporation tab must not overflow horizontally');
      await page.screenshot({ path: `.playwright-mcp/corporation-${locale}-queue.png` });
      await page.locator('#hp-corp .cb-blds').screenshot({ path: `.playwright-mcp/corporation-${locale}-buildings.png` });
      for (const section of ['members', 'treasury', 'battles', 'settings']) {
        const selector = section === 'settings' ? '[data-corpjump="settings"]' : `[data-corpsec="${section}"]`;
        await page.click('#hp-corp ' + selector);
        await page.locator('#hp-corp ' + selector + (section === 'settings' ? '[aria-pressed="true"]' : '[aria-selected="true"]')).waitFor();
        if (section === 'treasury') {
          await page.locator('#hp-corp .cb-bank').waitFor();
          assert.equal(await page.locator('#hp-corp [data-corpact="contribute"]').count(), 0);
        }
        await page.screenshot({ path: `.playwright-mcp/corporation-${locale}-${section}.png` });
      }
      await page.reload();
      await waitForApp(page);
      // Remember-me (AC-0.2): the reload keeps the account signed in — no password again.
      await page.locator('#hub').waitFor({ state: 'visible' });
      await openTab();
      await page.click('#hp-corp [data-corpsec="base"]');
      await page.locator('#hp-corp .cb-head [data-corp-emblem="phoenix"]').waitFor();
      assert.equal((await page.locator('#hp-corp .cb-id h2').textContent()).trim(), corporationName);
      await page.locator('#hp-corp .cb-hud:not(.idle)').waitFor();
      await page.locator('#hp-corp .cb-lot.build[data-corpbld="headquarters"]').waitFor();
      assert.deepEqual(errors, []);
      console.log(`PASS ${locale} ${width}x${height}: login → hub tab → create → build → persisted queue, no overflow/errors`);
    });
    await context.close();
  }
} finally {
  await browser.close();
  server.kill();
}
