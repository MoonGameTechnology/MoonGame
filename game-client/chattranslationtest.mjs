/* global window, localStorage, DOMException */
import assert from 'node:assert/strict';
import { instrumentedGame, launchBrowser, serve } from './harnessKit.mjs';

// Only the message and on-device providers are fixtures. The chat button, settings,
// modal dialog and touch picker are the same ones used by the game.
const hooks = `
import { translateButton as messageButton } from './chatTranslation';
window.translationFixture = {
  message(text) {
    document.querySelector('#test-message')?.remove();
    const line = document.createElement('div');
    line.id = 'test-message';
    line.style.cssText = 'position:fixed;inset:0 auto auto 0;z-index:1000';
    line.innerHTML = messageButton(text);
    document.body.append(line);
  },
  settings: () => openSettings('game'),
};`;
const site = await serve(await instrumentedGame(hooks));
const browser = await launchBrowser();
try {
  const page = await browser.newPage({
    viewport: { width: 360, height: 780 },
    isMobile: true,
    hasTouch: true,
  });
  await page.addInitScript(() => localStorage.setItem('vd.locale', 'ru'));
  const openPage = async () => {
    await page.goto(site.url);
    await page.waitForFunction(() => !!window.translationFixture);
  };
  const setAndroid = () =>
    page.evaluate(() => {
      window.translationCalls = [];
      window.Capacitor = {
        getPlatform: () => 'android',
        isPluginAvailable: (id) => id === 'ChatTranslation',
        async nativePromise(plugin, method, args) {
          if (method === 'detect') return { language: args.text === 'OK' ? 'und' : 'en-US' };
          window.translationCalls.push(args);
          return { text: args.source + ' → ' + args.target };
        },
      };
    });
  const message = async (text) => {
    await page.evaluate((text) => window.translationFixture.message(text), text);
    await page.locator('#test-message button').tap();
  };
  const choose = async (select, name) => {
    const rect = await select.boundingBox();
    await page.touchscreen.tap(rect.x + rect.width / 2, rect.y + rect.height / 2);
    await page.getByRole('option', { name, exact: true }).filter({ visible: true }).tap();
  };
  const dialog = page.locator('dialog.report-dialog[open]');
  const close = () => dialog.locator('[data-close]').tap();
  await openPage();
  await setAndroid();
  await message('Hello');
  await dialog.getByText('en → ru', { exact: true }).waitFor();
  assert.equal(await dialog.locator('[data-run]').isVisible(), false);
  assert.equal(await page.evaluate(() => window.translationCalls[0].mobileData), false);
  await close();

  await page.evaluate(() => window.translationFixture.settings());
  await choose(page.locator('#set-translation-target'), 'французский');
  await page.locator('label:has(#set-translation-mobile)').tap();
  await openPage();
  await setAndroid();
  await message('Hello');
  await dialog.getByText('en → fr', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.translationCalls[0].mobileData), true);
  assert.equal(await dialog.locator('blockquote').textContent(), 'Hello');
  await close();

  await message('OK');
  const source = dialog.locator('select');
  await source.waitFor({ state: 'visible' });
  await choose(source, 'испанский');
  await dialog.getByText('es → fr', { exact: true }).waitFor();
  await choose(source, 'французский');
  await dialog.getByText(/уже на выбранном языке.*французский/).waitFor();
  assert.equal(await page.evaluate(() => window.translationCalls.length), 2);
  await close();

  // A browser may require another user gesture for the first model download.
  await page.evaluate(() => {
    delete window.Capacitor;
    window.LanguageDetector = {
      create: async () => ({
        detect: async () => [{ detectedLanguage: 'de', confidence: 1 }],
        destroy() {},
      }),
    };
    let first = true;
    window.Translator = {
      create: async ({ targetLanguage }) => {
        if (first) {
          first = false;
          throw new DOMException('activation', 'NotAllowedError');
        }
        return { translate: async () => targetLanguage, destroy() {} };
      },
    };
  });
  await message('Hallo');
  await dialog.locator('[data-run]').tap();
  await dialog.getByRole('status').getByText('fr', { exact: true }).waitFor();
  assert.equal(await dialog.locator('[data-run]').isVisible(), false);
  console.log(
    'PASS chat translation: one tap, persisted target, mobile data, touch fallback, same language and browser retry',
  );
} finally {
  await browser.close();
  await site.close();
}
