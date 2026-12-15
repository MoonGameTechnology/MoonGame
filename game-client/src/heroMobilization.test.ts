import { describe, expect, it } from 'vitest';
import { newGame, networkSeats } from './matchSetup';
import { data } from './gameData';
import { order, advance, canOrder } from './protoKernel';
import { spawnHero, researchTech, equipHeroAbility, unequipHeroAbility } from '../../decisions/actions';
import {
  activeHeroCount,
  isValidActionPayload,
  heroActiveCap,
  matchHours,
  matchUnitHours,
  createKernel,
  heroModule,
  matchUnitCost,
} from '../../packages/shared-core/src/index';
import { setStance } from '../../packages/shared-core/src/state/diplomacy';
import { mobilizationBusy, mobilizationHead } from '../../packages/shared-core/src/state/mobilization';
import { initHeroStaff } from './heroStaff';
import { liveText } from './liveTimers.fixture';
import { techFx } from './techTree';
import { setLocale, t } from '../../localization/runtime';
import { HOUR } from './time';

function ready() {
  const state = newGame({ mapId: 'duel-1', seats: networkSeats('ffa', 'duel-1') });
  state.players.p1!.technologies!.completed.push('signal_corps', 'flagship_command');
  // The hero's ship is paid at the start (owner 2026-11-22): enough for any test here.
  for (const res of Object.keys(state.players.p1!.resources)) state.players.p1!.resources[res] = 100_000;
  const heroes = Object.values(state.heroes!).filter((h) => h.owner === 'p1');
  return { state, heroes, duration: matchUnitHours(state, data.units.hero!.buildTimeHours) * HOUR };
}

const price = (state: ReturnType<typeof newGame>) => matchUnitCost(state, data.units.hero!);

describe('main-game hero mobilization', () => {
  it('pays the hull price when the preparation starts and refuses without it', () => {
    const { state, heroes } = ready();
    const cost = price(state);
    expect(Object.values(cost).some((v) => v > 0)).toBe(true);
    const before = { ...state.players.p1!.resources };
    const paid = order(state, spawnHero('p1', heroes[2]!.id, 'home_1'), state.time).state;
    for (const [res, v] of Object.entries(cost))
      expect(paid.players.p1!.resources[res]).toBeCloseTo(before[res]! - v, 6);
    const broke = ready().state;
    for (const res of Object.keys(broke.players.p1!.resources)) broke.players.p1!.resources[res] = 0;
    expect(canOrder(broke, spawnHero('p1', heroes[2]!.id, 'home_1'))).toBe('E_INSUFFICIENT');
  });

  it('a hero landing at an allied world runs its own timer and leaves that line free', () => {
    const { state, heroes } = ready();
    const commander = heroes.find((h) => h.archetype === 'commander')!;
    // p2's world is an allied world for this check.
    const ally = Object.values(state.planets).find((p) => p.owner === 'p2')!;
    setStance(state, 'p1', 'p2', 'alliance');
    const result = order(state, spawnHero('p1', commander.id, ally.id), state.time);
    expect(result.error).toBeUndefined();
    const m = result.state.heroes![commander.id]!.mobilization!;
    expect(m.queued).toBeUndefined();
    expect(m.target).toBe(ally.id);
    expect(mobilizationBusy(result.state, ally.id, data)).toBe(false);
  });

  it('a hero rising on its own world runs its own timer too and never takes the line (HPR-1.8.2)', () => {
    const { state, heroes } = ready();
    const result = order(state, spawnHero('p1', heroes[2]!.id, 'home_1'), state.time);
    expect(result.error).toBeUndefined();
    const m = result.state.heroes![heroes[2]!.id]!.mobilization!;
    expect(m.queued).toBeUndefined();
    expect(m.readyAt).toBeGreaterThan(state.time);
    expect(mobilizationBusy(result.state, 'home_1', data)).toBe(false);
    expect(mobilizationHead(result.state, 'home_1', data)).toBeNull();
  });

  it('binds fleet deployment to the ordered node and refunds once if the marker relocates', () => {
    const { state, heroes, duration } = ready();
    const hero = heroes.find(h => h.archetype === 'ravager')!;
    const marker = Object.values(state.fleets).find(f => f.owner === 'p1')!;
    const original = marker.location!;
    const start = order(state, spawnHero('p1', hero.id, marker.id), state.time);
    expect(start.error).toBeUndefined();
    expect(start.state.heroes![hero.id]!.mobilization!.landingNode).toBe(original);

    // End the preparation on identical snapshots with only the host position changed.
    // Using the hero module isolates the refund from income and other fleet movement.
    const kernel = createKernel([heroModule]);
    const finish = (snapshot: typeof state) => {
      const done = kernel.advanceTo(snapshot, { now: duration, data });
      if (!done.ok) throw new Error(done.code);
      return done;
    };
    const parked = finish(start.state);
    expect(parked.state.heroes![hero.id]!.location).toBe(original);
    expect(parked.state.heroes![hero.id]!.alive).toBe(true);
    const moved = structuredClone(start.state);
    moved.fleets[marker.id]!.location = 'world_3';
    const cancelled = finish(moved);
    expect(cancelled.events.filter(e => e.type === 'hero.mobilization.cancelled')).toHaveLength(1);
    expect(cancelled.state.heroes![hero.id]!.mobilization).toBeUndefined();
    expect(cancelled.state.heroes![hero.id]!.fleetId).toBeUndefined();
    expect(cancelled.state.players.p1!.resources).toEqual(state.players.p1!.resources);
    expect(finish(cancelled.state).state.players.p1!.resources).toEqual(state.players.p1!.resources);

    // A paid order restored from the previous release already promised the fleet as its target.
    delete moved.heroes![hero.id]!.mobilization!.landingNode;
    expect(finish(moved).state.heroes![hero.id]!.location).toBe('world_3');
  });

  it('returns the price when a started preparation ends without a ship', () => {
    const { state, heroes } = ready();
    const before = state.players.p1!.resources.metal!;
    const pending = order(state, spawnHero('p1', heroes[2]!.id, 'home_1'), state.time).state;
    expect(pending.players.p1!.resources.metal!).toBeLessThan(before);
    // The tech that opens the hull is lost before completion: no ship, the price comes back.
    pending.players.p1!.technologies!.completed = pending.players.p1!.technologies!.completed.filter(
      (id) => id !== 'flagship_command',
    );
    const done = advance(pending, pending.heroes![heroes[2]!.id]!.mobilization!.readyAt).state;
    expect(done.heroes![heroes[2]!.id]!.fleetId).toBeUndefined();
    expect(done.players.p1!.resources.metal!).toBeGreaterThanOrEqual(before);
  });

  it('starts with one place and opens the second and third through completed research', () => {
    const { state } = ready();
    expect(heroActiveCap(state, 'p1', data)).toBe(1);
    state.players.p1!.technologies!.completed.push('hero_command_ii');
    expect(heroActiveCap(state, 'p1', data)).toBe(2);
    state.players.p1!.technologies!.completed.push('hero_command_iii', 'hero_command_ii');
    expect(heroActiveCap(state, 'p1', data)).toBe(3);
    expect(heroActiveCap(state, 'p2', data)).toBe(1);
  });

  it('creates no ship until the authoritative deadline and leaves input untouched', () => {
    const { state, heroes, duration } = ready();
    const hero = heroes[0]!;
    const before = JSON.stringify(state);
    const result = order(state, spawnHero('p1', hero.id, 'home_1'), state.time);
    expect(result.error).toBeUndefined();
    expect(JSON.stringify(state)).toBe(before);
    const pending = result.state.heroes![hero.id]!;
    expect(pending.fleetId).toBeUndefined();
    expect(pending.mobilization).toEqual({ target: 'home_1', startedAt: 0, readyAt: duration, paid: price(state) });
    const early = advance(result.state, duration - 1).state;
    expect(early.heroes![hero.id]!.fleetId).toBeUndefined();
    const done = advance(early, duration).state;
    expect(done.heroes![hero.id]!.mobilization).toBeUndefined();
    expect(done.heroes![hero.id]!.alive).toBe(true);
    expect(done.fleets[done.heroes![hero.id]!.fleetId!]!.location).toBe('home_1');
  });

  it('reserves the place and rejects duplicate preparation and a second hero', () => {
    const { state, heroes } = ready();
    const pending = order(state, spawnHero('p1', heroes[0]!.id, 'home_1'), state.time).state;
    expect(activeHeroCount(pending, 'p1')).toBe(1);
    expect(canOrder(pending, spawnHero('p1', heroes[0]!.id, 'home_1'))).toBe('E_HERO_MOBILIZING');
    expect(canOrder(pending, spawnHero('p1', heroes[1]!.id, 'home_1'))).toBe('E_HERO_CAP');
  });

  it('allows two preparations after unlocking a place and still blocks a third', () => {
    const { state, heroes } = ready();
    state.players.p1!.technologies!.completed.push('hero_command_ii');
    const first = order(state, spawnHero('p1', heroes[0]!.id, 'home_1'), state.time).state;
    const second = order(first, spawnHero('p1', heroes[1]!.id, 'home_1'), first.time);
    expect(second.error).toBeUndefined();
    expect(activeHeroCount(second.state, 'p1')).toBe(2);
    expect(canOrder(second.state, spawnHero('p1', heroes[2]!.id, 'home_1'))).toBe('E_HERO_CAP');
  });

  it('continues identically after JSON save/restore', () => {
    const { state, heroes, duration } = ready();
    const pending = order(state, spawnHero('p1', heroes[0]!.id, 'home_1'), state.time).state;
    expect(advance(JSON.parse(JSON.stringify(pending)), duration).state).toEqual(
      advance(pending, duration).state,
    );
  });

  it('cancels and releases the place if the deployment world is lost', () => {
    const { state, heroes, duration } = ready();
    const pending = order(state, spawnHero('p1', heroes[0]!.id, 'home_1'), state.time).state;
    pending.planets.home_1!.owner = 'p2';
    pending.planets.home_2!.owner = 'p1'; // keep the match alive while the original site is lost
    const done = advance(pending, duration).state;
    expect(done.heroes![heroes[0]!.id]!.fleetId).toBeUndefined();
    expect(done.heroes![heroes[0]!.id]!.mobilization).toBeUndefined();
    expect(activeHeroCount(done, 'p1')).toBe(0);
  });

  it('keeps legacy and campaign place limits unchanged', () => {
    const state = newGame();
    expect(heroActiveCap(state, 'p1', data)).toBe(3);
  });

  it('grants the extra place only after the research timer finishes', () => {
    const { state } = ready();
    state.time = 2 * 24 * HOUR;
    state.players.p1!.resources = { credits: 10000, metal: 10000, microelectronics: 1000, energy: 1000 };
    const result = order(state, researchTech('p1', 'hero_command_ii'), state.time);
    expect(result.error).toBeUndefined();
    expect(heroActiveCap(result.state, 'p1', data)).toBe(1);
    const done = advance(result.state, state.time + matchHours(state, 8) * HOUR).state;
    expect(done.players.p1!.technologies!.completed).toContain('hero_command_ii');
    expect(heroActiveCap(done, 'p1', data)).toBe(2);
  });

  it('compresses preparation by the authoritative match time scale', () => {
    const { state, heroes, duration } = ready();
    const kernel = createKernel([heroModule]);
    const ctx = { now: state.time, data, config: { timeScale: 4 } };
    const result = kernel.applyAction(state, spawnHero('p1', heroes[0]!.id, 'home_1'), ctx);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.state.heroes![heroes[0]!.id]!.mobilization!.readyAt).toBe(duration / 4);
    const done = kernel.advanceTo(result.state, { ...ctx, now: duration / 4 });
    expect(done.ok).toBe(true);
    if (!done.ok) throw new Error(done.code);
    expect(done.state.heroes![heroes[0]!.id]!.alive).toBe(true);
  });

  it('shows the live preparation timer and counts its occupied place in headquarters', () => {
    setLocale('ru');
    const { state, heroes } = ready();
    let current = order(state, spawnHero('p1', heroes[0]!.id, 'home_1'), state.time).state;
    const staff = initHeroStaff({
      state: () => current,
      me: () => 'p1',
      order: () => {},
      note: () => {},
      armCast: () => {},
      armSpawn: () => {},
    });
    const before = staff.paneHtml();
    // Отсчёт — живой узел (`liveTimers.ts`): цифры ставит патч, разметка с часами не меняется.
    const seen = (html: string): string => liveText(html, current.time);
    expect(seen(before)).toContain(t('hero.win.out-in', { time: '40:00:00' }));
    // Место занято с начала подготовки: «На карте a из c» в шапке окна считает его.
    expect(activeHeroCount(current, 'p1')).toBe(1);
    expect(before).not.toContain(`data-hspawn="${heroes[0]!.id}"`);
    current = advance(current, 1000).state;
    expect(staff.paneHtml()).toBe(before);
    expect(seen(before)).toContain('Мобилизация: 39:59:59');
    expect(techFx(data.technologies.hero_command_ii!)).toContain('+1 слот героя');
    expect(techFx(data.technologies.hero_command_ii!)).not.toContain('100%');
  });

  it('offers mobilization again when a dead hero can return and a place has become free', () => {
    const { state, heroes } = ready();
    const hero = heroes[0]!;
    hero.alive = false;
    hero.cooldowns.respawn = 0;
    const staff = initHeroStaff({ state: () => state, me: () => 'p1', order: () => {},
      note: () => {}, armCast: () => {}, armSpawn: () => {} });
    expect(staff.paneHtml()).toContain(`data-hspawn="${hero.id}"`);
    expect(canOrder(state, spawnHero('p1', hero.id, 'home_1'))).toBeNull();
  });
});

describe('Galactic War reserve loadout', () => {
  it('locks skills through mobilization and away from the capital, and rejects manual recall even while docked', () => {
    const { state, heroes, duration } = ready();
    const hero = heroes.find(h => h.archetype === 'commander')!;
    hero.stars = 2;
    hero.equipped = ['rally_beacon', 'scan'];
    const remove = unequipHeroAbility('p1', hero.id, 'scan');
    const deploy = spawnHero('p1', hero.id, 'home_1');
    const queued = order(state, deploy, state.time).state;
    expect(canOrder(queued, remove)).toBe('E_HERO_MOBILIZING');
    const field = advance(queued, duration).state;
    // В поле навыки меняют только в столице (HPR-1.6.1): у неё — можно, вдали — отказ.
    expect(canOrder(field, remove)).toBeNull();
    const fleet = field.fleets[field.heroes![hero.id]!.fleetId!]!;
    const away = structuredClone(field); // `canOrder` помнит ответ по ссылке на состояние
    away.fleets[fleet.id]!.location = Object.keys(field.planets).find((id) => id !== fleet.location)!;
    expect(canOrder(away, remove)).toBe('E_NOT_AT_CAPITAL');
    fleet.units.push({ unit: 'cruiser', count: 2 });
    const staff = initHeroStaff({ state: () => field, me: () => 'p1', order: () => {},
      note: () => {}, armCast: () => {}, armSpawn: () => {} });
    expect(staff.paneHtml()).toContain('hx-dep');
    expect(staff.paneHtml()).not.toContain('data-hrecall');
    const recall = { id: 'legacy', type: 'hero.demobilize', playerId: 'p1',
      issuedAt: field.time, payload: { heroId: hero.id } };
    expect(isValidActionPayload(recall.type, recall.payload)).toBe(false);
    const before = structuredClone(field);
    expect(order(field, recall, field.time).error).toBe('E_UNKNOWN_ACTION');
    expect(field).toEqual(before);
    expect(activeHeroCount(field, 'p1')).toBe(1);
    expect(canOrder(field, deploy)).toBe('E_HERO_ALIVE');
    expect(canOrder(field, unequipHeroAbility('p1', hero.id, 'rally_beacon'))).toBe('E_NO_ABILITY');
    const refit = order(field, remove, field.time).state;
    const refitted = advance(refit, refit.fleets[fleet.id]!.refit!.doneAt).state;
    expect(refitted.heroes![hero.id]!.fleetId).toBe(fleet.id);
    expect(refitted.fleets[fleet.id]!.units).toEqual(fleet.units);
    expect(refitted.heroes![hero.id]!.equipped).toEqual(['rally_beacon']);
    expect(canOrder(refitted, equipHeroAbility('p1', hero.id, 'scan'))).toBeNull();
  });

  it('lets a casualty refit during recovery and waits for a new mobilization order', () => {
    const { state, heroes } = ready();
    const hero = heroes.find(h => h.archetype === 'commander')!;
    hero.stars = 2;
    hero.alive = false;
    hero.cooldowns.respawn = state.time + HOUR;
    hero.equipped = ['rally_beacon'];
    const refit = order(state, equipHeroAbility('p1', hero.id, 'scan'), state.time);
    expect(refit.error).toBeUndefined();
    const deploy = spawnHero('p1', hero.id, 'home_1');
    expect(canOrder(refit.state, deploy)).toBe('E_RESPAWN_COOLDOWN');
    const recovered = advance(refit.state, HOUR).state;
    expect(recovered.heroes![hero.id]!.fleetId).toBeUndefined();
    expect(canOrder(recovered, deploy)).toBeNull();
    expect(recovered.heroes![hero.id]!.equipped).toEqual(['rally_beacon', 'scan']);
  });
});
