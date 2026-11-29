import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { stripCampaign, stripDevMarkup } from './buildStrip.mjs';

const BUILD = readFileSync(new URL('./build.mjs', import.meta.url), 'utf8');

it('убирает ограды разработки и кампании, не трогая остальное', () => {
  const html =
    '<a id="net"></a><!--dev-only--><b id="solo"></b><!--/dev-only-->' +
    '<!--campaign-only--><i id="sz"></i><!--/campaign-only--><p></p>';
  expect(stripCampaign(stripDevMarkup(html))).toBe('<a id="net"></a><p></p>');
});

it('боевая страница игры без одиночной схватки и Sector Zero (заказ 2026-11-25)', () => {
  // Кнопка одиночной игры хаба — в ограде разработки, вход в Sector Zero — в ограде кампании.
  expect(BUILD).toMatch(/<!--dev-only--><button id="hub-solo"[^]*?<!--\/dev-only-->/);
  expect(BUILD).toMatch(/<!--campaign-only--><button id="hub-sector-zero"[^]*?<!--\/campaign-only-->/);
  // Обе страницы игроков (однофайловая и серверная) режут обе ограды.
  // …и собраны без оболочки кампании: она вешает обработчики на вырезанную разметку.
  expect(BUILD).toContain('const gameJs = (await build({ ...bundleOptions(true), plugins: [withoutCampaign] })).outputFiles[0].text;');
  expect(BUILD).toContain('const playerHtml = stripCampaign(stripDevMarkup(page(gameJs)));');
  expect(BUILD).toContain('const servedGame = await bundleServed(true, [withoutCampaign]);');
  expect(BUILD).toContain("const servedPlayerHtml = stripCampaign(stripDevMarkup(page(servedGame.js, 'void-dominion', false, servedMusicUrl)));");
  // Игроцких страниц Sector Zero нет (решение 2026-11-25 «физически отложить от прода»):
  // ни однофайловой, ни серверной для сайта — только тестовая `sector-zero-dev.html`.
  expect(BUILD).not.toContain("'game-client/dist/sector-zero.html'");
  expect(BUILD).not.toContain("'game-client/dist/served/sector-zero.html'");
  expect(BUILD).toContain("writeFileSync('game-client/dist/sector-zero-dev.html', page(devJs, 'sector-zero'));");
  // Тестовая (дев) страница — целиком.
  expect(BUILD).toContain('const devHtml = page(devJs);');
});
