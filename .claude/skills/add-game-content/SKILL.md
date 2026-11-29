---
name: add-game-content
description: Добавление и правка игрового контента в data/*.json — юниты, здания, фракции, технологии, модули кораблей, герои, планеты/сектора, ресурсы, награды. Используй, когда просят «добавить юнит/здание/фракцию/технологию/героя/модуль», «новый контент», «завести ресурс», «поправить поле в data/*.json», «взять кирпичик [data]» из docs/backlog.md — и так же для «add a unit/building/faction/tech/hero/ship module», «new game content», «add a resource», «edit data/*.json», «take a [data] brick». Триггерься и на бытовые формулировки («хочу корабль-разведчик», «пусть будет здание-ремонтник») — в этом проекте такой контент почти всегда JSON, а не код. Если же просят ОТБАЛАНСИРОВАТЬ и проверить прогоном (нерф/бафф, «сделай крейсер слабее», balance pass), начни со скилла `balance-analysis` — там порядок замера и чтения харнесов.
---

# Контент в `data/*.json`

Движок ничего не знает о конкретных юнитах, зданиях и ресурсах — он знает только
формы из `packages/shared-core/src/data/schemas.ts` и работает поверх данных. Это и
есть главная ставка проекта: **новый контент = новая запись в JSON, без правок
логики**. Если задача заставляет писать `if (unitId === 'cruiser')`, остановись:
либо нужного поля не хватает в схеме, либо это новый модуль (см. skill `new-module`),
но не хардкод.

Зона `[data]` — самая малоконфликтная: почти всё правится в одиночку и параллельно
чужим PR.

## 0. Каталог контента один — `data/*.json`

Прежний рукописный каталог игрового клиента `prototype/src/prototypeData.ts` удалён (CONV-12b):
игровой клиент читает тот же бандл через `game-client/src/gameData.ts` → `data/bundle.ts`, сервер —
с диска через `packages/shared-core/src/data/loadGameData.ts`. Поэтому правку `data/*.json`
сразу видят и сервер, и играбельный клиент, и все харнесы (`pnpm run selfplay`,
`econplaytest`, `netserver`).

- задача сформулирована как «добавить/поправить контент» → правь `data/*.json` по этому скиллу;
- задача сформулирована как «отбалансировать, проверить прогоном» → начни со скилла
  **`balance-analysis`** (там описано, как читать вывод харнесов).

## 1. Сначала прочитай схему, потом пиши JSON

`packages/shared-core/src/data/schemas.ts` — единственный источник правды о форме.
**Никогда не пиши поле по памяти**: у половины полей есть `.default(...)`, и
опечатка в имени не упадёт — она молча превратится в дефолт (либо, наоборот, улетит
в `.catchall(z.number())` у `UnitStatsSchema` как «ещё один стат»).

Что где лежит (главные фрагменты; полный список — `composeGameDataBundle` в
`loadGameData.ts`, он же и есть контракт: там ещё `scoring`, `modes`, `market`, `veteran`,
`promotion`, `medalGrades`, `sectorZeroStars`, `sectorZeroShop`):

| Файл | Схема | Про что |
| --- | --- | --- |
| `resources.json` | `z.array(z.string()).min(1)` | плоский список id ресурсов |
| `units.json` | `UnitDefSchema` | `faction, stats{…}, domain, line, cost, upkeep, slots{…}` |
| `buildings.json` | `BuildingDefSchema` | `cost, produces, upkeep, hp, upgrades[]` (уровни 2..N) |
| `factions.json` | `FactionDefSchema` | `startingLoadout`, `passives`, `uniqueUnits` |
| `technologies.json` | `TechnologyDefSchema` | `tier, branch, dayGate, conditions[], prerequisites, unlocks, effects` |
| `sectors.json` / `sectorKinds.json` / `planetTypes.json` | `SectorTypeDefSchema` / `SectorKindDefSchema` / `PlanetTypeDefSchema` | бонусы местности, `allowedBuildings`, `appearance` |
| `modules.json` | `ModuleDefSchema` | `slot('weapon'\|'defense'\|'utility'), tag('horizontal'\|'vertical'), effects` |
| `heroes.json`, `heroAbilities.json`, `heroPassives.json`, `heroSkillTrees.json`, `heroGrades.json` | `Hero*Schema` | 5 связанных каталогов героев (`heroFittings.json` удалён) |
| `scientists.json`, `events.json`, `rewards.json` | `ScientistDefSchema`, `EffectRuleSchema`, `RewardsDefSchema` | учёные, trigger→effect, XP-шкала |

Вне общего бандла (у них свои валидаторы, их читает сервер, а не `loadGameData`):
`starterArsenal.json`, `dropTables.json`, `medals.json`, `metaEconomy.json`, `corpBuildings.json`,
`avaFormats.json`, `corpNames.json`, `metaModuleProgression.json` (читатели — в
`packages/server/src/`: `arsenal.ts`, `dropRoller.ts`, `medalCatalog.ts`, `metaEconomyCatalog.ts`,
`corpConstruction.ts`, `avaFormats.ts`, `corpNames.ts`, `moduleProgression.ts`) и
`data/maps/*.json` (схема `packages/shared-core/src/data/mapSchema.ts`).

Ориентируйся на соседнюю запись того же файла — она уже прошла схему и балансную
правку. Поля с дефолтом можно просто не писать: `cruiser` не объявляет `domain`,
потому что `'space'` — дефолт.

## 2. zod v4 — мелочи, на которых спотыкаются

- `z.record(keySchema, valueSchema)` — **два аргумента** (v4). Односложная форма не
  скомпилируется.
- Часть схем — не голые объекты, а `.refine(...)`: модуль не может расширять
  собственную вместимость слотов и `vertical`-модуль не может быть `soulbound`
  (анти-pay-to-win). Стоимости героического
  контента (`heroAbilities`/`heroSkillTrees`) — `nonnegative`:
  отрицательная цена печатала бы ресурсы через `payCost`.
- Enum'ы fail-closed: неизвестная ветка героя (`transhuman|psionic`), ветка техов
  (`ground|space|shuttle|missile|command|industry`) или `hook` пассивки роняют парс целиком.
  Это правильно (инвариант 4, fail-secure): битые данные не должны доехать до ядра.

## 3. Перекрёстные ссылки должны резолвиться

Данные — граф: стоимость ссылается на ресурс, техи открывают юниты/здания,
`sectorKinds.allowedBuildings` перечисляет здания, герой ссылается на способности,
пассивки и юнит-корабль. Валидация внешних данных происходит **на границе**, до
попадания в ядро (OWASP A05/A08) — схема ловит форму, а связность стерегут тесты:

- `schemas.test.ts` — «every resource referenced by content exists in the resource
  list», плюс referential integrity для героев (способности/пассивки/`ship.unit`),
  дерева навыков.
- `factions.test.ts` — юниты/здания/ресурсы стартового лоадаута фракции.

Осторожно: часть ссылок тестами **не** покрыта (`technologies.unlocks`,
`sectorKinds.allowedBuildings`). Ссылаешься оттуда на новый id — проверь глазами и
подумай, не стоит ли расширить тест в том же PR.

Добавляешь новый ресурс в `resources.json` — сразу дай ему производителя: тест
«ships producers for every economy resource» требует, чтобы каждый ресурс, кроме
`credits`, производился хотя бы одним зданием на каком-то уровне.

## 4. Именование и локализация

Поле `name` в `data/*.json` пишется **по-английски** (`"Sensor Array I"`), а перевод
живёт в `/localization/ru.ts` и `/localization/en.ts` под ключом `data.<слаг>` и
достаётся через `tData()` (рантайм — `localization/core.ts`). Слаг строит `dataKey()`
(`localization/index.ts`): `trim` → нижний регистр → всё, кроме `[a-z0-9]`, в дефис.
`tData('Sensor Array I')` → `data.sensor-array-i`. Отдельной таблицы «имя → ключ» нет,
слаг детерминированный. Ключ нужен **в обеих** локалях сразу — паритет держит тест.
Без записи игрок увидит английское имя: это не крэш, но и не то, что должен увидеть
плейтестер.

**Ловушка, из-за которой имя нельзя писать по-русски.** Слаг вырезает всё, кроме
`[a-z0-9]`, поэтому русское `name` схлопнется в пустой ключ `data.` — перевод станет
недостижим, и игрок на ЛЮБОЙ локали увидит исходную строку. Русский текст такого имени
живёт в `data.*`, а не в JSON.

Id (ключ записи) — `snake_case`, как у всех существующих (`mine_t1`, `strike_carrier`).

Подробности локализации (порядок заведения ключа, что ловит каждый тест гейта, статичная
разметка) — скилл **`localization`**; здесь только то, что касается имён контента.

## 5. Подними версию бандла

Изменил содержимое бандла — подними `version` в `data/manifest.json`.

Версия **пинуется в матч**: `buildStateFromMap` кладёт её в `state.version.data`, а
`runReplay` (`packages/shared-core/src/replay/replay.ts`) отказывается проигрывать
лог, если версия бандла разошлась с пином — «would silently diverge». Без бампа
изменённый контент незаметно подменяется под уже идущими матчами и реплеями: тот же
лог даёт другой результат, и детерминизм (инвариант 1) перестаёт быть проверяемым.

Версия зашита в двух местах, которые надо поправить вместе с манифестом:

- `packages/shared-core/src/data/schemas.test.ts` — `expect(data.version).toBe(...)`.
- заголовок `## 6. Данные (data/*.json, версия …)` в `docs/state.md`.

И третья правка, которую забывают чаще всего: **пара соло-сохранений** в
`decisions/soloSaveMigrationPairs.ts` (по образцу последней пары: версии и отпечатки данных и
правил «до» и «после», комментарий — что поменялось и почему старое сохранение читается
без потерь). Без неё локальная схватка прошлого выпуска перестаёт загружаться; сторож —
`game-client/src/soloSaveMigrationWiring.test.ts`, его падение показывает новые отпечатки
(`Received`), которые и вписываются в пару.

## 6. Новый top-level каталог (редко)

Если контент не влезает в существующие файлы, добавь фрагмент — это три
согласованные правки, иначе он просто не доедет до потребителей:

1. схема + запись в `GameDataSchema` в `schemas.ts` (с `.default({})`, чтобы старые
   бандлы оставались валидными);
2. строка в `composeGameDataBundle` (`loadGameData.ts`) — один список фрагментов на
   сервер, тесты и клиент;
3. импорт + запись в `FRAGMENTS` в `data/bundle.ts` — один список на оба браузерных
   клиента и хост игроков (сборщик вшивает JSON). Пропавший там фрагмент схлопнулся бы
   в дефолт `{}`, поэтому полноту списка держит `data/bundle.test.ts`.

## 7. Гейт и доки

```bash
pnpm test schemas            # быстрый цикл: schemas.test.ts + arsenalSchema.test.ts
pnpm run check               # lint + typecheck + test + docs-check — перед коммитом
```

Балансные правки часто ломают тесты, которые **намеренно** прибиты к числам
(`fort` HP 40→85 и `radar` radarRange 240 в `schemas.test.ts`, закреплённый СПИСОК из семи
фракций — четыре дома, легаси-пара `vanguard`/`swarm` и NPC `pirates` — в `factions.test.ts`).
Красный тест здесь — не помеха, а сигнал: обнови ожидание
вместе с данными в том же PR, чтобы было видно, что число поменяли осознанно.

Дальше — рабочее соглашение «код первый, доки следом»: зелёный гейт → обнови
раздел «6. Данные» в `docs/state.md` (не дописывай абзац рядом со старым фактом —
перепиши устаревшее утверждение) и отметь кирпичик в `docs/backlog.md`. Ветка от
`main`, один кирпич — одна зона, PR в `main` (`CONTRIBUTING.md`).
