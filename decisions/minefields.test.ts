import { describe, expect, it } from 'vitest';
import { shippedGameData } from '../data/bundle';
import { createInitialState, isMineFleet, mineFleetVisible, type Fleet, type GameState } from '../packages/shared-core/src/index';
import { mineCard } from './mineCard';
import { minelayerOffer, ownInstallations } from './minefields';

const data = shippedGameData();

function fleet(over: Partial<Fleet> = {}, modules: string[] = ['mine_layer']): Fleet {
  return {
    id: 'F',
    owner: 'p1',
    location: 'N',
    movement: null,
    traits: [],
    battleId: null,
    units: [{ unit: 'cruiser', count: 1, modules }],
    ...over,
  };
}
function state(over: Partial<GameState> = {}): GameState {
  return {
    ...createInitialState({ seed: 'm', version: { data: '0', manifest: '1' } }),
    time: 1000,
    ...over,
  };
}

describe('SM-3.5 — кнопка «Поставить мины» и свои поля на карте', () => {
  it('в каталоге заградитель даёт заряд и долю корпуса', () => {
    expect(data.modules.mine_layer?.effects.stats.mineCharge).toBeGreaterThanOrEqual(1);
    expect(data.modules.mine_layer?.effects.stats.mineHit).toBeGreaterThan(0);
  });

  it('свой стоящий флот с заградителем — можно ставить', () => {
    expect(minelayerOffer(fleet(), state(), data, 'p1')).toEqual({ ready: true, readyAt: 0 });
  });

  it('без заградителя и на чужом флоте кнопки нет', () => {
    expect(minelayerOffer(fleet({}, []), state(), data, 'p1')).toBeNull();
    expect(minelayerOffer(fleet(), state(), data, 'p2')).toBeNull();
  });

  it('в пути и в бою — нельзя, причина «занят»', () => {
    expect(minelayerOffer(fleet({ location: null }), state(), data, 'p1')?.reason).toBe('busy');
    expect(minelayerOffer(fleet({ battleId: 'b' }), state(), data, 'p1')?.reason).toBe('busy');
  });

  it('перезарядка: нельзя и видно, до какого момента ждать', () => {
    const s = state({ minefields: { readyAt: { F: 4000 } } });
    expect(minelayerOffer(fleet(), s, data, 'p1')).toEqual({
      ready: false,
      reason: 'cooldown',
      readyAt: 4000,
    });
  });

  it('свои мины видны без разведки, карточка показывает оставшиеся заряды', () => {
    const mine = (id: string, owner: string, count: number): Fleet => fleet({
      id, owner, units: [{ unit: 'mine', count, modules: ['mine_layer'] }],
    });
    const a = mine('m:a', 'p1', 1);
    const b = mine('m:b', 'p1', 2);
    const enemy = mine('m:c', 'p2', 3);
    const s = state({ fleets: { [a.id]: a, [b.id]: b, [enemy.id]: enemy } });
    expect(isMineFleet(fleet(), data)).toBe(false);
    expect(isMineFleet(a, data)).toBe(true);
    expect(mineFleetVisible(s, a, 'p1', data)).toBe(true);
    expect(mineFleetVisible(s, enemy, 'p1', data)).toBe(false);
    expect(mineCard(a, data).charges).toBe(1);
    expect(mineCard(b, data).charges).toBe(2);
    expect(data.units.mine!.signature).toBeLessThan(data.units.cruiser!.signature);
  });
});

describe('ревью #1411 — установка мин находит своего носителя', () => {
  it('дорожная установка: носитель — по ключу среза, знак не теряется', () => {
    const edge = { from: 'N', to: 'M', t: 0.5 };
    const layer = fleet({ location: null, edge });
    const s = state({
      fleets: { F: layer },
      minefields: {
        readyAt: {},
        installations: {
          F: { owner: 'p1', readyAt: 5000, location: null, edge, stack: { unit: 'mine', count: 3 } },
          G: { owner: 'p2', readyAt: 5000, location: 'N', stack: { unit: 'mine', count: 3 } },
        },
      },
    });
    const marks = ownInstallations(s, 'p1');
    expect(marks.map((m) => m.layerId)).toEqual(['F']);
    expect(marks[0]!.layer).toBe(layer);
    expect(marks[0]!.job.location).toBeNull();
  });
});
