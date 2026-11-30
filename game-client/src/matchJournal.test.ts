import { describe, expect, it, vi } from 'vitest';
import type { LogEntry } from './eventLogView';
import { MatchJournal, type JournalStore } from './matchJournal';
import { EVENT_LOG_MAX, LOG_LINES } from './noteLog';

function memoryStore(): JournalStore {
  const rooms = new Map<string, LogEntry[]>();
  return {
    async read(key) { return rooms.get(key) ?? []; },
    async append(key, rows) { rooms.set(key, [...rows]); },
  };
}

describe('match journal', () => {
  it('restores the same reports, time and map anchors after switching rooms and a cold start', async () => {
    const store = memoryStore();
    const journal = new MatchJournal();
    const report = { time: 32, msg: 'Capture', at: 'same-map-node' };
    await journal.open('seat in A', store);
    journal.record(report);
    journal.reset();
    journal.record({ time: 0, msg: 'Menu' });
    await journal.open('seat in B', store);
    expect(journal.lines).toEqual([]);
    journal.record({ ...report, msg: 'Construction' });
    journal.close();
    const restarted = new MatchJournal();
    await restarted.open('seat in A', store);
    expect(restarted.lines).toEqual([report]);
    expect(restarted.recap).toEqual([{ at: 32, text: 'Capture', anchor: 'same-map-node' }]);
    await restarted.open('different occupant in A', store);
    expect(restarted.lines).toEqual([]);
  });

  it('ignores a late history read for a seat the player has left', async () => {
    const journal = new MatchJournal();
    let deliver!: (rows: LogEntry[]) => void;
    const store = { ...memoryStore(), read: () => new Promise<LogEntry[]>(resolve => { deliver = resolve; }) };
    const oldRead = journal.open('A', store);
    await journal.open('B', memoryStore());
    journal.record({ time: 2, msg: 'B' });
    deliver([{ time: 1, msg: 'A' }]);
    await oldRead;
    expect(journal.lines.map(l => l.msg)).toEqual(['B']);
  });

  it('merges delayed history with live reports once and preserves legitimate repeats', async () => {
    const journal = new MatchJournal();
    let deliver!: (rows: LogEntry[]) => void;
    const store = { ...memoryStore(), read: vi.fn(() => new Promise<LogEntry[]>(resolve => { deliver = resolve; })) };
    const pending = journal.open('A', store);
    const row = { time: 3, msg: 'Repeated' };
    journal.record(row);
    journal.record(row);
    deliver([{ time: 2, msg: 'Earlier' }, row]);
    await pending;
    await journal.open('A', store);
    expect(store.read).toHaveBeenCalledTimes(1);
    expect(journal.lines.map(l => l.msg)).toEqual(['Earlier', 'Repeated', 'Repeated']);
  });

  it('keeps both limits on disk and after restoration', async () => {
    const journal = new MatchJournal();
    const store = memoryStore();
    await journal.open('A', store);
    for (let n = 0; n < EVENT_LOG_MAX + 5; n++) journal.record({ time: n, msg: String(n) });
    journal.reset();
    await journal.open('A', store);
    expect(journal.lines).toHaveLength(LOG_LINES);
    expect(journal.recap).toHaveLength(EVENT_LOG_MAX);
    expect(journal.recap[0]?.at).toBe(5);
  });

  it('continues to show the live feed when disk storage fails', async () => {
    const journal = new MatchJournal();
    const fail = async () => { throw new Error('unavailable'); };
    await journal.open('A', { read: fail, append: fail });
    journal.record({ time: 6, msg: 'Still visible' });
    journal.close();
    expect(journal.lines[0]?.msg).toBe('Still visible');
  });
});
