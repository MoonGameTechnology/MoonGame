import { describe, expect, it, vi } from 'vitest';
import { createDevMatch, loadShippedData } from './scenario';
import { tournamentAssignments } from './referee';
import type { MatchSnapshot } from './store';

const data = loadShippedData();
const pause = { action: 'pause', actor: 'Judge', reason: 'Reconnect' } as const;
const resume = { ...pause, action: 'resume' } as const;
const start = () => {
  let wall = 1000;
  const now = () => wall;
  const opts = { now, initiallyStarted: true, timeScale: 12 };
  const room = createDevMatch(data, opts);
  const save = vi.fn(async (_snapshot: MatchSnapshot) => {});
  return { room, opts, save, wait: (ms: number) => { wall += ms; } };
};

describe('tournament referee', () => {
  it('scopes each assignment to its account and match', () => {
    const id = '00000000-0000-4000-8000-000000000001';
    const roles = tournamentAssignments('a:' + id + ',b:' + id + ',c:unknown');
    expect(roles.forAccount(id)).toEqual(['a', 'b']);
    expect(roles.forAccount('unknown')).toEqual([]);
  });
  it('persists pause across restart and resumes after five real seconds without catch-up', async () => {
    const { room, opts, save, wait } = start();
    wait(1000);
    expect(await room.referee(pause, 0, save)).toBe(true);
    const saved = save.mock.calls[0]![0];
    const frozen = saved.clock!.gameTime;
    wait(50000);
    const next = createDevMatch(data, { ...opts, initialClock: saved.clock, initialState: saved.state, initialSeq: saved.seq });
    expect(next.isClockRunning).toBe(false);
    expect(next.pauseReason).toBe(pause.reason);
    expect(next.tick()).toBe(false);
    expect(next.clockSnapshot!.gameTime).toBe(frozen);
    expect(await next.referee(resume, 1, save)).toBe(true);
    wait(4999);
    expect(next.clockSnapshot!.gameTime).toBe(frozen);
    expect(next.isClockRunning).toBe(false);
    wait(1001);
    expect(next.isClockRunning).toBe(true);
    expect(next.clockSnapshot!.gameTime).toBe(frozen + 12000);
  });
  it('serializes competing decisions and never publishes a failed save', async () => {
    const { room, save } = start();
    save.mockRejectedValueOnce(Error('write'));
    await expect(room.referee(pause, 0, save)).rejects.toThrow('write');
    expect(room.isClockRunning).toBe(true);
    expect(room.pauseReason).toBeUndefined();
    expect(await Promise.all([room.referee(pause, 0, save), room.referee(resume, 0, save)])).toEqual([true, false]);
    expect(room.clockSnapshot?.referee).toHaveLength(1);
  });
  it('deduplicates reports and binds decisions to an unresolved episode', async () => {
    const { room, save } = start();
    const report = { action: 'report', seat: 'green', actor: 'Other', request: '1',
      tenure: room.state.players.green?.claimedAt, reason: 'incident' } as const;
    expect(await room.referee(report, undefined, save)).toBe(true);
    expect(await room.referee(report, undefined, save)).toBe(true);
    const decision = { ...pause, action: 'warn', seat: 'green', tenure: report.tenure, incident: 0 } as const;
    expect(await room.referee(decision, 1, save)).toBe(true);
    expect(await room.referee(decision, 2, save)).toBe(false);
    expect(save).toHaveBeenCalledTimes(2);
  });
});

it('rejects orders while paused, then enforces and lifts a seat suspension', async () => {
  const { room, save, wait } = start();
  const order = (id: string) => room.submitAction('green', {
    type: 'player.rename', playerId: 'green', id, issuedAt: 1, payload: { name: 'Test' },
  });
  const exclusion = { ...pause, action: 'exclude', seat: 'green', tenure: room.state.players.green?.claimedAt } as const;
  expect(await room.referee(pause, 0, save)).toBe(true);
  expect(order('a')).toMatchObject({ ok: false, code: 'E_MATCH_PAUSED' });
  expect(await room.referee(exclusion, 1, save)).toBe(true);
  expect(await room.referee(resume, 2, save)).toBe(true);
  wait(5001);
  expect(order('b')).toMatchObject({ ok: false, code: 'E_DISQUALIFIED' });
  expect(await room.referee({ ...exclusion, action: 'restore' }, 3, save)).toBe(true);
  expect(order('c')).not.toMatchObject({ code: 'E_DISQUALIFIED' });
});
