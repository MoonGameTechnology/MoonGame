/** Likes after a network match: who liked whom in which match, with the per-match limit and
 *  the pair cooldown enforced in one atomic step (owner 2026-12-02, `matchLikes.ts`). */
import type { Pool } from 'pg';

export interface MatchLike {
  matchId: string;
  /** Giver and receiver account ids. */
  from: string;
  to: string;
  at: number;
}
export type LikeOutcome = 'ok' | 'E_EXISTS' | 'E_LIMIT' | 'E_COOLDOWN';

export interface MatchLikeStore {
  /** Record one like unless the giver already liked this receiver in this match (`E_EXISTS`,
   *  a retry), already gave `perMatch` likes here (`E_LIMIT`), or liked this receiver in any
   *  match after `cooldownSince` (`E_COOLDOWN`). Atomic per giver. */
  give(like: MatchLike, perMatch: number, cooldownSince: number): Promise<LikeOutcome>;
  /** Receivers the giver liked in this match. */
  given(matchId: string, from: string): Promise<string[]>;
  /** Receivers the giver liked in any match after `since`, each with the latest such like. */
  recent(from: string, since: number): Promise<Array<{ to: string; at: number }>>;
  /** How many likes the account received in this match. */
  received(matchId: string, to: string): Promise<number>;
}

export class MemoryMatchLikeStore implements MatchLikeStore {
  private readonly rows: MatchLike[] = [];
  async give(like: MatchLike, perMatch: number, cooldownSince: number): Promise<LikeOutcome> {
    const mine = this.rows.filter((r) => r.matchId === like.matchId && r.from === like.from);
    if (mine.some((r) => r.to === like.to)) return 'E_EXISTS';
    if (mine.length >= perMatch) return 'E_LIMIT';
    if (this.rows.some((r) => r.from === like.from && r.to === like.to && r.at > cooldownSince))
      return 'E_COOLDOWN';
    this.rows.push({ ...like });
    return 'ok';
  }
  async given(matchId: string, from: string): Promise<string[]> {
    return this.rows.filter((r) => r.matchId === matchId && r.from === from).map((r) => r.to);
  }
  async recent(from: string, since: number): Promise<Array<{ to: string; at: number }>> {
    const latest = new Map<string, number>();
    for (const r of this.rows)
      if (r.from === from && r.at > since) latest.set(r.to, Math.max(r.at, latest.get(r.to) ?? r.at));
    return [...latest].map(([to, at]) => ({ to, at }));
  }
  async received(matchId: string, to: string): Promise<number> {
    return this.rows.filter((r) => r.matchId === matchId && r.to === to).length;
  }
}

export class PostgresMatchLikeStore implements MatchLikeStore {
  constructor(private readonly pool: Pool) {}
  async give(like: MatchLike, perMatch: number, cooldownSince: number): Promise<LikeOutcome> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // One giver at a time: the limit and the cooldown are read and written together.
      await client.query("SELECT pg_advisory_xact_lock(hashtext('match_likes:' || $1))", [
        like.from,
      ]);
      const { rows } = await client.query<{ to_id: string; at: string; match_id: string }>(
        'SELECT match_id, to_id, at FROM match_likes WHERE from_id = $1 AND (match_id = $2 OR (to_id = $3 AND at > $4))',
        [like.from, like.matchId, like.to, cooldownSince],
      );
      const here = rows.filter((r) => r.match_id === like.matchId);
      const outcome: LikeOutcome = here.some((r) => r.to_id === like.to)
        ? 'E_EXISTS'
        : here.length >= perMatch
          ? 'E_LIMIT'
          : rows.some((r) => r.to_id === like.to && Number(r.at) > cooldownSince)
            ? 'E_COOLDOWN'
            : 'ok';
      if (outcome === 'ok')
        await client.query(
          'INSERT INTO match_likes (match_id, from_id, to_id, at) VALUES ($1, $2, $3, $4)',
          [like.matchId, like.from, like.to, like.at],
        );
      await client.query('COMMIT');
      return outcome;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
  async given(matchId: string, from: string): Promise<string[]> {
    const r = await this.pool.query<{ to_id: string }>(
      'SELECT to_id FROM match_likes WHERE match_id = $1 AND from_id = $2',
      [matchId, from],
    );
    return r.rows.map((row) => row.to_id);
  }
  async recent(from: string, since: number): Promise<Array<{ to: string; at: number }>> {
    const r = await this.pool.query<{ to_id: string; at: string }>(
      'SELECT to_id, max(at) AS at FROM match_likes WHERE from_id = $1 AND at > $2 GROUP BY to_id',
      [from, since],
    );
    return r.rows.map((row) => ({ to: row.to_id, at: Number(row.at) }));
  }
  async received(matchId: string, to: string): Promise<number> {
    const r = await this.pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM match_likes WHERE match_id = $1 AND to_id = $2',
      [matchId, to],
    );
    return r.rows[0]?.n ?? 0;
  }
}
