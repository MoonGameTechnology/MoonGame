/**
 * Очередь одной линии производства над её каталогом: когда будет готов каждый заказ,
 * что прятать в свёрнутом виде и можно ли нажать «продолжить» у приостановленного.
 *
 * 1. **Срок есть только за идущим заказом.** Линия строит по одному, ждущий стартует, когда
 *    кончится предыдущий, — значит, готов он через сумму длительностей перед ним и свою.
 *    Срок неизвестен (у героя нет длительности) — дальше по очереди его тоже нет:
 *    угадывать хуже, чем промолчать.
 * 2. **Свёрнутая очередь — одна строка идущего.** Шесть заказов строками съедают
 *    экран телефона над каталогом; остальные прячутся за «+N», который показывает,
 *    когда освободится вся линия. Две строки и меньше не сворачиваются: строка «+1»
 *    заняла бы столько же места, сколько сам заказ.
 * 3. **«Продолжить» — только на свободной линии.** Ждущий оплаты заказ тоже занимает
 *    линию. Для каждого заказа на паузе важны его остаток цены и требуемые здания.
 */
import { productionBlocker, type GameData, type GameState, type PausedConstructionSite } from '../packages/shared-core/src/index';
import { canAfford } from '../packages/shared-core/src/util/treasury';

/** Заказ линии: идущий знает, когда закончится (`at`); ждущий — сколько длится. */
export interface LaneQueueJob {
  at?: number;
  duration?: number;
}

/** Когда будет готов каждый заказ, в порядке очереди (правило 1). */
export function laneReadyTimes(now: number, jobs: readonly LaneQueueJob[]): (number | undefined)[] {
  let end: number | undefined = jobs[0]?.at === undefined ? undefined : now;
  return jobs.map((job) => {
    if (job.at !== undefined) {
      end = end === undefined ? undefined : Math.max(end, job.at);
      return job.at;
    }
    end = end !== undefined && job.duration !== undefined ? end + job.duration : undefined;
    return end;
  });
}

/** Сколько строк очереди видно (правило 2): всё — раскрытой или короткой, одна — свёрнутой. */
export function laneVisibleRows(rows: number, open: boolean): number {
  return open || rows <= 2 ? rows : 1;
}

/** В сети проба команды проверяет только её наличие. Доступность линии, здания и
 *  остаток цены видны владельцу в снимке. Окончательное решение принимает хост. */
export function laneResumeBlocker(
  state: GameState, data: GameData, planetId: string, site: PausedConstructionSite, busy: boolean,
): string | null {
  if (busy) return 'E_LANE_BUSY';
  const planet = state.planets[planetId];
  if (!planet) return 'E_NO_PLANET';
  const facility = site.kind === 'unit' && productionBlocker(planet, data, site);
  if (facility) return facility;
  return canAfford(state.players[site.playerId]?.resources ?? {}, site.remainingCost) ? null : 'E_INSUFFICIENT';
}
