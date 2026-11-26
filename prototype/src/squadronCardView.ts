/**
 * КАРТОЧКА ЭСКАДРЫ НА СТОЯНКЕ (концепт «Управление эскадрой», заказ владельца 2026-11-08) —
 * та же вёрстка, что у эскадры в воздухе (`aloftPanelHtml`): имя, строка «где стоит и можно
 * ли лететь», состав, ряд приказов. Открывается тапом по значку ангара на карте.
 *
 * Что предлагать, решают `squadronPanel.ts` (кнопки ангара) и `decisions/hangarBadge.ts`
 * (строка состояния); здесь только разметка. Кнопки шлют те же действия, что и ангар в
 * «i» мира (`wingstrike`, `wingpatrol`…): у приказа одно имя и один обработчик, где бы
 * ни стояла кнопка. Кнопка есть, только если ядро примет приказ прямо сейчас.
 *
 * Строка «Ещё здесь» — остальные эскадры той же базы: тап по имени выделяет её, а пока
 * взведено слияние, имя становится «сюда».
 */
import type { Action, GameState, Planet, Squadron } from '../../packages/shared-core/src/index';
import { hasMissiles, MISSILE_SALVO } from '../../packages/shared-core/src/index';
import { t } from '../../localization/runtime';
import { parkedState } from '../../decisions/hangarBadge';
import { fleetCallsign } from './fleetName';
import { esc, fmtEta } from './format';
import { data, loadShuttle, unloadShuttle } from './game';
import {
  dockedCarrier,
  fleetHangar,
  hasHangar,
  planetHangar,
  type HangarView,
} from './hangarPanel';
import { squadMerge } from './interaction';
import { squadronRelocateSpots } from './mapAim';
import { ownerColor } from './mapPalette';
import { cardHeader } from './panelKit';
import { worldName } from './planetName';
import { HOUR } from './time';
import { wingOrder, wingOrdersHtml, type WingOrder } from './wingOrders';
import { liveTimerHtml } from './liveTimers';
import { unitRows } from './worldCard';
import {
  mergeTargets,
  SQUADRON_KIND_KEY,
  squadronCallsignOf,
  squadronCards,
  type SquadronCard,
} from './squadronPanel';

/** Что карточке нужно от игры. */
export interface SquadronCardDeps {
  world: GameState;
  me: string;
}

/** Где стоит эскадра: порт мира или трюм своего носителя. */
type Spot =
  | { kind: 'port'; planet: Planet; view: HangarView }
  | { kind: 'hold'; fleetId: string; view: HangarView };

function spotOf(s: GameState, me: string, id: string): Spot | null {
  for (const p of Object.values(s.planets)) {
    if (p.owner !== me || !(p.hangar ?? []).some((q) => q.id === id)) continue;
    const view = planetHangar(p, data, s);
    return view ? { kind: 'port', planet: p, view } : null;
  }
  for (const f of Object.values(s.fleets)) {
    if (f.owner !== me || !(f.hangar ?? []).some((q) => q.id === id)) continue;
    const view = fleetHangar(f, data, s);
    return view ? { kind: 'hold', fleetId: f.id, view } : null;
  }
  return null;
}

/** Где в тексте встанет срок заправки — знак, которого нет ни в одной локали. */
const LEFT = '\u0001';

/** Можно ли лететь: «готова», «заправка 25м», «носитель в бою» (`hangarBadge.ts`,
 *  правило 5). Срок заправки — на месте {@link LEFT}; `readyAt` — когда он кончится. */
function stateText(
  spot: Spot,
  sq: Squadron | undefined,
  deps: SquadronCardDeps,
): { text: string; readyAt?: number } {
  const boarding = sq && spot.view.boarding?.get(sq.id);
  if (boarding !== undefined) return { text: `${t('map.transfer.load')} ${LEFT}`, readyAt: boarding };
  const st = parkedState(spot.view.blocked, sq?.readyAt, deps.world.time);
  // Ракеты не заправляются: им важно одно — не в бою ли база.
  if (sq && hasMissiles(sq, data))
    return { text: t(st.kind === 'busy' ? 'side.squad.busy' : 'side.missile.ready') };
  if (st.kind === 'busy') return { text: t('side.squad.busy') };
  if (st.kind === 'ready') return { text: t('side.squad.ready') };
  return { text: t('side.squad.refuel', { left: LEFT }), readyAt: st.readyAt };
}

/** То же разметкой: срок — живой отсчёт. */
function stateHtml(spot: Spot, sq: Squadron | undefined, deps: SquadronCardDeps): string {
  const { text, readyAt } = stateText(spot, sq, deps);
  return readyAt === undefined ? esc(text) : esc(text).replace(LEFT, liveTimerHtml(readyAt));
}

/** Строка под именем (разметка): где стоит и можно ли лететь. */
function statusLineHtml(spot: Spot, deps: SquadronCardDeps, sq: Squadron | undefined): string {
  const where =
    spot.kind === 'port'
      ? t('side.squad.port', { name: worldName(deps.world, spot.planet.id) })
      : t('side.squad.hold', { name: fleetCallsign(spot.fleetId) });
  return `${esc(where)} · ${stateHtml(spot, sq, deps)}`;
}

function squadronOf(spot: Spot, deps: SquadronCardDeps, id: string): Squadron | undefined {
  const hangar =
    spot.kind === 'port' ? spot.planet.hangar : deps.world.fleets[spot.fleetId]?.hangar;
  return hangar?.find((q) => q.id === id);
}

/** Строка состояния своей эскадры на стоянке (разметка с живым отсчётом) — та же, что
 *  под именем в её карточке; `null` — такой эскадры на стоянке нет. Её же читает список
 *  «◇ Авиация». */
export function parkedStatusHtml(id: string, deps: SquadronCardDeps): string | null {
  const spot = spotOf(deps.world, deps.me, id);
  if (!spot) return null;
  return statusLineHtml(spot, deps, squadronOf(spot, deps, id));
}

/** Строка эскадры в списке «Выберите объект»: сколько бортов и можно ли лететь. Где она
 *  стоит, список не повторяет: его открыл тап по этому самому месту. */
export function parkedPickText(id: string, deps: SquadronCardDeps): string | null {
  const spot = spotOf(deps.world, deps.me, id);
  const sq = spot && squadronOf(spot, deps, id);
  if (!spot || !sq) return null;
  // Простой текст (его экранирует вызывающий): срок — остаток на момент мира.
  const { text, readyAt } = stateText(spot, sq, deps);
  const left = readyAt === undefined ? '' : fmtEta((readyAt - deps.world.time) / HOUR);
  return `${boardsText(sq)} · ${text.replace(LEFT, left)}`;
}

function boardsText(sq: Squadron): string {
  return t('avia.ships', { n: sq.units.reduce((n, st) => n + st.count, 0) });
}

/** Перегрузка ЭТОЙ эскадры между портом и стоящим у мира своим носителем. Ядро возит
 *  соединение целиком, поэтому приказ есть, только когда на той стороне хватит места. */
function transferOrder(spot: Spot, card: SquadronCard, deps: SquadronCardDeps): WingOrder | null {
  const s = deps.world;
  if (spot.kind === 'port') {
    const ship = dockedCarrier(Object.values(s.fleets), spot.planet.id, deps.me, data);
    const hold = ship ? fleetHangar(ship, data, s) : null;
    if (!ship || !hasHangar(hold) || hold.free < card.places) return null;
    return wingOrder('load', 'sqload', card.id);
  }
  const f = s.fleets[spot.fleetId];
  const at = f?.location ? s.planets[f.location] : undefined;
  if (!f || !at || f.movement || f.battleId || at.owner !== deps.me) return null;
  if (!hasHangar(planetHangar(at, data))) return null;
  return wingOrder('unload', 'squnload', card.id);
}

/** Карточка своей эскадры на стоянке; `null` — такой эскадры у места больше нет. */
export function parkedSquadronHtml(id: string, deps: SquadronCardDeps): string | null {
  const spot = spotOf(deps.world, deps.me, id);
  if (!spot) return null;
  const from = spot.kind === 'port' ? { planetId: spot.planet.id } : { fleetId: spot.fleetId };
  const cards = squadronCards(spot.view, {
    mine: true,
    data,
    relocate: (sq) => squadronRelocateSpots(sq, from).length > 0,
    now: deps.world.time,
  });
  const card = cards.find((c) => c.id === id);
  if (!card) return null;
  const cargo = card.cargo.reduce((n, c) => n + c.count, 0);
  const notes = [
    statusLineHtml(spot, deps, squadronOf(spot, deps, id)),
    ...(cargo > 0 ? [esc(t('side.wing.cargo', { n: cargo }))] : []),
    ...(card.hull !== null ? [esc(t('side.wing.hull', { p: card.hull }))] : []),
    ...(card.hold ? [esc(t('side.wing.holding'))] : []),
  ];
  const title = `${t(SQUADRON_KIND_KEY)} «${card.name}»`;
  let h =
    // Точки строки состояния — с пробелами и на ПК: «В порту Бета · готова» читается
    // словами, а сжатое «Бета·вылетов» слипалось (тест владельца 2026-11-15).
    cardHeader(ownerColor(deps.me), title, '', { subLive: notes.join(' · ') }) +
    unitRows(card.stacks);
  if (spot.view.boarding?.has(id)) return h + siblingsHtml(spot.view, id, false, deps.world.time);
  // Плитка есть, только если приказ пройдёт сейчас: готовность базы у удара, патруля и
  // перелёта общая (`canStrike`), и серая плитка здесь обещала бы то, чего нет.
  const ready = card.canStrike;
  const merging = squadMerge?.from === card.id;
  // Ракеты пускаются, пока база не в бою: заправка им не нужна.
  const launch = card.missiles && spot.view.blocked !== 'busy';
  const salvo = Math.min(MISSILE_SALVO, card.machines);
  const orders = [
    launch && wingOrder('launch', 'msllaunch', id),
    launch && salvo > 1 && wingOrder('salvo', 'mslsalvo', id, undefined, { n: salvo }),
    ready && wingOrder('strike', 'wingstrike', id),
    ready && card.canPatrol && wingOrder('patrol', 'wingpatrol', id),
    ready && card.canRelocate && wingOrder('relocate', 'wingrelocate', id),
    transferOrder(spot, card, deps),
    card.canSplit && wingOrder('split', 'wingsplit', id),
    // Слияние взведено — плитка горит, повторное нажатие его снимает.
    card.canMerge && wingOrder('merge', 'wingmerge', id, merging),
    // Держит патруль и ждёт дома заправки: плитка горит, нажатие отпускает.
    card.hold && wingOrder('keep', 'wingrelease', id, true),
  ];
  h += wingOrdersHtml(orders, id);
  h += siblingsHtml(spot.view, card.id, merging, deps.world.time);
  return h;
}

/** «Ещё здесь»: остальные эскадры базы отдельным блоком плиток — не в ряду приказов, где
 *  имя соседки читалось как ещё один приказ. Плитка — тот же «◇», что на значке ангара, имя
 *  и число бортов; тап выделяет соседку. Пока взведено слияние — плитки тех, куда слить. */
function siblingsHtml(view: HangarView, id: string, merging: boolean, now: number): string {
  const others = view.squadrons.filter((sq) => sq.id !== id && sq.units.some((st) => st.count > 0));
  if (others.length === 0) return '';
  const into = merging ? new Set(mergeTargets(view, id, data, now)) : new Set<string>();
  const tiles = others
    .map((sq) => {
      const [act, mark] = into.has(sq.id) ? ['wingmergeto', '⛬'] : ['sqpick', '◇'];
      return (
        `<button type="button" class="btn-second wing-sib${act === 'wingmergeto' ? ' into' : ''}" data-act="${act}" data-arg="${esc(sq.id)}">` +
        `<span class="ws-name">${mark} ${esc(squadronCallsignOf(sq.id))}</span>` +
        `<span class="ws-sub">${esc(boardsText(sq))}</span></button>`
      );
    })
    .join('');
  const label = merging ? t('side.wing.merge.pick') : t('side.squad.siblings');
  return (
    `<div class="row aloft-acts wing-sibs">` +
    `<div class="fc-title wing-sibs-title"><b>${esc(label)}</b></div>${tiles}</div>`
  );
}

/** Приказ перегрузить эскадру `id`: из порта на свой носитель у причала (`up`) или из трюма
 *  в порт мира, где стоит носитель. `null` — перегружать некуда. */
export function squadronTransfer(s: GameState, me: string, id: string, up: boolean): Action | null {
  const spot = spotOf(s, me, id);
  if (!spot || spot.view.boarding?.has(id)) return null;
  const carrier =
    spot.kind === 'port'
      ? dockedCarrier(Object.values(s.fleets), spot.planet.id, me, data)?.id
      : spot.fleetId;
  const at = spot.kind === 'port' ? spot.planet.id : carrier && s.fleets[carrier]?.location;
  if (!carrier) return null;
  const fortress = at && s.planets[at]?.fortress ? at : undefined;
  return (up ? loadShuttle : unloadShuttle)(me, carrier, id, fortress);
}
