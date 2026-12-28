/**
 * Авто-имена мирам — как у флотов (fleetName.ts), но для планет: вместо голой
 * сеточной координаты («C2R1») мир получает узнаваемое собственное имя. Имя ВЫВОДИТСЯ
 * из id мира и списка миров его карты: одна карта → одни имена на всех клиентах.
 * Координату игрок не видит (UIX-5.2): её показывает только
 * карточка мира в режиме отладки.
 *
 * Формат: `{ИМЯ}-{N}` — латиница (нейтральна к локали, как позывные флотов),
 * мифо-астрономический колорит; номер различает миры с одним именем (`worldNames`).
 */

import { isProvinceSite, isRouteJunction, worldNameSeed, worldNumbers, type GameState } from '../../packages/shared-core/src/index';
import { t } from '../../localization/runtime';
import { provinceName } from '../../decisions/provinceName';

/** Мифо-астрономические собственные имена миров (латиница — нейтральны к локали). */
export const PLANET_NAMES = [
  'HELIOS',
  'CERBERUS',
  'ARCADIA',
  'TARTARUS',
  'EREBUS',
  'PANDORA',
  'AVALON',
  'VALHALLA',
  'OLYMPUS',
  'HYPERION',
  'TRITON',
  'CERES',
  'VESTA',
  'ICARUS',
  'DAEDALUS',
  'PROMETHEUS',
  'ATLAS',
  'KRONOS',
  'RHEA',
  'PHOBOS',
  'DEIMOS',
  'CHARON',
  'STYX',
  'LETHE',
  'MORPHEUS',
  'NYX',
  'GAIA',
  'PONTUS',
  'TETHYS',
  'THEMIS',
  'METIS',
  'SELENE',
  'ASTRAEA',
  'HESPERA',
  'ORION',
  'LYRA',
] as const;

function numberedName(id: string, suffix?: number): string {
  const { index, number } = worldNameSeed(id);
  return `${PLANET_NAMES[index]}-${suffix ?? number}`;
}

/** Имя по умолчанию до разрешения совпадений на карте. */
export function planetName(id: string): string {
  return numberedName(id);
}

/** Номера при совпадениях распределяются одинаково для предпросмотра, полной карты и разведки. */
export function worldNames(ids: Iterable<string>): ReadonlyMap<string, string> {
  const names = new Map<string, string>();
  for (const [id, number] of worldNumbers(ids)) names.set(id, numberedName(id, number));
  return names;
}

/** Таблица текущей карты. Состояние партии сменяется каждый кадр, а её миры — нет: таблица
 *  строится заново, только когда сменился сам набор миров. */
let cached: { planets: GameState['planets']; names: ReadonlyMap<string, string> } | null = null;
function namesOf(planets: GameState['planets']): ReadonlyMap<string, string> {
  if (cached?.planets === planets) return cached.names;
  // Крепость на развилке (FORT-6.1) номер не занимает: построенная посреди партии, она
  // сдвинула бы имена соседей.
  const ids = Object.keys(planets).filter((id) => isProvinceSite(planets[id]!));
  const prev = cached?.names;
  const same = prev !== undefined && prev.size === ids.length && ids.every((id) => prev.has(id));
  cached = { planets, names: same ? prev : worldNames(ids) };
  return cached.names;
}

/** Имя мира для игрока — одно на всех экранах (UIX-5.2): подпись на карте, журнал, окно боя,
 *  стройка, верфь, метки. У провинции главы — её имя (PVR-6.19, `decisions/provinceName.ts`),
 *  у карт без имён — авто-имя без повторов (`worldNames`). Крепость на развилке (FORT-6.1) —
 *  не провинция: её имя по провинции её развилки. Узла нет на карте — остаётся его id:
 *  выдуманное имя назвало бы мир, которого нет. */
export function worldName(state: Pick<GameState, 'mapId' | 'planets'>, id: string): string {
  const host = state.planets[id]?.stationHost;
  if (host) return t('place.province-fortress', { planet: worldName(state, host) });
  const fork = state.planets[id]?.fork;
  if (fork) return t('place.fork-fortress', { planet: worldName(state, fork.province) });
  const number = state.planets[id]?.chartNumber;
  return provinceName(state.mapId, id) ?? (number !== undefined ? numberedName(id, number) : namesOf(state.planets).get(id) ?? id);
}

const nodeNames = new WeakMap<readonly { id: string }[], ReadonlyMap<string, string>>();
/** То же по узлам карты — для настройки матча, где партии ещё нет. Партия строит миры из
 *  тех же узлов, поэтому и имена в ней те же. */
export function mapWorldName(mapId: string, nodes: readonly { id: string }[], id: string): string {
  let names = nodeNames.get(nodes);
  if (!names) nodeNames.set(nodes, (names = worldNames(nodes.filter(n => !isRouteJunction(n.id)).map(n => n.id))));
  return provinceName(mapId, id) ?? names.get(id) ?? id;
}
