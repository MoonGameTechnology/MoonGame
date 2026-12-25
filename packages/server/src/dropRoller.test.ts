import { describe, expect, it } from 'vitest';
import type { DomainEvent } from '@void/shared-core';
import {
  rollStream,
  chanceForPlace,
  pickFromPool,
  salvageFromEvents,
  validateDropTables,
  type DropTables,
} from './dropRoller';
import { loadDropTables, loadShippedData } from './scenario';
// MetaEconomy tests cover settlement, forced drops, replay and rollback.

const data = loadShippedData();

const tables: DropTables = {
  pityAfter: 3,
  byPlace: [
    { maxPlace: 1, chance: 0.6 },
    { maxPlace: 3, chance: 0.3 },
    { maxPlace: 999, chance: 0.1 },
  ],
  pool: [
    { kind: 'hull', defId: 'heavy_cruiser', weight: 1 },
    { kind: 'module', defId: 'targeting_array', weight: 3 },
  ],
  salvage: { default: 1, perUnit: { cruiser: 2 } },
};

describe('drop tables (ARS-4)', () => {
  it('the SHIPPED tables load and validate against the shipped catalogs', () => {
    const shipped = loadDropTables(data);
    expect(shipped.pool.length).toBeGreaterThan(0);
    expect(validateDropTables(shipped, data)).toEqual([]);
  });

  it('unknown content / malformed numbers refuse to validate (fail-secure)', () => {
    const bad: DropTables = {
      pityAfter: 0,
      byPlace: [{ maxPlace: 1, chance: 1.5 }],
      pool: [{ kind: 'hull', defId: 'ghost_ship', weight: 0 }],
      salvage: { default: 1, perUnit: { phantom: 1 } },
    };
    expect(validateDropTables(bad, data)).toEqual([
      'E_BAD_PITY',
      'E_BAD_CHANCE:1',
      'E_BAD_WEIGHT:ghost_ship',
      'E_UNKNOWN_DEF:hull:ghost_ship',
      'E_UNKNOWN_DEF:salvage:phantom',
    ]);
  });

  it('chance is by first matching place row; an unlisted place earns 0', () => {
    expect(chanceForPlace(tables, 1)).toBe(0.6);
    expect(chanceForPlace(tables, 2)).toBe(0.3);
    expect(chanceForPlace(tables, 7)).toBe(0.1);
    expect(chanceForPlace({ ...tables, byPlace: [{ maxPlace: 1, chance: 1 }] }, 2)).toBe(0);
  });

  it('pickFromPool respects weights across the roll range', () => {
    expect(pickFromPool(tables.pool, 0.1).defId).toBe('heavy_cruiser'); // first quarter
    expect(pickFromPool(tables.pool, 0.5).defId).toBe('targeting_array');
    expect(pickFromPool(tables.pool, 0.999).defId).toBe('targeting_array');
  });
});

it('first place wins more rolls than last place before pity applies', () => {
  const wins = (place: number) => {
    let count = 0;
    for (let i = 0; i < 300; i++) {
      if (rollStream(`m${i}:player`)() < chanceForPlace(tables, place)) count++;
    }
    return count;
  };
  expect(wins(1)).toBeGreaterThan(wins(9) * 2);
});

describe('salvageFromEvents (ARS-4)', () => {
  const ev = (type: string, payload: Record<string, unknown>): DomainEvent =>
    ({ type, payload, at: 0 }) as unknown as DomainEvent;

  it('shards go to the battle winner, priced by fallen ENEMY units at that location', () => {
    const events = [
      ev('unit.died', { unit: 'cruiser', count: 2, at: 'P1', owner: 'red' }), // enemy: 2×2
      ev('unit.died', { unit: 'militia', count: 3, at: 'P1', owner: 'red' }), // enemy: 3×1
      ev('unit.died', { unit: 'cruiser', count: 1, at: 'P1', owner: 'green' }), // winner's own — not priced
      ev('unit.died', { unit: 'cruiser', count: 5, at: 'ELSEWHERE', owner: 'red' }), // other place
      ev('battle.resolved', { battleId: 'b1', location: 'P1', winner: 'green', phase: 'orbital' }),
    ];
    expect(salvageFromEvents(events, tables)).toEqual(new Map([['green', 7]]));
  });

  it('a stalemate (winner null) and a batch without battles salvage nothing', () => {
    expect(
      salvageFromEvents(
        [
          ev('unit.died', { unit: 'cruiser', count: 2, at: 'P1', owner: 'red' }),
          ev('battle.resolved', { battleId: 'b1', location: 'P1', winner: null, phase: 'orbital' }),
        ],
        tables,
      ).size,
    ).toBe(0);
    expect(salvageFromEvents([ev('time.advanced', {})], tables).size).toBe(0);
  });
});
