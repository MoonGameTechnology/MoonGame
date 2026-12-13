import { expect, it } from 'vitest';
import { Pool } from 'pg';
import Fastify from 'fastify';
import { migrate, PostgresCommanderStore, PostgresCorpStore, PostgresUserStore } from './store';
import { utcDay } from './leaderboardData';
import { registerLeaderboardApi } from './leaderboardApi';

// A separate schema keeps the simulated calendar and daily cleanup away from other suites.
it.skipIf(!process.env.DATABASE_URL)(
  'keeps global weekly places across restarts, ties and filtered pages',
  async () => {
    const schema = 'leaderboard_' + crypto.randomUUID().replaceAll('-', '');
    const pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      options: '-c search_path=' + schema,
    });
    const app = Fastify();
    try {
      await pool.query(`CREATE SCHEMA "${schema}"`);
      await migrate(pool);
      const commanders = new PostgresCommanderStore(pool);
      const corps = new PostgresCorpStore(pool);
      const users = new PostgresUserStore(pool);
      const db = commanders.leaderboard;
      const day = utcDay();
      await pool.query(`INSERT INTO users(id,login,pass_hash) VALUES ('a','Alpha','x'),('b','Beta','x'),('c','Echo','x');
      INSERT INTO commander_xp VALUES ('a',40),('b',40),('c',15);
      INSERT INTO corps(id,name,rating,emblem_id) VALUES ('fleet','Fleet',1500,'wolf'),('team','Team',1100,'nova');
      INSERT INTO corp_members(account_id,corp_id,role,login) VALUES ('c','fleet','head','Echo'),('a','team','recruit','Alpha');
      INSERT INTO player_profiles(account_id,appearance) VALUES ('c','{"portrait":12}')`);
      const snapshot = async () => [
        { corpId: 'team', rank: 1 },
        { corpId: 'fleet', rank: 2 },
      ];
      await Promise.all([db.capture(day - 7, snapshot), db.capture(day - 7, snapshot)]);
      await pool.query("UPDATE commander_xp SET xp=99 WHERE account_id='c'");
      await db.capture(day - 7, async () => {
        throw Error('duplicate');
      });
      expect(await db.previous(day, 'players', ['a', 'b', 'c'])).toEqual(
        new Map([
          ['a', 1],
          ['b', 1],
          ['c', 3],
        ]),
      );
      expect(await db.search('%', 1)).toEqual([]);
      registerLeaderboardApi(app, {
        commanders,
        users,
        corps,
        limit: 1,
        identify: async () => ({ accountId: 'c', login: 'Echo' }),
      });
      const first = (await app.inject('/leaderboard')).json();
      expect(first.players.rows[0]).toMatchObject({
        name: 'Echo',
        rank: 1,
        change: 2,
        portrait: 12,
        emblemId: 'wolf',
      });
      expect(first.corps.me).toMatchObject({ name: 'Fleet', rank: 1, change: 1 });
      const filtered = (await app.inject('/leaderboard?q=Alp')).json();
      expect(filtered.players.rows).toEqual([{ name: 'Alpha', score: 40, rank: 2, change: -1 }]);
      expect((await app.inject('/leaderboard?q=Team')).json().corps.rows[0]).toMatchObject({
        rank: 2,
        change: -1,
      });
      await app.close();
      await db.capture(day + 1, snapshot);
      expect((await db.previous(day, 'players', ['a'])).size).toBe(0);
    } finally {
      await app.close();
      await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await pool.end();
    }
  },
);
