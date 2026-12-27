import { createHash, randomUUID } from 'node:crypto';

type Operation = 'kick' | 'publish' | 'remove' | 'compensation';
export interface AdminEntry {
  operation: Operation;
  actor: string;
  target: string;
  request: string;
  phase: 'started' | 'ok' | 'refused' | 'error';
}
export type AdminWriter = (entry: AdminEntry) => Promise<void>;
const pseudonym = (value: string) =>
  createHash('sha256').update('averion/admin/v1\0').update(value).digest('hex');

// Intent must be durable before acting. A failed result write leaves a visible
// open intent. Never turn a committed effect into an invitation to retry.
export async function withAdminHistory<T extends { ok: boolean }>(
  log: AdminWriter | undefined,
  operation: Operation,
  actor: string,
  target: string,
  act: () => Promise<T>,
): Promise<T> {
  if (!log) return act(); // in-memory host
  const base = {
    request: randomUUID(),
    operation,
    actor: pseudonym(actor),
    target: pseudonym(target),
  };
  try {
    await log({ ...base, phase: 'started' });
  } catch {
    throw Error('E_ADMIN_HISTORY');
  }
  let phase: AdminEntry['phase'] = 'error';
  try {
    const result = await act();
    phase = result.ok ? 'ok' : 'refused';
    return result;
  } finally {
    try {
      await log({ ...base, phase });
    } catch {
      process.stderr.write('E_ADMIN_HISTORY_INCOMPLETE\n');
    }
  }
}
