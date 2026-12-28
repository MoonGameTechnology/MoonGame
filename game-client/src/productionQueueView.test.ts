import { beforeAll, describe, expect, it } from 'vitest';
import { FORTRESS_CORE, matchUnitCost, orderSpec } from '../../packages/shared-core/src/index';
import { setLocale, t } from '../../localization/runtime';
import { newGame, HOUR } from './game';
import { data } from './gameData';
import { useNetworkRules } from './matchRulesCatalog';
import { activeCancelQuote } from './cancelBuildDialog';
import { laneStripHtml, productionLanesHtml } from './productionQueueView';

beforeAll(() => setLocale('ru'));

function setup() {
  const state = newGame();
  const world = Object.values(state.planets).find(p => p.owner === 'p1' && p.buildings.some(b => b.type === 'shipyard'))!;
  const me = state.players.p1!;
  return { state, world, me };
}

describe('production queue and settlement', () => {
  it('charges the loadout too and shows no countdown for an unpaid queue or its followers', () => {
    const { state, world, me } = setup();
    me.resources = { ...matchUnitCost(state, data.units.cruiser) };
    world.buildQueue = [1, 2, 3].map(id => ({
      id, kind: 'unit', playerId: me.id, unit: 'cruiser', count: 1, modules: ['ion_engine'],
    }));
    const strip = laneStripHtml(state, world.id, 'ships');
    expect(strip).toContain(t('build.state.wait-res'));
    expect(productionLanesHtml(state, world.id, 'ships')).toContain(t('build.state.wait-res'));
    expect(strip).not.toContain('pn-timer');
    expect(strip.match(/data-pw-cancel=/g)).toHaveLength(3);
    me.resources.metal = 99999;
    const waiting = laneStripHtml(state, world.id, 'ships');
    expect(waiting).toContain(t('build.state.waiting'));
    expect(waiting).not.toContain('pn-timer');
  });

  it.each([false, true])('checks each paused ship against its remaining bill, working yard and line (network %s)', network => {
    const { state, world, me } = setup();
    me.resources.metal = 150;
    world.pausedConstruction = [100, 200].map((metal, id) => ({
      id, kind: 'unit', playerId: me.id, unit: 'cruiser', count: 1,
      progress: 0.5, remainingHours: 1, remainingCost: { metal },
    }));
    if (network) useNetworkRules({ id: 'a'.repeat(64), data, version: state.version,
      config: { timeScale: 1 }, actions: ['construction.resume'] });
    try {
      const strip = laneStripHtml(state, world.id, 'ships');
      expect(strip).not.toContain('data-pw-resume="0" disabled');
      expect(strip).toContain('data-pw-resume="1" disabled');
      expect(strip).toContain(t('err.insufficient'));
      const queued = structuredClone(state);
      queued.planets[world.id]!.buildQueue = [{ id: 8, playerId: me.id, kind: 'unit', unit: 'cruiser', count: 1 }];
      expect(laneStripHtml(queued, world.id, 'ships')).toContain('data-pw-resume="0" disabled');
      const destroyed = structuredClone(state);
      destroyed.planets[world.id]!.buildings = [];
      expect(laneStripHtml(destroyed, world.id, 'ships')).toContain('data-pw-resume="0" disabled');
    } finally { useNetworkRules(); }
  });

  it('uses the preserved half of a delayed fortress upgrade in the progress bar and cancellation quote', () => {
    const { state, world, me } = setup();
    const payload = { kind: 'upgrade' as const, planetId: world.id, playerId: me.id,
      building: FORTRESS_CORE, level: 2, durationHours: 8 };
    const startedAt = state.time;
    const doneAt = startedAt + 9 * HOUR;
    world.fortress = { level: 2, assembly: { from: 1.5, to: 2, startedAt, doneAt } };
    state.scheduled.push({ id: 'evt:123', type: 'construction.complete', seq: 123, at: doneAt, payload });
    const price = orderSpec(state, data, payload)!.cost;
    expect(activeCancelQuote(state, world.id, 123)).toMatchObject({
      pause: true, donePct: 50, refund: { metal: Math.floor(price.metal! / 2) },
    });
    expect(laneStripHtml(state, world.id, 'buildings')).toContain('<progress max="100" value="50">');
  });
});
