import { CAPITAL_SEAT, capitalSiteBlocker } from '../../state/capitol';
/** Стройка: события завершения и войны. Вынесено из `../construction.ts` (SLIM). */
import type { EventHandler, ModuleSetupApi } from '../../kernel/module';
import type { CompletePayload } from '../../state/construction';
import type { DamageHookArgs } from '../../util/combat';
import { FORTRESS_CORE, stationBerth } from '../../state/fortress';
import type { Fleet, Planet, UnitStack } from '../../state/gameState';
import type { HandlerContext } from '../../kernel/module';
import {
  STRUCTURE_DAMAGE_SHARE,
  atInstanceCap,
  damageBuildings,
  fortificationCovers,
  issuedCapacity,
  parkActive,
  productionBlocker,
  startNextAfter,
  startNextQueued,
  suppressed,
  syncIssuedGarrison,
} from './kit';
import { addUnits } from '../../util/stacks';
import { aircraftLoadingCarrier, basedLander, basedMachine } from '../../state/shuttle';
import { buildingLevel } from '../../data/schemas';
import { markBattleCopiesUsed } from '../../util/corporateFitting';
import { completionModuleSnapshot } from '../../util/arsenalLoadout';
import { coverPoints, worldDamageReduction } from '../../util/worldCover';
import { hoursToMs } from '../../action/types';
import { isBuildLane, orderLane } from '../../state/buildLane';
import { registerControlRecheck } from './controlRecheck';

/** A new owner or rebuilt station must not inherit retries or completion timers. */
function clearSiteOrders(h: HandlerContext, planet: Planet): void {
  delete planet.pausedConstruction;
  delete planet.buildQueue;
  h.state.scheduled = h.state.scheduled.filter(e => {
    if (e.type !== 'construction.complete' && e.type !== 'construction.queue.pump' &&
        e.type !== 'building.repair.complete') return true;
    return (e.payload as CompletePayload | undefined)?.planetId !== planet.id;
  });
}

/** Завершение стройки, подкачка очереди, гибель станции, захват мира. */
export function registerCompletion(api: ModuleSetupApi): void {
  // BLD-1. Освободить полосу и пустить в неё следующего обязан КАЖДЫЙ путь, который
  // израсходовал событие завершения, — включая тихие «не приземлилось» ниже
  // (лимит экземпляров, здание ушло вперёд). Иначе полоса осталась бы занятой
  // навсегда: событие уже снято с таймлайна, а очередь ждёт его вечно. Единственное
  // исключение — отсрочка под бомбардировкой: там стройка НЕ закончилась.
  api.on('construction.complete', (event, h) => {
    const p = event.payload as CompletePayload;
    if (typeof p?.planetId !== 'string' || typeof p?.playerId !== 'string') {
      return; // malformed → no-op (fail-secure)
    }
    const planet = h.state.planets[p.planetId];
    if (!planet || planet.owner !== p.playerId) {
      return; // planet gone or captured mid-build → investment forfeited
    }
    if (suppressed(h, planet.id)) {
      // узел не работает (обстрел или бой) → отложить до лучших времён (scale the
      // retry by timeScale like every other duration, so a fast match isn't stuck)
      // Only delivery is waiting. The retry interval is never refundable work.
      h.schedule(h.ctx.now + hoursToMs(h.ctx, 1), 'construction.complete', { ...p, durationHours: 0 });
      return;
    }
    if (p.building === FORTRESS_CORE && planet.fortress?.assembly &&
      planet.fortress.assembly.doneAt > h.ctx.now) {
      h.schedule(planet.fortress.assembly.doneAt, 'construction.complete', p);
      return;
    }
    landCompletion(h, planet, p);
    startNextAfter(h, planet, orderLane(h.ctx.data, p));
  });

  // Повтор попытки для головы, упёршейся в деньги (правило 4). Сам себя не
  // перепланирует: новый повтор назначает только `startNextQueued`, и только если
  // денег снова не хватило, — очередь опустела или голова стартовала, цикл затих.
  api.on('construction.queue.pump', (event, h) => {
    const p = (event.payload ?? {}) as { planetId?: unknown; lane?: unknown };
    if (typeof p.planetId !== 'string') return;
    const planet = h.state.planets[p.planetId];
    if (!planet) return;
    if (p.lane === 'units') startNextAfter(h, planet, 'ships');
    else startNextQueued(h, planet, p.lane === 'infantry' || p.lane === 'vehicles' ? 'mobilization' : isBuildLane(p.lane) ? p.lane : 'buildings');
  });

  /**
   * ГИБЕЛЬ КРЕПОСТИ СНОСИТ ВСЁ, ЧТО НА НЕЙ СТОЯЛО (FORT-5.13, решение владельца 22).
   *
   * Станция объявляет событие, а сносит ЭТОТ модуль — потому что здания его дом, и
   * вместе с ними здесь живут три вещи, которые прямое обнуление массива оставило бы
   * сиротами, каждая со своим видимым последствием:
   *
   *   · ВЫДАННЫЙ ФОРТОМ ГАРНИЗОН. `syncIssuedGarrison` ходит только путями стройки, и
   *     без него бойцы пережили бы породивший их форт. `captureOnArrival` увидел бы
   *     живой гарнизон и отказал в том самом «голом месте», ради которого решение 22
   *     и принималось.
   *   · ОЧЕРЕДЬ И ПРИОСТАНОВЛЕННЫЕ СТРОЙКИ. Ждущие заказы не оплачены, но остались бы
   *     планами на узле, которого больше нет.
   *   · ОПЛАЧЕННЫЕ ЗАВЕРШЕНИЯ В ТАЙМЛАЙНЕ. Вот это хуже всего: `landCompletion`
   *     вернувшийся вид узла НЕ перепроверяет, так что радар или верфь выросли бы на
   *     туманности уже ПОСЛЕ гибели крепости. Владельца гибель намеренно не меняет
   *     (узел стал своим захватом), поэтому проверка владельца в `construction.complete`
   *     такое завершение пропустила бы.
   *
   * Снос идёт теми же событиями `building.destroyed`, что и обстрел: журнал клиента и
   * сводка возвращения их уже понимают, и заводить рядом второе имя для того же факта
   * значило бы учить клиента одному и тому же дважды.
   */
  api.on('station.destroyed', (event, h) => {
    const p = (event.payload ?? {}) as { planetId?: unknown; owner?: unknown };
    if (typeof p.planetId !== 'string') return;
    const planet = h.state.planets[p.planetId];
    if (!planet) return;
    const owner = typeof p.owner === 'string' ? p.owner : planet.owner;
    for (const b of planet.buildings) {
      h.emit('building.destroyed', { planetId: planet.id, building: b.type, owner });
    }
    planet.buildings = [];
    syncIssuedGarrison(h, planet);
    clearSiteOrders(h, planet);
  });

  registerControlRecheck(api, parkActive);

  // При захвате или уничтожении мира прежний хозяин теряет незавершённые работы. Чужой таймер
  // иначе занимает линию, а после быстрого перезахвата даже сдаёт старый заказ.
  const loseSite: EventHandler = (event, h) => {
    const p = (event.payload ?? {}) as { planetId?: unknown };
    if (typeof p.planetId !== 'string') return;
    const planet = h.state.planets[p.planetId];
    if (!planet) return;
    const isCapitol = (type: string | undefined) => !!type && h.ctx.data.buildings[type]?.traits.includes(CAPITAL_SEAT);
    planet.buildings = planet.buildings.filter(b => !isCapitol(b.type));
    for (const building of planet.buildings) delete building.repair;
    clearSiteOrders(h, planet);
  };
  api.on('planet.captured', loseSite);
  api.on('planet.destroyed', loseSite);

  function landCompletion(h: HandlerContext, planet: Planet, p: CompletePayload): void {
    if (p.kind === 'building' && typeof p.building === 'string') {
      // Same instance cap as the order gate, read from the same data field. This is
      // the LAST barrier (a duplicate/replayed completion must not double-build), so
      // it has to move with `maxPerPlanet` too: leaving `some(...)` here would accept
      // the order for a second instance, take the payment, then silently drop the
      // result. With the default cap of 1 this is bit-identical to the old check.
      if (atInstanceCap(h, planet, p.building)) {
        return; // cap reached (e.g. a duplicate queued order) → no-op
      }
      const def = h.ctx.data.buildings[p.building];
      if (def?.traits.includes(CAPITAL_SEAT) && (!p.playerId || capitalSiteBlocker(h.ctx, h.state, p.playerId, planet))) return;
      const hp = def ? buildingLevel(def, 1).hp : 0;
      const uid = `b:${planet.id}:${p.building}:${h.ctx.now}:${p.seq ?? 0}`;
      const before = issuedCapacity(h, planet);
      planet.buildings.push({ uid, type: p.building, level: 1, hp });
      syncIssuedGarrison(h, planet, before);
      h.emit('building.constructed', {
        planetId: planet.id,
        building: p.building,
        owner: p.playerId,
      });
    } else if (
      p.kind === 'upgrade' &&
      typeof p.building === 'string' &&
      typeof p.level === 'number'
    ) {
      const instance = p.uid
        ? planet.buildings.find((b) => b.uid === p.uid)
        : planet.buildings.find((b) => b.type === p.building);
      const def = h.ctx.data.buildings[p.building];
      if (!instance || !def || instance.level !== p.level - 1) {
        return; // building gone or already changed → drop
      }
      const wounds = Math.max(0, buildingLevel(def, instance.level).hp - instance.hp);
      const before = issuedCapacity(h, planet);
      instance.level = p.level;
      instance.hp = Math.max(0, buildingLevel(def, p.level).hp - wounds);
      syncIssuedGarrison(h, planet, before);
      h.emit('building.upgraded', {
        planetId: planet.id,
        building: p.building,
        level: p.level,
        owner: p.playerId,
      });
    } else if (p.kind === 'unit' && typeof p.unit === 'string' && typeof p.count === 'number') {
      // Челнок сдают В ПОРТ (SHU-1.1) — он не гарнизон (не держит мир, не гибнет в
      // наземном штурме) и не флот (`autoRally` его не поднимает).
      const built = h.ctx.data.units[p.unit];
      const { stars, rarity } = completionModuleSnapshot(p, h.state.players[p.playerId ?? '']?.arsenal);
      let fleet: Fleet | undefined;
      if (built?.traits.includes('shuttle')) {
        // Готовая машина встаёт в ЭСКАДРУ (SHU-4.2), а не россыпью. Правило живёт в
        // `state/shuttle.ts` — там же, где вся арифметика ангара: своя копия здесь
        // разъехалась бы с посадкой вернувшегося вылета. Импортировать его из
        // модуля челноков нельзя вовсе — модули общаются только через шину.
        const seq = (h.state.squadronSeq ?? 0) + 1;
        h.state.squadronSeq = seq;
        const available = (id: string) => !aircraftLoadingCarrier(h.state, planet.id, id);
        // Десантный челнок встаёт В СВОЮ эскадру вместе с бойцом (SHU-5.2): челнок без
        // бойца — это не челнок, а корпус без смысла, поэтому заказ без `troop` сюда
        // не доходит (отбит на приказе).
        if (built.traits.includes('lander') && typeof p.troop === 'string') {
          planet.hangar = basedLander(
            planet.hangar ?? [],
            p.unit,
            p.count,
            p.troop,
            `sq:${p.playerId}:${seq}`,
            available,
          );
        } else
          planet.hangar = basedMachine(
            planet.hangar ?? [],
            p.unit,
            p.count,
            `sq:${p.playerId}:${seq}`,
            p.modules,
            stars,
            rarity,
            available,
          );
      } else if (planet.fortress && built?.domain === 'space') {
        const sequence = (h.state.fleetSeq ?? 0) + 1;
        h.state.fleetSeq = sequence;
        const id = `fleet:${p.playerId}:${h.ctx.now}:${sequence}`;
        const units: UnitStack[] = [];
        addUnits(units, p.unit, p.count, p.modules, stars, rarity);
        fleet = { id, owner: p.playerId!, ...stationBerth(h.state, planet),
          movement: null, units, traits: [], battleId: null };
        h.state.fleets[id] = fleet;
      } else {
        addUnits(planet.garrison, p.unit, p.count, p.modules, stars, rarity);
      }
      markBattleCopiesUsed(h.state.players[p.playerId ?? '']?.arsenal, p.modules);
      h.emit('unit.built', {
        planetId: planet.id,
        unit: p.unit,
        count: p.count,
        owner: p.playerId,
        ...(fleet ? { fleetId: fleet.id } : {}),
        ...(p.modules && p.modules.length > 0 ? { modules: p.modules, moduleSnapshot: { stars, rarity } } : {}),
        ...(typeof p.troop === 'string' ? { troop: p.troop } : {}),
      });
      // Let promotion stamp the fresh stack before arrival can auto-merge its fleet.
      if (fleet?.edge) h.emit('fleet.parked', { fleetId: fleet.id, edge: fleet.edge });
      else if (fleet) h.emit('fleet.arrived', { fleetId: fleet.id, at: fleet.location });
    }
  }
}

/** Прикрытие постройками в бою, износ построек при штурме и обстреле. */
export function registerWarDamage(api: ModuleSetupApi): void {
  api.on('building.destroyed', (event, h) => {
    const { planetId, building } = event.payload as { planetId?: string; building?: string };
    const planet = planetId && h.state.planets[planetId];
    if (!planet || !building) return;
    // Урон внутри корпуса крепости проходит мимо обычного урона по планете.
    if (planet.fortress) syncIssuedGarrison(h, planet);
    // Проверяем конкретную цель. У второго здания того же типа может идти свой ремонт или улучшение.
    const lost = (p: Pick<CompletePayload, 'kind' | 'building' | 'uid'>) =>
      p.kind === 'upgrade' && p.building === building &&
      !planet.buildings.some(b => b.type === building && (!p.uid || b.uid === p.uid));
    if (planet.pausedConstruction) {
      planet.pausedConstruction = planet.pausedConstruction.filter(site => !lost(site));
      if (!planet.pausedConstruction.length) delete planet.pausedConstruction;
    }
    const waiting = planet.buildQueue?.filter(lost) ?? [];
    for (const q of waiting) {
      h.emit('construction.queue.dropped', { planetId, id: q.id, kind: q.kind, playerId: q.playerId });
    }
    if (waiting.length) {
      planet.buildQueue = planet.buildQueue!.filter(q => !lost(q));
      if (!planet.buildQueue.length) delete planet.buildQueue;
    }
    const active = h.state.scheduled.filter(e => {
      if (e.type !== 'construction.complete' && e.type !== 'building.repair.complete') return false;
      const p = e.payload as CompletePayload;
      if (p?.planetId !== planet.id) return false;
      if (e.type === 'building.repair.complete')
        return p.building === building && !planet.buildings.some(b => b.type === building && b.uid === p.uid && b.repair);
      return p.playerId === planet.owner &&
        (lost(p) || (p.kind === 'unit' && productionBlocker(planet, h.ctx.data, p)));
    });
    let freed = false;
    for (const e of active) {
      if ((e.payload as CompletePayload).kind === 'unit') {
        // Потеря производственной линии сохраняет оплаченную часть работы до восстановления.
        parkActive(h, planet, e);
      } else {
        h.state.scheduled = h.state.scheduled.filter(other => other.seq !== e.seq);
        if (e.type === 'construction.complete') freed = true;
      }
    }
    if (freed || waiting.length) startNextQueued(h, planet, 'buildings');
  });

  // Standing buildings cover the owner and allies against all three ground channels.
  // Space-fleet cover belongs to station, even when hit by aircraft.
  api.hook<number>('combat.mitigation', (pool, args, h) => {
    const a = args as { phase?: string; location?: string; defender?: string; defenderFleet?: string };
    if (a.phase !== 'ground' && a.phase !== 'bombard' && a.phase !== 'shuttle') return pool;
    if (a.phase === 'shuttle' && a.defenderFleet !== undefined) return pool;
    const planet = fortificationCovers(h, a.location, a.defender);
    if (!planet) return pool;
    return pool + coverPoints(worldDamageReduction(planet, h.ctx.data));
  });

  // Compatibility for event-only producers; current combat applies each hit synchronously.
  api.on('combat.round', (event, h) => {
    const p = event.payload as {
      phase?: string;
      location?: string;
      defender?: string;
      dmgToDefender?: number;
      structuresApplied?: boolean;
    };
    if (p.structuresApplied) return;
    if (p.phase !== 'ground' || typeof p.location !== 'string') {
      return; // only the ground assault wears structures (orbital is fleet-vs-fleet)
    }
    if (typeof p.dmgToDefender !== 'number' || p.dmgToDefender <= 0) {
      return;
    }
    const planet = h.state.planets[p.location];
    if (!planet) {
      return;
    }
    damageBuildings(
      h,
      planet,
      p.dmgToDefender * STRUCTURE_DAMAGE_SHARE,
      p.defender ?? planet.owner,
    );
  });

  // Orbital bombardment wears structures the same way (combat measures the
  // firepower; the buildings module applies it — GDD §7.4). Обстрел с орбиты приходит
  // уже срезанным прикрытием мира и говорит, каким (`hit` + `factor`), — по ходу сноса
  // остаток пересчитывается (см. `damageBuildings`). Удар челноков такой оговорки не
  // несёт: прикрытие мира его не срезает, и ложится он как есть.
  api.on('planet.bombarded', (event, h) => {
    const p = event.payload as {
      planetId?: string;
      power?: number;
      owner?: string | null;
      hit?: DamageHookArgs;
      factor?: number;
      structuresApplied?: boolean;
    };
    if (p.structuresApplied) return;
    if (typeof p.planetId !== 'string' || typeof p.power !== 'number' || p.power <= 0) {
      return;
    }
    const planet = h.state.planets[p.planetId];
    if (!planet) {
      return;
    }
    const covered =
      typeof p.hit === 'object' && p.hit !== null && typeof p.factor === 'number' && p.factor > 0
        ? { hit: p.hit, factor: p.factor }
        : undefined;
    damageBuildings(h, planet, p.power, p.owner ?? planet.owner, covered);
  });
}
