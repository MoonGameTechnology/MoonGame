import { describe, expect, it } from 'vitest';
import { timeEconomy, timeEconomyLines } from './timeEconomyAnalytics.mjs';

const H = 3_600_000;
const ev = (match, type, payload) => ({ match, kind: 'events', seq: 1, events: [{ type, payload }] });

describe('time economy telemetry (TEC-11)', () => {
  const rows = [
    { match: 'm1', kind: 'economy', atTime: 0, players: {} },
    { match: 'm1', kind: 'economy', atTime: 24 * H, players: {} },
    ev('m1', 'queue.sped', { playerId: 'p1', kind: 'construction', seq: 3, hours: 2, sovereigns: 22 }),
    ev('m1', 'resources.bought', { playerId: 'p1', resource: 'metal', amount: 33, hours: 1, sovereigns: 13 }),
    ev('m1', 'queue.sped', { playerId: 'p1', hours: 1, sovereigns: 0, card: true }),
    ev('m1', 'queue.sped', { playerId: 'p2', hours: 0.05, sovereigns: 0, free: true }),
    ev('m1', 'battle.resolved', { playerId: 'p2' }),
    { match: 'm2', kind: 'events', seq: 1, events: [{ type: 'planet.captured', payload: {} }] },
  ];

  it('splits paid, card and free hours per player and derives the actual K', () => {
    expect(timeEconomy(rows)).toEqual([
      {
        match: 'm1',
        elapsedHours: 24,
        players: [
          { player: 'p1', paidHours: 3, cardHours: 1, freeFinishes: 0, resourceHours: 1, sovereigns: 35, cards: 1, k: 1 + 4 / 24 },
          { player: 'p2', paidHours: 0, cardHours: 0, freeFinishes: 1, resourceHours: 0, sovereigns: 0, cards: 0, k: 1 },
        ],
      },
    ]);
  });

  it('without economy rows K is unknown, and a quiet journal says so', () => {
    expect(timeEconomy([rows[2]])[0].players[0].k).toBeNull();
    expect(timeEconomyLines([])).toContain('  Ускорений и покупок за ◆ не было.');
    expect(timeEconomyLines(rows).some((line) => line.includes('p1: K 1.17'))).toBe(true);
  });
});
