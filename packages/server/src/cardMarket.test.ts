import { describe, expect, it } from 'vitest';
import { cardPriceBand } from './cardMarket';

describe('card price corridor (TEC-9)', () => {
  it('50–150% of the face value in ⌖, for the whole listing', () => {
    // 1 h × 4 ⌖ × 5 cards = 20 ⌖ → 10…30.
    expect(cardPriceBand({ hours: 1 }, 5, 4)).toEqual({ min: 10, max: 30 });
    expect(cardPriceBand({ hours: 8 }, 1, 4)).toEqual({ min: 16, max: 48 });
  });

  it('a tiny card still costs at least 1 ⌖, and the corridor never inverts', () => {
    expect(cardPriceBand({ hours: 0.25 }, 1, 4)).toEqual({ min: 1, max: 1 });
  });

  it('not a card — no corridor', () => {
    expect(cardPriceBand(undefined, 5, 4)).toBeNull();
  });
});
