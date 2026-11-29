// Что вырезается из страниц для игроков (`build.mjs`).
import { resolve } from 'node:path';

/** Игроцкая сборка: убрать каждую ограду <!--dev-only--> … <!--/dev-only-->. Парный JS уже
 *  вырезан define'ом `__PLAYER_BUILD__`, поэтому ни один обработчик не смотрит в дыру. */
export const stripDevMarkup = (html) =>
  html.replace(/<!--dev-only-->[\s\S]*?<!--\/dev-only-->/g, '');

/** Боевая страница игры — только сеть (заказ владельца 2026-11-25): одиночная схватка
 *  остаётся в тестовых сборках (`<!--dev-only-->` у кнопки хаба), а вход в Sector Zero
 *  (<!--campaign-only-->) вырезается со страницы игры, как уже у RuStore. Игроцких страниц
 *  Sector Zero нет вовсе (решение владельца 2026-11-25 «физически отложить от прода»):
 *  остались тестовые `sector-zero-dev.html` и архив площадки для робота CI. */
export const stripCampaign = (html) =>
  html.replace(/<!--campaign-only-->[\s\S]*?<!--\/campaign-only-->/g, '');

/** Плагин esbuild: оболочка Sector Zero и его комиксы — заглушки. Страница игры без входа в
 *  кампанию не должна ни возить её, ни поднимать: оболочка вешает обработчики на разметку,
 *  которую `stripCampaign` уже вырезал. Тот же приём, что у RuStore с первого дня. */
export const withoutCampaign = {
  name: 'without-campaign',
  setup(b) {
    b.onResolve({ filter: /\/sectorZeroShell$/ }, () => ({ path: resolve('game-client/src/rustoreSectorShell.ts') }));
    b.onResolve({ filter: /\/comicArt$/ }, () => ({ path: resolve('game-client/src/rustoreComicArt.ts') }));
  },
};
