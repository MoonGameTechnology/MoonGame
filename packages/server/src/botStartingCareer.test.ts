import { describe, expect, it } from 'vitest';
import { medalGrade } from '@void/protocol';
import { SYSTEM_BOT_ROSTER } from './botRoster';
import { botStartingCareer } from './botStartingCareer';

describe('simulated opening record', () => {
  it('ties experience, ranks, medals and holdings to the same games for every identity', () => {
    const xpTotals = new Set<number>();
    const games = new Set<number>();
    for (const { seed } of SYSTEM_BOT_ROSTER) {
      const opening = botStartingCareer(seed);
      const { xp, progress: p } = opening;
      expect(botStartingCareer(seed)).toEqual(opening);
      expect(p.wins).toBeLessThanOrEqual(p.matches);
      expect(p.defended).toBeLessThanOrEqual(p.worlds);
      expect(p.worlds).toBeLessThanOrEqual(p.explored);
      expect(p.buildings).toBeLessThanOrEqual(5 * p.worlds);
      expect(xp).toBeGreaterThanOrEqual(40 * p.matches + 160 * p.wins);
      expect(xp).toBeLessThanOrEqual(140 * p.matches + 160 * p.wins);
      expect(medalGrade('first', p) !== null).toBe(p.wins >= 1);
      expect(medalGrade('service', p) !== null).toBe(p.matches >= 20);
      xpTotals.add(xp);
      games.add(p.matches);
    }
    expect(xpTotals.size).toBeGreaterThan(100);
    expect(games.size).toBeGreaterThan(100);
  });
});
