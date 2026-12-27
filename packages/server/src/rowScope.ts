import type { Pool, PoolClient } from 'pg';

type Scope = { account: string; match?: string } | { account?: string; match: string };

// Always overwrite BOTH values when processing several rewards in one transaction.
// Values are server-resolved identifiers, never SQL or persistent session state.
export async function setScope(db: PoolClient, scope: Scope) {
  await db.query(
    "SELECT set_config('averion.account',$1,true),set_config('averion.match',$2,true)",
    [scope.account ?? '', scope.match ?? ''],
  );
}

export async function scoped<T>(
  pool: Pool,
  scope: Scope,
  work: (db: PoolClient) => Promise<T>,
): Promise<T> {
  const db = await pool.connect();
  let discard = false;
  try {
    await db.query('BEGIN');
    await setScope(db, scope);
    const result = await work(db);
    await db.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await db.query('ROLLBACK');
    } catch {
      discard = true;
    }
    throw error;
  } finally {
    db.release(discard);
  }
}
