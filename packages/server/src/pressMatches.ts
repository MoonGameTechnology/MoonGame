import type { FastifyInstance, FastifyRequest } from 'fastify';
import { fleetPositionAt, laneRoad } from '@void/shared-core';
import type { PressFrame, PressMap } from '@void/protocol';
import type { Identity } from './matchApi';
import type { MatchRoom } from './matchRoom';
import type { AccountStore, MatchStore, UserStore } from './store';
import type { RoomRegistry } from './roomRegistry';
import { publicSeatNicks } from './publicSeatNicks';
import type { BotRosterStore } from './botRoster';

type Listing = { matchId: string; name?: string };
interface PressAccess {
  identify(request: FastifyRequest): Promise<Identity | null>;
  listings(id?: string): Promise<Listing[]>;
  resolve(id: string): Promise<MatchRoom | undefined>;
  retain?(id: string): void;
  release?(id: string): void;
  names(id: string): Promise<Map<string, string | null>>;
}

/** Never joins a seat or attaches a game-action socket. Only the displayed fields leave the room. */
export function pressFrame(
  room: MatchRoom,
  names: Map<string, string | null> | null,
  withMap: boolean,
): PressFrame {
  const state = room.state;
  const time = room.clockSnapshot?.gameTime ?? state.time;
  const planets = Object.values(state.planets);
  const map: PressMap | undefined = withMap
    ? {
        mapId: state.mapId ?? '',
        nodes: planets.map((p) => ({
          id: p.id,
          kind: p.kind ?? 'planet',
          x: p.position.x,
          y: p.position.y,
        })),
        lanes: planets.flatMap((p) =>
          (p.links ?? []).filter((id) => id > p.id).map((id) => laneRoad(state, p.id, id) ?? []),
        ),
      }
    : undefined;
  return {
    time,
    startedAt: state.startedAt ?? 0,
    status: state.match.status,
    winner: state.match.winner,
    running: room.isClockRunning,
    ...(room.pauseReason ? { pauseReason: room.pauseReason } : {}),
    ...(room.preparationRemainingMs > 0 ? { preparationRemainingMs: room.preparationRemainingMs } : {}),
    ...(map ? { map } : {}),
    players: Object.values(state.players).map((p) => ({
      id: p.id,
      ...(names ? { name: names.get(p.id) ?? p.id } : {}),
      score: state.match.scores[p.id]?.total ?? 0,
    })),
    owners: Object.fromEntries(planets.map((p) => [p.id, p.owner])),
    fleets: Object.values(state.fleets).flatMap((f) => {
      const pos = fleetPositionAt(state, f, time);
      return pos
        ? [
            {
              id: f.id,
              owner: f.owner,
              x: pos.x,
              y: pos.y,
              units: f.units.reduce((n, u) => n + u.count, 0),
            },
          ]
        : [];
    }),
    battles: Object.values(state.battles).map((b) => ({
      location: b.location,
      phase: b.phase,
      round: b.round,
    })),
  };
}

export function registerPressMatches(app: FastifyInstance, deps: PressAccess): void {
  app.register(async (scope) => {
    scope.addHook('preHandler', async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store');
      const who = await deps.identify(request);
      if (!who) return reply.code(401).send({ error: 'E_AUTH' });
      if (who.press !== true) return reply.code(403).send({ error: 'E_FORBIDDEN' });
    });
    scope.get('/matches/press', async () => ({ matches: await deps.listings() }));
    scope.get<{ Params: { id: string }; Querystring: { map?: string; names?: string } }>(
      '/matches/press/:id',
      async (request, reply) => {
        const { id } = request.params;
        const [allowed] = await deps.listings(id);
        const room = allowed?.matchId === id ? await deps.resolve(id) : undefined;
        if (!room) return reply.code(404).send({ error: 'E_NO_MATCH' });
        deps.retain?.(id);
        try {
          const map = request.query.map === '1';
          const names = map || request.query.names === '1' ? await deps.names(id) : null;
          return pressFrame(room, names, map);
        } finally {
          deps.release?.(id);
        }
      },
    );
  });
}

export function mountPressMatches(
  app: FastifyInstance,
  identify: PressAccess['identify'],
  deps: {
    matches: MatchStore;
    rooms: Pick<RoomRegistry, 'get' | 'resolve' | 'retain' | 'release'>;
    accounts: AccountStore;
    users: UserStore;
    bots: BotRosterStore;
  },
): void {
  const { rooms } = deps;
  registerPressMatches(app, {
    identify,
    listings: (id) => deps.matches.pressMatchListings?.(id) ?? Promise.resolve([]),
    resolve: (id) => (rooms.resolve ? rooms.resolve(id) : Promise.resolve(rooms.get(id))),
    retain: (id) => rooms.retain?.(id),
    release: (id) => rooms.release?.(id),
    names: (id) => publicSeatNicks(deps.accounts, deps.users, id, deps.bots),
  });
}
