import { allowsRosterBots } from '@void/protocol';
import type { Pool, PoolClient } from 'pg';
import { freeMatchId } from './matchId';

export type RotationMap = 'ffa-20' | 'ffa-50';

/** Enrollment is written by the rotation before creation and survives restart. */
export async function rotationAllowsBotArrivals(
  pool: Pick<Pool, 'query'> | null,
  matchId: string,
  mapId: string | undefined,
  locallySeeded = false,
): Promise<boolean> {
  if (!allowsRosterBots(mapId)) return false;
  if (!pool) return locallySeeded;
  const { rowCount } = await pool.query(
    "SELECT 1 FROM ffa_rotation WHERE match_id=$1 AND map_id=$2 AND phase IN ('pending','live')",
    [matchId, mapId],
  );
  return rowCount === 1;
}

type Phase = 'pending' | 'live' | 'closing' | 'purged' | 'ended';
interface Generation {
  match_id: string;
  generation: number;
  phase: Phase;
  status: string | null;
  latest: boolean;
}
export interface RotationRoom {
  mapId?: string;
  modeId?: string;
  scale: number;
  capacity: number;
  entryOpen: boolean;
  ended: boolean;
  peers: number;
  // A claim without a corresponding durable seat is ambiguous. Keep the world.
  claimed: string[];
}
export interface RotationHost {
  room(id: string): RotationRoom | undefined;
  create(id: string, map: RotationMap): Promise<void>;
  flush(id: string): Promise<void>;
  fill(id: string): Promise<void>;
  stopAndFlush(id: string): Promise<void>;
  forget(id: string): void;
}
const seatsSql = `SELECT s.player_id, EXISTS (
  SELECT 1 FROM bot_roster_assignments a JOIN bot_roster_identities b ON b.id=a.bot_id
  WHERE a.active AND a.match_id=s.room AND a.player_id=s.player_id AND b.login=s.nick
) AS bot FROM seats s WHERE s.room=$1`;

async function seats(client: PoolClient, id: string) {
  return (await client.query<{ player_id: string; bot: boolean }>(seatsSql, [id])).rows;
}

async function transaction<T>(client: PoolClient, action: () => Promise<T>): Promise<T> {
  await client.query('BEGIN');
  try {
    const value = await action();
    await client.query('COMMIT');
    return value;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

async function reserveNext(client: PoolClient, map: RotationMap, generation: number) {
  const id = await freeMatchId(
    async (candidate) =>
      !!(
        await client.query(
          'SELECT 1 FROM matches WHERE id=$1 UNION ALL SELECT 1 FROM ffa_rotation WHERE match_id=$1',
          [candidate],
        )
      ).rowCount,
  );
  await client.query(
    `INSERT INTO ffa_rotation(map_id,generation,match_id,phase) VALUES($1,$2,$3,'pending')
    ON CONFLICT(map_id,generation) DO NOTHING`,
    [map, generation + 1, id],
  );
}

function botsOnly(room: RotationRoom, bound: { player_id: string; bot: boolean }[]) {
  return (
    !room.entryOpen &&
    !room.ended &&
    !room.peers &&
    bound.every((seat) => seat.bot) &&
    room.claimed.every((id) => bound.some((seat) => seat.player_id === id))
  );
}

async function purgeClosed(client: PoolClient, host: RotationHost, map: RotationMap, id: string) {
  if (host.room(id)) await host.stopAndFlush(id);
  await transaction(client, async () => {
    await client.query('SELECT pg_advisory_xact_lock(144731,100)'); // shared with the permanent bot roster
    const bound = await seats(client, id);
    const room = host.room(id);
    if (room?.ended) return;
    if (bound.some((seat) => !seat.bot) || (room && !botsOnly(room, bound)))
      throw Error('E_ROTATION_CLAIM');
    // Also check the last durable snapshot. A retry may have detached the host
    // before losing the COMMIT response. The closing fence excludes new claims.
    const removed = await client.query(
      `DELETE FROM matches m WHERE id=$1 AND status='ongoing'
      AND state->>'mapId'=$2 AND state->>'modeId' IS NULL AND (clock->>'timeScale')::numeric=12
      AND NOT EXISTS (SELECT 1 FROM jsonb_each(m.state->'players') p
        WHERE COALESCE(p.value->>'npc','false')='false'
        AND (p.value ? 'claimedAt' OR p.value->>'seated'='true')
        AND NOT EXISTS (SELECT 1 FROM seats s WHERE s.room=m.id AND s.player_id=p.key))`,
      [id, map],
    );
    if (!removed.rowCount) throw Error('E_ROTATION_REMOVE');
    await client.query('DELETE FROM receipts WHERE match_id=$1', [id]);
    await client.query('DELETE FROM seats WHERE room=$1', [id]);
    await client.query(
      'UPDATE bot_roster_assignments SET active=false WHERE match_id=$1 AND active',
      [id],
    );
    await client.query(
      "UPDATE bot_roster_matches SET status='abandoned' WHERE match_id=$1 AND status='active'",
      [id],
    );
    await client.query("UPDATE ffa_rotation SET phase='purged' WHERE match_id=$1", [id]);
    if (room) host.forget(id); // quiesced host cannot recreate a deleted snapshot on shutdown
  });
}

async function beginClosing(client: PoolClient, host: RotationHost, id: string) {
  return transaction(client, async () => {
    await client.query('SELECT 1 FROM ffa_rotation WHERE match_id=$1 FOR UPDATE', [id]);
    const room = host.room(id);
    if (!room || !botsOnly(room, await seats(client, id))) return false;
    await client.query("UPDATE ffa_rotation SET phase='closing' WHERE match_id=$1", [id]);
    return true;
  });
}

async function materialize(client: PoolClient, host: RotationHost, map: RotationMap, id: string) {
  const snapshot = await client.query('SELECT status FROM matches WHERE id=$1', [id]);
  if (!snapshot.rowCount) {
    if (host.room(id)) await host.flush(id);
    else await host.create(id, map);
  }
  const room = host.room(id);
  if (room && !valid(room, map)) throw Error('E_ROTATION_MAP');
  await client.query(
    `UPDATE ffa_rotation SET phase='live' WHERE match_id=$1 AND phase='pending'
    AND EXISTS (SELECT 1 FROM matches WHERE id=$1 AND state->>'mapId'=$2
      AND (clock->>'timeScale')::numeric=12 AND state->>'modeId' IS NULL)`,
    [id, map],
  );
}

async function visit(client: PoolClient, host: RotationHost, map: RotationMap, gen: Generation) {
  const id = gen.match_id;
  const room = host.room(id);
  if (room && !valid(room, map)) throw Error('E_ROTATION_MAP');
  if (room?.ended || gen.status === 'ended' || gen.phase === 'ended' || gen.phase === 'purged') {
    if (gen.status === 'ended')
      await client.query("UPDATE ffa_rotation SET phase='ended' WHERE match_id=$1", [id]);
    if (gen.latest) await reserveNext(client, map, gen.generation);
    return;
  }
  if (gen.phase === 'closing') return purgeClosed(client, host, map, id);
  if (!room) return;
  const bound = await seats(client, id);
  if (gen.latest && (!room.entryOpen || bound.length >= room.capacity))
    await reserveNext(client, map, gen.generation);
  if (room.entryOpen) return;
  if (botsOnly(room, bound) && (await beginClosing(client, host, id)))
    await purgeClosed(client, host, map, id);
  else if (bound.some((seat) => !seat.bot) && bound.length < room.capacity) await host.fill(id);
}

function valid(room: RotationRoom, map: RotationMap): boolean {
  return (
    !room.modeId &&
    room.mapId === map &&
    room.scale === 12 &&
    room.capacity === (map === 'ffa-20' ? 20 : 50)
  );
}

function logDeferred(map: RotationMap, id: string, error: unknown) {
  const code =
    error instanceof Error && /^E_[A-Z_]+$/.test(error.message) ? error.message : 'unavailable';
  console.error('FFA rotation deferred', map, id, code);
}

/** Only explicitly enrolled series are managed. One slow host pass never overlaps itself. */
export async function sweepFfaRotation(pool: Pool, host: RotationHost): Promise<void> {
  const client = await pool.connect();
  let broken = false;
  try {
    for (const map of ['ffa-20', 'ffa-50'] as const) {
      const key = 'averion-rotation:' + map;
      const lock = await client.query<{ held: boolean }>(
        'SELECT pg_try_advisory_lock(hashtext($1)) AS held',
        [key],
      );
      if (!lock.rows[0]?.held) continue;
      try {
        const { rows } = await client.query<Generation>(
          `WITH current AS (
            SELECT max(generation) AS gen FROM ffa_rotation WHERE map_id=$1)
          SELECT r.*,r.generation=current.gen AS latest,m.status FROM ffa_rotation r CROSS JOIN current
          LEFT JOIN matches m ON m.id=r.match_id
          WHERE r.map_id=$1 AND (r.phase IN ('live','closing') OR (r.generation=current.gen AND r.phase <> 'pending'))
          ORDER BY r.generation DESC`,
          [map],
        );
        for (const gen of rows) {
          try {
            await visit(client, host, map, gen);
          } catch (error) {
            logDeferred(map, gen.match_id, error);
          }
        }
        const pending = await client.query<{ match_id: string }>(
          "SELECT match_id FROM ffa_rotation WHERE map_id=$1 AND phase='pending'",
          [map],
        );
        for (const row of pending.rows) await materialize(client, host, map, row.match_id);
      } catch (error) {
        logDeferred(map, '', error);
      } finally {
        await client.query('SELECT pg_advisory_unlock(hashtext($1))', [key]);
      }
    }
  } catch (error) {
    broken = true;
    throw error;
  } finally {
    client.release(broken);
  }
}
