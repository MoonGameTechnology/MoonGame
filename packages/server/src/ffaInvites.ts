import type { Pool } from 'pg';
import type { MatchSummary } from '@void/protocol';

interface Candidate {
  match_id: string;
  map_id: 'ffa-14' | 'ffa-20';
  speed: number;
  explore: boolean;
  generation: number;
}

// Only curated text and typed match settings leave the server. Never include a
// player-supplied title, nickname or the contents of the public lobby response.
export function invitation(row: Candidate) {
  const { match_id: id, map_id: map, speed, explore, generation } = row;
  // With alternating launches, the first 15 rooms of each size use disjoint hooks.
  const offset = map === 'ffa-14' ? 0 : explore ? 7 : 8;
  const index = (Math.floor((generation - 1) / 2) + offset) % 15;
  const template = explore ? 'ffa.invite.explore' : 'ffa.invite.charted';
  return { id, map, speed, template, hook: template + '-' + (index + 1) };
}

// A claim is durable BEFORE contacting Buffer. An ambiguous timeout needs
// reconciliation with the channel, never an automatic second share.
export async function nextInvite(pool: Pool, available: MatchSummary[], claim: boolean) {
  const rows = await pool.query<Candidate>(
    `SELECT r.match_id,r.map_id,r.speed,r.explore,r.generation
      FROM ffa_rotation r JOIN matches m ON m.id=r.match_id
      WHERE r.map_id IN ('ffa-14','ffa-20') AND r.phase='live'
        AND r.opened_at IS NOT NULL AND r.x_claimed_at IS NULL
        AND m.status='ongoing' AND m.creator_account_id IS NULL
        AND m.state->>'modeId' IS NULL AND m.state->>'mapId'=r.map_id
        AND (m.clock->>'timeScale')::numeric=r.speed
        AND COALESCE((m.state->'match'->>'darkFog')::boolean,false)=r.explore
        AND NOT EXISTS (SELECT 1 FROM ffa_rotation n WHERE n.map_id=r.map_id AND n.generation>r.generation)
      ORDER BY r.opened_at, r.match_id`,
  );
  for (const row of rows.rows) {
    const capacity = Number(row.map_id.slice(4));
    if (
      !available.some(
        (m) =>
          m.matchId === row.match_id &&
          m.mapId === row.map_id &&
          m.status === 'ongoing' &&
          m.entryOpen === true &&
          m.entryClosesInMs > 60_000 &&
          m.players.capacity === capacity &&
          m.players.seated < capacity &&
          !m.modeId &&
          !!m.rules.darkFog === row.explore &&
          m.rules.timeScale === row.speed,
      )
    )
      continue;
    const post = invitation(row);
    if (!claim) return post;
    const result = await pool.query(
      `UPDATE ffa_rotation r SET x_claimed_at=now()
       WHERE match_id=$1 AND phase='live' AND x_claimed_at IS NULL
         AND EXISTS (SELECT 1 FROM matches WHERE id=$1 AND status='ongoing')
         AND (SELECT count(*) FROM seats WHERE room=$1) < $2
         AND NOT EXISTS (SELECT 1 FROM ffa_rotation n WHERE n.map_id=r.map_id AND n.generation>r.generation)`,
      [row.match_id, capacity],
    );
    if (result.rowCount === 1) return post;
  }
  return null;
}

export async function confirmInvite(pool: Pool, id: string, postId: string) {
  if (!/^[0-9]{8}$/.test(id) || !/^[a-zA-Z0-9_-]{1,128}$/.test(postId)) throw Error('E_INVITE_ID');
  const result = await pool.query(
    `UPDATE ffa_rotation SET x_post_id=$2 WHERE match_id=$1 AND x_claimed_at IS NOT NULL
       AND (x_post_id IS NULL OR x_post_id=$2)`,
    [id, postId],
  );
  if (result.rowCount !== 1) throw Error('E_INVITE_CLAIM');
}
