import { it, expect, vi } from 'vitest';
import { withAdminHistory, type AdminEntry } from './adminHistory';
it('records intent before action, correlates result without logging inputs', async () => {
  const entries: AdminEntry[] = [];
  const log = async (e: AdminEntry) => {
    entries.push(e);
  };
  const action = async () => {
    expect(entries).toHaveLength(1);
    return { ok: true };
  };
  await withAdminHistory(log, 'kick', 'account-secret', 'target-secret', action);
  expect(entries.map((e) => e.phase)).toEqual(['started', 'ok']);
  expect(entries[0]!.request).toBe(entries[1]!.request);
  expect(JSON.stringify(entries)).not.toContain('secret');
  await withAdminHistory(log, 'kick', 'a', 'b', async () => ({ ok: false }));
  expect(entries.at(-1)?.phase).toBe('refused');
  await expect(
    withAdminHistory(log, 'kick', 'a', 'b', async () => {
      throw Error('internal');
    }),
  ).rejects.toThrow();
  expect(entries.at(-1)?.phase).toBe('error');
});
it('does not execute without durable intent or misreport an already committed action', async () => {
  const action = vi.fn(async () => ({ ok: true }));
  const log = vi.fn().mockRejectedValue(Error('internal'));
  await expect(withAdminHistory(log, 'kick', 'a', 'b', action)).rejects.toThrow('E_ADMIN_HISTORY');
  expect(action).not.toHaveBeenCalled();
  log.mockResolvedValueOnce(undefined);
  await expect(withAdminHistory(log, 'kick', 'a', 'b', action)).resolves.toEqual({ ok: true });
  expect(action).toHaveBeenCalledTimes(1);
});
