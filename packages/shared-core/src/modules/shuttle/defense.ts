/** Челноки: зональное ПВО и перехват. Разрезан из `../shuttle.ts` (SLIM). */
import { hoursToMs } from '../../action/types';
import { fittedCycleMs } from '../../util/moduleCycles';
import type { ModuleSetupApi } from '../../kernel/module';
import {
  type BaseView,
  absorbIntoStrike,
  fleetBase,
  nearestHostileStrike,
  planetBase,
  refuelUntil,
  withHangar,
} from './kit';
import type { Fleet, ShuttleStrike } from '../../state/gameState';
import type { HandlerContext } from '../../kernel/module';
import { fleetPDRange, fleetPointDefense } from '../../util/pointDefense';
import { closedSky, type ClosedSky } from '../../state/closedSky';
import { hullShare, squadronReach, squadronRefueling } from '../../state/shuttle';
import { applyDamageToSide, hookedDamage, isHostile } from '../../util/combat';
import { cappedUnitStat } from '../../util/stacks';
import { baseBlock, clearMine } from './flight';
import { distance } from '../../state/route';
import { effectiveStats } from '../../util/loadout';
import { fleetNodeAt, fleetPositionAt } from '../../state/fleetPosition';
import { isMineFleet, mineFleetVisible } from '../../state/minefields';
import { isMissileFleet } from '../../state/ordnance';
import { recordValues } from '../../util/records';
import { strikePosition } from '../../state/strikePosition';

// Встречи на дороге могут приходиться на дробную миллисекунду. Залп на той
// же минуте должен пройти в time.advanced до подрыва, в том числе при ×3600.
function nextScan(after: number, hour: number): number {
  const index = Math.floor(after * 60 / hour) + 1;
  const at = index * hour / 60;
  // Обратный пересчёт дробного срока может округлиться на минуту вниз.
  return at > after ? at : (index + 1) * hour / 60;
}

function isScan(h: HandlerContext): boolean {
  const hour = hoursToMs(h.ctx, 1);
  const now = h.ctx.now;
  return Math.round(now * 60 / hour) * hour / 60 === now;
}

// A destroyed wave cannot spend a second fleet's reload. Resolve eligible
// batteries and bases in the same order even after a JSONB round trip.
function byId(a: { id: string }, b: { id: string }): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function inAirRange(
  h: HandlerContext, fleet: Fleet, at: number,
  pos: ReturnType<typeof fleetPositionAt>, range: number,
): (strike: ShuttleStrike) => boolean {
  return st => {
    if (!pos || !st.units.length || !isHostile(h, fleet.owner, st.owner)) return false;
    const target = strikePosition(st, h.state, at);
    const radius = st.leg === 'patrol' ? (st.patrol?.radius ?? 0) : 0;
    return !!target && distance(pos, target) <= range + radius;
  };
}

/** The time-stop probe and the actual salvo must see the same targets, even
 * when a moving scout reveals a mine between two updates of the host. */
function mineSweep(h: HandlerContext, fleets: Fleet[]) {
  const { data } = h.ctx;
  const mines = fleets.filter(f => isMineFleet(f, data));
  if (!mines.length) return null;
  const missiles = fleets.filter(f => isMissileFleet(f, data));
  const lastFlight = missiles.reduce((t, f) => Math.max(t, f.flight?.arrivesAt ?? 0), 0);
  const moving = new Map<string, number>();
  for (const f of fleets) {
    if (f.movement) moving.set(f.owner, Math.max(moving.get(f.owner) ?? 0, f.movement.arrivesAt));
  }
  const seen = new Map<string, { at: number; visible: Map<string, boolean> }>();
  return {
    lastMotion: (owner: string) => Math.max(lastFlight, moving.get(owner) ?? 0),
    targets(owner: string, at: number, pos: { x: number; y: number }, range: number) {
      const enemyInRange = (f: Fleet) => {
        if (!h.state.fleets[f.id] || !isHostile(h, owner, f.owner)) return false;
        const p = fleetPositionAt(h.state, f, at);
        return !!p && distance(pos, p) <= range;
      };
      if (missiles.some(enemyInRange)) return [];
      if (seen.get(owner)?.at !== at) seen.set(owner, { at, visible: new Map() });
      const { visible } = seen.get(owner)!;
      return mines.filter(m => {
        if (!enemyInRange(m)) return false;
        if (!visible.has(m.id)) visible.set(m.id, mineFleetVisible(h.state, m, owner, data, at));
        return visible.get(m.id);
      });
    },
  };
}

function interceptBases(h: HandlerContext, strikes: readonly ShuttleStrike[]) {
  const { data, now } = h.ctx;
  const fleets = recordValues(h.state.fleets);
  const bases: BaseView[] = [
    ...recordValues(h.state.planets).filter(withHangar).sort(byId).map(planet => planetBase(planet, data)),
    ...fleets.filter(f => !f.battleId && withHangar(f)).sort(byId)
      .map(f => fleetBase(f, h.state, data, now)),
  ];
  // Геометрию строим только при контакте и один раз на все базы.
  let sky: ClosedSky | undefined;
  const getSky = () => sky ??= closedSky(h.state, data);
  // Собираем заявки один раз на обход. Загружаемое звено ещё числится
  // в ангаре порта, но на перехват взлетит только после погрузки.
  const boarding = new Map<string, Set<string>>();
  for (const fleet of fleets) {
    for (const claim of fleet.aircraftLoading ?? []) {
      const reserved = boarding.get(claim.from) ?? new Set<string>();
      reserved.add(claim.squadronId);
      boarding.set(claim.from, reserved);
    }
  }
  return bases.flatMap(base => {
    if (!base.owner || baseBlock(base)) return [];
    const reserved = base.ref.kind === 'planet' ? boarding.get(base.ref.id) : undefined;
    const wings = base.hangar.filter(squad => !reserved?.has(squad.id) && squad.units.some(st =>
      st.count > 0 && (data.units[st.unit]?.stats.shuttleDamage ?? 0) > 0,
    )).map(squad => ({ squad, reach: squadronReach(squad, data) }));
    if (!wings.length) return [];
    const contact = (at: number) => {
      let reach = 0;
      for (const wing of wings) {
        if (!squadronRefueling(wing.squad, at)) reach = Math.max(reach, wing.reach);
      }
      const hit = nearestHostileStrike(h, base, reach, at, getSky, strikes);
      if (!hit) return null;
      const hunters = wings.filter(w => w.reach >= hit.range && !squadronRefueling(w.squad, at));
      return { target: hit.target, hunters: hunters.map(w => w.squad) };
    };
    return [{ base, contact }];
  });
}

/** Зональное ПВО и перехват. */
export function registerAirDefense(api: ModuleSetupApi): void {
  // Как у ракетных мин, первая засечка идёт по сетке игровых минут. Мир
  // останавливаем только на реальном контакте, не на каждом пустом поиске.
  // Общая перезарядка ПВО/ПРО может закончиться между минутами.
  api.hook<number>('time.stop', (stop, args, h) => {
    const strikes = h.state.strikes ?? [];
    const fleets = recordValues(h.state.fleets);
    const sweep = mineSweep(h, fleets);
    if (!strikes.length && !sweep) return stop;
    const { from, to } = args as { from: number; to: number };
    const hour = hoursToMs(h.ctx, 1);
    const first = nextScan(from, hour);
    const lastFlight = strikes.reduce((last, st) => Math.max(last, st.arrivesAt), from);
    for (const fleet of fleets) {
      const ready = fleet.pdCooldownUntil ?? 0;
      const limit = Math.min(to, stop);
      if (fleet.battleId || ready >= limit || (first >= limit && ready <= from)) continue;
      if (fleetPointDefense(fleet, h.ctx.data) <= 0) continue;
      const range = fleetPDRange(fleet, h.ctx.data);
      let at = ready > from ? ready : first;
      // После конца обоих маршрутов позиции неизменны до следующего события.
      const lastMove = Math.max(lastFlight, fleet.movement?.arrivesAt ?? 0, sweep?.lastMotion(fleet.owner) ?? 0);
      while (at < limit) {
        const pos = fleetPositionAt(h.state, fleet, at);
        if (pos && (strikes.some(inAirRange(h, fleet, at, pos, range)) ||
            sweep?.targets(fleet.owner, at, pos, range).length)) {
          stop = at;
          break;
        }
        if (at >= lastMove) break;
        at = nextScan(at, hour);
      }
    }
    // Дежурное звено должно успеть взлететь даже при одном длинном
    // шаге хоста. Пустая минута не создаёт события для остальных модулей.
    if (strikes.length && first < Math.min(to, stop)) {
      const bases = interceptBases(h, strikes);
      for (let at = first; bases.length && at < Math.min(to, stop) && at <= lastFlight; at = nextScan(at, hour)) {
        if (bases.some(b => b.contact(at))) return at;
      }
    }
    return stop;
  });

  /**
   * ТОЧЕЧНАЯ ОБОРОНА — единственная контрмера челнокам (SHU-1.2; полный перехват с
   * подъёмом своих перехватчиков — SHU-1.3). Реактивно, на `time.advanced`: флот с
   * `pointDefense` вне боя и вне перезарядки бьёт по ВРАЖДЕБНЫМ ВЫЛЕТАМ, проходящим в его
   * радиусе, и сбивает их машины. Один залп делится поровну между всеми целями в
   * радиусе, затем 15–20 игровых минут перезарядки по звёздам модуля.
   *
   * Раньше здесь целями были «флоты-крылья» — сущность, которой в новой модели нет.
   * Цель сменилась вместе с моделью, механика (радиус, кулдаун, деление залпа) — та же.
   *
   * Тот же залп бьёт и ЧУЖИЕ МИНЫ в радиусе (решение владельца 2026-10-13): мина — отряд,
   * и снимают её те же, кто сбивает челноки. Только видимую хозяину ПВО (`mineFleetVisible`),
   * как и челноки: иначе корабль с ПВО тралил бы невидимые мины, и ловушка перестала бы
   * работать. Только враждебную (`isHostile`): мину союзника не трогают. Залп один на все
   * цели, перезарядка общая — мина не уводит залп в сторону от идущего налёта.
   *
   * Мина ждёт, а ракета нет: пока враждебная ракета в радиусе, корабль мину не бьёт, иначе
   * общая перезарядка ушла бы на мину, и ракета прошла бы ПВО (`rocketMines`) нетронутой
   * (замечание Codex на #1626). Видимость мин считается один раз на хозяина ПВО, а не на
   * каждый корабль. Уцелевшая мина ставит в расписание `pd.reload` на конец перезарядки:
   * без игроков время идёт от события к событию, и следующего залпа иначе не было бы.
   */
  api.on('time.advanced', (_event, h: HandlerContext) => {
    const strikes = h.state.strikes ?? [];
    const data = h.ctx.data;
    const fleets = recordValues(h.state.fleets);
    const sweep = mineSweep(h, fleets);
    if (!strikes.length && !sweep) return;
    const scan = isScan(h);

    for (const fleet of fleets.sort(byId)) {
      const pd = fleetPointDefense(fleet, data);
      if (pd <= 0) continue;
      if (fleet.battleId) continue; // в бою зональное ПВО — часть боя
      if (h.ctx.now < (fleet.pdCooldownUntil ?? 0)) continue;
      const myPos = fleetPositionAt(h.state, fleet, h.ctx.now);
      if (!myPos) continue;
      const range = fleetPDRange(fleet, data);

      const targets = strikes.filter(inAirRange(h, fleet, h.ctx.now, myPos, range));
      // При подлёте короче минуты даём залп в момент удара. Чужой вылет
      // вне радиуса и произвольный шаг сервера не запускают стрельбу.
      if (!scan && fleet.pdCooldownUntil !== h.ctx.now &&
          !targets.some(st => st.arrivesAt === h.ctx.now)) continue;
      const mineTargets = sweep?.targets(fleet.owner, h.ctx.now, myPos, range) ?? [];
      if (targets.length + mineTargets.length === 0) continue;

      const perTarget = pd / (targets.length + mineTargets.length);
      const node = fleetNodeAt(h.state, fleet, h.ctx.now) ?? '';
      for (const target of targets) {
        const dealt = hookedDamage(h, perTarget, {
          phase: 'pointDefense',
          location: node,
          attacker: fleet.owner,
          defender: target.owner,
          attackerFleet: fleet.id, // зональное ПВО ведёт сам корабль (CORE-DMG-3)
        });
        // Урон переводится в СБИТЫЕ МАШИНЫ по корпусу челнока — счёт один на все
        // каналы, см. `absorbIntoStrike`.
        const downed = absorbIntoStrike(target, dealt, data, h, fleet.owner);
        h.emit('pd.fired', {
          impact: strikePosition(target, h.state, h.ctx.now),
          fleetId: fleet.id,
          owner: fleet.owner,
          strikeId: target.id,
          targetOwner: target.owner,
          damage: dealt,
          downed,
        });
      }
      for (const mine of mineTargets) {
        const dealt = hookedDamage(h, perTarget, {
          phase: 'pointDefense',
          location: node,
          attacker: fleet.owner,
          defender: mine.owner,
          attackerFleet: fleet.id,
          defenderFleet: mine.id,
        });
        const at = fleetNodeAt(h.state, mine, h.ctx.now) ?? '';
        applyDamageToSide(h, { kind: 'fleet', fleetId: mine.id }, dealt, data, at, undefined, undefined, fleet.owner);
        clearMine(h, fleet.owner, mine.id, 'pd.mineCleared');
      }
      fleet.pdCooldownUntil = h.ctx.now + fittedCycleMs(fleet.units, 'pointDefense', h.ctx);
      if (mineTargets.some((m) => h.state.fleets[m.id])) {
        h.schedule(fleet.pdCooldownUntil, 'pd.reload', { fleetId: fleet.id });
      }
    }
    // Вылет, у которого не осталось машин, до цели не долетит. Без вылетов список не
    // заводится: залп по одним минам не должен дописывать в состояние пустой `strikes`.
    if (strikes.length > 0) h.state.strikes = strikes.filter((st) => st.units.length > 0);
  });
  // Конец перезарядки ПВО у недобитой мины. Своей работы у события нет: оно лишь делит
  // время, и залп выше срабатывает на своём `time.advanced` в эту минуту.
  api.on('pd.reload', () => {});

  /**
   * ПЕРЕХВАТ (SHU-1.3) — вторая контрмера челнокам и единственная АКТИВНАЯ: своя
   * база поднимает машины навстречу чужому вылету, проходящему в её радиусе, и
   * сбивает его корпуса. Реактивно, как и зональное ПВО: приказа не нужно —
   * дежурное звено взлетает само, иначе игрок оборонялся бы только сидя у экрана.
   *
   * Три вещи, которые здесь легко потерять при правке:
   *
   * Interceptors use their remaining hull and the air-wing size threshold.
   * Only squadrons that are not refuelling take part; after the pass each of them
   * refuels like a landed sortie (owner's decision 2026-11-17, replaced the base's
   * shared sortie pool). Targets the nearest hostile flight in range.
   */
  api.on('time.advanced', (_event, h: HandlerContext) => {
    const strikes = h.state.strikes ?? [];
    if (strikes.length === 0) return;
    const data = h.ctx.data;
    const now = h.ctx.now;
    const scan = isScan(h);
    const candidates = scan ? strikes : strikes.filter(st => st.arrivesAt === now);
    if (!candidates.length) return;
    for (const { base, contact } of interceptBases(h, candidates)) {
      const hit = contact(now);
      if (!hit) continue;
      const { target, hunters } = hit;
      const carrier = base.ref.kind === 'fleet' ? h.state.fleets[base.ref.id] : undefined;
      const healthyMachines = hunters.flatMap((squad) => {
        const health = hullShare(squad.units, squad.damage, data);
        return squad.units.map(stack => ({ ...stack,
          hp: (stack.hp ?? stack.count * (effectiveStats(data.units[stack.unit]!, stack, data).hp ?? 1)) * health,
        }));
      });
      const power = cappedUnitStat(healthyMachines, data, 'shuttleDamage');
      if (power <= 0) continue; // в ангаре нет охотников
      const dealt = hookedDamage(h, power, {
        phase: 'intercept',
        location: carrier ? (fleetNodeAt(h.state, carrier, now) ?? '') : base.ref.id,
        attacker: base.owner,
        defender: target.owner,
        // Перехватчики с МИРА — не флот; с носителя — он самый.
        ...(base.ref.kind === 'fleet' ? { attackerFleet: base.ref.id } : {}),
      });
      // Тот же перевод урона в сбитые машины, что у зонального ПВО (`absorbIntoStrike`).
      const downed = absorbIntoStrike(target, dealt, data, h, base.owner);
      const flew = new Set(hunters.map((squad) => squad.id));
      base.setHangar(
        base.hangar.map((squad) =>
          flew.has(squad.id) ? { ...squad, ...refuelUntil(h, squad.units) } : squad,
        ),
      );
      h.emit('shuttle.intercepted', {
        impact: strikePosition(target, h.state, h.ctx.now),
        baseId: base.ref.id,
        baseKind: base.ref.kind,
        owner: base.owner,
        strikeId: target.id,
        targetOwner: target.owner,
        damage: dealt,
        downed,
      });
    }
    h.state.strikes = strikes.filter((st) => st.units.length > 0);
  });
}
