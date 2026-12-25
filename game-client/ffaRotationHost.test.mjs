import { afterEach, expect, it, vi } from 'vitest';
import { MatchRegistry } from '../packages/server/src/matchRegistry';
import { startFfaRotation } from './ffaRotationHost';

afterEach(() => vi.useRealTimers());

it.each([false, true])('restores stored FFA deadlines with automatic rotation = %s', async automatic => {
  vi.useFakeTimers();
  const registry = new MatchRegistry({}, undefined, () => 100_000);
  const hosted = ['managed', 'manual'].map(id => {
    const room = {
      id, clockScale: 12, peerCount: 0,
      state: { mapId: 'ffa-20', players: {}, time: 0, match: { status: 'ongoing' } },
    };
    registry.register(room, {
      mapId: 'ffa-20', rules: { timeScale: 12 }, createdAt: 0, entryWindowMs: 60_000,
    });
    return { id, room };
  });
  const pool = { query: vi.fn().mockResolvedValue({ rows: [{ match_id: 'managed' }] }) };
  const create = vi.fn();
  const stop = await startFfaRotation(pool, registry, hosted, create, automatic);
  expect(registry.entryOpen('managed')).toBe(false);
  expect(registry.entryOpen('manual')).toBe(true);
  expect(vi.getTimerCount()).toBe(automatic ? 1 : 0);
  await stop();
  expect(vi.getTimerCount()).toBe(0);
  expect(create).not.toHaveBeenCalled();
});
