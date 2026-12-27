import type { Pool } from 'pg';
import type { BoardKind, ProfileAppearance } from '@void/protocol';

export const utcDay = () => Math.floor(Date.now() / 86_400_000);
export type RankedPlayer = { accountId: string; xp: number; rank: number; login: string };
export type CorpPlace = { corpId: string; rank: number };

/** The game DB owns the snapshots. Corporation ranks arrive through the public
 * summary of the corp service, never a cross-service SQL join. */
export class PostgresLeaderboard {
  constructor(private readonly pool: Pool) {}

  async search(query: string, limit: number): Promise<RankedPlayer[]> {
    // Rank before filtering. A literal substring, even for '_' and '%'.
    const { rows } = await this.pool.query<{
      account_id: string;
      xp: string;
      place: string;
      login: string;
    }>(
      `SELECT x.*, u.login FROM
        (SELECT account_id,xp,rank() OVER (ORDER BY xp DESC) AS place FROM (
          SELECT account_id,vd_profile_value('commander_xp',account_id,to_jsonb(xp))::bigint AS xp
          FROM commander_xp
        ) v WHERE xp IS NOT NULL) x
        JOIN users u ON u.id=x.account_id
        WHERE u.deletion_requested_at IS NULL AND strpos(lower(u.login),lower($1))>0
        ORDER BY (lower(u.login)=lower($1)) DESC, x.xp DESC,x.account_id LIMIT $2`,
      [query, limit],
    );
    return rows.map((r) => ({
      accountId: r.account_id,
      login: r.login,
      xp: Number(r.xp),
      rank: Number(r.place),
    }));
  }

  async portraits(ids: string[]) {
    const { rows } = await this.pool.query<{ account_id: string; appearance: ProfileAppearance }>(
      'SELECT account_id, appearance FROM player_profiles WHERE account_id=ANY($1::text[])',
      [ids],
    );
    return new Map(rows.map((r) => [r.account_id, r.appearance]));
  }

  async previous(day: number, board: BoardKind, ids: string[]) {
    const { rows } = await this.pool.query<{ entry_id: string; place: number }>(
      'SELECT entry_id,place FROM leaderboard_daily WHERE day=$1 AND board=$2 AND entry_id=ANY($3::text[])',
      [day - 7, board, ids],
    );
    return new Map(rows.map((r) => [r.entry_id, r.place]));
  }

  /** One atomic snapshot per board/day. The empty key marks a completed day
   * even on an empty board. Reboots must not backfill late entrants. */
  async capture(day: number, corps: () => Promise<CorpPlace[]>) {
    const { rows } = await this.pool.query<{ board: string }>(
      "SELECT board FROM leaderboard_daily WHERE day=$1 AND entry_id=''",
      [day],
    );
    const done = new Set(rows.map((r) => r.board));
    await this.pool.query('DELETE FROM leaderboard_daily WHERE day < $1', [day - 7]);
    if (!done.has('players'))
      await this.pool.query(
        `WITH claim AS (
         INSERT INTO leaderboard_daily VALUES ($1,'players','',0)
         ON CONFLICT DO NOTHING RETURNING day
       )
       INSERT INTO leaderboard_daily
       SELECT claim.day,'players',account_id,rank() OVER (ORDER BY xp DESC)
       FROM (
         SELECT account_id,vd_profile_value('commander_xp',account_id,to_jsonb(xp))::bigint AS xp
         FROM commander_xp
       ) v CROSS JOIN claim WHERE xp IS NOT NULL`,
        [day],
      );
    if (!done.has('corps')) {
      const places = await corps();
      await this.pool.query(
        `WITH claim AS (
           INSERT INTO leaderboard_daily VALUES ($1,'corps','',0)
           ON CONFLICT DO NOTHING RETURNING day
         )
         INSERT INTO leaderboard_daily
         SELECT claim.day,'corps',id,place FROM claim
         CROSS JOIN unnest($2::text[], $3::int[]) AS entries(id,place)`,
        [day, places.map((c) => c.corpId), places.map((c) => c.rank)],
      );
    }
  }
}
