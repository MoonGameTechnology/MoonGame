/* global window, localStorage */
import assert from 'node:assert/strict';
import { gameCss } from './gameSheets.mjs';
import { build } from 'esbuild';
import { serve, launchBrowser } from './harnessKit.mjs';
const bundle = await build({ stdin: { contents: `
import { mountAccountDeletion, mountPrivacyLinks } from './game-client/src/accountDeletion';
import { saveSession } from './decisions/sessionStore';
import { setLocale } from './localization/runtime';
import { mountPasswordChange } from './game-client/src/passwordChange';
setLocale('ru');
if (location.origin !== 'https://playaverion.com') window.__BUILD__ = { channel: 'rustore', privacyUrl: 'privacy.html' };
saveSession(localStorage, 'ws://game.test', { token: 'synthetic-token', login: 'pilot' });
mountPrivacyLinks();
window.currentServer = 'ws://game.test';
window.deletionAllowed = true;
mountPasswordChange(() => window.currentServer);
window.refreshDeletion = mountAccountDeletion(() => window.currentServer, () => { window.accepted = true; }, () => window.deletionAllowed);
void window.refreshDeletion();
`, resolveDir: process.cwd(), loader: 'ts' }, bundle: true, write: false, format: 'iife', platform: 'browser' });
const visibilityRule = gameCss().match(/#set-delete-account\[hidden\],[^\n]+\{display:none;\}/)?.[0];
assert.ok(visibilityRule);
const fixture = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>#settings .btn-second{display:flex}${visibilityRule}</style></head><body><a id="cl-privacy">Политика</a><a id="cr-privacy" hidden>Политика</a><div id="settings"><button type="button" id="set-change-password">Сменить пароль</button><button class="btn-second" id="set-delete-account">Удалить аккаунт</button></div><script>${bundle.outputFiles[0].text}</script></body></html>`;
const site = await serve({ '/privacy.html': '<pre>Проверенная политика</pre>', '/': fixture });
const browser = await launchBrowser();
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'ru-RU' });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  let calls = 0; let requestId; let available = true;
  let holdDeletion = false; let releaseDeletion;
  const requests = [];
  await page.route('http://game.test/auth/status', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ enabled: true, accountDeletion: available }) }));
  await page.route('http://game.test/auth/delete-account', async route => {
    calls++;
    const body = route.request().postDataJSON();
    requests.push({ authorization: await route.request().headerValue('authorization'), body });
    requestId ??= body.requestId;
    if (holdDeletion) await new Promise(resolve => { releaseDeletion = resolve; });
    return route.fulfill({ status: calls === 1 ? 503 : 202, contentType: 'application/json', body: JSON.stringify(calls === 1 ? { error: 'E_DELETION_UNAVAILABLE' } : { status: 'pending', requestId: body.requestId }) });
  });
  await page.goto(site.url);
  available = false; await page.evaluate(() => window.refreshDeletion());
  assert.equal(await page.locator('#set-delete-account').isHidden(), true);
  available = true; await page.evaluate(() => window.refreshDeletion());
  await page.locator('#set-delete-account').click();
  const dialog = page.getByRole('dialog'); await dialog.waitFor();
  assert.equal(await dialog.getByRole('heading').textContent(), 'Удалить аккаунт');
  const password = dialog.locator('input[type=password]'); await password.fill('secret phrase');
  await dialog.getByRole('button', { name: 'Показать пароль', exact: true }).click();
  assert.equal(await dialog.locator('input[type=text]').inputValue(), 'secret phrase');
  await dialog.getByRole('button', { name: 'Подтвердить удаление' }).click();
  assert.equal(calls, 0);
  await dialog.getByRole('checkbox').check();
  await dialog.getByRole('button', { name: 'Подтвердить удаление' }).click();
  await dialog.getByRole('status').filter({ hasText: 'временно недоступно' }).waitFor();
  assert.equal(await dialog.locator('input[type=password]').inputValue(), '');
  assert.equal(await page.evaluate(() => window.accepted), undefined);
  await dialog.locator('input[type=password]').fill('secret phrase');
  await dialog.getByRole('button', { name: 'Подтвердить удаление' }).click();
  await page.waitForFunction(() => window.accepted === true);
  await page.locator('dialog').waitFor({ state: 'detached' });
  assert.match(requestId, /^[0-9a-f-]{36}$/);
  assert.deepEqual(requests, [1, 2].map(() => ({ authorization: 'Bearer synthetic-token', body: { password: 'secret phrase', confirm: 'DELETE', requestId } })));
  assert.equal(await page.locator('#cl-privacy').getAttribute('href'), 'privacy.html');
  assert.equal(await page.locator('#cr-privacy').isVisible(), true);
  await page.locator('#cr-privacy').click();
  await page.getByRole('dialog').getByText('Проверенная политика').waitFor();
  await page.getByRole('button', { name: 'Закрыть политику' }).click();
  await page.locator('dialog').waitFor({ state: 'detached' });

  await page.route('http://game.test/auth/change-password', async route => {
    assert.equal(await route.request().headerValue('authorization'), 'Bearer synthetic-token');
    const credentials = route.request().postDataJSON();
    assert.equal(credentials.newPassword, 'a stronger orbital password');
    const accepted = credentials.currentPassword === 'secret phrase';
    return route.fulfill({ status: accepted ? 200 : 401, json: accepted
      ? { login: 'pilot', token: 'rotated-token' } : { error: 'E_AUTH' } });
  });
  await page.reload();
  await page.locator('#set-change-password').click();
  await dialog.locator('[name=currentPassword]').fill('incorrect passphrase');
  await dialog.locator('[name=newPassword]').fill('a stronger orbital password');
  await dialog.locator('[name=confirmPassword]').fill('a different orbital password');
  await dialog.getByRole('button', { name: 'Сохранить' }).click();
  await dialog.getByText('Пароли не совпадают').waitFor();
  await dialog.locator('[name=confirmPassword]').fill('a stronger orbital password');
  await dialog.getByRole('button', { name: 'Сохранить' }).click();
  await dialog.getByText('Проверьте текущий пароль и сеанс входа.').waitFor();
  await dialog.locator('[name=currentPassword]').fill('secret phrase');
  await dialog.getByRole('button', { name: 'Сохранить' }).click();
  await dialog.getByText('Пароль изменён').waitFor();
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('void.session.ws://game.test')).token), 'rotated-token');
  await dialog.getByRole('button', { name: 'Закрыть' }).click();

  // A confirmation belongs to the account/server for which the dialog opened.
  for (const change of ['account', 'server', 'permission']) {
    await page.reload();
    await page.locator('#set-delete-account').click();
    await page.getByRole('dialog').waitFor();
    await page.getByRole('dialog').locator('input[type=password]').fill('secret phrase');
    await page.getByRole('dialog').getByRole('checkbox').check();
    const before = calls;
    await page.evaluate(change => {
      if (change === 'account') localStorage.setItem('void.session.ws://game.test', JSON.stringify({ login: 'other', token: 'other-token' }));
      if (change === 'server') window.currentServer = 'ws://other.test';
      if (change === 'permission') window.deletionAllowed = false;
    }, change);
    await page.getByRole('dialog').getByRole('button', { name: 'Подтвердить удаление' }).click();
    await page.locator('dialog').waitFor({ state: 'detached' });
    assert.equal(calls, before, `${change}: stale confirmation must not send a deletion`);
    assert.equal(await page.evaluate(() => window.accepted), undefined);
  }

  // Another tab can sign in while an already confirmed deletion awaits the server.
  await page.reload();
  await page.locator('#set-delete-account').click();
  await page.getByRole('dialog').locator('input[type=password]').fill('secret phrase');
  await page.getByRole('dialog').getByRole('checkbox').check();
  holdDeletion = true;
  await page.getByRole('dialog').getByRole('button', { name: 'Подтвердить удаление' }).click();
  const deadline = Date.now() + 5000;
  while (!releaseDeletion) {
    assert.ok(Date.now() < deadline, 'confirmed deletion did not reach the server');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  await page.evaluate(() => localStorage.setItem('void.session.ws://game.test', JSON.stringify({ login: 'other', token: 'other-token' })));
  releaseDeletion();
  await page.locator('dialog').waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('void.session.ws://game.test')).token), 'other-token');
  assert.equal(await page.evaluate(() => window.accepted), undefined);
  assert.deepEqual(errors, []);

  await page.route('https://playaverion.com/', route => route.fulfill({ contentType: 'text/html', body: fixture }));
  let webPolicy = { status: 404, contentType: 'text/plain' };
  await page.route('https://playaverion.com/privacy.txt', route => {
    assert.equal(route.request().method(), 'HEAD');
    return route.fulfill(webPolicy);
  });
  const openWebsite = async () => {
    const checked = page.waitForResponse('https://playaverion.com/privacy.txt');
    await page.goto('https://playaverion.com/');
    await checked;
    await page.evaluate(() => new Promise(resolve => window.requestAnimationFrame(resolve)));
  };

  await openWebsite();
  assert.equal(await page.locator('#cr-privacy').isHidden(), true);
  webPolicy = { status: 200, contentType: 'text/html' };
  await openWebsite();
  assert.equal(await page.locator('#cr-privacy').isHidden(), true);
  webPolicy = { status: 200, contentType: 'text/plain; charset=utf-8' };
  await openWebsite();
  await page.locator('#cr-privacy').waitFor();
  assert.equal(await page.locator('#cr-privacy').getAttribute('href'), '/privacy.txt');
  console.log('Mobile account dialogs: password change and session rotation, deletion confirmation and retry, account changes, and privacy passed.');
} finally { await browser.close(); site.server.close(); }
