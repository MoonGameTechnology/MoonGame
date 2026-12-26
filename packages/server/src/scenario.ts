import type { SecurityAudit } from './securityAudit';
import { readFileSync, readdirSync } from 'node:fs';
import {
  GAME_MODULES,
  type Action,
  createInitialState,
  seedStartingStock,
  type StartingStock,
  createKernel,
  hashGameDataBundle,
  loadGameData,
  parseMatchMap,
  type Fleet,
  type GameData,
  type GameModule,
  type GameState,
  type Hero,
  type MatchConfig,
  type MatchMap,
  type Planet,
  type Player,
  buildingLevel,
} from '@void/shared-core';
import type { ActionGate } from '@void/action-layer';
import { MatchRoom, type ActionReceipt, type RoomObservation } from './matchRoom';
import type { ArsenalStore, MatchSnapshot, StoredReceipt } from './store';
import { validateStarterArsenal, type StarterArsenalTemplate } from './arsenal';
import { validateDropTables, type DropTables } from './dropRoller';
import { AVA_FORMATS } from './avaFormats';
import { buildAvaMapPool } from './avaMapPool';

/**
 * A runnable dev match on the *real* simulation core — the smallest faithful
 * scenario two players can connect to and act in (used by `main.ts` and the
 * end-to-end test). It is not a balanced map; it exists to exercise the wire:
 * connect → authoritative `applyAction` → delta broadcast to every peer.
 */

/** The shipped game-content bundle, composed + validated by the shared `loadGameData`
 *  (CP0.3 — one composer for server/tests/client); we only inject the Node file reader. */
export function loadShippedData(): GameData {
  return loadGameData((name) =>
    JSON.parse(readFileSync(new URL(`../../../data/${name}`, import.meta.url), 'utf8')),
  );
}

/** The shipped starter-arsenal templates (ARS-2), validated against the shipped
 *  catalogs — a template naming content that does not ship fails the boot
 *  (fail-secure; the set itself is data — balancing it is a JSON edit). */
export function loadStarterArsenal(data: GameData): StarterArsenalTemplate[] {
  const templates = JSON.parse(
    readFileSync(new URL('../../../data/starterArsenal.json', import.meta.url), 'utf8'),
  ) as StarterArsenalTemplate[];
  const issues = validateStarterArsenal(templates, data);
  if (issues.length > 0) throw new Error(`E_INVALID_STARTER_ARSENAL: ${issues.join('; ')}`);
  return templates;
}

/** The shipped drop tables (ARS-4), validated against the shipped catalogs at boot —
 *  a pool line naming content that does not ship, or a malformed chance/weight,
 *  refuses to start (fail-secure; balancing the loop is a JSON edit). */
export function loadDropTables(data: GameData): DropTables {
  const tables = JSON.parse(
    readFileSync(new URL('../../../data/dropTables.json', import.meta.url), 'utf8'),
  ) as DropTables;
  const issues = validateDropTables(tables, data);
  if (issues.length > 0) throw new Error(`E_INVALID_DROP_TABLES: ${issues.join('; ')}`);
  return tables;
}

/** The AvA maps (CORP-8): `pool` — the maps every format of `data/avaFormats.json` plays,
 *  built from `data/maps` and checked at boot (`buildAvaMapPool`), the candidate set the
 *  orchestrator picks from; `retired` — the maps tagged `avaEligible` that no format plays
 *  any more, kept so a battle raised on one before the switch still settles by it. */
export function loadAvaMaps(data: GameData): { pool: MatchMap[]; retired: MatchMap[] } {
  const dir = new URL('../../../data/maps/', import.meta.url);
  const maps = readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => parseMatchMap(JSON.parse(readFileSync(new URL(name, dir), 'utf8'))));
  const pool = buildAvaMapPool(AVA_FORMATS, maps, data);
  const played = new Set(pool.map((map) => map.id));
  return { pool, retired: maps.filter((map) => map.avaEligible && !played.has(map.id)) };
}

/** Full base-module manifest, in a fixed order (invariant #6: execution order =
 *  array order, recorded in the kernel manifest and versioned per match). Since SLIM-4
 *  it IS the one list both hosts load (`packages/shared-core/src/gameModules.ts`): the
 *  prototype host runs the same array, so a module can no longer exist here and
 *  never fire where players play. */
export const DEV_MODULES: GameModule[] = GAME_MODULES;

/** Bumped whenever `DEV_MODULES`' membership or order changes (invariant #6: module
 *  execution order is part of the determinism contract). Stamped into every fresh
 *  match's `version.manifest` and checked back on load (`serverWiring.ts`) — a match
 *  created under an older manifest must not silently resume on a different module
 *  graph (same fail-secure posture as `dataHash`, MP-4). Bump this alongside any
 *  `DEV_MODULES` edit.
 *
 *  Bump it ALSO when a module changes the SHAPE it persists, even though membership
 *  and order are untouched: the guard exists so a match cannot resume on rules that
 *  differ from the ones it started with, and a reducer that now reads `owner` where
 *  the saved order says `seller` is exactly that (CONV-9). Refusing the load is the
 *  cheap, honest outcome; silently misreading the book is not. */
export const MODULE_MANIFEST_VERSION = '148'; // Market settlement and proportional card costs.
// 145: Flagship module orders are disabled in new matches only.
// 141: Oversized fleets travel at their formation efficiency.
// 138: Sequential production and scout passage through planetary orbits.
// 137: Net-income treaties and private market execution history.
// 132: Capitol succession and safe spy waiting.
// 131: visibility 2.9.0: province ownership from direct fleet sight.
// 130: shuttle 2.4.0: timed aircraft boarding.
// 129: construction 1.18.0: local missile silos gate production.
// 127: TEC-6: порядок тот же; `speedup` 1.2.0 —
// `card.speedup` и `card.resources`: карточки из инвентаря аккаунта тратят бюджет K без роста цены.
// export const MODULE_MANIFEST_VERSION = '126'; // visibility 2.8.0: remember identified factions.
// export const MODULE_MANIFEST_VERSION = '125'; // espionage 3.2.0: no free agents in new games.
// export const MODULE_MANIFEST_VERSION = '122'; // SPM-2: порядок тот же; `spy-levels` 2.0.0 и
// `espionage` 3.1.0 — опыт шпиона по четырём веткам (`Spy.lines`), ранг ветки задания меняет его
// шанс, раскрытие, срок и цену. Партия на 121 копила один общий опыт, и реплей разошёлся бы.
// export const MODULE_MANIFEST_VERSION = '121'; // SPM-1: порядок тот же; `espionage` 2.4.0 — шпион
// хранит свой путь с временем каждого мира (`Spy.way`). Партия на 120 такого поля не писала, и
// реплей разошёлся бы.
// export const MODULE_MANIFEST_VERSION = '120'; // Дуэль: порядок тот же; `victory` 1.12.0 — партия на
// столицы кончается и захватом доли карты, названной картой или режимом (дуэль — 90%). Партия на 119
// на столицах долю карты не считала.
// export const MODULE_MANIFEST_VERSION = '119'; // Небо у крепостей: порядок тот же; `shuttle` 2.3.1 и
// `missiles` 1.1.1 — площадка крепости на развилке или причале не клетка закрытого неба. Партия на 118
// пускала авиацию над куском кольца у такой крепости, и реплей разошёлся бы.
// export const MODULE_MANIFEST_VERSION = '118'; // TEC-4: порядок тот же; `speedup` 1.1.0 —
// `resources.buy`: ресурсы за ◆ из того же бюджета K. Партия на 117 такого действия не знала.
// export const MODULE_MANIFEST_VERSION = '117'; // TEC-3: ЧЛЕНСТВО — `speedup` 1.0.0 в самый конец;
// `construction` 1.16.0 и `technology` 1.8.0 дают возможности `construction.hasten` и
// `technology.hasten`. Партия на 116 не знала ускорения за время и бюджета K.
// export const MODULE_MANIFEST_VERSION = '116'; // Закрытое небо: порядок тот же; `shuttle` 2.3.0 и
// `missiles` 1.1.0 — удар, патруль, перелёт и ракета не идут над звездой, чёрной дырой и их кольцом
// (`E_SKY_CLOSED`), погоня за ними срывается. Партия на 115 принимала такие приказы, и реплей разошёлся бы.
// export const MODULE_MANIFEST_VERSION = '115'; // MSB-13: порядок тот же; `combat` 4.3.0 —
// линия флотов: N в `min(1, L/N)` снова по кораблям флота, а сверх пяти флотов державы каждый
// бьёт на 5/M (резолюция владельца 2026-11-19). Партия на 114 делила бы линию по кораблям.
// export const MODULE_MANIFEST_VERSION = '114'; // Орбита: порядок тот же; `orbital` 1.9.0 —
// каждый залп флака и обстрела — свой шаг мира (`time.stop` → `time.stopped`), после ремонта
// за отрезок. Партия на 113 сперва клала залпы всего отрезка, потом чинила, и реплей разошёлся бы.
// export const MODULE_MANIFEST_VERSION = '113'; // Боты: порядок тот же; `bot-diplomacy` 0.3.0 —
// порог расположения читается с допуском 1e-9, а война за пойманного шпиона объявляется сразу и
// в начале отрезка, до лечения. Партия на 112 могла бы зависеть от того, как нарезано время.
// export const MODULE_MANIFEST_VERSION = '112'; // Туман: порядок тот же; `visibility` 2.7.0 —
// память о флоте снимается в миг потери из виду, обследование провинции метится мигом
// пересечения границы, а не концом отрезка. Партия на 111 помнила бы флот иначе.
// export const MODULE_MANIFEST_VERSION = '111'; // PE-2.2: порядок тот же; `economy` 1.6.0 —
// блэкаут включается в миг, когда казна иссякла, а не в конце отрезка: один отрезок даёт то же,
// что много коротких. Партия на 110 жила бы в долгах дольше, и реплей разошёлся бы.
// export const MODULE_MANIFEST_VERSION = '110'; // MSB-11: порядок тот же; `combat` 4.2.0 — одна
// линия на державу: N в `min(1, L/N)` — все корабли державы в бою, а не флота (резолюция
// владельца 2026-11-18). Партия на 109 считала бы линию по флоту, и реплей разошёлся бы.
// export const MODULE_MANIFEST_VERSION = '109'; // MSB-10: порядок тот же; `combat` 4.1.0 —
// остаток залпа уходит в живые цели, доля без цели — заряд флота на пять игровых минут
// (`Fleet.overcharge`, резолюция владельца 2026-11-17). Партия на 108 сожгла бы остаток, и
// реплей разошёлся бы с её записью.
// export const MODULE_MANIFEST_VERSION = '108'; // FORT-5.17: порядок тот же; `orbital` 1.8.0 —
// флак мира и обстрел флота ложатся в порядке времени при любой нарезке отрезка, залп флака метит
// `lastDamagedAt` своим мгновением. Партия на 107 сперва стреляла бы всем флаком отрезка, потом
// обстрелом, и мир после офлайна расходился бы с миром под присмотром.
// export const MODULE_MANIFEST_VERSION = '107'; // RALLY-2: порядок тот же; `auto-rally` 1.4.0 —
// точка сбора на любой мир, кроме видимой закрытой территории; `movement` 1.10.0 — путь точки
// встаёт у закрытой границы. Партия на 106 сняла бы точку при смене хозяина цели.
// export const MODULE_MANIFEST_VERSION = '106'; // ЧЛЕНСТВО — `spy-levels` 1.0.0 сразу за
// `espionage`: опыт и уровни шпионов (резолюция владельца 2026-11-10). Партия на 105 не знала
// бы опыта и бонусов уровня.
// export const MODULE_MANIFEST_VERSION = '105'; // Ракеты: ЧЛЕНСТВО — `missiles` 1.0.0 перед
// `auto-merge` (пуск ракет из ангара); `rocketMines` 3.4.0 — ракета самонаводящаяся, промах
// только за дальностью от точки пуска. Партия на 104 вела бы ракету мины в точку.
// export const MODULE_MANIFEST_VERSION = '104'; // BAL-19: порядок тот же; `economy` 1.4.0 —
// хук `economy.unitUpkeep` множит содержание войск владельца; `technology` 1.7.0 вешает на него
// `effects.armyUpkeep` и знает учёного по id в `has_scientist` (линия Наместника: +2 планеты
// под управлением и +10% содержания армии за узел). Партия на 103 не брала бы надбавку.
// export const MODULE_MANIFEST_VERSION = '103'; // BAL-19: порядок тот же; `technology` 1.6.0 —
// узлы с `effects.controlLimit` поднимают лимит управления через хук `control.limit` (три узла
// «Командования» основной игры: 5 → 6 → 8 → 10). Партия на 102 держала бы лимит 5 при любых
// исследованиях.
// export const MODULE_MANIFEST_VERSION = '102'; // BAL-19: порядок тот же; `economy` 1.3.0 считает
// стройку за порогом 50% по правилу Симпсона, и на осваиваемой планете её доход точен при любой
// нарезке времени (замечание Codex на #1996). Партия на 101 начисляла бы такой стройке разное
// в зависимости от того, как часто обновляется мир.
// export const MODULE_MANIFEST_VERSION = '101'; // BAL-19: ЧЛЕНСТВО — `integration` 1.0.0 сразу за
// `control`: взятая у другой стороны планета 3 игровых дня выходит с 25% выхода на полный и не
// строит юниты, прежний хозяин отбивает её сразу на 100%; `economy` 1.2.0 называет хуку
// `economy.production` отрезок, который он начисляет. Партия на 100 отдавала бы захваченную
// планету захватчику сразу целиком.
// export const MODULE_MANIFEST_VERSION = '100'; // BAL-19: порядок тот же; `control` 1.1.0 и
// `construction` 1.14.0 — стройка юнита встаёт на паузу, когда её мир уходит из-под управления
// (новая столица, захват планеты ближе к ней), и возобновляется только под управлением;
// `hero` 4.11.0 — закрытый коридор передаёт добавленное им ребро коридору поверх него. Партия
// на 99 достраивала бы юниты за лимитом и оставляла бы такое ребро на карте навсегда.
// export const MODULE_MANIFEST_VERSION = '99'; // BAL-19: ЧЛЕНСТВО — снят `sprawl` (налог на
// рост с 35 провинций), на его месте `control` 1.0.0: 5 планет у столицы работают полностью,
// остальные дают половину выхода и не строят юниты; `construction` 1.13.0 называет хуку
// `construction.requirement` мир заказа. Партия на 98 платила бы налог на рост и строила бы
// войска на любой своей планете.
// export const MODULE_MANIFEST_VERSION = '98'; // SM-4.3: ЧЛЕНСТВО — `cloak-field` 1.0.0 перед
// `auto-merge`, срыв маскировочного поля; новое поле флота `cloakBrokenUntil`.
// export const MODULE_MANIFEST_VERSION = '97'; // Эшелоны, снимки модулей и точные группы войск.
// Членство и порядок прежние; объединённые правила требуют отдельной версии.
// 95: эшелоны; 96: предварительная ветка выбора войск до интеграции эшелонов.
// 94 — SLIM-4: один список модулей на оба хоста
// (`shared-core/src/gameModules.ts`). Взят порядок прод-хоста, и канону сменились членство
// (вошли `hunger`, `bot-diplomacy`) и порядок. Партия на 93 шла без голода и в другом порядке.
// export const MODULE_MANIFEST_VERSION = '93'; // Обстрел бьёт залпом раз в игровой час по своим
// часам флота (`orbital` 1.6.0, `Fleet.bombardNextAt`), как атака в бою, а не непрерывно (заказ
// владельца 2026-11-02). Членство и порядок не тронуты. Партия на 92 стачивала бы мир без залпов.
// export const MODULE_MANIFEST_VERSION = '92'; // Снят `fleet-repair`: ремонта за металл у дока
// больше нет (заказ владельца 2026-11-01), у дока корпус чинится только постепенно. Порядок
// остальных не тронут. Там же `combat` 3.10.0 — наземные выжившие уходят из боя с ранами, и
// `construction` 1.8.0 — залеченный госпиталем стек сливается с целыми.
// export const MODULE_MANIFEST_VERSION = '91'; // RQ-1: очередь исследований. Членство и порядок
// не тронуты; `technology` 1.5.0 — у игрока появилось поле `technologies.queue`, новые действия
// `technology.queue` / `.dequeue` / `.queue.move` и событие `technology.queue.pump`. Партия на 90
// не знает очереди и не запустила бы ждущую тему.
// export const MODULE_MANIFEST_VERSION = '90'; // Recon before border halt; legal parked-fleet detours
// movement 1.6.0, visibility 2.4.0; module order unchanged.
// export const MODULE_MANIFEST_VERSION = '89'; // ROS-1.6b: огонь сверху бьёт пехоту и технику
// разной долей атаки. Членство и порядок не тронуты; `orbital` 1.5.0, `shuttle` 1.18.0. Партия
// на 88 била бы гарнизон одним числом по обоим родам.
// export const MODULE_MANIFEST_VERSION = '88'; // ROS-1.6a: огонь сверху делит урон по войскам
// поровну на каждого юнита гарнизона, а не фокусом. Членство и порядок не тронуты; `orbital`
// 1.4.0, `shuttle` 1.17.0. Партия на 87 выбивала бы гарнизон по одному роду войск.
// export const MODULE_MANIFEST_VERSION = '87'; // diplomacy 1.7.0: real 24/48-hour
// coalition deadlines; espionage 1.4.0: no hostile missions inside a coalition.
// Module membership/order stay fixed.
// export const MODULE_MANIFEST_VERSION = '86'; // Explicit coalition founding; `diplomacy`
// 1.6.0 preserves single-member coalitions and transfers a departing founder's title.
// Membership/order and JSON shape are unchanged, but a match on 85 dissolved a
// coalition when only one member remained and must not resume under different rules.
// export const MODULE_MANIFEST_VERSION = '85'; // COAL-1: коалиции. Членство и порядок не
// тронуты; `diplomacy` 1.4.0 — союз заключается только внутри коалиции (`state.coalitions`,
// вместимость 15% мест), новые действия `diplomacy.decline`, `coalition.leave`,
// `coalition.edit`. Партия на 84 собрала бы союз сверх потолка.
// export const MODULE_MANIFEST_VERSION = '84'; // FOG-LEAK: право прохода по видимой границе.
// Членство и порядок не тронуты; `movement` 1.5.0 — приказ отбивается только границей, которую
// игрок видит, а невидимую флот встречает в пути и встаёт перед ней (`fleet.halted`). Партия
// на 83 провела бы флот сквозь закрывшуюся в пути границу.
// export const MODULE_MANIFEST_VERSION = '83'; // SM-3.7d: ракета — воздушная цель. Членство и
// порядок не тронуты; `shuttle` 1.16.0 — патруль и удар бьют ракету `shuttleDamage`, патруль
// стреляет и на влёте ракеты в круг, включая последний отрезок до цели; `rocketMines` 3.1.0
// отдаёт отрезки полёта возможности `missile.flew`. Партия на 82 сбивала бы ракеты иначе.
// export const MODULE_MANIFEST_VERSION = '82'; // Замечания Codex на #1626. Членство и порядок не
// тронуты; `shuttle` 1.15.0 — ПВО не тратит залп на мину при враждебной ракете в радиусе,
// недобитая мина ставит `pd.reload` на конец перезарядки. Партия на 81 добивала бы мину иначе.
// export const MODULE_MANIFEST_VERSION = '81'; // RALLY-1: точка сбора мира-верфи.
// Членство и порядок не тронуты; `auto-rally` 1.1.0 — новое действие `rally.point` и запись
// `state.rallyPoints`: построенные корабли вылетают к точке, а не ложатся на орбиту.
// export const MODULE_MANIFEST_VERSION = '80'; // ПВО по минам (решение владельца 2026-10-13).
// Членство и порядок не тронуты; `shuttle` 1.13.0 — зональное ПВО тем же залпом бьёт видимые
// чужие мины в радиусе и снимает их (`pd.mineCleared`). Партия на 79 посреди игры молча
// начала бы терять мины под кораблями с ПВО.
// export const MODULE_MANIFEST_VERSION = '79'; // ROS-1.6: огонь сверху по войскам мира. Членство
// и порядок не тронуты; `orbital` 1.3.0 — обстрел бьёт и гарнизон, `shuttle` 1.11.0 — удар по
// миру задевает его войска; оба не добивают последнего бойца. Партия на 78 молча сменила бы
// исход осады посреди игры.
// export const MODULE_MANIFEST_VERSION = '78'; // CORE-DMG-4: пси-зона героя — на каждый удар
// по флоту. Членство и порядок не тронуты; `heroEffects` 1.3.0 — лестница `scan` ищет флот
// под ударом по `defenderFleet` + `location`, а не по `battleId`, и действует вне боя: ПВО
// мира, челноки, ракета. Партия на 77 посреди игры молча получила бы другой урон.
// export const MODULE_MANIFEST_VERSION = '77'; // SHU-6.13: эскадра в воздухе. Членство и
// порядок не тронуты; `shuttle` 1.10.0 — приказ `shuttle.redirect` (новая цель или точка
// патруля в воздухе), «Домой» у любого вылета на пути туда, перелёт и делёж по `strikeId`; у
// вылета новое поле `orderSeq`, и события прежнего приказа гаснут. Партия на 76 не знает
// приказов в воздухе.
// export const MODULE_MANIFEST_VERSION = '76'; // SM-3.7b: ракета — отряд. Членство и порядок
// не тронуты; `rocketMines` 3.0.0 пускает ракету отрядом во `fleets` (юнит `missile`, полёт
// по прямой — `Fleet.flight`), её боевую часть кладёт в `ordnance.warheads`; из
// `state.ordnance` ушёл список `missiles` — партия на 75 не знает ракет-отрядов. `victory`
// 1.7.0 не считает ракету войском; `shuttle` 1.9.0 бьёт её приказом только видимой, а
// сбитую снимает отработавшей; `fleet-ops` 1.10.0 не принимает её целью «Атаки»,
// `rendezvous` 1.2.0 — целью приказа «Охранять»; в любом приказе чужая ракета — как
// отсутствующий флот (`fleet-ops`, `rendezvous`, `captive` 1.1.0, `extraction` 1.2.0).
// export const MODULE_MANIFEST_VERSION = '75'; // SM-3.7a: ракетная мина — отряд. Членство и
// порядок не тронуты; `rocketMines` 2.0.0 ставит стоящую мину отрядом во `fleets` (юнит
// `rocket_mine`), а её режим и боевую часть — в `ordnance.controls`; из `state.ordnance`
// ушёл список `mines` — партия на 74 не знает мин-отрядов. `minefield` 2.2.0 не вливает
// заряды контактной мины в ракетную той же точки.
// export const MODULE_MANIFEST_VERSION = '74'; // Ревью #1417. Членство и порядок не тронуты;
// `fleet-ops` 1.9.0: «разминулись» решает прибытие — конец боя или высадки не снимает
// намерение слияния с догоняющего, который ещё в пути.
// export const MODULE_MANIFEST_VERSION = '73'; // SHU-6.7: обзор в круге патруля.
// Членство и порядок не тронуты; сменились ПРАВИЛА зрения (`visibility` 2.2.0): висящий
// патруль шаттлов открывает владельцу миры в своём круге и опознаёт флоты под собой по
// позиции. На этом зрении стоят память тумана, места эпизода, сценарный союзник и цели
// ракетных мин — партия на 72 видела бы по-старому, и её реплей перестал бы сходиться.
// export const MODULE_MANIFEST_VERSION = '72'; // SHU-6.6: «Держать патруль» вместо дежурного вылета.
// Членство и порядок не тронуты; `shuttle` 1.8.0 — флаг `hold` у патруля и эскадры, приказ
// `shuttle.hold`, событие `shuttle.patrol.resume` поднимает эскадру снова; `standing-orders`
// 1.2.0 — `order.scramble` снят, поля состояния `patrols` больше нет. Партия на 71 держит
// дежурства, которых правила 72 не знают.
// export const MODULE_MANIFEST_VERSION = '71'; // PVR-9.5: пленный главы V «Голос Единения».
// В ЧЛЕНСТВО вошёл `captive` 1.0.0 перед `auto-merge`, у состояния новое поле `captive`.
// Партия на 70 не знает правил пленного.
// export const MODULE_MANIFEST_VERSION = '70'; // SHU-6.4: перелёт шаттлов и посадка без базы.
// Членство и порядок не тронуты; `shuttle` 1.7.0 — приказ `shuttle.relocate`, вылет, чья база
// пропала, садится на ближайшую свою базу; у вылета новая цель `base` и поля `origin`/`baseAt`
// — форма, которой правила 69 не знают.
// export const MODULE_MANIFEST_VERSION = '69'; // SHU-6.2: патруль шаттлов в точке.
// Членство и порядок не тронуты; `shuttle` 1.6.0 — приказы `shuttle.patrol`/`shuttle.recall`,
// тик раз в 15 минут бьёт цель в круге; у вылета новая нога `patrol`, цель-точка и поле
// `patrol` — форма, которой правила 68 не знают.
// export const MODULE_MANIFEST_VERSION = '68'; // PVR-8.4: «Последний приют» главы VI.
// Членство и порядок не тронуты; `missionFacts` 1.2.0 пишет сведения о местах эпизода
// (`missionFacts.found`) и выпускает ждущих флотом союзника, у `operation` новое поле
// `counterattack` — замысел последнего удара Роя.
// export const MODULE_MANIFEST_VERSION = '67'; // PVR-8.3: контракт операции главы VI. В
// ЧЛЕНСТВО вошёл `operation` 1.0.0 вплотную перед `auto-merge`; `victory` 1.6.0 судит главу
// с контрактом по его трём результатам, у состояния новое поле `operation`.
// export const MODULE_MANIFEST_VERSION = '66'; // Автослияние на прибытии. В ЧЛЕНСТВО вошёл
// `auto-merge` 1.0.0 в самый конец: долетевший флот вливается в свой, стоящий в узле.
// Партия на 65 молча сменила бы состав флотов посреди игры.
// export const MODULE_MANIFEST_VERSION = '65'; // ATK-3. Членство и порядок не тронуты;
// `combat` 3.6.0 даёт возможность `battle.pullIn`, и `fleet-ops` 1.8.0 втягивает ею в бой
// «Атаки» ждавших у мира, а «Атакой» по дерущейся цели вступает в её бой. Партия на 64
// молча сменила бы состав боёв «Атаки» посреди игры.
// export const MODULE_MANIFEST_VERSION = '64'; // BAL-10: налог на рост державы. В ЧЛЕНСТВО
// вошёл `sprawl` 1.0.0 сразу за `faction`: у места больше 35 провинций выход всех миров
// умножается на 1/(1 + 0,1 × лишние). Партия на 63 молча сменила бы доход посреди игры.
// export const MODULE_MANIFEST_VERSION = '63'; // Ревью #1416. Членство и порядок не тронуты;
// `combat` 3.5.0 называет флоты боя в `battle.resolved`, и `fleet-ops` 1.7.0 по нему будит
// слияние, приостановленное боем; `construction` 1.4.0 держит повтор очереди, пока узел
// подавлен (обстрел, бой, бой у площадки развилки — теперь в обе стороны дороги).
// export const MODULE_MANIFEST_VERSION = '62'; // Ревью крепости на развилке (#1410). Членство
// и порядок не тронуты; площадка — не мир: `technology` 1.2.0 не считает её сектором, `steward`
// 1.1.0 не берёт её точкой удержания и снимает точку при `station.destroyed`, `shuttle` 1.5.0 не
// сажает на неё десант; `construction` 1.3.0 ставит её стройку на паузу в бою с её орудиями.
// Заодно `fleet-ops` 1.6.0: слияние, приостановленное высадкой, созревает по её концу (#1415).
// export const MODULE_MANIFEST_VERSION = '61'; // Ревью высадки (#1409). Членство и порядок
// не тронуты; `combat` 3.4.0 отдаёт мир и продолжает штурм только берегами завершённого боя
// (все уцелевшие враги нового хозяина вступают в новый бой, берега без боя остаются), а
// посадка на борт не уводит трюм в минус; `fleet-ops` 1.5.0 не сливает флот на высадке;
// `fleetBrood` 1.2.0 не растит выводок на высадке; `shuttle` 1.4.0 — подкрепление берегу без
// боя продолжает штурм.
// export const MODULE_MANIFEST_VERSION = '60'; // Ревью мины (#1411). Членство и порядок не
// тронуты; мина — отряд без приказов: общий пропуск приказов флота (`util/fleet`) и
// `standing-orders` 1.1.0, `fleet-repair` 1.1.0, `instant-repair` 1.2.0, `forced-march`
// 1.1.0, `extraction` 1.1.0 отбивают её `E_MINE_PASSIVE`; `orbital` 1.2.0 не даёт ей
// обстреливать и делить залп ПВО; `shuttle` 1.3.0 не бьёт невидимую мину; `minefield` 2.1.0
// взрывает мины одной точки дороги одним подрывом (новое поле `minefields.struck`) и не
// назначает повторную встречу при пополнении.
// export const MODULE_MANIFEST_VERSION = '59'; // SM-3.6: мина — неподвижный отряд. Членство и
// порядок не тронуты; `minefield` 2.0.0 ставит мину отрядом во `fleets` (юнит `mine`) и
// подрывает её при встрече вплотную, флот летит дальше; `combat` 3.3.0 не заводит бой с миной,
// `intercept` 1.3.0 не сводит стоящую мину со стоящим флотом, `fleet-ops` 1.4.0 — «Атака» по
// мине = подрыв, `capture-on-arrival` 0.3.0 и `victory` 1.5.0 мину не считают. Из
// `state.minefields` ушли поля — партия на 58 не знает мин-отрядов.
// export const MODULE_MANIFEST_VERSION = '58'; // FORT-6.1: крепость на развилке. Членство и
// порядок не тронуты; `station` 1.3.0 ставит крепость на развилку дороги (`station.deploy`
// с `trail`), у провинции-площадки новое поле `Planet.fork`; `victory` 1.4.0 и `pve` 1.7.0
// не считают площадку территорией, `hero` 4.5.0 не поднимает на ней корабль. Партия на 57
// не знает площадок.
// export const MODULE_MANIFEST_VERSION = '57'; // Замечания Codex на MSB-9 (#1392). Членство и
// порядок не тронуты; `combat` 3.2.0 замораживает заявку высадки, не перезапускает плацдарм
// после перемирия и ничьей и не стирает берега союзников при захвате; `effects` 0.2.0 видит
// состав захвативших плацдармом; `economy` 1.1.0, `technology` 1.1.0 и `victory` 1.3.1 считают
// десант на плацдармах. У заявки высадки новое поле `troops`. Партия на 56 молча сменила бы
// исход штурма, содержание и счёт посреди игры.
// export const MODULE_MANIFEST_VERSION = '56'; // Находка Codex на #1393: орудия крепости не
// сливаются и не делятся, прикрытие — только отряду из одних орудий. Членство и порядок не
// тронуты; `fleet-ops` 1.3.0 отбивает слияние и раскол неподвижного отряда (`E_EMPLACEMENT`),
// `station` 1.2.0 проверяет состав. Партия на 55 молча сменила бы исход слияния посреди игры.
// export const MODULE_MANIFEST_VERSION = '55'; // FORT-5.16: прикрытие построек. Членство и
// порядок не тронуты; `construction` 1.2.0 пересчитывает прикрытие мира для остатка обстрела
// после каждой снесённой постройки, `station` 1.1.0 прикрывает постройками крепости её орудия,
// `orbital` 1.1.0 сообщает, каким прикрытием срезан обстрел. Партия на 54 молча сменила бы
// исход обстрела и боя у крепости посреди игры.
// export const MODULE_MANIFEST_VERSION = '54'; // MSB-9: штурм — высадка по таймеру, потом
// плацдарм; выгрузка на свой мир — час, как погрузка. Членство и порядок не тронуты; `combat`
// 3.1.0 и `army` 1.1.0, у флота новые поля `assaultLanding` и `unloading`. Партия на 53 не
// знает этих полей и держала бы флот в наземном бою до конца.
// export const MODULE_MANIFEST_VERSION = '53'; // Беженцы по прибытии (заказ владельца 2026-09-29):
// членство и порядок не тронуты; `missionFacts` 1.1.0 выпускает в игру флоты карты с
// `joinsOnArrival`, когда к ним прибыл флот владельца. У провинции новое поле
// `Planet.awaitingFleets`. Партия на 52 держит транспорты в игре с первой секунды.
// export const MODULE_MANIFEST_VERSION = '52'; // Защита построек мира (FORT-5.15): членство и
// порядок не тронуты; `construction` 1.1.0 срезает урон по миру при штурме И обстреле долей
// построек (форт 15/30/45%, прочие по 5%, потолок 90%) вместо «+0.01 очка за постройку».
// Партия на 51 молча сменила бы исход каждого штурма и обстрела посреди игры.
// export const MODULE_MANIFEST_VERSION = '51'; // Личные циклы атаки и приказы сторон, combat 3.0.0.
// Поля stance/attackStartedAt/nextAttackAt сохраняются на каждой стороне боя.
// export const MODULE_MANIFEST_VERSION = '50'; // PVR-7.4: `rendezvous` 1.1.0 — приказы союзнику
// главы IV (`ally.order`/`ally.cancel`, одна операция на жителя, закрытие по событиям мира).
// У состояния новая запись `allyOps`. Партия на 49 не знает этих действий.
// export const MODULE_MANIFEST_VERSION = '49'; // PVR-7.3: в конец вошёл `extraction` 1.0.0 —
// накопитель архива главы IV (извлечение у архива, носитель, доставка, потеря), `victory`
// 1.3.0 судит главу с архивом по накопителю, а не по волнам. У состояния новая запись
// `extraction`. Партия на 48 не знает этих правил.
// export const MODULE_MANIFEST_VERSION = '48'; // PVR-7.2: в конец вошёл `rendezvous` 1.0.0 —
// сценарный союзник главы IV: прибытие в место встречи ставит факт `missionFacts.contacted` и
// стойку `alliance`. У состояния новые поля `Planet.rendezvous` и `missionFacts.contacted`.
// Партия на 47 не знает этого правила.
// export const MODULE_MANIFEST_VERSION = '47'; // Road installations and legendary rocket mines.
// Previous version 46: // Фаза 3 модулей кораблей: в конец вошли
// `loadoutEffects` 1.0.0 и `minefield` 1.0.0, `combat` 2.5.0 берёт цену отступления из
// хука, `construction` чинит флот тендером, у состояния появилась запись `minefields`.
// Партия на 45 не знает `fleet.layMines` и этих правил.
// export const MODULE_MANIFEST_VERSION = '45'; // Торговец экспедиции: в состав вошёл
// `trader` 1.0.0 (в конец списка, порядок остальных тот же), у состояния появилась запись
// `trader` — курсы товаров. Партия на 44 не знает этих действий и этой записи.
// export const MODULE_MANIFEST_VERSION = '44'; // Rescue heroes on fleet arrival; persisted recruitment facts.
// export const MODULE_MANIFEST_VERSION = '43'; // PVR-4.7: Левиафан — босс штурма. Состав и
// порядок модулей те же; сменились правила `pve` 1.6.0 (босс с последней волной по флагу
// хоста), `hero` 4.3.0 (босс умирает насовсем, смерть узнаётся по корпусу архетипа) и
// `fleetBrood` 1.1.0 (выводок по `count` на корпус), а у состояния появилась запись
// `pve.boss`. Партия на 42 подняла бы эти правила посреди игры.
// export const MODULE_MANIFEST_VERSION = '42'; // PVR-6.21: обзор мира по виду провинции.
// Состав и порядок модулей те же; сменились ПРАВИЛА зрения и форма `GameState.sight` —
// таблица `byKind` (`visibility` 2.1.0): в забеге вокруг себя видят только колонии и
// космические крепости. Партия на 41 закрепила числа без таблицы и видела бы по-старому.
// export const MODULE_MANIFEST_VERSION = '41'; // PVR-6.20: боевой счёт экспедиции. Состав и
// порядок модулей те же; сменилась ФОРМА состояния — `PveState.tally` (сколько место потеряло
// и уничтожило, `pve` 1.3.0), а `unit.died` несёт `killedBy`, чей огонь добил юнит. Партия на
// 40 поднялась бы с пустым счётом посреди забега и показала бы в итогах не свои числа.
// export const MODULE_MANIFEST_VERSION = '40'; // Урон по роду войск (решение владельца
// 2026-09-25): членство и порядок не тронуты; `combat` 2.3.0 считает залп по наземным войскам
// под состав цели — у юнита атака и оборона отдельно по пехоте и по технике, и урон ложится
// по родам раздельно. Партия на 39 молча сменила бы исход каждого штурма посреди игры.
// export const MODULE_MANIFEST_VERSION = '39'; // Разрывы сети Роя: членство и порядок не
// тронуты; `swarmNet` 1.1.0 помнит, какие миры Роя были на связи с ульем (`state.swarmNet.linked`)
// и какие от него отрезаны (`cut`, событие `swarm.net.cut`) — на этом стоит задача «Разорвать
// сеть» (`isolate`). `swarmJournal` 1.1.0 помнит «старую память» — отряды, отрезанные от сети.
// Партия на 38 не несёт `linked`: разрыв, случившийся до загрузки, задача бы не увидела.
// export const MODULE_MANIFEST_VERSION = '38'; // AUD-27: членство и порядок не тронуты;
// `shuttle` 1.2.0 считает перезарядку баз от накопленного времени (`SortieState.carry`), а не
// от каждого отрезка отдельно. Партия на 37 во время боёв стояла без перезарядки: подняв её
// под новым кодом, мы молча сменили бы ей темп вылетов посреди игры.
// export const MODULE_MANIFEST_VERSION = '37'; // Сеть Роя (`docs/swarm-behavior.md`): добавлен
// swarmNetModule — знание Роя течёт только по связи ретрансляторов и центров данных. Изменилось
// ЧЛЕНСТВО графа, и порядок значим: сеть стоит между памятью (она рождает наблюдение) и
// адаптацией (она читает знание части). `swarmAdapt` 2.0.0 — проекты по одному на часть сети
// (`state.swarmAdapts`), `swarmMemory` 1.1.0 называет свидетеля, `pve` 1.2.0 несёт `waveFixed`.
// export const MODULE_MANIFEST_VERSION = '36'; // ROADS-8: победитель боя на дороге продолжает
// марш. Состав и порядок модулей те же; сменились ПРАВИЛА боя на дороге (`combat` 2.2.0,
// `movement` 1.4.0) и форма состояния: перехваченный в пути флот помнит цель в
// `Fleet.resume` и после боя летит дальше, а не стоит посреди дороги. Партия на 35 молча
// сменила бы исход дорожных встреч посреди игры.
// export const MODULE_MANIFEST_VERSION = '35'; // VET-6: сила ветерана — правило хоста
// (резолюция владельца 2026-09-24 «в сетевой только награда, в Sector Zero — урон, корпус и
// выплата»). Состав и порядок модулей те же; сменились ПРАВИЛА УРОНА сетевой партии:
// надбавка за пережитые бои (PERK-3.1) в ней больше не действует. Поднятая под новым кодом
// партия на 34 молча потеряла бы её посреди игры.
// export const MODULE_MANIFEST_VERSION = '34'; // AUD-20: адаптация Роя ожила. Членство и
// порядок не тронуты; сменились ПРАВИЛА `swarmAdapt` 1.1.0 и форма состояния: готовый
// проект пишется в рецепт (`state.swarmRecipes`), покров вырастает на матках, где его не
// было, волна рождается по рецепту, а проект едет вместе с органом, влитым в другой флот.
// Партия на 33 доросла бы проект по старому правилу — уровень только на стеках с модулем.
// export const MODULE_MANIFEST_VERSION = '33'; // Задачи забега владельца 2026-09-24:
// добавлен missionFactsModule (память фактов: удержание провинций, потерянные миры,
// доставленные беженцы) и `capture-on-arrival` 0.2.0 передаёт прежнего владельца. Изменилось
// ЧЛЕНСТВО графа и форма состояния (`state.missionFacts`): партия на 32 не несёт фактов, и
// задача «держать маяк подряд» считала бы серию с начала матча, а не с захвата.
// export const MODULE_MANIFEST_VERSION = '32'; // PERK-3.2: добавлен promotionModule —
// случайный промоушен. Изменилось ЧЛЕНСТВО графа, и порядок значим: модуль стоит ПЕРЕД
// `autoRally`, потому что оба слушают `unit.built`, а авто-сбор уносит свежие корабли из
// гарнизона во флот. Партия, поднятая под графом с лишним модулем, молча получила бы
// другие боевые числа и другой поток RNG посреди игры.
// export const MODULE_MANIFEST_VERSION = '31'; // PERK-1.2: массовые перки — в параллельную
// корзину. Состав и порядок модулей те же; сменились ПРАВИЛА УРОНА: техи, пассив фракции и
// аура героя больше не перемножаются друг с другом, а складываются очками. У лидера с полным
// древом это ×2.10 → ×1.77. Подняв старую партию под новым кодом, мы молча сменили бы ей
// боевую математику посреди игры — тот же случай, что CORE-DMG-3 ниже.
// export const MODULE_MANIFEST_VERSION = '30'; // PERK-3.1: добавлен veteranModule —
// надбавка за пережитые бои. Тут изменилось ЧЛЕНСТВО графа, а не только правила, так что
// бамп обязателен по самому правилу выше. Номер новый, а не повторно 29: 29 уже лежит в
// `main`, партии на нём создаются, и поднять такую партию под графом с лишним модулем
// значило бы молча сменить ей боевые числа посреди игры. Отказ загрузки стоит перезапуска
// дев-матча, тихая подмена правил — доверия к реплею.
// export const MODULE_MANIFEST_VERSION = '29'; // CORE-DMG-3: ауры и пассивы героя — на все каналы огня.
// Состав и порядок модулей те же. Бамп — потому что сменились ПРАВИЛА УРОНА: бонусы героя,
// которые до сих пор действовали только в ближнем бою, теперь доходят до обстрела с
// орбиты, корабельного ПВО, удара челноков и ответки. Поднятая под новым кодом старая
// партия молча получила бы другой урон посреди игры — ровно то, от чего бамп и стережёт.
// export const MODULE_MANIFEST_VERSION = '28'; // ROADS-2/3: флоты летают по дорогам, развилка — место встречи.
// Состав и порядок модулей те же. Бамп — потому что партия, СОЗДАННАЯ после ROADS-1, уже
// несёт сеть дорог в `Planet.roads`, а летала по прямым: подняв её под новым кодом, мы
// молча сменили бы ей правила движения, захвата и боя посреди игры. Партии без сети дорог
// (собранные до ROADS-1) и так летают по прямым — откат по инварианту 3, — но ROADS-3
// меняет правила и им: бой на дороге больше не втягивает стоящих у мира. Оба кирпича едут
// под одним номером — 28 ещё не выпущен.
// export const MODULE_MANIFEST_VERSION = '27'; // Added salvage (EVT-2): трофеи победителю боя.
// export const MODULE_MANIFEST_VERSION = '26'; // Added swarmJournal: что игрок видел про Рой.
// export const MODULE_MANIFEST_VERSION = '25'; // Added swarmAdapt: Рой растит уровень модуля.
// export const MODULE_MANIFEST_VERSION = '24'; // Added swarmMemory: Рой копит наблюдения боёв.
// export const MODULE_MANIFEST_VERSION = '23'; // Added fleetBrood: paid onboard ground growth.
// Previous manifest 22: // PVR-1.4: у `state.pve` появился долг по усилениям.
// Форма состояния изменилась ДОБАВЛЕНИЕМ: у `UnitStack` два новых необязательных поля —
// `damageDealt` и `battles` (оба «на юнит»). Старый матч читается без ошибки: полей нет,
// значит ветеранов нет. Бампаю всё равно, и вот почему это не перестраховка. Счётчики
// растут ТОЛЬКО в бою, а выплата за них (VET-4) считается по состоянию на конец матча:
// матч, поднятый с манифеста 20, вошёл бы в неё с нулевой заслугой у всех, кто уже
// отвоевал свои бои под старыми правилами. Игрок берёг бы ветеранов, которых механика
// не считает ветеранами. Отказ загрузки честнее, чем молча обнулённая заслуга.
//
// Бампается ОДИН раз на всю цепочку медалей: VET-3/4/5 читают эти же два поля и своей
// формы не добавляют. (До 21:)
// export const MODULE_MANIFEST_VERSION = '20'; // MSB-4: у каждого штурмующего СВОЙ берег.
// Форма состояния изменилась дважды: `planet.beachhead` (одно поле) стал списком
// `planet.beachheads`, а ссылка стороны `{kind:'beachhead'}` получила обязательное поле
// `owner`. Матч на манифесте 19 несёт плацдарм СТАРОЙ формы: новый граф его не увидит
// вовсе (читается другое имя), то есть идущий штурм молча исчезнет с земли, а ссылка без
// владельца не найдёт войск и сторона окажется пустой. Отказ загрузки честнее. (До 20:)
// export const MODULE_MANIFEST_VERSION = '19'; // MSB-3: бой ВТЯГИВАЕТ стоящих рядом.
// Форма состояния НЕ менялась — и это тот случай, когда бампать всё равно надо. Правило
// изменилось так, что идущий матч разницу УВИДИТ: флот, стоящий на узле с чужим боем,
// раньше оставался зрителем сколько угодно долго, а теперь втягивается в бой — и это
// решение владельца (2026-09-11), а не починка. Матч, сохранённый на манифесте 18, мог
// встать на паузу ровно в такой расстановке: игрок оставил флот рядом с чужой дракой
// намеренно, по правилам, которые тогда действовали. Поднять его на новом графе значит
// отнять сделанный ход задним числом. Отказ загрузки честнее.
//
// Соседнее следствие того же кирпича, тоже видимое матчу: закрытие боя теперь отпускает
// ВСЕ стороны, а не пару. Матч на 18 мог сохраниться с флотом, у которого `battleId`
// указывает на уже удалённый бой (та самая утечка): новый граф такой флот освободит,
// старый — нет. (До 19:)
// export const MODULE_MANIFEST_VERSION = '18'; // SHU-4.4: удар ДОГОНЯЕТ движущуюся цель.
// Форма состояния изменилась: у `ShuttleStrike` появился живой след погони (`at` —
// точка последнего пересчёта), а `to` из снимка, снятого на вылете, стал НЫНЕШНИМ
// прицелом; вылет по флоту больше не назначает себе прибытие, он ведётся собственным
// событием `shuttle.chase`. Матч на манифесте 17 несёт вылеты старой формы: у них нет
// ни следа, ни назначенного пересчёта — новый граф не довёл бы такой удар ни до цели,
// ни домой, а старый прочитал бы живой прицел как точку удара и ударил бы по пустоте.
// Отказ загрузки честнее. (До 18:)
// export const MODULE_MANIFEST_VERSION = '17'; // Две смены формы сразу: MSB-1 + SHU-2.2.
// ПОЧЕМУ 17, А НЕ 16: версию подняли ДВА кирпича независимо — MSB-1 (бой стал списком
// сторон) в `main` и SHU-2.2 (дежурство армится на БАЗУ) здесь, оба до 16. Слитая ветка
// несёт ОБЕ смены формы, поэтому число одно и оно следующее: две разные формы под одним
// номером — ровно то, от чего страж манифеста и защищает.
//
// MSB-1: у `Battle` больше нет полей `attacker`/`defender` — есть `sides: BattleSide[]` в
// порядке вступления, и каждая сторона несёт свою `role` ('attacker' | 'defender'), от
// которой зависит, бьёт она `attack` или отвечает `defense`.
//
// SHU-2.2: дежурный вылет (CC-4) армится не на ФЛОТ, а на БАЗУ — в состоянии
// `patrols: Record<baseId, {kind}>` вместо `PatrolEntry`, у флота исчезли мёртвые
// `freePosition`/`freeMovement`/`homeBase`, а `wingSorties` снят целиком.
//
// Матч на манифесте 15 несёт бои старой формы и старые дежурства: новый читатель увидел
// бы у них `sides: undefined` и уронил бы первый же такт. Отказ загрузки честнее. (До 17:)
// export const MODULE_MANIFEST_VERSION = '16'; // (номер пропущен — см. выше)
// export const MODULE_MANIFEST_VERSION = '15'; // SHU-4.2: ангар — список ЭСКАДР.
// Форма состояния изменилась: `planet.hangar`/`fleet.hangar` больше не плоские стеки, а
// список эскадр (`{id, units, cargo}`), у вылета появился `squadronId`, а в состоянии —
// счётчик `squadronSeq`. Матч на манифесте 14 несёт ангары старой формы: новый читатель
// увидел бы у них `units: undefined` и уронил бы и вылет, и подсчёт вместимости. Отказ
// загрузки честнее.
//
// ПОЧЕМУ 15, А НЕ 14: до 14 версию подняли ДВА кирпича сразу и независимо — ART-0 (снял
// артиллерию) в `main` и этот. Слитая ветка несёт ОБЕ смены формы, поэтому число одно и
// оно следующее: две разные формы под одним номером — ровно то, от чего страж манифеста
// и защищает. (До 15:)
// export const MODULE_MANIFEST_VERSION = '14'; // Артиллерия снята целиком.
// Подсистема огня с дистанции убрана по решению владельца: модуль `artillery` вышел из
// графа, действий `fleet.barrage`/`fleet.barrageMode` больше нет, у флота исчезли поля
// `barrageTarget`/`barrageMode`/`barrageProvoked`, а из словаря цепочек — шаги `barrage`
// и `strike`. Матч на манифесте 13 несёт и поля, и шаги, которых новый граф не понимает.
// (До 14:)
// export const MODULE_MANIFEST_VERSION = '13'; // MRG-1: слияние ждёт встречи в мире.
// Форма состояния изменилась: у флота появилось поле `mergeInto` — намерение слиться,
// которое созревает на прилёте. Матч на манифесте 12 несёт приказы, у которых вторую
// половину держал клиент, — то есть играет по ДРУГИМ правилам. (До 13:)
// export const MODULE_MANIFEST_VERSION = '12'; // CARGO-1: подъём десанта занимает час.
// Форма состояния изменилась: у флота появилось поле `loading` — ЗАЯВКИ на подъём
// (`{unit,count,from,startAt,doneAt}`), и `army.load` больше не переносит войска сразу,
// а планирует событие `army.load.done`. Матч, начатый на манифесте 11, несёт заказы
// старой формы (их там просто нет) и играет по правилу «погрузка мгновенна» — то есть
// по ДРУГИМ правилам. Отказ загрузки честнее. (До 12:)
// export const MODULE_MANIFEST_VERSION = '11'; // SHU-2.1: носитель — мобильный космопорт.
// Форма состояния изменилась: у вылета вместо `from: PlanetId` размеченная база
// `base: {kind,id}` (мир ИЛИ носитель), у флота появились `hangar`/`sortie`, и модуль
// `shuttle` принимает два новых действия (`shuttle.load`/`shuttle.unload`). Матч,
// начатый на манифесте 10, несёт вылеты со старым полем — новый обработчик прочитал бы
// у них базу как `undefined` и уронил бы возврат. Отказ загрузки честнее. (До 11:)
// SHU-0.1: эскадрильи → челноки — модуль
// `squadron` переименован в `shuttle` вместе с типами своих действий (`shuttle.strike` /
// `shuttle.return`). Членство и порядок графа не изменились, но ИМЕНА, которые матч
// пишет в свою историю, изменились: матч, начатый на манифесте 9, содержит действия
// `squadron.*`, для которых в графе 10 обработчика больше нет. Отказ загрузки — честный
// исход; тихо прочитать старую книгу новым словарём — нет. (До 9: CORE-PARITY —
// heroEffects/steward/espionage/effects внесены в граф.)

export interface DevMatchOptions {
  startingStock?: StartingStock;
  securityAudit?: SecurityAudit;
  /** Match/room id (default `'dev'`). Distinct ids let a registry hold many matches. */
  id?: string;
  /** Server clock. Defaults (in `MatchRoom`) to wall time; pinned in tests. */
  now?: () => number;
  /** World time the scenario starts at. Match it to the first `now` so the
   *  opening `advanceTo` is a no-op rather than a jump across epoch zero. */
  time?: number;
  /** Player ids to seat (default `['green', 'red']`). Each gets a homeworld and
   *  one idle fleet, all joined through a neutral `nexus` — lets soak/load tests
   *  seat N players against one room. */
  players?: string[];
  /** Ruleset for this match (time scale + victory conditions). Defaults in `MatchRoom`
   *  to `{ timeScale: 1 }`; the match browser shows it as the match's "rules". */
  config?: MatchConfig;
  kernel?: import('@void/shared-core').Kernel;
  projection?: import('./rulesets/projection').RulesetProjection;
  ruleset?: import('./rulesets/types').MatchRulesetBinding;
  rulesCatalog?: import('@void/protocol').MatchRulesCatalog;
  /** Map identity stamped on the seeded state (`GameState.mapId`). The dev scenario
   *  builds its own nexus layout regardless — this only names it, so a test can seat
   *  two matches on distinguishable maps the way the hosts do. Absent ⇒ unnamed. */
  mapId?: string;
  /** Observation stream (persistence / metrics wiring — see `main.ts` F8). */
  observe?: (event: RoomObservation) => void;
  /** Deterministic-replay recorder (see `MatchRoom.record`, RPL-2). */
  record?: (step: { at: number; action?: Action }) => void;
  /** Resume from a durable snapshot instead of seeding a fresh match: the passed
   *  state replaces the freshly-seeded one (the seed still runs, cheaply, and is
   *  discarded). The clock keeps running from `state.time`. */
  initialState?: GameState;
  /** Rehydrate idempotency receipts on resume (see `MatchRoom.initialReceipts`),
   *  so an action deduped before a restart stays deduped after it. */
  initialReceipts?: ActionReceipt[];
  /** Resume the action counter from a persisted snapshot (see `MatchRoom.initialSeq`). */
  initialSeq?: number;
  /** Born running on its own world clock from `initialState.time` (see
   *  `MatchRoom.initiallyStarted`) instead of reading the wall clock as world time. */
  initiallyStarted?: boolean;
  /** The persisted anchor of such a clock (see `MatchRoom.initialClock`). */
  initialClock?: MatchSnapshot['clock'];
  timeScale?: number;
  initialCreatedAt?: number;
  initialEndedAt?: number;
  initialCareer?: MatchSnapshot['career'];
  initialMatchRewardProgress?: MatchSnapshot['matchRewardProgress'];
  chatStore?: import('./matchChatStore').MatchChatStore;
  initialSessionFactions?: MatchSnapshot['sessionFactions'];
  initialSessionProvinceOwners?: MatchSnapshot['sessionProvinceOwners'];
  initialEconomyActivity?: MatchSnapshot['economyActivity'];
  matchRewardPolicy?: import('./matchRewardPolicy').MatchRewardPolicy;
  careerAccounts?: Record<string, string>;
  /** Strict commit-before-broadcast durable write (see `MatchRoom.persist`). */
  persist?: (snapshot: MatchSnapshot, receipt: StoredReceipt) => Promise<void>;
  /** Opt-in `@void/action-layer` front-door (see `MatchRoom.gate`). */
  gate?: ActionGate;
  /** Per-player action rate limit (see `MatchRoom.actionRateMax` / `actionRateWindowMs`);
   *  pinned in tests to exercise throttling deterministically. */
  actionRateMax?: number;
  actionRateWindowMs?: number;
  /** Player-action deny-list (see `MatchRoom.denyPlayerActions`) — e.g. an AvA room
   *  refuses `diplomacy.declare` because the orchestrator owns the stances (AVA-8). */
  denyPlayerActions?: (type: string) => string | null | undefined;
  /** LARS-1 live ownership read (see `MatchRoom.arsenalStore`). */
  arsenalStore?: ArsenalStore;
}

function player(id: string, name: string, faction: string): Player {
  return { id, name, faction, status: 'active', resources: { credits: 300, metal: 300 } };
}

function planet(
  id: string,
  owner: string | null,
  x: number,
  y: number,
  links: string[],
  planetType: string,
  kind = 'planet', // every node is a province; planets are one province type among many
): Planet {
  return {
    id,
    owner,
    position: { x, y },
    links,
    terrain: 'empty_space',
    planetType,
    kind,
    resources: {},
    buildings: [],
    garrison: [],
    traits: [],
  };
}

function fleet(id: string, owner: string, location: string, units: Array<[string, number]>): Fleet {
  return {
    id,
    owner,
    location,
    movement: null,
    units: units.map(([unit, count]) => ({ unit, count })),
    // freshly placed → not yet in orbit (a single orbit; entered via fleet.orbit / arrival)
    traits: [],
  };
}

const DEV_FACTIONS = ['vanguard', 'swarm'];

/** N homeworlds joined through a neutral junction, one idle fleet each (default
 *  two players: green/red). Homeworlds are spread evenly around the nexus. */
export function createDevMatch(data: GameData, options: DevMatchOptions = {}): MatchRoom {
  const ids = options.players ?? ['green', 'red'];
  const base = createInitialState({
    seed: 'dev-match',
    version: {
      data: data.version,
      manifest: MODULE_MANIFEST_VERSION,
      dataHash: hashGameDataBundle(data),
    },
    time: options.time ?? 0,
  });
  const players: Record<string, Player> = {};
  const planets: Record<string, Planet> = {
    nexus: planet(
      'nexus',
      null,
      0,
      0,
      ids.map((id) => `home_${id}`),
      'barren',
    ),
  };
  const fleets: Record<string, Fleet> = {};
  const heroes: Record<string, Hero> = {};
  ids.forEach((id, i) => {
    // `|| 0` normalizes -0 (Math.round of a tiny negative, e.g. cos(3π/2)) → +0:
    // GameState must be JSON-stable, and JSON has no -0, so a -0 here desyncs a
    // client's reconstruction (server in-memory -0 vs the client's JSON-parsed +0).
    const angle = (2 * Math.PI * i) / ids.length;
    const x = Math.round(Math.cos(angle) * 240) || 0;
    const y = Math.round(Math.sin(angle) * 240) || 0;
    players[id] = player(
      id,
      id.charAt(0).toUpperCase() + id.slice(1),
      DEV_FACTIONS[i % DEV_FACTIONS.length] ?? 'vanguard',
    );
    const home = planet(`home_${id}`, id, x, y, ['nexus'], 'terran');
    // A starting SHIPYARD — space-domain hulls need one standing to be laid down at
    // all (enablesShipConstruction); without it, turn-1 fleet-building would be
    // impossible in every dev/test match. The SPACEPORT is deliberately NOT here: it
    // is the shuttle side of the split, and the player builds it (YARD-1).
    // HP берётся ИЗ ДАННЫХ, а не вписывается числом: с двумя ярусами верфи (YARD-2)
    // прочность первого уровня стала другой, и вписанное 30 посеяло бы дом с корпусом
    // крепче, чем у здания, которое он на самом деле несёт.
    home.buildings = [
      // Верфь родного мира — ВТОРОГО уровня (FORT-5.5). Классы корпусов запирают
      // крейсер за вторым стапелем, и на верфи первого уровня старт лишился бы основного
      // боевого корабля — то есть правка контента молча переписала бы дебют, который
      // мерили девять кирпичей BAL. Второй уровень оставляет минуту первую ровно такой,
      // какой её мерили; новым гейтом становится только ТЯЖЁЛЫЙ корпус (третий стапель).
      { type: 'shipyard', level: 2, hp: buildingLevel(data.buildings.shipyard!, 2).hp },
    ];
    planets[`home_${id}`] = home;
    fleets[`${id}_1`] = fleet(`${id}_1`, id, `home_${id}`, [
      ['cruiser', 2],
      ['scout_drone', 1],
    ]);
    const heroId = `hero:${id}`;
    heroes[heroId] = { id: heroId, owner: id, location: `home_${id}`, cooldowns: {} };
  });
  const state: GameState = options.initialState ?? {
    ...base,
    match: { ...base.match, flagshipModules: false, buildingScoreDivisor: data.scoring.buildingDivisor },
    ...(options.mapId !== undefined ? { mapId: options.mapId } : {}),
    players,
    planets,
    fleets,
    heroes,
  };
  if (!options.initialState) seedStartingStock(state, ids, options.startingStock);
  return new MatchRoom({
    id: options.id ?? 'dev',
    initialState: state,
    kernel: options.kernel ?? createKernel(DEV_MODULES),
    ruleset: options.ruleset,
    projection: options.projection,
    rulesCatalog: options.rulesCatalog,
    data,
    now: options.now,
    observe: options.observe,
    securityAudit: options.securityAudit,
    record: options.record,
    initialReceipts: options.initialReceipts,
    initialSeq: options.initialSeq,
    timeScale: options.timeScale,
    initialCareer: options.initialCareer,
    initialMatchRewardProgress: options.initialMatchRewardProgress,
    chatStore: options.chatStore, initialSessionFactions: options.initialSessionFactions,
    initialSessionProvinceOwners: options.initialSessionProvinceOwners,
    initialEconomyActivity: options.initialEconomyActivity,
    matchRewardPolicy: options.matchRewardPolicy,
    initialCreatedAt: options.initialCreatedAt,
    initialEndedAt: options.initialEndedAt,
    careerAccounts: options.careerAccounts,
    ...(options.initiallyStarted ? { initiallyStarted: true } : {}),
    ...(options.initialClock ? { initialClock: options.initialClock } : {}),
    persist: options.persist,
    gate: options.gate,
    actionRateMax: options.actionRateMax,
    actionRateWindowMs: options.actionRateWindowMs,
    ...(options.denyPlayerActions ? { denyPlayerActions: options.denyPlayerActions } : {}),
    ...(options.config ? { config: options.config } : {}),
    ...(options.arsenalStore ? { arsenalStore: options.arsenalStore } : {}),
  });
}
