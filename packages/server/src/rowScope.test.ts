import { describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { scoped, setScope } from './rowScope';

describe.skipIf(!process.env.DATABASE_URL)('row context on one pooled connection', () => {
  it('clears both dimensions between tasks and after commit and rollback', async () => {
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
    const sql =
      "SELECT coalesce(current_setting('averion.account',true),'') a, coalesce(current_setting('averion.match',true),'') m";
    try {
      await scoped(pool, { account: 'alice', match: 'room' }, async (db) => {
        expect((await db.query(sql)).rows).toEqual([{ a: 'alice', m: 'room' }]);
        await setScope(db, { account: 'bob' });
        expect((await db.query(sql)).rows).toEqual([{ a: 'bob', m: '' }]);
      });
      expect((await pool.query(sql)).rows).toEqual([{ a: '', m: '' }]);
      await expect(
        scoped(pool, { match: 'other' }, async (db) => {
          expect((await db.query(sql)).rows).toEqual([{ a: '', m: 'other' }]);
          throw Error('failed');
        }),
      ).rejects.toThrow('failed');
      expect((await pool.query(sql)).rows).toEqual([{ a: '', m: '' }]);
    } finally {
      await pool.end();
    }
  });
});
