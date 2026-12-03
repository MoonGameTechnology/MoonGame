import { describe, expect, it } from 'vitest';
import { wheelUniversalId, WHEEL_ODDS_BASE } from '@void/protocol';
import { drawWheelCard } from './cardWheel';
import { loadMetaEconomyCatalog } from './metaEconomyCatalog';
import { loadShippedData } from './scenario';

describe('card wheel odds', () => {
  const wheel = loadMetaEconomyCatalog(loadShippedData()).store.cardWheel!;
  it('covers both wallets, every nominal and the universal resource slot', () => {
    for (const kind of ['speedup', 'resources'] as const) {
      const counts: Record<string, number> = {};
      for (let roll = 0; roll < WHEEL_ODDS_BASE; roll++) {
        const prize = drawWheelCard(wheel, kind, max => max === WHEEL_ODDS_BASE ? roll : 0);
        const key = 'currency' in prize ? prize.currency + prize.amount : 'cards';
        counts[key] = (counts[key] ?? 0) + 1;
      }
      expect(counts).toEqual({ sovereigns200: 70, sovereigns500: 25, sovereigns1000: 5,
        warrants200: 70, warrants500: 25, warrants1000: 5, cards: 9800 });
    }
    let start = 0;
    for (const tier of wheel.tiers) {
      const prize = drawWheelCard(wheel, 'resources', max => max === WHEEL_ODDS_BASE
        ? max - 1 : max === wheel.resources.length + 1 ? wheel.resources.length : start);
      expect(prize).toEqual({ cardId: wheelUniversalId(tier.minutes), quantity: tier.quantity });
      start += tier.weight;
    }
  });
  it('maps every integer draw to the advertised quantity and tier', () => {
    const counts = new Map<string, number>();
    const total = wheel.tiers.reduce((sum, tier) => sum + tier.weight, 0);
    for (let n = 0; n < total; n++) {
      const result = drawWheelCard(wheel, 'speedup', max => max === WHEEL_ODDS_BASE ? max - 1 : n);
      if (!('cardId' in result)) throw new Error('expected a card');
      const key = result.cardId + ':' + result.quantity;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    expect(Object.fromEntries(counts)).toEqual({
      'card_speed_5m:3': 450,
      'card_speed_30m:3': 270,
      'card_speed_1h:2': 150,
      'card_speed_3h:1': 70,
      'card_speed_6h:1': 35,
      'card_speed_8h:1': 20,
      'card_speed_12h:1': 5,
    });
    for (const [i, resource] of wheel.resources.entries()) {
      expect(drawWheelCard(wheel, 'resources', (max) => (max === WHEEL_ODDS_BASE ? max - 1 : max === total ? total - 1 : i))).toEqual({
        cardId: 'card_' + resource + '_720m',
        quantity: 1,
      });
    }
  });
});
