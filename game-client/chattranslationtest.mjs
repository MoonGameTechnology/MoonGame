/* global window, localStorage, DOMException */
import assert from 'node:assert/strict';
import { instrumentedGame, launchBrowser, serve } from './harnessKit.mjs';

// Only the message and on-device providers are fixtures. The message line, settings, the
// fallback dialog and touch picker are the same ones used by the game. Translation happens in
// place (owner 2026-12-02): the line's text becomes the translation, the button «Оригинал».
const hooks = `
import { messageTextHtml } from './chatTranslation';
window.translationFixture = {
  // A feed redraws its lines from scratch on every message: so does the fixture.
  message(text) {
    document.querySelector('#test-message')?.remove();
    const line = document.createElement('div');
    line.id = 'test-message';
    line.className = 'dp-line';
    line.style.cssText = 'position:fixed;inset:0 auto auto 0;z-index:1000;background:#000';
    line.innerHTML = messageTextHtml(text);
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
          if (method === 'detect')
            return {
              language: args.text === 'OK' ? 'und' : args.text === 'Bonjour' ? 'fr' : 'en-US',
            };
          window.translationCalls.push(args);
          return { text: args.source + ' → ' + args.target };
        },
      };
    });
  const line = page.locator('#test-message');
  const button = line.locator('button[data-translate]');
  const text = () => line.locator('.dp-text').textContent();
  const show = (text) => page.evaluate((text) => window.translationFixture.message(text), text);
  const message = async (text) => {
    await show(text);
    await button.tap();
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
  await line.locator('.dp-text', { hasText: 'en → ru' }).waitFor();
  assert.equal(await dialog.count(), 0, 'no window: the line itself is translated');
  assert.equal(await button.textContent(), 'Оригинал');
  assert.equal(
    await line.locator('.dp-tr-badge').count(),
    1,
    'Google credit beside the translation',
  );
  assert.equal(await page.evaluate(() => window.translationCalls[0].mobileData), false);
  // The feed redraws the line: it stays translated.
  await show('Hello');
  assert.equal(await text(), 'en → ru');
  await button.tap();
  assert.equal(await text(), 'Hello');
  assert.equal(await button.textContent(), 'Перевести');
  await button.tap();
  assert.equal(await text(), 'en → ru');
  assert.equal(
    await page.evaluate(() => window.translationCalls.length),
    1,
    'cached, not asked again',
  );

  await page.evaluate(() => window.translationFixture.settings());
  await choose(page.locator('#set-translation-target'), 'французский');
  await page.locator('label:has(#set-translation-mobile)').tap();
  await openPage();
  await setAndroid();
  await message('Hello');
  await line.locator('.dp-text', { hasText: 'en → fr' }).waitFor();
  assert.equal(await page.evaluate(() => window.translationCalls[0].mobileData), true);

  // Already in the target language: the button says so and nothing is translated.
  await message('Bonjour');
  await button.filter({ hasText: 'Уже на твоём языке' }).waitFor();
  assert.equal(await text(), 'Bonjour');

  // The language is not detected: the window with the source picker is the fallback.
  await message('OK');
  const source = dialog.locator('select');
  await source.waitFor({ state: 'visible' });
  await choose(source, 'испанский');
  await dialog.getByText('es → fr', { exact: true }).waitFor();
  await choose(source, 'французский');
  await dialog.getByText(/уже на выбранном языке.*французский/).waitFor();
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
  await button.filter({ hasText: 'Повторить перевод' }).waitFor();
  await button.tap();
  await line.locator('.dp-text', { hasText: 'fr' }).waitFor();
  assert.equal(await line.locator('.dp-tr-badge').count(), 0, 'no Google credit off Android');
  console.log(
    'PASS chat translation: in place, redraw-proof, original toggle, persisted target, mobile data, same language, dialog fallback and browser retry',
  );
} finally {
  await browser.close();
  await site.close();
}
