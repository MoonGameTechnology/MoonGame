# Averion:Galactic War — игровой клиент

Здесь находятся интерфейс Averion для браузера и Android и HTTP/WebSocket-хост.
Обе сборки игры используют симуляцию из `@void/shared-core`.

## Локальный запуск

Из корня репозитория выполните `pnpm install --frozen-lockfile`, затем `pnpm host`.
Откройте адрес из терминала. На `/` находится клиент игроков, на `/dev` — тестовая
сборка с одиночным режимом. В хабе выберите «Одиночная игра», затем «Начать».

`pnpm run build:game` собирает HTML в `game-client/dist/`. Отдельная сборка
`sector-zero-dev.html` открывает меню PvE-кампании Sector Zero.

### Первые приказы

Выберите свой флот и задайте курс к планете. На телефоне подтвердите отправку.
На своих планетах можно строить здания и набирать войска. Цель партии зависит от
карты. Например, в дуэли столиц побеждает игрок, захвативший столицу противника.

## Точки входа

- `src/game.ts` экспортирует данные, карту и API симуляции для клиента и хоста.
- `src/main.ts` связывает интерфейс, отрисовку карты и управление матчем.
- `src/smoke.ts` выполняет игровые приказы в ядре. `uitest.mjs` проверяет интерфейс.
- `build.mjs` — собирает `src/bootstrap.ts`: `dist/void-dominion.html` (dev),
  `dist/void-dominion-player.html` (игрок, без Sector Zero) и тестовую
  `dist/sector-zero-dev.html` (стартовый экран Sector Zero). Отдельный `src/admin.ts` собирается в
  `dist/void-dominion-admin.html`.
- `src/sectorZeroMenu.ts`, `src/sectorZeroPreparation.ts`, `sector-zero.css` —
  главное меню Sector Zero и подготовка между забегами; чистая логика профиля —
  `../decisions/sectorZeroProgress.ts`.
- `node game-client/uitest.mjs --sector-zero` — проверка прямого входа и переходов
  подготовки/забега/сохранения на DOM-харнесе, не замена визуальной проверки браузером.
