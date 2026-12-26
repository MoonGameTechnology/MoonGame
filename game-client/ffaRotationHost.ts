import type { Pool } from 'pg';
import { playablePlayerIds } from '../packages/shared-core/src/state/playableSeats';
import {
  sweepFfaRotation,
  type RotationHost,
} from '../packages/server/src/ffaRotation';
import type { MatchRegistry } from '../packages/server/src/matchRegistry';
import type { MatchRoom } from '../packages/server/src/matchRoom';

interface Host {
  id: string;
  room: MatchRoom;
  clearTimers(): void;
  flush(): Promise<void>;
  fillClosedSeat(): Promise<void>;
}

export async function startFfaRotation(
  pool: Pool | null,
  registry: MatchRegistry,
  hosted: Host[],
  create: RotationHost['create'],
  automatic: boolean,
  startSeries = false,
) {
  let active: Promise<void> | undefined;
  let stopped = false;
  const byId = (id: string) => hosted.find((h) => h.id === id);
  const api: RotationHost = {
    create,
    room(id) {
      const room = byId(id)?.room;
      if (!room) return undefined;
      if (
        [4, 8, 12].includes(room.clockScale) &&
        !room.state.modeId &&
        (room.state.mapId === 'ffa-14' || room.state.mapId === 'ffa-20' || room.state.mapId === 'ffa-50')
      )
        registry.useRotationWindow(id);
      const seats = playablePlayerIds(room.state);
      return {
        mapId: room.state.mapId,
        modeId: room.state.modeId,
        scale: room.clockScale,
        explore: room.state.match.darkFog === true,
        capacity: seats.length,
        entryOpen: registry.entryOpen(id),
        ended: room.state.match.status === 'ended',
        peers: room.peerCount,
        claimed: seats.filter(
          (key) =>
            room.state.players[key]!.seated || room.state.players[key]!.claimedAt !== undefined,
        ),
      };
    },
    async flush(id) {
      const h = byId(id);
      if (!h) throw Error('E_ROTATION_HOST');
      await h.flush();
    },
    async fill(id) {
      await byId(id)?.fillClosedSeat();
    },
    async stopAndFlush(id) {
      const h = byId(id);
      if (!h) throw Error('E_ROTATION_HOST');
      h.clearTimers();
      await h.flush();
    },
    forget(id) {
      const i = hosted.findIndex((h) => h.id === id);
      if (i < 0) return;
      registry.discardClosed(hosted[i]!.room);
      hosted.splice(i, 1);
    },
  };
  const tick = () => {
    if (!pool || stopped || active) return;
    active = sweepFfaRotation(pool, api, startSeries)
      .catch(() => console.error('FFA rotation unavailable'))
      .finally(() => {
        active = undefined;
      });
  };
  if (pool) {
    // Restore the join gate before the socket starts accepting connections.
    const { rows } = await pool.query<{ match_id: string }>(
      "SELECT match_id FROM ffa_rotation WHERE phase IN ('live','closing','pending')",
    );
    for (const row of rows) api.room(row.match_id);
  }
  // Pausing creation must preserve the real-time join deadline on restored rooms.
  const timer = pool && automatic ? setInterval(tick, 15_000).unref() : undefined;
  return async () => {
    stopped = true;
    clearInterval(timer);
    await active;
  };
}
