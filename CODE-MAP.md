# CODE-MAP.md — карта модулей Averion

> Индекс-справочник навигации по коду. Сверено из исходников (grep по `api.onAction`/
> `api.on`/`api.hook`/`api.provideCapability`/`h.emit`), не из памяти. Обновлять при
> изменении `GAME_MODULES` или добавлении/удалении модуля — см. `CLAUDE.md` «Working
> agreements» (code first, docs after). Не дизайн-док — для дизайна см.
> `docs/architecture.md`, `docs/modulesystem.md`.

## Принципы проекта (кратко — полный текст в `CLAUDE.md`)

- **Surgical changes** (`CLAUDE.md`, «Behavioral guidelines», п. 3) — трогай только то, что требует задача.
- **Тесты как страховка** — `pnpm run check` (lint + typecheck + test + docs-check)
  перед коммитом; TDD-цикл для новых модулей.
- **Детерминизм** — ядро = чистая функция, no `Math.random`/`Date.now` в
  `shared-core/src/**` (ESLint).
- **Модули говорят через шину** — модули не импортируют друг друга (инвариант #3):
  события (pub/sub), хуки (value pipelines), capabilities (optional links).

---

## Точки входа: что где запускается

> **Читай это первым, если ищешь «где живёт поведение сервера».** Хостов ДВА, и в
> контейнере крутится не тот, который выглядит каноническим. На этом уже спотыкались:
> поиск процессного предохранителя шёл по `packages/server/src/main.ts`, не нашёл его и
> сделал вывод «в сервере такого нет» — а прод исполняет совсем другой файл.

| Что запускается | Кто это на самом деле | Когда |
|---|---|---|
| `packages/server/dist/proto-server.mjs` | **прод**: `Dockerfile` `CMD`; собирается на этапе build из `game-client/netserver.ts` (`RUN … node game-client/bundle-netserver.mjs` в `Dockerfile`) | контейнер, `moongame`/compose |
| `game-client/netserver.mjs` | тот же хост для разработки: собирает бандл и запускает его | `pnpm dev:game-server` |
| `game-client/host.mjs` | одной командой для живого теста: собирает HTML, поднимает хост на 0.0.0.0 и печатает LAN-адрес для друзей | `pnpm host` |
| `scripts/server.ts` → `packages/server/src/main.ts:startServer` | **канонический** сервер пакета (Fastify + WS + persist + clockDriver); `packages/server/dev.mjs` собирает внешний entry, который инъецирует почтовый адаптер. В проде пока НЕ запускается | `pnpm dev:server` |
| `game-client/build.mjs` | сборка играбельного клиента в один HTML (`game-client/dist/*.html`) | `pnpm run build:game` |
| `packages/client` (Vite) | PWA-оболочка: welcome + живая карта + `?join=` | `pnpm --filter @void/client dev` |
| `packages/server/src/rulesets/` · `scripts/ruleset-entry.ts` | реестр исходных kernel/data/config/проекций; сборка капсулы для обоих хостов, HMAC-пин матча и операторское доказательство старого запуска | при создании и восстановлении каждой сетевой комнаты |
| `deploy/backup.sh` / `deploy/restore.sh` | отдельные задания PostgreSQL backup/restore; опциональный подписанный age-комплект `.vdbak` | backup/restore worker |
| `deploy/backup-repository/s3.mjs` | независимая S3-доставка `.vdbak` и получение конкретной версии с проверкой подписи; SDK исключён из production-зависимостей игры | отдельный worker, [runbook](deploy/backup-repository/README.md) |
| `deploy/observability/game-exporter.mjs` | отдельный bounded JSON→Prometheus collector; источники и HTTP listener только literal loopback, без чтения GameState/JSONL/БД | локальный процесс, [runbook](deploy/observability/GAME-EXPORTER.md); Compose wiring отдельно |

**Практическое следствие.** Правку серверного поведения, которая должна доехать до
игроков, кладут в `game-client/netserver.ts` (или в общий код `packages/server/src/**`,
который он импортирует напрямую по относительному пути). Правка ТОЛЬКО в
`packages/server/src/main.ts` до прода сегодня не доезжает.

Recovery-письма обоих хостов форматирует `scripts/recoveryMailer.ts` под локаль
получателя. Серверный `authApi` передаёт структурный `RecoveryMail`, а `mailer.ts`
отвечает за SMTP/TLS; каталогов локализации в графе серверного пакета нет.

Постоянные боты игрового хоста: `packages/server/src/botRoster.ts` — 500 системных
профилей, атомарные назначения и история; `botStartingCareer.ts` — стартовые показатели; `botNicknames.ts` — ники и их резервирование;
`botPopulation.ts` — посадка, реальные
итоги и восстановление. Подключение — `game-client/netserver.ts`, публичная карточка —
`profileApi.ts` → `decisions/playerProfile.ts` → `game-client/src/profileScreen.ts`.
Серверная карьера: `playerCareer.ts` — private ledger снимка, `profileStore.ts` —
однократное начисление после durable завершения; `decisions/playerCareer.ts` —
проверка публичного контракта и уровень аккаунта.
`game-client/src/botBehavior.ts` задаёт оборону и переговоры постоянных ботов на FFA-20 и FFA-50;
`botFrontier.ts` проверяет свободный путь и цель, `botSettlement.ts` готовит транспорт и десант;
`packages/server/src/botSocial.ts` отвечает на принятые личные сообщения, а
`scripts/botChatText.ts` форматирует английские реплики без изменения протокола.
Реальный HTTP/WS: `pnpm run smoke:bots:chat`; CPU/RSS: `pnpm run perf:bots:load`.
Параметры включения описаны в [runbook](deploy/README.md#постоянные-боты-для-заполнения-карт).

---

## Security operations на хосте

`deploy/security/records.mjs` и `edge-records.mjs` повторно проецируют bounded файлы;
`monitor.mjs` — passive detector/incident journal → numeric textfile,
`query.mjs`/`control.mjs` — root поиск/статус и аудит чтений (`moongame security`).
`install.mjs`/systemd units устанавливают ограниченный worker и signed observer bind.
`deploy/observability/main-module.mjs` сопоставляет realpath точки входа: запуск через
`current` исполняет CLI, обычный import сохраняет отсутствие побочных действий.
`deploy/caddy/edge.caddy` едет в подписанном Caddy image, `edge-logging.mjs` применяет import.
`deploy/observability/security.rules.yml` и dashboard `moongame-security` — panel-only
представление, `check-alerts.mjs` запускает pinned promtool в CI.
[Runbook](deploy/security/README.md) и [план](docs/security-operations-roadmap.md).

`deploy/resources/guard.py` — остановка писателей при ресурсном давлении; безопасная причина
ошибки измерения сохраняется в pressure marker и status. `guard.service` выделяет ресурсы
самой проверке; пороги диска и правила восстановления описаны в [ранбуке](deploy/resources/README.md).

## game-client/ — играбельный клиент и хост плейтестов

> `game-client/` содержит интерфейс матчей Averion и игровой хост для сайта и APK.
> `packages/client` предоставляет общие компоненты и отдельную PWA-оболочку.

| файл | роль |
|---|---|
| `netserver.ts` | хост плейтеста: HTTP+WS, комнаты, гейт действий, persist, метрики (`/metrics/summary`), офлайн-пробуждение. Собирается в прод-бандл |
| `bundle-netserver.mjs` | ОДНА конфигурация сборки бандла на дев и прод — чтобы они не разъехались |
| `src/main.ts` | клиент целиком: карта, HUD, панели, ввод. Большой (см. блок `REFM` в бэклоге) |
| `src/setupScreen.ts` · `src/matchJoin.ts` · `src/accountSession.ts` | выбор домов и мест из предложения сетевой сессии, опрос списка, вход и разбор отказов; поздний ответ сохраняет новый аккаунт |
| `src/matchCreation.ts` · `decisions/matchCreation.ts` | подтверждение права создания сессий; обе кнопки скрыты до серверного разрешения, привязанного к аккаунту и серверу |
| `src/protoKernel.ts` | сборка ядра игрового клиента на общем `GAME_MODULES` + `canOrder`/`canOrderAll` — проба правил с памятью ответов |
| `src/rocketMinesUi.ts` · `minestest.mjs` | карточка ракетной мины и браузерный smoke; `packages/client/src/ordnanceView.ts` рисует отфильтрованные мины и ракеты |
| `src/diploWindow.ts` · `src/diploRosterView.ts` · `diplomacytest.mjs` | окно дипломатии, поиск и список участников; сортировка/фильтры — `decisions/diploRoster.ts`, браузерная проверка — `pnpm smoke:diplomacy` |
| `src/techTree.ts` · `src/techTreeModel.ts` · `src/techTreeSide.ts` · `src/techIcons.ts` | окно «Технологии»: плитки веток, дерево плиток с линиями и окошко узла; модель науки игрока; колонка слотов, очереди и совета (на телефоне — полоса и выдвижные панели); значки. Ряды дерева и вид значка — `decisions/techTreeLayout.ts` |
| `build.mjs` | сборка клиента в самодостаточный HTML; `data-i18n` подставляется из `/localization` |
| `selfplay.mjs` · `econplaytest.mjs` | боты друг против друга: баланс и экономика |
| `perf.mjs` · `report.mjs` · `doctor.mjs` | профиль кадра; разбор JSONL-лога матча (`pnpm metrics`); проверка СВЯЗНОСТИ хоста — «почему не подключаются»: занят ли порт, какие адреса видны снаружи, не слушает ли он только loopback |
| `rehearsal.mjs` | репетиция сетевого слоя: конкурентность, дубли, реконнект, перезапуск |
| `browsertest.mjs` | смоук в настоящем браузере |

---

## packages/shared-core — детерминированное ядро

`createKernel(modules)` компилирует immutable kernel. Две чистые точки входа:
- `applyAction(state, action, ctx)` — применить намерение игрока в `ctx.now`.
- `advanceTo(state, ctx)` — сдвинуть мировые часы, запустить scheduled events.

### Модули ядра (`packages/shared-core/src/modules/`)

Полный актуальный порядок — `GAME_MODULES` в `packages/shared-core/src/gameModules.ts`,
один список на оба хоста (SLIM-4); версия манифеста меняется при изменении состава/порядка
(инвариант #6), сторож — `moduleManifest.test.ts`. Счётчик живёт в `docs/state.md` §9.
Таблица идёт в порядке `GAME_MODULES` (номер — место в массиве) и собрана grep'ом по
`api.onAction`/`api.on`/`api.hook`/`api.provideCapability`/`h.emit`/`h.schedule` в файле
модуля и его папки (имена из констант и циклов раскрыты); события, которые модуль шлёт через общие
утилиты, сюда не попадают.

Пометка `sched:` в колонке emit — событие ставится в `state.scheduled` через
`h.schedule`, а не эмитится сразу.

| # | id | файл | onAction | on (события) | hook | capability | emit · schedule |
|---|---|---|---|---|---|---|---|
| 1 | `sector` | `sector.ts` | — | — | `fleet.speed`, `economy.production`, `combat.damage`, `combat.mitigation` | — | — |
| 2 | `planet-type` | `planetType.ts` | — | — | `economy.production`, `combat.mitigation` | — | — |
| 3 | `tax` | `tax.ts` | — | — | `economy.production` | — | — |
| 4 | `faction` | `faction.ts` | — | — | `construction.requirement`, `economy.production`, `fleet.speed`, `fort.garrisonCap`, `combat.damage.parallel` | — | — |
| 5 | `control` | `control.ts` | — | `capital.designated`, `planet.captured` | `economy.production`, `construction.requirement` | — | `control.changed` |
| 6 | `integration` | `integration.ts` | — | `planet.captured`, `integration.complete`, `planet.destroyed` | `economy.production`, `construction.requirement` | — | sched: `integration.complete` |
| 7 | `hunger` | `hunger.ts` | — | — | `combat.damage` | — | — |
| 8 | `economy` | `economy.ts` | — | `time.advanced` | `time.stop` | — | — |
| 9 | `movement` | `movement.ts` | `fleet.move`, `fleet.stop` | `fleet.split`, `fleet.arrival`, `diplomacy.changed`, `diplomacy.treaty.changed`, `fleet.paceChanged`, `fleet.instantRepaired` | — | `fleet.course`, `fleet.reconcileVisibility` | `fleet.halted`, `fleet.leg`, `fleet.parked`, `fleet.departed`, `fleet.fork`, `fleet.arrived`, `fleet.transit`, `fleet.stranded` · sched: `fleet.arrival` |
| 10 | `hero` | `hero.ts` + `hero/` | `hero.ability`, `hero.spawn`, `hero.equip`, `hero.unequip`, `hero.install`, `hero.uninstall`, `hero.flagship`, `hero.mobilization.cancel` | `fleet.arrived`, `fleet.departed`, `fleet.bombard`, `battle.started`, `planet.captured`, `planet.destroyed`, `hero.siege.due`, `hero.path.expire`, `unit.died`, `fleet.destroyed`, `fleet.transit`, `fleet.fork`, `hero.respawn`, `hero.mobilization.complete`, `hero.mobilization.pump` | `fleet.speed`, `combat.damage`, `salvage.share` | `hero.casualty` | `hero.spawned`, `hero.recruited`, `hero.died`, `hero.siege.broken`, `hero.path.created`, `hero.path.expired`, `planet.destroyed`, `hero.siege.started`, `hero.siege.done`, `hero.ability.used`, `hero.respawned`, `hero.equipped`, `hero.unequipped`, `hero.installed`, `hero.uninstalled`, `hero.mobilization.started`, `hero.mobilization.cancelled`, `hero.flagship.changed`, `construction.queue.pump` · sched: `hero.mobilization.complete`, `hero.mobilization.pump`, `hero.respawn`, `hero.path.expire`, `hero.siege.due` |
| 11 | `heroEffects` | `heroEffects.ts` | — | — | `combat.damage.parallel`, `combat.damage` | `hero.effect.recall`, `hero.effect.aura`, `hero.effect.reveal`, `hero.effect.jump`, `hero.effect.decoy` | `hero.recalled`, `hero.jumped`, `hero.decoyed`, `hero.aura`, `hero.revealed` |
| 12 | `orbital` | `orbital.ts` | `fleet.orbit`, `fleet.bombard` | `fleet.split`, `unit.died`, `planet.captured`, `planet.destroyed`, `diplomacy.changed`, `fleet.arrived`, `fleet.leg`, `time.advanced`, `time.stopped` | `time.stop` | — | `aa.fired`, `planet.bombarded`, `fleet.orbit`, `fleet.bombard` |
| 13 | `combat` | `combat.ts` | `fleet.assault`, `fleet.retreat`, `battle.retreat`, `battle.attack` | `fleet.arrived`, `fleet.transit`, `diplomacy.changed`, `fleet.intercept`, `fleet.meet`, `player.eliminated`, `assault.landed`, `fleet.departed`, `planet.captured`, `planet.destroyed`, `beachhead.landed`, `combat.clocks.restore`, `combat.tick`, `fleet.launched`, `fleet.split`, `fleet.joined`, `hero.spawned`, `hero.respawned`, `pve.wave.spawned` | `fleet.speed` | `battle.pullIn`, `battle.standUp` | `battle.started`, `battle.joined`, `assault.landing`, `assault.interrupted`, `assault.cancelled`, `assault.ashore`, `beachhead.landed`, `planet.captured`, `fleet.destroyed`, `fleet.disengaged`, `battle.resolved`, `fleet.retreated`, `combat.round` · sched: `combat.tick`, `combat.clocks.restore`, `assault.landed` |
| 14 | `veteran` | `veteran.ts` | — | — | `combat.damage`, `combat.mitigation` | — | — |
| 15 | `intercept` | `intercept.ts` | — | `fleet.leg`, `fleet.parked`, `diplomacy.changed`, `battle.started` | — | — | sched: `fleet.intercept`, `fleet.meet` |
| 16 | `capture-on-arrival` | `captureOnArrival.ts` | — | `fleet.arrived`, `fleet.transit` | — | — | `planet.captured` |
| 17 | `salvage` | `salvage.ts` | — | `unit.died`, `battle.resolved`, `station.destroyed`, `time.advanced` | — | — | `salvage.paid` |
| 18 | `construction` | `construction.ts` + `construction/` | `building.construct`, `building.upgrade`, `building.repair`, `unit.build`, `construction.cancel`, `construction.resume` | `construction.complete`, `construction.queue.pump`, `building.repair.complete`, `station.destroyed`, `control.changed`, `planet.captured`, `planet.destroyed`, `building.destroyed`, `combat.round`, `planet.bombarded`, `time.advanced` | `combat.mitigation` | `building.damage`, `construction.impact`, `construction.delay`, `fleet.hullMaintenance` | `construction.queued`, `construction.queue.dropped`, `construction.started`, `building.destroyed`, `construction.cancelled`, `construction.resumed`, `building.constructed`, `building.upgraded`, `unit.built`, `hero.mobilization.pump`, `building.repair.started`, `building.repaired`, `fleet.arrived`, `fleet.parked` · sched: `construction.complete`, `construction.queue.pump`, `building.repair.complete` |
| 19 | `arsenal-sync` | `arsenalSync.ts` | `arsenal.sync` | — | — | — | — |
| 20 | `station` | `station.ts` + `station/` | `station.deploy`, `station.repair` | `station.complete`, `station.repair.complete`, `construction.started`, `construction.cancelled`, `construction.resumed`, `time.advanced`, `building.constructed`, `building.upgraded`, `building.destroyed`, `fleet.destroyed`, `planet.captured`, `player.eliminated` | `combat.mitigation` | — | `fleet.parked`, `fleet.arrived`, `station.destroyed`, `station.deployed`, `station.completed`, `station.repair.started`, `station.repaired` · sched: `station.complete`, `station.repair.complete` |
| 21 | `technology` | `technology.ts` | `technology.research`, `technology.boost`, `technology.queue`, `technology.dequeue`, `technology.queue.move` | `time.advanced`, `technology.complete`, `technology.queue.pump` | `construction.requirement`, `economy.production`, `control.limit`, `economy.unitUpkeep`, `fleet.speed`, `combat.damage.parallel` | `technology.grant` | `technology.research.started`, `technology.research.boosted`, `technology.researched`, `technology.queued`, `technology.dequeued`, `technology.queue.moved`, `technology.queue.dropped` · sched: `technology.complete`, `technology.queue.pump` |
| 22 | `scientist` | `scientist.ts` | — | — | `research.slots` | — | — |
| 23 | `steward` | `steward.ts` | `steward.delegate`, `steward.holdpoint`, `steward.report`, `steward.recall` | `planet.captured`, `planet.destroyed`, `station.destroyed`, `time.advanced` | — | — | `steward.delegated`, `steward.holdpoint`, `steward.reported`, `steward.recalled`, `steward.expired` |
| 24 | `army` | `army.ts` | `army.rally`, `army.prepare`, `army.load`, `army.unload` | `fleet.merged`, `unit.built`, `planet.captured`, `planet.destroyed`, `diplomacy.changed`, `diplomacy.mapshare.changed`, `diplomacy.treaty.changed`, `army.load.done`, `fleet.departed`, `army.unload.done` | — | — | `army.loading`, `army.loaded`, `army.load.cancelled`, `army.unload.cancelled`, `army.unloading`, `army.unloaded` · sched: `army.load.done`, `army.unload.done` |
| 25 | `pve` | `pve.ts` | `pve.boon`, `pve.abandon`, `pve.supply` | `time.advanced`, `pve.wave`, `hero.died`, `unit.died`, `shuttle.repelled`, `pd.fired`, `shuttle.intercepted`, `shuttle.lost` | `fleet.speed` | — | `diplomacy.changed`, `pve.boss.spawned`, `pve.started`, `fleet.merged`, `pve.wave.spawned`, `pve.boss.slain`, `pve.boon.taken`, `pve.abandoned`, `pve.supply.delivered` · sched: `pve.wave`, `pve.hold` |
| 26 | `fleetBrood` | `fleetBrood.ts` | — | `time.advanced`, `pve.wave.spawned`, `fleet.launched`, `fleet.brood.cycle` | — | — | `fleet.brood.grown` · sched: `fleet.brood.cycle` |
| 27 | `swarmMemory` | `swarmMemory.ts` | — | `shuttle.hit` | — | — | `swarm.observed` |
| 28 | `swarmNet` | `swarmNet.ts` | — | `pve.started`, `swarm.observed`, `swarm.adapt.done`, `fleet.merged`, `fleet.split`, `building.destroyed`, `pve.wave.spawned`, `fleet.arrived`, `fleet.transit`, `fleet.departed`, `fleet.destroyed`, `building.constructed`, `planet.captured`, `unit.built` | — | — | `swarm.net.cut` |
| 29 | `swarmAdapt` | `swarmAdapt.ts` | `swarm.adapt` | `swarm.adapt.ripe`, `pve.wave.spawned`, `fleet.merged`, `fleet.destroyed` | — | — | `swarm.adapt.started`, `swarm.adapt.done`, `swarm.adapt.lost` · sched: `swarm.adapt.ripe` |
| 30 | `swarmJournal` | `swarmJournal.ts` | — | `shuttle.repelled` | — | — | `swarm.journal.entry` |
| 31 | `missionFacts` | `missionFacts.ts` | — | `planet.captured`, `fleet.arrived`, `time.advanced` | — | — | `fleet.joined`, `refuge.found`, `evac.delivered` |
| 32 | `victory` | `victory.ts` | — | `time.advanced`, `planet.captured`, `fleet.destroyed`, `battle.resolved`, `unit.built`, `pve.hold`, `pve.abandoned`, `extraction.delivered`, `extraction.lost`, `operation.completed`, `operation.lost` | — | — | `match.ended`, `player.eliminated` |
| 33 | `fleet-ops` | `fleetOps.ts` | `fleet.launch`, `fleet.merge`, `fleet.split`, `fleet.engage` | `fleet.arrived`, `assault.landed`, `assault.interrupted`, `assault.cancelled`, `fleet.disengaged`, `fleet.retreated`, `battle.resolved` | — | — | `fleet.launched`, `fleet.merge.pending`, `fleet.leg`, `fleet.parked`, `fleet.split`, `mine.contact`, `battle.started` · sched: `fleet.arrival`, `combat.tick` |
| 34 | `promotion` | `promotion.ts` | — | `unit.built` | `combat.damage` | — | — |
| 35 | `auto-rally` | `autoRally.ts` | `rally.point` | `planet.captured`, `planet.destroyed`, `unit.built` | — | — | — |
| 36 | `diplomacy` | `diplomacy.ts` + `diplomacy/` | `diplomacy.declare`, `coalition.create`, `diplomacy.decline`, `diplomacy.withdraw`, `coalition.clock.rebase`, `coalition.leave`, `coalition.kick`, `coalition.edit`, `diplomacy.mapshare` | `coalition.departure.due`, `player.eliminated` | — | `diplomacy` | `diplomacy.changed`, `coalition.left`, `coalition.departure.scheduled`, `coalition.joined`, `diplomacy.offered`, `diplomacy.withdrawn`, `diplomacy.declined`, `coalition.updated`, `diplomacy.mapshare.changed`, `diplomacy.mapshare.offered`, `diplomacy.treaty.changed` · sched: `coalition.departure.due` |
| 37 | `espionage` | `espionage.ts` + `espionage/` | `espionage.spy`, `espionage.recall`, `espionage.cancel`, `espionage.defector.accept`, `espionage.defector.refuse` | `espionage.resolve`, `espionage.deepen`, `espionage.disrupt.end`, `espionage.sweep`, `time.advanced`, `building.constructed`, `espionage.arrive`, `espionage.recruited`, `espionage.lurk`, `capital.designated` | `economy.production`, `economy.upkeep` | — | `espionage.sent`, `espionage.aborted`, `espionage.posted`, `espionage.failed`, `espionage.detected`, `espionage.exposed`, `espionage.succeeded`, `intel.stolen`, `intel.deepened`, `intel.lost`, `espionage.counter.caught`, `espionage.counter.lost`, `espionage.recalled`, `espionage.home`, `espionage.arrived`, `espionage.waiting`, `espionage.started`, `espionage.recruited`, `espionage.caught`, `espionage.cancelled`, `espionage.defector`, `espionage.defector.fled`, `espionage.defector.joined` · sched: `espionage.resolve`, `espionage.deepen`, `espionage.disrupt.end`, `espionage.lurk`, `espionage.sweep` |
| 38 | `spy-levels` | `spyLevels.ts` | — | `espionage.succeeded`, `espionage.failed`, `intel.stolen`, `espionage.started`, `spyLevels.reconDay`, `espionage.detected`, `espionage.counter.caught` | `espionage.chance`, `espionage.detect`, `espionage.hours`, `espionage.cost` | — | `espionage.xp`, `espionage.rankUp` · sched: `spyLevels.reconDay` |
| 39 | `bot-diplomacy` | `botDiplomacy.ts` | — | `diplomacy.offered`, `diplomacy.changed`, `espionage.detected`, `player.eliminated`, `time.advanced` | — | `market.embargo` | `diplomacy.changed`, `diplomacy.declined` |
| 40 | `market` | `market.ts` | `market.list`, `market.take`, `market.cancel` | — | — | — | `market.listed`, `market.traded`, `market.cancelled` |
| 41 | `capital` | `capital.ts` | `capital.designate` | — | — | — | `capital.designated` |
| 42 | `standing-orders` | `standingOrders.ts` | `order.auto`, `order.retreat`, `order.chain`, `chain.stamp` | `time.advanced` | — | — | — |
| 43 | `shuttle` | `shuttle.ts` + `shuttle/` | `shuttle.strike`, `shuttle.patrol`, `shuttle.recall`, `shuttle.redirect`, `shuttle.hold`, `shuttle.relocate`, `shuttle.split`, `shuttle.merge`, `shuttle.load`, `shuttle.unload` | `shuttle.load.done`, `shuttle.lost`, `fleet.departed`, `fleet.merged`, `shuttle.arrived`, `shuttle.patrol.resume`, `shuttle.chase`, `shuttle.patrol.tick`, `building.destroyed`, `time.advanced`, `planet.captured`, `planet.destroyed`, `station.destroyed`, `pd.reload` | `time.stop` | `missile.flew`, `shuttle.resizeHangar` | `shuttle.repelled`, `beachhead.landed`, `planet.captured`, `shuttle.landed`, `shuttle.lost`, `shuttle.diverted`, `shuttle.launched`, `fleet.destroyed`, `shuttle.missileDowned`, `shuttle.hit`, `shuttle.mineCleared`, `pd.mineCleared`, `shuttle.hold.ended`, `shuttle.intercepted`, `planet.bombarded`, `squadron.split`, `squadron.merged`, `shuttle.loaded`, `shuttle.unloaded`, `pd.fired`, `career.casualty` · sched: `shuttle.load.done`, `shuttle.arrived`, `shuttle.chase`, `shuttle.patrol.tick`, `shuttle.patrol.resume`, `pd.reload` |
| 44 | `forced-march` | `forcedMarch.ts` | `fleet.forcemarch` | `time.advanced`, `fleet.arrived` | `fleet.speed` | `fleet.marchWear` | `fleet.paceChanged` |
| 45 | `instant-repair` | `instantRepair.ts` | `fleet.premiumRepair` (только хост) | — | — | — | `fleet.instantRepaired` |
| 46 | `effects` | `effects.ts` | — | `planet.captured`, `time.advanced` | — | — | `effect.applied` |
| 47 | `seatClaim` | `seatClaim.ts` | `seat.claim`, `seat.confirm`, `seat.release`, `seat.kick` | — | — | — | `seat.claimed`, `seat.seated`, `seat.released`, `seat.kicked` |
| 48 | `visibility` | `visibility.ts` | — | `time.advanced`, `planet.captured`, `fleet.arrived`, `fleet.leg` | `time.stop` | — | — |
| 49 | `trader` | `trader.ts` | `trader.buy`, `trader.sell`, `trader.swap` | — | — | — | `trader.bought`, `trader.sold`, `trader.swapped` |
| 50 | `loadoutEffects` | `loadoutEffects.ts` | `fleet.radarPulse` | — | `combat.retreatToll`, `salvage.share` | — | — |
| 51 | `minefield` | `minefield.ts` | `fleet.layMines` | `mines.armed`, `fleet.leg`, `fleet.arrived`, `fleet.transit`, `fleet.intercept`, `fleet.meet`, `mine.contact`, `time.advanced` | — | — | `unit.died`, `mines.triggered`, `fleet.destroyed`, `mines.installing`, `mines.laid`, `fleet.parked` · sched: `mines.armed` |
| 52 | `rocketMines` | `rocketMines.ts` | `fleet.deployRocketMine`, `rocketMine.mode`, `rocketMine.disarm` | `rocketMine.armed`, `rocketMine.scan`, `time.stopped`, `time.advanced`, `rocketMine.flight`, `rocketMine.impact`, `fleet.leg`, `fleet.destroyed`, `fleet.merged`, `battle.started`, `fleet.parked` | `time.stop` | — | `fleet.destroyed`, `rocketMine.launched`, `rocketMine.intercepted`, `rocketMine.installing`, `rocketMine.modeChanged`, `rocketMine.disarmed`, `rocketMine.cancelled`, `rocketMine.ready`, `rocketMine.hit`, `rocketMine.detonated`, `missile.missed` · sched: `rocketMine.impact`, `rocketMine.scan`, `rocketMine.flight`, `rocketMine.armed` |
| 53 | `rendezvous` | `rendezvous.ts` | `ally.order`, `ally.cancel` | `fleet.arrived`, `planet.captured`, `fleet.destroyed`, `fleet.merged`, `player.eliminated` | — | — | `diplomacy.changed`, `ally.contact`, `ally.ordered`, `ally.order.cancelled`, `ally.order.done`, `ally.order.lost` |
| 54 | `extraction` | `extraction.ts` | `extraction.start` | `time.advanced`, `fleet.merged`, `fleet.destroyed`, `fleet.arrived`, `ally.contact` | — | — | `extraction.delivered`, `extraction.started`, `extraction.lost`, `extraction.completed` |
| 55 | `operation` | `operation.ts` | — | `fleet.merged`, `fleet.split`, `time.advanced`, `planet.captured`, `battle.resolved`, `fleet.destroyed`, `evac.delivered` | — | — | `operation.force.broken`, `operation.lost`, `operation.completed` |
| 56 | `captive` | `captive.ts` | `captive.load` | `planet.captured`, `planet.destroyed`, `fleet.merged`, `fleet.destroyed`, `time.advanced`, `fleet.arrived` | — | — | `captive.lost`, `captive.taken`, `captive.loaded`, `captive.delivered` |
| 57 | `cloak-field` | `cloakField.ts` | — | `battle.started`, `battle.joined`, `planet.bombarded`, `shuttle.launched` | — | `cloak.exposeBattle` | — |
| 58 | `missiles` | `missiles.ts` | `missile.launch` | — | — | — | `missile.launched` |
| 59 | `auto-merge` | `autoMerge.ts` | — | `fleet.arrived` | — | — | — |


### Карта хуков (кто регистрирует → кто вызывает)

| hook | регистрируют (в порядке `GAME_MODULES`) | вызывает (`packages/shared-core/src/`) |
|---|---|---|
| `combat.damage` | `sector` → `hunger` → `hero` → `heroEffects` → `veteran` → `promotion` | `util/combat.ts` |
| `combat.damage.parallel` | `faction` → `heroEffects` → `technology` | `util/combat.ts` |
| `combat.mitigation` | `sector` → `planet-type` → `veteran` → `construction` → `station` | `util/combat.ts` |
| `combat.retreatToll` | `loadoutEffects` | `modules/combat.ts` |
| `construction.requirement` | `faction` → `control` → `integration` → `technology` | `modules/construction/kit.ts`, `modules/construction/controlRecheck.ts`, `modules/hero/deployment.ts`, `modules/station.ts` |
| `control.limit` | `technology` | `modules/control.ts` |
| `economy.production` | `sector` → `planet-type` → `tax` → `faction` → `control` → `integration` → `technology` → `espionage` | `modules/economy.ts` (аргументы `planetId`, `from`, `to`; у мира со стройкой за порогом — мгновение, `from === to`) |
| `economy.unitUpkeep` | `technology` | `modules/economy.ts` (множитель содержания войск, база 1, аргумент `playerId`) |
| `economy.upkeep` | `espionage` | `modules/economy.ts` (весь дневной счёт игрока, аргумент `playerId`; `espionage` добавляет зарплату шпионов) |
| `espionage.agents` | — (шов, никто не регистрирует) | `util/spyLife.ts` |
| `espionage.chance` | `spy-levels` | `modules/espionage.ts` |
| `espionage.cost` | `spy-levels` | `modules/espionage.ts` |
| `espionage.detect` | `spy-levels` | `modules/espionage.ts` |
| `espionage.duration` | — (шов, никто не регистрирует) | `modules/espionage.ts` |
| `espionage.hours` | `spy-levels` | `modules/espionage.ts` (срок дела и шага слоя разведки, аргументы `playerId`, `spyId`, `kind`) |
| `espionage.kill` | — (шов, никто не регистрирует) | `modules/espionage.ts` |
| `espionage.quality` | — (шов, никто не регистрирует) | `util/spyDeeds.ts` |
| `espionage.salary` | — (шов, никто не регистрирует) | `modules/espionage/economy.ts` |
| `espionage.speed` | — (шов, никто не регистрирует) | `util/spyLife.ts` |
| `espionage.turn` | — (шов, никто не регистрирует) | `modules/espionage/defector.ts` |
| `fleet.speed` | `sector` → `faction` → `hero` → `combat` → `technology` → `pve` → `forced-march` | `modules/movement.ts` |
| `fort.garrisonCap` | `faction` | `modules/construction/kit.ts` |
| `research.slots` | `scientist` | `modules/technology.ts` |
| `salvage.share` | `hero` → `loadoutEffects` | `modules/salvage.ts` |
| `time.stop` | `economy` → `orbital` → `shuttle` → `visibility` → `rocketMines` | `kernel/kernel.ts` (режет отрезок `advanceTo` шагом `time.stopped`) |
| `victory.score` | — (шов, никто не регистрирует) | `modules/victory.ts` |

Хуки без регистраций — **швы для будущих модулей**: их зовут, но никто не регистрирует, и
пайплайн честно возвращает базу (инвариант #3 — «нет модуля → базовый дефолт»).

### Карта событий (кто эмитит → кто слушает)

| событие | эмитят | слушают (`api.on`) |
|---|---|---|
| `aa.fired` | `orbital` | — |
| `ally.contact` | `rendezvous` | `extraction` |
| `ally.order.cancelled` | `rendezvous` | — |
| `ally.order.done` | `rendezvous` | — |
| `ally.order.lost` | `rendezvous` | — |
| `ally.ordered` | `rendezvous` | — |
| `army.load.cancelled` | `army` | — |
| `army.load.done` | `army`* | `army` |
| `army.loaded` | `army` | — |
| `army.loading` | `army` | — |
| `army.unload.cancelled` | `army` | — |
| `army.unload.done` | `army`* | `army` |
| `army.unloaded` | `army` | — |
| `army.unloading` | `army` | — |
| `assault.ashore` | `combat` | — |
| `assault.cancelled` | `combat` | `fleet-ops` |
| `assault.interrupted` | `combat` | `fleet-ops` |
| `assault.landed` | `combat`* | `combat`, `fleet-ops` |
| `assault.landing` | `combat` | — |
| `battle.joined` | `combat` | `cloak-field` |
| `battle.resolved` | `combat` | `salvage`, `victory`, `fleet-ops`, `operation` |
| `battle.started` | `combat`, `fleet-ops` | `hero`, `intercept`, `rocketMines`, `cloak-field` |
| `beachhead.landed` | `combat`, `shuttle` | `combat` |
| `building.constructed` | `construction` | `station`, `swarmNet`, `espionage` |
| `building.destroyed` | `construction` | `construction`, `station`, `swarmNet`, `shuttle` |
| `building.upgraded` | `construction` | `station` |
| `capital.designated` | `capital` | `control`, `espionage` |
| `career.casualty` | `shuttle` | — (сервер не рассылает его никому) |
| `captive.delivered` | `captive` | — |
| `captive.loaded` | `captive` | — |
| `captive.lost` | `captive` | — |
| `captive.taken` | `captive` | — |
| `coalition.departure.due` | `diplomacy`* | `diplomacy` |
| `coalition.departure.scheduled` | `diplomacy` | — |
| `coalition.joined` | `diplomacy` | — |
| `coalition.left` | `diplomacy` | — |
| `coalition.updated` | `diplomacy` | — |
| `combat.clocks.restore` | — (ставит `util/battleContinuity.ts`) | `combat` |
| `combat.round` | `combat` | `construction` |
| `combat.tick` | `combat`*, `fleet-ops`* | `combat` |
| `construction.cancelled` | `construction` | `station` |
| `construction.complete` | `construction`* | `construction` |
| `construction.queue.dropped` | `construction` | — |
| `construction.queue.pump` | `construction`*, `hero` | `construction` |
| `construction.queued` | `construction` | — |
| `construction.resumed` | `construction` | `station` |
| `construction.started` | `construction` | `station` |
| `control.changed` | `control` | `construction` |
| `diplomacy.changed` | `pve`, `diplomacy`, `bot-diplomacy`, `rendezvous` | `movement`, `orbital`, `combat`, `intercept`, `army`, `bot-diplomacy` |
| `diplomacy.declined` | `diplomacy`, `bot-diplomacy` | — |
| `diplomacy.mapshare.changed` | `diplomacy` | `army` |
| `diplomacy.mapshare.offered` | `diplomacy` | — |
| `diplomacy.offered` | `diplomacy` | `bot-diplomacy` |
| `diplomacy.treaty.changed` | `diplomacy` | `movement`, `army` |
| `diplomacy.withdrawn` | `diplomacy` | — |
| `effect.applied` | `effects` | — |
| `espionage.aborted` | `espionage` | — |
| `espionage.arrive` | `espionage`* (через `util/spyLife.ts`) | `espionage` |
| `espionage.arrived` | `espionage` | — |
| `espionage.cancelled` | `espionage` | — |
| `espionage.caught` | `espionage` | — |
| `espionage.counter.caught` | `espionage` | `spy-levels` |
| `espionage.counter.lost` | `espionage` | — |
| `espionage.deepen` | `espionage`* | `espionage` |
| `espionage.defector` | `espionage` | — |
| `espionage.defector.fled` | `espionage` | — |
| `espionage.defector.joined` | `espionage` | — |
| `espionage.detected` | `espionage` | `spy-levels`, `bot-diplomacy` |
| `espionage.disrupt.end` | `espionage`* | `espionage` |
| `espionage.exposed` | `espionage` | — |
| `espionage.failed` | `espionage` | `spy-levels` |
| `espionage.home` | `espionage` | — |
| `espionage.rankUp` | `spy-levels` | `game-client/src/eventFeed.ts` |
| `espionage.lurk` | `espionage`* | `espionage` |
| `espionage.posted` | `espionage` | — |
| `espionage.recalled` | `espionage` | — |
| `espionage.recruited` | `espionage` | `espionage` |
| `espionage.resolve` | `espionage`* | `espionage` |
| `espionage.sent` | `espionage` | — |
| `espionage.started` | `espionage` | `spy-levels` |
| `espionage.succeeded` | `espionage` | `spy-levels` |
| `espionage.sweep` | `espionage`* | `espionage` |
| `espionage.waiting` | `espionage` | — |
| `espionage.xp` | `spy-levels` | `game-client/src/eventFeed.ts` |
| `evac.delivered` | `missionFacts` | `operation` |
| `extraction.completed` | `extraction` | — |
| `extraction.delivered` | `extraction` | `victory` |
| `extraction.lost` | `extraction` | `victory` |
| `extraction.started` | `extraction` | — |
| `fleet.arrival` | `movement`*, `fleet-ops`* | `movement` |
| `fleet.arrived` | `movement`, `construction`, `station` | `hero`, `orbital`, `combat`, `capture-on-arrival`, `swarmNet`, `missionFacts`, `fleet-ops`, `forced-march`, `visibility`, `minefield`, `rendezvous`, `extraction`, `captive`, `auto-merge` |
| `fleet.bombard` | `orbital` | `hero` |
| `fleet.brood.cycle` | `fleetBrood`* | `fleetBrood` |
| `fleet.brood.grown` | `fleetBrood` | — |
| `fleet.departed` | `movement` | `hero`, `combat`, `army`, `swarmNet`, `shuttle` |
| `fleet.destroyed` | `combat`, `shuttle`, `minefield`, `rocketMines` | `hero`, `station`, `swarmNet`, `swarmAdapt`, `victory`, `rocketMines`, `rendezvous`, `extraction`, `operation`, `captive` |
| `fleet.disengaged` | `combat` | `fleet-ops` |
| `fleet.fork` | `movement` | `hero` |
| `fleet.halted` | `movement` | — |
| `fleet.instantRepaired` | `instant-repair` | `movement` |
| `fleet.intercept` | `intercept`* | `combat`, `minefield` |
| `fleet.joined` | `missionFacts` | `combat` |
| `fleet.launched` | `fleet-ops` | `combat`, `fleetBrood` |
| `fleet.leg` | `movement`, `fleet-ops` | `orbital`, `intercept`, `minefield`, `rocketMines`, `visibility` |
| `fleet.meet` | `intercept`* | `combat`, `minefield` |
| `fleet.merge.pending` | `fleet-ops` | — |
| `fleet.merged` | `pve` | `army`, `swarmNet`, `swarmAdapt`, `shuttle`, `rocketMines`, `rendezvous`, `extraction`, `operation`, `captive` |
| `fleet.orbit` | `orbital` | — |
| `fleet.paceChanged` | `forced-march` | `movement` |
| `fleet.parked` | `movement`, `station`, `minefield`, `construction`, `fleet-ops` | `intercept`, `rocketMines` |
| `fleet.retreated` | `combat` | `fleet-ops` |
| `fleet.split` | `fleet-ops` | `movement`, `orbital`, `combat`, `swarmNet`, `operation` |
| `fleet.stranded` | `movement` | — |
| `fleet.transit` | `movement` | `hero`, `combat`, `capture-on-arrival`, `swarmNet`, `minefield` |
| `hero.ability.used` | `hero` | — |
| `hero.aura` | `heroEffects` | — |
| `hero.decoyed` | `heroEffects` | — |
| `hero.died` | `hero` | `pve` |
| `hero.equipped` | `hero` | — |
| `hero.flagship.changed` | `hero` | — |
| `hero.installed` | `hero` | — |
| `hero.jumped` | `heroEffects` | — |
| `hero.mobilization.cancelled` | `hero` | — |
| `hero.mobilization.complete` | `hero`* | `hero` |
| `hero.mobilization.pump` | `construction`, `hero`* | `hero` |
| `hero.mobilization.started` | `hero` | — |
| `hero.path.created` | `hero` | — |
| `hero.path.expire` | `hero`* | `hero` |
| `hero.path.expired` | `hero` | — |
| `hero.recalled` | `heroEffects` | — |
| `hero.recruited` | `hero` | — |
| `hero.respawn` | `hero`* | `hero` |
| `hero.respawned` | `hero` | `combat` |
| `hero.revealed` | `heroEffects` | — |
| `hero.siege.broken` | `hero` | — |
| `hero.siege.done` | `hero` | — |
| `hero.siege.due` | `hero`* | `hero` |
| `hero.siege.started` | `hero` | — |
| `hero.spawned` | `hero` | `combat` |
| `hero.unequipped` | `hero` | — |
| `hero.uninstalled` | `hero` | — |
| `integration.complete` | `integration`* | `integration` |
| `intel.deepened` | `espionage` | — |
| `intel.lost` | `espionage` | — |
| `intel.stolen` | `espionage` | `spy-levels` |
| `market.cancelled` | `market` | — |
| `market.listed` | `market` | — |
| `market.traded` | `market` | — |
| `match.ended` | `victory` | — |
| `mine.contact` | `fleet-ops` | `minefield` |
| `mines.armed` | `minefield`* | `minefield` |
| `mines.installing` | `minefield` | — |
| `mines.laid` | `minefield` | — |
| `mines.triggered` | `minefield` | — |
| `missile.launched` | `missiles` | — |
| `missile.missed` | `rocketMines` | — |
| `operation.completed` | `operation` | `victory` |
| `operation.force.broken` | `operation` | — |
| `operation.lost` | `operation` | `victory` |
| `pd.fired` | `shuttle` | `pve` |
| `pd.mineCleared` | `shuttle` | — |
| `pd.reload` | `shuttle`* | `shuttle` |
| `planet.bombarded` | `orbital`, `shuttle` | `construction`, `cloak-field` |
| `planet.captured` | `combat`, `capture-on-arrival`, `shuttle`, `diplomacy` | `control`, `integration`, `hero`, `orbital`, `combat`, `construction`, `army`, `diplomacy`, `station`, `steward`, `swarmNet`, `missionFacts`, `victory`, `auto-rally`, `shuttle`, `effects`, `visibility`, `rendezvous`, `operation`, `captive` |
| `planet.destroyed` | `hero` | `integration`, `hero`, `orbital`, `combat`, `construction`, `steward`, `army`, `auto-rally`, `shuttle`, `captive` |
| `player.eliminated` | `victory` | `combat`, `station`, `diplomacy`, `bot-diplomacy`, `rendezvous` |
| `pve.abandoned` | `pve` | `victory` |
| `pve.boon.taken` | `pve` | — |
| `pve.boss.slain` | `pve` | — |
| `pve.boss.spawned` | `pve` | — |
| `pve.hold` | `pve`* | `victory` |
| `pve.started` | `pve` | `swarmNet` |
| `pve.supply.delivered` | `pve` | — |
| `pve.wave` | `pve`* | `pve` |
| `pve.wave.spawned` | `pve` | `combat`, `fleetBrood`, `swarmNet`, `swarmAdapt` |
| `refuge.found` | `missionFacts` | — |
| `rocketMine.armed` | `rocketMines`* | `rocketMines` |
| `rocketMine.cancelled` | `rocketMines` | — |
| `rocketMine.detonated` | `rocketMines` | — |
| `rocketMine.disarmed` | `rocketMines` | — |
| `rocketMine.flight` | `rocketMines`*, `missiles`* (оба через `util/missileFlight.ts`) | `rocketMines` |
| `rocketMine.hit` | `rocketMines` | — |
| `rocketMine.impact` | `rocketMines`*, `missiles`* (оба через `util/missileFlight.ts`) | `rocketMines` |
| `rocketMine.installing` | `rocketMines` | — |
| `rocketMine.intercepted` | `rocketMines` | — |
| `rocketMine.launched` | `rocketMines` | — |
| `rocketMine.modeChanged` | `rocketMines` | — |
| `rocketMine.ready` | `rocketMines` | — |
| `rocketMine.scan` | `rocketMines`* | `rocketMines` |
| `salvage.paid` | `salvage` | — |
| `seat.claimed` | `seatClaim` | — |
| `seat.kicked` | `seatClaim` | — |
| `seat.released` | `seatClaim` | — |
| `seat.seated` | `seatClaim` | — |
| `shuttle.arrived` | `shuttle`* | `shuttle` |
| `shuttle.chase` | `shuttle`* | `shuttle` |
| `shuttle.diverted` | `shuttle` | — |
| `shuttle.hit` | `shuttle` | `swarmMemory` |
| `shuttle.hold.ended` | `shuttle` | — |
| `shuttle.intercepted` | `shuttle` | `pve` |
| `shuttle.landed` | `shuttle` | — |
| `shuttle.launched` | `shuttle` | `cloak-field` |
| `shuttle.load.done` | `shuttle` (sched) | `shuttle` |
| `shuttle.loaded` | `shuttle` | — |
| `shuttle.lost` | `shuttle` | `pve`, `shuttle` |
| `shuttle.mineCleared` | `shuttle` | — |
| `shuttle.missileDowned` | `shuttle` | — |
| `shuttle.patrol.resume` | `shuttle`* | `shuttle` |
| `shuttle.patrol.tick` | `shuttle`* | `shuttle` |
| `shuttle.repelled` | `shuttle` | `pve`, `swarmJournal` |
| `shuttle.unloaded` | `shuttle` | — |
| `spyLevels.reconDay` | `spy-levels`* | `spy-levels` |
| `squadron.merged` | `shuttle` | — |
| `squadron.split` | `shuttle` | — |
| `station.complete`, `station.repair.complete` | `station` (scheduled) | `station` |
| `station.completed`, `station.repair.started`, `station.repaired` | `station` | — |
| `station.internal.damaged` | `util/combat.ts` | — |
| `building.repair.complete` | `construction` (scheduled) | `construction` |
| `building.repair.started`, `building.repaired` | `construction` | — |
| `station.deployed` | `station` | — |
| `station.destroyed` | `station` | `salvage`, `construction`, `steward`, `shuttle` |
| `steward.delegated` | `steward` | — |
| `steward.expired` | `steward` | — |
| `steward.holdpoint` | `steward` | — |
| `steward.recalled` | `steward` | — |
| `steward.reported` | `steward` | — |
| `swarm.adapt.done` | `swarmAdapt` | `swarmNet` |
| `swarm.adapt.lost` | `swarmAdapt` | — |
| `swarm.adapt.ripe` | `swarmAdapt`* | `swarmAdapt` |
| `swarm.adapt.started` | `swarmAdapt` | — |
| `swarm.journal.entry` | `swarmJournal` | — |
| `swarm.net.cut` | `swarmNet` | — |
| `swarm.observed` | `swarmMemory` | `swarmNet` |
| `technology.complete` | `technology`* | `technology` |
| `technology.dequeued` | `technology` | — |
| `technology.queue.dropped` | `technology` | — |
| `technology.queue.moved` | `technology` | — |
| `technology.queue.pump` | `technology`* | `technology` |
| `technology.queued` | `technology` | — |
| `technology.research.boosted` | `technology` | — |
| `technology.research.started` | `technology` | — |
| `technology.researched` | `technology` | — |
| `time.advanced` | kernel (`advanceTo`) | `economy`, `orbital`, `salvage`, `construction`, `technology`, `steward`, `pve`, `fleetBrood`, `missionFacts`, `victory`, `espionage`, `bot-diplomacy`, `standing-orders`, `shuttle`, `forced-march`, `effects`, `visibility`, `minefield`, `rocketMines`, `extraction`, `operation`, `captive`, `station` |
| `time.stopped` | kernel (`advanceTo`, по хуку `time.stop`) | `orbital`, `rocketMines` |
| `trader.bought` | `trader` | — |
| `trader.sold` | `trader` | — |
| `trader.swapped` | `trader` | — |
| `unit.built` | `construction` | `army`, `swarmNet`, `victory`, `promotion`, `auto-rally` |
| `unit.died` | `minefield` | `hero`, `orbital`, `salvage`, `pve` |

`*` у эмитента — событие ПЛАНИРУЕТСЯ (`h.schedule`), то есть срабатывает позже, в
`advanceTo`, в порядке `(at, seq)`. Пустой столбец «слушают» — событие существует для
клиента/логов, ядро на него не реагирует.

### Точки входа ядра

| файл | экспорт | назначение |
|---|---|---|
| `kernel/kernel.ts` | `createKernel(modules)` | компиляция immutable kernel |
| `gameModules.ts` | `GAME_MODULES` | состав и порядок модулей обоих хостов (инвариант #6) |
| `kernel/kernel.ts` | `Kernel.applyAction(state, action, ctx)` | чистое применение действия |
| `kernel/kernel.ts` | `Kernel.advanceTo(state, ctx)` | сдвиг часов + scheduled events |
| `kernel/kernel.ts` | `Kernel.canApply` / `canApplyAll` | «можно ли?» ЗАРАНЕЕ (RULES-1/3) — тот же прогон, результат выброшен |
| `state/radarSignals.ts` | `detectSignals`, `signatureSize`, `radarThreshold` | сила сигнала группы и чувствительность радара; `visibility.ts:radarSignatures` собирает источники и скрытые контакты |
| `state/gameState.ts` | `GameState`, `createInitialState`, `Player`, `Planet`, `Fleet`; реэкспорт `MatchState` | типы состояния |
| `state/matchState.ts` · `state/capitalVictory.ts` | `MatchState`, `capitalVictoryStatus` | результат, закреплённый вес зданий и публичные цели столиц |
| `state/buildFromMap.ts` | `buildStateFromMap(map, data, opts)` | посев матча из карты |
| `state/diplomacy.ts` | `getStance`, `setStance`, `pairKey`, `DEFAULT_STANCE` | дипломатия |
| `state/botFavour.ts` | `botFavour`, `botEmbargoes`, `favourBelow`, `FAVOUR_*` | шкала расположения ботов (счётчик `approval` сеет игровой клиент) |
| `data/schemas.ts` · `data/victorySchema.ts` | `GameDataSchema`, `parseGameData`, `ModeVictorySchema`, `ScoringRulesSchema` | zod-схемы контента и правил победы |
| `data/mapSchema.ts` | `MatchMapSchema`, `MatchMap`, `avaShape`, `MapSlot` | zod-схемы карт |
| `action/types.ts` | `Action`, `Context`, `MatchConfig`, `VictoryConfig`, `timeScaleOf` | типы действий |
| `util/time.ts` | `MS_PER_DAY`, `MS_PER_HOUR` | константы времени |
| `state/battleReadout.ts` | `inspectBattle` | урон и бафы/дебафы участников через `traceHooks` |
| `util/combat.ts` | `isHostile`, `posAt`, `laneOccupancy` | утилиты боя |
| `util/battleClocks.ts` | `orderBattleAttack`, `scheduleTick` | личные часы и повторные приказы атаки |
| `util/battleContinuity.ts` | `retainBattleAfterRetreat`, `restoreBattleClocks`, `roadBattleSides` | продолжение боя без лишних залпов и разрыва сцепки |

---

## packages/action-layer — гейт действий

| файл | экспорт | назначение |
|---|---|---|
| `gate.ts` | `ActionGate` | гейт: envelope validation → zod payload → auth → idempotency → sequence |
| `envelope.ts` | `createActionEnvelope`, `validateActionEnvelope`, `authorizeActionEnvelope` | обёртка `action.v1` |
| `shared-core/src/actions/payloadSchemas.ts` | `actionPayloadSchemas`, `isValidActionPayload`, `CLIENT_ACTION_TYPES` | zod-схема payload по типу действия; гейт получает валидатор параметром |
| `receipts.ts` | `ActionReceiptStore`, `InMemoryActionReceiptStore` | квитанции идемпотентности; durable-стор — `packages/server/src/store/` |
| `sequence.ts` | `InMemorySequenceGate` | строгая последовательность per-session `clientSeq` |
| `errors.ts` | `E_*` stable error codes | fail-secure коды |

---

## packages/protocol — общий контракт и правила ввода

| файл | экспорт | назначение |
|---|---|---|
| `src/index.ts` | `MatchSummary`, `Ping`, `ChatMessage`, `ServerErrorCode`, `parseClientMessage`/`serializeServerMessage` | провод сервер↔клиент, объявленный один раз (NETA2-4); клиент берёт отсюда только типы |
| `src/inputPolicy.ts` | `passwordIssue`, `validLoginPassword`, `blockedPublicName`, `closedInput`, `parseRecoveryEmail`, `sanitizeChatText` | общая политика создания пароля, legacy-входа, публичных имён и текстовых полей; серверная проверка и подсказки обоих клиентов |
| `src/telemetry.ts` | `TELEMETRY_EVENTS` | словарь событий клиентской телеметрии (`POST /telemetry`) |
| `src/news.ts`, `metaEconomy*.ts`, `commerce.ts`, `corpInfrastructure.ts`, `playerProfile.ts` | типы | контракты ленты, мета-экономики, магазина, корпораций и профиля |

---

## packages/server — авторитетный сервер

| файл | экспорт | назначение |
|---|---|---|
| `main.ts` | `startServer({sendRecoveryMail})` | запуск сервера: Fastify + WS + persist + clockDriver; адаптеры и fatal handlers подключает внешний `scripts/server.ts` |
| `matchRoom.ts` | `MatchRoom` | advance → applyAction → per-player fog deltas; durable persist |
| `matchRoomTypes.ts` | `MatchRoomOptions`, `RoomPeer`, `RoomObservation`, `SubmitResult`, `ActionReceipt` | публичные типы комнаты (опции, сокет, поток наблюдений); `matchRoom.ts` их реэкспортирует |
| `roomSocial.ts` | `RoomSocial` | метки союзников и чат сессии одной комнаты: права, лимиты, история; сокеты, часы и союзы даёт `MatchRoom` |
| `eventFog.ts` | `eventVisibleTo`, `OWNER_ONLY_EVENTS`, `PUBLIC_EVENTS` | фог событий: кому из игроков рассылка `MatchRoom` отдаёт доменное событие; ключи payload сверяет `eventFogContract.test.ts` |
| `scenario.ts` | `DEV_MODULES`, `MODULE_MANIFEST_VERSION`, `createDevMatch`, `loadShippedData` | модуль-манифест + посев матча |
| `matchRegistry.ts` | `MatchRegistry`, `sessionMeta`, `MATCH_ARCHIVE_MS` | лента матчей, автоматический архив участников и срок просмотра |
| `matchArchive.ts` | `ArchiveRoomCache`, `archiveExpired` | ограниченные загрузки замерших карт по запросу, общий лимит комнат и проверка срока |
| `matchArchiveCatalog.ts` | `PostgresArchiveCatalog`, `StoreArchiveCatalog` | список архива участника по кратким метаданным без загрузки миров |
| `matchArchiveMetadata.ts` | `archiveMetadataOf`, `archiveStateBytes` | компактные метаданные и размер состояния для ограниченного просмотра |
| `roomRegistry.ts` | `LazyRoomRegistry`, `InMemoryRoomRegistry` | маршрутизация, hibernation и истечение срока уже загруженных архивов |
| `matchApi.ts` | `GET /matches` | match-browser read-model |
| `matchFactory.ts` | `createMatch` | фабрика матчей |
| `matchCreationAccess.ts` | `matchCreationAccess` | production allowlist UUID для создания сессий |
| `matchCapabilitiesApi.ts` | `GET /matches/capabilities` | право создания без списка UUID; единая политика с `POST /matches` |
| `operatorMatchApi.ts` | `POST /metrics/matches` | создание сессии с картой и скоростью; полный операторский ключ |
| `sessionSpeed.ts` | `sessionSpeed` | скорость из сохранённых часов либо настройка новой сессии |
| `clockDriver.ts` | `clockDriver` | v1 offline scheduler (`msUntilNextEvent` → tick) |
| `standingOrderDriver.ts` | `standingOrderDriver` | драйвер постоянных приказов |
| `pveOrchestrator.ts` | `pveOrders(state, data, {session, seq})` | PVE-5: тактика волн Роя — ЧИСТАЯ функция → `Action[]`, подаётся через `serverOrders` (ADR `docs/explanations/05-pve-ai-placement.md`: тактика NPC не входит в контракт реплея, поэтому живёт на сервере, а не в модуле ядра) |
| `matchId.ts` | `newMatchId()`, `freeMatchId` | ADDR-1: номер партии — 8 случайных цифр, один источник для обоих хостов; старые `m-<uuid>`/`proto` остаются действительными |
| `joinSeat.ts` / `matchRoster.ts` / `seatExpiry.ts` | посадка на место, ростер, истечение брони | ENTRY/REL-5 |
| `store/` | `PostgresStore`, `MatchSnapshot`, `StoredReceipt` | Postgres JSONB persistence; SLIM-5: домены в `store/postgres/` и `store/memory/` (партии, аккаунты, корпорации, AvA, новости, арсенал, друзья, push), схема — `store/postgres/schema.ts`; `postgres.ts`/`memory.ts` — бочки реэкспорта |
| `auth.ts` | `verifyJoinToken`, `signJoinToken`, сессионный JWT | join-токен и сессия (`AUTH_JWT_SECRET`), Origin allowlist |
| `authApi.ts` | password auth, `pwFingerprint` | аутентификация |
| `protocol.ts` | реэкспорт `@void/protocol` | сам провод объявлен в `packages/protocol` (NETA2-4) |
| `wsServer.ts` | `WsServer` | WebSocket/HTTP, server requestId и audit context |
| `securityAudit.ts` / `dailyJsonl.ts` | `SecurityAudit`, `DailyJsonl` | v2 auth/input/mutation/lifecycle, HMAC, bounded persistent journals/heartbeat/loss |
| `accountErasureWorker.ts` | `eraseAccountLogs` | offline actor/target scrub, включая security incidents |
| `serverWiring.ts` | wiring | восстановление комнаты, persistence и clock driver |
| `matchRules.ts` | `loadCompatibleSnapshot`, `matchRules` | оба хоста: версии/хэш, фиксированная миграция старых снимков, изоляция несовместимых партий |
| `serverConfig.ts` | `ServerConfig`, `configFromEnv`, `checkProductionReadiness` | конфигурация из env (`GATE`, `ALLOWED_ORIGINS`…); `PROD=1` не стартует без секретов и TLS |
| `rateLimit.ts` | `slidingWindowIpLimiter` | rate limiting |
| `arsenal.ts` | `StarterArsenalTemplate`, `validateStarterArsenal` | ARS-2 starter arsenal |
| `arsenalApi.ts` | `ArsenalApiDeps` | API арсенала |
| `dropRoller.ts` | `DropTables`, `validateDropTables` | ARS-4 salvage/shards |
| `metaEconomy.ts` / `metaEconomyCatalog.ts` | `MetaEconomy`, строгий каталог v0 | награды, крафт, разбор, сезон, entitlements вне ядра |
| `metaEconomyStore.ts` / `memoryEconomyLock.ts` | общий transaction boundary | inventory/drop/wallet/materials/receipt: Memory + PostgreSQL |
| `matchRewardProgress.ts` / `matchRewardFacts.ts` / `matchRewardSettlement.ts` | новые итоговые награды | сохранённый личный максимум, потери врага, активность до выбывания, закреплённые правила и атомарная выдача |
| `metaEconomyDelivery.ts` / `metaEconomyObservation.ts` / `metaEconomyActivity.ts` | durable факты и доставка | baseline + события сохраняются со snapshot; повтор/рестарт без новой выдачи |
| `metaEconomyApi.ts` / `metaCommerce.ts` | session API / внутренний signed API | supply goal, craft, season, read-only receipts; Commerce grant отдельно от клиента |
| `metaMarket.ts` / `metaMarketApi.ts` | Auction внутри Meta/Economy | предметы и material escrow, кошельки/комиссия/receipt одной транзакцией |
| `mainGameArsenal.ts` | ordinary match initialization/sync | владение ограничивает новые постройки; существующие корабли неизменны |
| `commerceMain.ts` / `commerceMigrateMain.ts` | отдельный процесс и миграция | собственная БД/роль; [runbook](docs/meta-economy.md) |
| `commerceService.ts` / `commerceStore.ts` / `commercePostgres.ts` | orders, proof, outbox | verified provider adapters, retry/status/refund; runtime adapters отключены |
| `commerceServer.ts` / `commerceTransport.ts` / `commerceCatalog.ts` | HTTP / подпись / предложения | отдельные ключи, audience/capability, nonce, четыре известных состава |
| `avaOrchestrator.ts` | `AvaSessionSpec` | AvA-оркестратор |
| `avaMapPool.ts` | `pickAvaMap` | AvA-карты |
| `avaApi.ts` / `avaService.ts` | AvA API/service | AvA-логика |
| `corpApi.ts` / `corpService.ts` | corp API/service | корпорации и инфраструктура; оба серверных входа |
| `corpMaterials.ts` / `corpMaterialsApi.ts` | казна и оплата стройки | Game: автозачисление в `corpMatchMaterials.ts`, цель, резерв, сверка и подтверждение в обоих сторах |
| `corpNames.ts` | разрешённые имена корпораций | серверный подбор из `data/corpNames.json`, ограниченный повтор только при коллизии |
| `corporationMain.ts` / `corporationServer.ts` | самостоятельный corporate entrypoint | бандл `corporation-server.mjs`, отдельная PostgreSQL; [карта](docs/corporation-service.md) |
| `corporateTransport.ts` / `corporateRemote.ts` | signed gateway / RPC | оба игровых входа, проверка личности в Game, подпись ответов и durable nonce |
| `dependencyGuard.ts` | ограничение нагрузки / circuit breaker | общий исходящий предохранитель; применяется к Corp HTTP/RPC, без очереди и автоповтора; [роадмап](docs/service-resilience-roadmap.md) |
| `corporateTransactions.ts` | `createCorporateServices` | SERIALIZABLE операция: права, изменение, аудит; savepoints стора |
| `corporateMigration.ts` / `corporateMigrationMain.ts` | `CORPORATE_TABLES`, dry run / apply | перенос одиннадцати корпоративных таблиц без игровых данных |
| `corpConstruction.ts` | каталог и атомарный переход инфраструктуры | `data/corpBuildings.json`, очередь, влияние, аудит; Memory/Postgres |
| `corpArsenalApi.ts` / `corpArsenalService.ts` | corp arsenal | арсенал корпораций |
| `friendApi.ts` / `friendService.ts` | friend API/service | друзья |
| `leaderboardApi.ts` | `GET /leaderboard` | лидерборд |
| `medalApi.ts` / `medalService.ts` / `medalCatalog.ts` | medals | медали |
| `push.ts` / `pushApi.ts` | `VapidConfig`, push API | push-уведомления |
| `metrics.ts` | `SeriesStat` | метрики |
| `playerActivity.ts` / `playerActivityApi.ts` | account-day intervals, pulse, operator snapshot | Foreground presence и union времени; [runbook](deploy/observability/PLAYER-ACTIVITY.md) |
| `password.ts` | `ScryptParams` | scrypt hashing |
| `ephemeral.ts` | `EphemeralStore` | ephemeral state |
| `roomRegistry.ts` | `RoomRegistry` | интерфейс реестра |
| `persistence.ts` | `createStores`, `snapshotOf` | выбор стора по env (Postgres при `DATABASE_URL`, иначе память), снимок комнаты |

---

## packages/client — PWA-клиент

| файл | экспорт | назначение |
|---|---|---|
| `main.ts` | entry | Vite app shell: вход, обзор партий, живая карта, `?join=` deep-link |
| `session.ts` | `createSession` | HTTP-половина клиента (MIG-2): вход, список партий, занятие места |
| `hudView.ts` | рендер HUD | рисует то, что проецирует `matchHud.ts` (MIG-3); `matchHud` про DOM не знает |
| `snapshotCache.ts` · `appUpdate.ts` · `locale.ts` | кэш снимка, обновление PWA, загрузка одной локали (LOC-6) | |
| `welcomeScreen.ts` | `welcomeScreen` | welcome screen view-model |
| `matchHud.ts` | `matchHud` | status bar / fleet selection / battle panel |
| `matchInput.ts` | `matchInput` | ввод в матче |
| `multiplayer.ts` | `MultiplayerClient` | transport adapter (`action.v1` envelope) |
| `net.ts` | net | сетевой слой |
| `theme.ts` | theme tokens | дизайн-токены |
| `mapRender.ts` | `mapRender` | отрисовка карты |
| `territory.ts` | `territory` | границы территорий |
| `camera.ts` | `camera` | камера |
| `holoDraw.ts` | `holoDraw` | holographic drawing |
| `loadoutEditor.ts` | `loadoutEditor` | редактор лоадаута |
| `gameData.ts` | `gameData` | загрузка данных игры |

---

## data/ — игровой контент (JSON)

| файл | содержимое |
|---|---|
| `manifest.json` | версия контент-бандла |
| `units.json` | юниты (корабли, пехота) |
| `buildings.json` | здания |
| `factions.json` | семь фракций: четыре дома (azure, crimson, amber, violet), легаси-пара vanguard, swarm и NPC pirates |
| `technologies.json` | технологии |
| `modes.json` · `scoring.json` | 15 пресетов, включая `capital_duel` / `capital_2v2`; вес очков зданий для новых партий |
| `market.json` | товары сессионной биржи (`goods`) и минимальные цены за единицу (`minUnitPrices`) |
| `scientists.json` | научные лидеры |
| `heroes.json` | архетипы героев |
| `heroAbilities.json` | способности героев |
| `heroPassives.json` | пассивки героев |
| `heroGrades.json` | грейды героев (`heroFittings.json` удалён — `docs/hero-progression-roadmap.md` §0.35) |
| `modules.json` | модули кораблей |
| `planetTypes.json` | типы планет |
| `sectorKinds.json` | типы секторов |
| `sectors.json` | сектора (террейн) |
| `resources.json` | ресурсы |
| `rewards.json` | награды по итогам сессии |
| `medals.json` · `medalGrades.json` | медали (серверный каталог) и их степени |
| `veteran.json` · `promotion.json` | надбавка ветерана и бросок «отмеченной» партии |
| `sectorZeroShop.json` · `sectorZeroStars.json` | совместимость старых правил и звёзды модулей Galactic War |
| `corpBuildings.json` | постройки базы корпорации; серверный каталог вне `GameData` |
| `corpNames.json` | белый список для случайных названий корпораций, вне `GameData` |
| `events.json` | тёмные события |
| `dropTables.json` | таблицы дропа (ARS-4) |
| `metaEconomy.json` | серверный каталог v0: материалы, рецепты, сезон, лимиты; вне `GameData` |
| `starterArsenal.json` | starter arsenal (ARS-2) |
| `maps/` | карты (MatchMap JSON); `frontier-50.json`/`frontier-100.json` в корне `data/` — снятый «Фронтир» для старых партий |
| `bundle.ts` | вшивает фрагменты в бандл для браузера и хоста игроков (`composeGameDataBundle`) |

---

## Навигация по докам

| док | назначение |
|---|---|
| `CLAUDE.md` | оперативный гайд + инварианты (короткая версия) |
| `docs/architecture.md` | полный дизайн архитектуры |
| `docs/modulesystem.md` | модульная система (events/hooks/capabilities) |
| `docs/gdd.md` | Game Design Document |
| `docs/state.md` | живой якорь контекста (снапшот состояния) |
| `docs/index.md` | **генерируемый индекс документов**: какой док про что |
| `docs/backlog.md` | кирпичики (задачи) |
| `docs/bricks-index.md` | **генерируемый индекс кирпичей**: ID → статус, зона, файл (без номера строки — WIKI-2: с ним индекс конфликтовал почти в каждом параллельном PR; кирпич ищется в файле по своему id). Отвечает на «есть ли уже кирпич про X?» одним поиском вместо перебора бэклога |
| `docs/roadmap.md` | роадмап |
| `docs/game-modes-roadmap.md` | режимы игры (GM-0..GM-4) |
| `docs/explanations/` | ADR-библиотека решений |

Fortress lifecycle and repair quotes: `packages/shared-core/src/state/fortress.ts`;
conserved hull/internal damage shared by live combat and forecasts:
`packages/shared-core/src/util/fortressDamage.ts`. Game controls:
`game-client/src/fortressDialog.ts`, `game-client/src/fortressView.ts`, `buildScreen.ts`.

Owned helpers keep the module graph unchanged: `modules/station/lifecycle.ts`
registers station assembly/repairs; `modules/construction/maintenance.ts` registers
construction maintenance at the original point in setup.

Big modules live in a folder next to their entry file (SLIM): `modules/shuttle.ts` only
declares the module and calls `shuttle/orders.ts`, `shuttle/events.ts` and
`shuttle/defense.ts` in the original order; their helpers are `shuttle/kit.ts` (bases,
squadrons, ids), `shuttle/flight.ts` (strike outcome, landing, ferry, missiles, mines) and
`shuttle/aloft.ts` (held patrol, aim, out leg, orders in the air). Likewise
`modules/construction.ts` calls `construction/orders.ts` and `construction/events.ts`,
with shared rules (prices, requirements, building damage, lane queues) in
`construction/kit.ts`. A part may import the other parts of its own folder, never a
sibling module (ESLint).
