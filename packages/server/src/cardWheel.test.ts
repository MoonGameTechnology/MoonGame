import { describe, expect, it } from 'vitest';
import { drawWheelCard } from './cardWheel';
import { loadMetaEconomyCatalog } from './metaEconomyCatalog';
import { loadShippedData } from './scenario';

describe('card wheel odds', () => {
  const wheel = loadMetaEconomyCatalog(loadShippedData()).store.cardWheel!;
  it('maps every integer draw to the advertised quantity and tier', () => {
    const counts = new Map<string, number>();
    const total = wheel.tiers.reduce((sum, tier) => sum + tier.weight, 0);
    for (let n = 0; n < total; n++) {
      const result = drawWheelCard(wheel, 'speedup', () => n);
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
      expect(drawWheelCard(wheel, 'resources', (max) => (max === total ? total - 1 : i))).toEqual({
        cardId: 'card_' + resource + '_720m',
        quantity: 1,
      });
    }
  });
});
