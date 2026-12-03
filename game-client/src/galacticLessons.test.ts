import { describe, expect, it } from 'vitest';
import {
  GALACTIC_LESSONS,
  LESSON_FLEET,
  LESSON_RELAY,
  lessonWon,
  type GalacticLesson,
} from '../../decisions/galacticLessons';
import { airGroups, airGroupId, airObjective, airRaid } from '../../decisions/academyAviation';
import { academyThreat, landingFrigate, raidRepelled } from '../../decisions/academyOperations';
import {
  SPACE_GUARD,
  SPACE_RAID,
  fleetsAt,
  oneOrTwo,
  raidBeaten,
  spaceRaid,
  unitsAt,
} from '../../decisions/academySpaceBattle';
import { RIVAL, atPeace, piratesBeaten, rivalSortie } from '../../decisions/academyThirdSide';
import {
  SPIES_GARRISON,
  SPY_ID,
  actSpy,
  enoughTroops,
  garrisonSize,
  reconOpen,
  reconRank,
  reconRunning,
  spyPosted,
  troopsNeeded,
} from '../../decisions/academySpies';
import {
  TRADE_FRIGATES,
  TRADE_LOTS,
  energySold,
  frigateMetal,
  metalBought,
  tradeNumbers,
} from '../../decisions/academyTrade';
import {
  EMPIRE_OUTPOST,
  beyondLimit,
  capitalMoved,
  worldShare,
  worldTaken,
} from '../../decisions/academyEmpire';
import { guideHero, guideHeroFleet } from '../../decisions/firstMatchGuide';
import { data, newGame, order, advance } from './game';
import { GUIDE_ASSAULT, GUIDE_TARGET } from '../../decisions/firstMatchGuide';
import {
  radarSignatures,
  sortiesSeenBy,
  type GameState,
  type DomainEvent,
} from '../../packages/shared-core/src/index';

function exercise(id: GalacticLesson) {
  const me = 'p1';
  const home = 'home_1';
  let state = newGame({
    trainingLesson: id,
    mapId: 'duel-1',
    seats: [{ id: me, name: 'Vega', faction: 'azure', start: home, ai: false, team: 'A' }],
  });
  expect(lessonWon(id, state, me, data)).toBe(false);
  let sequence = 0;
  const events: DomainEvent[] = [];
  const act = (type: string, payload: unknown, playerId = me) => {
    const r = order(
      state,
      { id: 'lesson-' + ++sequence, playerId, issuedAt: state.time, type, payload },
      state.time,
    );
    expect({ type, error: r.error }).toEqual({ type, error: undefined });
    events.push(...r.events);
    state = r.state;
  };
  const until = (predicate: (s: GameState) => boolean, hours = 16, objective?: string) => {
    for (let i = 0; i < hours * 30 && !predicate(state); i++) {
      const next = advance(state, state.time + 120_000);
      events.push(...next.events);
      state = next.state;
    }
    expect(predicate(state), objective).toBe(true);
  };
  return { act, until, events, home, fleet: LESSON_FLEET, state: () => state };
}

describe('Galactic War independent training maps', () => {
  // Act X is an unscripted duel against the bot: `academyGraduation.test.ts` covers it.
  it.each(GALACTIC_LESSONS.filter((id) => id !== 'graduation'))(
    'can complete %s from its own fresh map',
    (id) => {
    const { act, until, events, home, fleet, state } = exercise(id);
    expect(state().mapId).toBe('training-' + id);
    for (const site of Object.values(state().planets)) {
      expect(site.links?.length).toBeGreaterThan(0);
      for (const link of site.links!) expect(state().planets[link]?.links).toContain(site.id);
    }
    const won = (s: GameState) => lessonWon(id, s, 'p1', data);
    const move = (to: string) => {
      act('fleet.move', { fleetId: fleet, to });
      until((s) => s.fleets[fleet]?.location === to);
    };
    switch (id) {
      case 'first-landing': {
        act('technology.research', { technology: 'frigate_design' });
        until((s) => !!s.players.p1?.technologies?.completed.includes('frigate_design'));
        act('unit.build', { planetId: home, unit: 'frigate', modules: ['cargo_bay'] });
        until((s) => !!landingFrigate(s, 'p1'));
        const fleetId = landingFrigate(state(), 'p1')!.id;
        act('army.load', { fleetId, unit: 'militia', count: 4 });
        until((s) => s.fleets[fleetId]?.landing?.[0]?.count === 4);
        act('fleet.move', { fleetId, to: GUIDE_ASSAULT });
        until((s) => s.planets[GUIDE_TARGET]?.owner === 'p1');
        expect(events).toContainEqual({
          type: 'planet.captured',
          payload: expect.objectContaining({
            planetId: GUIDE_TARGET,
            via: 'arrival',
          }),
        });
        expect(state().planets[GUIDE_TARGET]!.kind).toBe('asteroid');
        expect(state().fleets[fleetId]!.landing?.[0]?.count).toBe(4);
        until((s) => s.fleets[fleetId]?.location === GUIDE_ASSAULT);
        expect(state().planets[GUIDE_ASSAULT]!.owner).toBe('patrol');
        expect(won(state())).toBe(false);
        act('fleet.assault', { fleetId });
        until((s) => s.planets[GUIDE_ASSAULT]?.owner === 'p1');
        expect(won(state())).toBe(false);
        expect(events).toContainEqual({
          type: 'planet.captured',
          payload: expect.objectContaining({
            planetId: GUIDE_ASSAULT,
            via: 'assault',
          }),
        });
        const survivors = state().planets[GUIDE_ASSAULT]!.garrison.find(
          (u) => u.unit === 'militia',
        )!.count;
        act('army.load', { fleetId, unit: 'militia', count: survivors });
        until((s) => s.fleets[fleetId]?.landing?.[0]?.count === survivors);
        act('fleet.move', { fleetId, to: LESSON_RELAY });
        until((s) => s.fleets[fleetId]?.location === LESSON_RELAY);
        expect(state().planets[LESSON_RELAY]?.owner).toBe('patrol');
        expect(won(state())).toBe(false);
        act('fleet.assault', { fleetId });
        break;
      }
      case 'space-battle': {
        // ONB-21: split to defend, merge to attack — the act's two levers.
        expect(spaceRaid(state(), 'p1', home)).toBeUndefined();
        act('fleet.split', { fleetId: fleet, take: [{ unit: 'frigate', count: 7 }] });
        const defend = oneOrTwo(
          unitsAt(state(), 'p1', home, data),
          state().fleets[SPACE_RAID]!.units,
          false,
          data,
        );
        expect(defend.two.left).toBeGreaterThan(defend.one.left);
        const raid = spaceRaid(state(), 'p1', home)!;
        act(raid.type, raid.payload, raid.playerId);
        expect(spaceRaid(state(), 'p1', home)).toBeUndefined();
        until((s) => raidBeaten(s, 'p1'), 48, 'raid beaten');
        const attack = oneOrTwo(
          unitsAt(state(), 'p1', home, data),
          state().fleets[SPACE_GUARD]!.units,
          true,
          data,
        );
        expect(attack.one.win).toBe(true);
        expect(attack.two.win).toBe(false);
        const [into, from] = fleetsAt(state(), 'p1', home).map((f) => f.id);
        act('fleet.merge', { from, into });
        expect(won(state())).toBe(false);
        act('fleet.move', { fleetId: into, to: GUIDE_ASSAULT });
        break;
      }
      case 'third-side': {
        // ONB-22: peace with Vega makes the pirates the only enemy; then land first.
        const sortie = rivalSortie(state(), LESSON_RELAY)!;
        act(sortie.type, sortie.payload, sortie.playerId);
        act('diplomacy.declare', { target: RIVAL, stance: 'peace' });
        expect(atPeace(state(), 'p1')).toBe(true);
        move(GUIDE_ASSAULT);
        until((s) => piratesBeaten(s), 48, 'pirates beaten');
        until((s) => !s.fleets[fleet]?.battleId);
        expect(won(state())).toBe(false);
        act('fleet.assault', { fleetId: fleet });
        break;
      }
      case 'spies': {
        // ONB-23: the first recon fails, the spy walks away with rank 1, the retry opens
        // the garrison, and the landing is sized by it.
        const spy = (op: string) => act('espionage.spy', { planetId: GUIDE_ASSAULT, op, spyId: SPY_ID });
        expect(reconOpen(state(), 'p1')).toBe(false);
        spy('relocate');
        until((s) => spyPosted(s, 'p1'), 4, 'spy posted');
        spy('recon');
        expect(reconRunning(state(), 'p1')).toBe(true);
        until((s) => !reconRunning(s, 'p1'), 16, 'first recon resolved');
        expect(reconOpen(state(), 'p1')).toBe(false);
        expect(reconRank(state(), 'p1')).toBe(1);
        expect(actSpy(state(), 'p1')?.state).toBe('wait');
        spy('recon');
        until((s) => reconOpen(s, 'p1'), 16, 'second recon');
        expect(garrisonSize(state())).toBe(SPIES_GARRISON);
        const need = troopsNeeded(garrisonSize(state()), 8, data)!;
        act('army.load', { fleetId: fleet, unit: 'militia', count: need - 1 });
        until((s) => s.fleets[fleet]?.landing?.[0]?.count === need - 1, 4);
        expect(enoughTroops(state(), fleet, data)).toBe(false);
        act('army.load', { fleetId: fleet, unit: 'militia', count: 1 });
        until((s) => enoughTroops(s, fleet, data), 4, 'enough troops');
        move(GUIDE_ASSAULT);
        expect(won(state())).toBe(false);
        act('fleet.assault', { fleetId: fleet });
        break;
      }
      case 'trade': {
        // ONB-24: short of metal, rich in energy; Vega's cheaper lot is under embargo.
        const before = tradeNumbers(state(), 'p1', data);
        expect(before.metal).toBeLessThan(before.need);
        expect(before.credits).toBeLessThan(before.cost);
        const vega = order(
          state(),
          {
            id: 'vega-lot',
            playerId: 'p1',
            issuedAt: state().time,
            type: 'market.take',
            payload: { id: TRADE_LOTS.rivalAsk.id },
          },
          state().time,
        );
        expect(vega.error).toBe('E_EMBARGO');
        act('market.take', { id: TRADE_LOTS.energyBid.id });
        expect(energySold(state())).toBe(true);
        expect(tradeNumbers(state(), 'p1', data).credits).toBe(before.credits + before.net);
        act('market.take', { id: TRADE_LOTS.metalAsk.id });
        expect(metalBought(state())).toBe(true);
        expect(tradeNumbers(state(), 'p1', data).metal).toBeGreaterThanOrEqual(
          frigateMetal(state(), data) * TRADE_FRIGATES,
        );
        expect(won(state())).toBe(false);
        act('unit.build', { planetId: home, unit: 'frigate', count: TRADE_FRIGATES });
        until(won, 24, 'frigates built');
        break;
      }
      case 'empire': {
        // ONB-25: the taken world yields 25% while it integrates, half of that beyond the
        // control limit; a capitol on the outpost moves the limit's centre to it.
        move(GUIDE_ASSAULT);
        act('fleet.assault', { fleetId: fleet });
        until((s) => worldTaken(s, 'p1'), 24, 'world taken');
        expect(beyondLimit(state(), 'p1', data).has(GUIDE_ASSAULT)).toBe(true);
        expect(worldShare(state(), 'p1', data, GUIDE_ASSAULT)).toBe(12.5);
        expect(won(state())).toBe(false);
        act('capital.designate', { planetId: EMPIRE_OUTPOST });
        until((s) => capitalMoved(s, 'p1'), 24, 'capital moved');
        expect(beyondLimit(state(), 'p1', data).has(GUIDE_ASSAULT)).toBe(false);
        expect(beyondLimit(state(), 'p1', data).has(home)).toBe(false);
        expect(beyondLimit(state(), 'p1', data).size).toBe(2);
        break;
      }
      case 'air-operation': {
        for (const unit of airGroups) {
          expect(won(state())).toBe(false);
          const base = { planetId: home, squadronId: airGroupId(unit) };
          if (unit === 'interceptor') {
            expect(airRaid(state(), 'p1')).toBeUndefined();
            act('shuttle.patrol', { ...base, at: state().planets[home]!.position });
            until((s) => !!airRaid(s, 'p1'));
            const incoming = airRaid(state(), 'p1')!;
            act(incoming.type, incoming.payload, incoming.playerId);
            expect(airRaid(state(), 'p1')).toBeUndefined();
          } else
            act('shuttle.strike', {
              ...base,
              targetPlanetId: unit === 'heavy_striker' ? LESSON_RELAY : GUIDE_ASSAULT,
            });
          until((s) => airObjective(s, 'p1', data, unit), 36, unit);
        }
        break;
      }
      case 'hold-yard': {
        expect(academyThreat(state(), 'p1')).toBeUndefined();
        move(home);
        const launch = () => {
          const threat = academyThreat(state(), 'p1')!;
          expect(threat).toBeDefined();
          act(threat.type, threat.payload, threat.playerId);
          expect(academyThreat(state(), 'p1')).toBeUndefined();
        };
        launch();
        const incoming = state().strikes!.find((s) => s.squadronId === 'academy-raid')!;
        expect(radarSignatures(state(), 'p1', data)).toContainEqual(
          expect.objectContaining({ air: true, size: 'S', position: expect.any(Object) }),
        );
        expect(sortiesSeenBy(state(), 'p1', data)).toHaveLength(0);
        const blind = structuredClone(state());
        blind.planets[home]!.buildings = blind.planets[home]!.buildings.filter(
          (b) => b.type !== 'radar',
        );
        expect(radarSignatures(blind, 'p1', data).some((c) => c.air)).toBe(false);
        until(raidRepelled);
        expect(events).toContainEqual({
          type: 'pd.fired',
          payload: expect.objectContaining({
            fleetId: fleet,
            strikeId: incoming.id,
            downed: 1,
          }),
        });
        expect(won(state())).toBe(false);
        act('building.construct', { planetId: home, building: 'zonal_aa' });
        until((s) => !!s.planets[home]?.buildings.some((b) => b.type === 'zonal_aa'));
        launch();
        // Same incoming salvo, same escort. Removing the new battery exposes the yard.
        const unprotected = structuredClone(state());
        unprotected.planets[home]!.buildings = unprotected.planets[home]!.buildings.filter(
          (b) => b.type !== 'zonal_aa',
        );
        expect(
          advance(unprotected, unprotected.time + 3 * 3600000).events.some(
            (e) => e.type === 'rocketMine.detonated',
          ),
        ).toBe(true);
        until(won);
        expect(events.filter((e) => e.type === 'rocketMine.intercepted')).toHaveLength(3);
        expect(events.some((e) => e.type === 'rocketMine.detonated')).toBe(false);
        break;
      }
      case 'flagship-support': {
        const heroId = guideHero(state(), 'p1')!.id;
        act('hero.install', { heroId, moduleId: 'ion_engine' });
        act('hero.spawn', { heroId, at: home });
        until((s) => !!guideHeroFleet(s, 'p1'));
        const fleetId = guideHeroFleet(state(), 'p1')!.id;
        act('fleet.move', { fleetId, to: GUIDE_ASSAULT });
        until((s) => guideHeroFleet(s, 'p1')?.location === GUIDE_ASSAULT);
        expect(won(state())).toBe(false);
        act('hero.ability', { heroId, abilityId: 'rally' });
        break;
      }
      case 'navigation':
        move(GUIDE_TARGET);
        break;
      case 'mining':
        act('building.construct', { planetId: GUIDE_TARGET, building: 'metal_station' });
        break;
      case 'science':
        act('technology.research', { technology: 'frigate_design' });
        break;
      case 'shipyard':
        act('unit.build', { planetId: home, unit: 'frigate' });
        break;
      case 'combat':
        move(GUIDE_ASSAULT);
        if (state().fleets.lesson_patrol)
          act('fleet.engage', { fleetId: fleet, targetId: 'lesson_patrol' });
        break;
      case 'docking':
        move(home);
        break;
      case 'sortie':
        act('shuttle.strike', {
          planetId: home,
          squadronId: 'lesson-wing',
          targetPlanetId: GUIDE_ASSAULT,
        });
        break;
      case 'missile': {
        const far = order(
          state(),
          {
            id: 'far',
            playerId: 'p1',
            issuedAt: state().time,
            type: 'missile.launch',
            payload: { planetId: home, squadronId: 'lesson-missile', targetPlanetId: 'relay' },
          },
          state().time,
        );
        expect(far.error).toBe('E_OUT_OF_RANGE');
        act('missile.launch', {
          planetId: home,
          squadronId: 'lesson-missile',
          targetPlanetId: GUIDE_ASSAULT,
        });
        break;
      }
      case 'transport':
        act('army.load', { fleetId: fleet, unit: 'militia', count: 4 });
        until((s) => !!s.fleets[fleet]?.landing?.length);
        move(GUIDE_ASSAULT);
        act('army.unload', { fleetId: fleet, unit: 'militia', count: 4 });
        break;
      case 'assault':
        act('fleet.assault', { fleetId: fleet });
        break;
    }
    until(won);
    },
  );
});
