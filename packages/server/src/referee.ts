import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { RefereeAction } from '@void/protocol';
import type { Identity } from './matchApi';
import type { RoomRegistry } from './roomRegistry';
import type { AccountStore, MatchStore } from './store';
import { pressFrame } from './pressMatches';
import { slidingWindowIpLimiter } from './rateLimit';

export function tournamentAssignments(value = '') {
  const judges = new Map<string, Set<string>>();
  const matches = new Set<string>();
  for (const pair of value.split(',')) {
    const valid = /^([a-zA-Z0-9_-]{1,80}):([a-f0-9-]{36})$/.exec(pair.trim());
    if (!valid) continue;
    const match = valid[1]!, account = valid[2]!;
    if (!judges.has(account)) judges.set(account, new Set());
    judges.get(account)!.add(match);
    matches.add(match);
  }
  return { matches, forAccount: (id: string) => [...(judges.get(id) ?? [])] };
}

interface Services {
  identify(request: FastifyRequest): Promise<Identity | null>;
  accounts: AccountStore;
  rooms: Pick<RoomRegistry, 'resolve' | 'retain' | 'release'>;
  store: MatchStore;
}

const sanctions = new Set(['warn', 'mute', 'exclude', 'restore', 'dismiss']);
export function registerReferee(app: FastifyInstance, deps: Services) {
  const { rooms, accounts, store } = deps;
  const limited = slidingWindowIpLimiter({ now: Date.now, max: 20, windowMs: 60000 });
  app.get('/referee', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const who = await deps.identify(request);
    if (!who?.officiates?.length) return reply.code(403).send({ error: 'E_FORBIDDEN' });
    const matches = (await store.ongoingMatchListings!()).filter(m => who.officiates!.includes(m.matchId));
    return { matches };
  });
  app.route<{ Params: { id: string }; Querystring: { map?: string } }>({
    method: ['GET', 'POST'], url: '/referee/:id', bodyLimit: 4096,
    async handler(request, reply) {
      reply.header('Cache-Control', 'no-store');
      const who = await deps.identify(request);
      const { id } = request.params;
      if (!who?.officiates?.includes(id) || await accounts.seatOf(id, who.login))
        return reply.code(403).send({ error: 'E_FORBIDDEN' });
      const room = await rooms.resolve?.(id);
      if (!room) return reply.code(404).send({ error: 'E_NO_MATCH' });
      rooms.retain?.(id);
      try {
        const roster = await accounts.seatedNicks(id);
        const log = room.clockSnapshot?.referee ?? [];
        if (request.method === 'GET') {
          const names = new Map(roster.map(s => [s.playerId, s.nick]));
          return { ...pressFrame(room, names, request.query.map === '1'), referee: log,
            seats: roster.map(s => ({ ...s, tenure: room.state.players[s.playerId]?.claimedAt })) };
        }
        if (limited(who.accountId)) return reply.code(429).send({ error: 'E_RATE_LIMIT' });
        const { action, seat, nick, reason, revision, incident, tenure } = (request.body ?? {}) as Record<string, unknown>;
        if (typeof action !== 'string' || typeof reason !== 'string' || !reason.trim() || reason.length > 200 ||
          typeof revision !== 'number' || !Number.isSafeInteger(revision) ||
          (incident !== undefined && (typeof incident !== 'number' || !Number.isSafeInteger(incident) || incident < 0)) ||
          (action === 'dismiss' && incident === undefined) ||
          (!sanctions.has(action) && !['pause', 'resume'].includes(action)))
          return reply.code(400).send({ error: 'E_BAD_PAYLOAD' });
        const target = roster.find(s => s.playerId === seat && s.nick === nick);
        if (sanctions.has(action) && (!target || room.state.players[target.playerId]?.claimedAt !== tenure))
          return reply.code(409).send({ error: 'E_ROSTER_CHANGED' });
        const ok = await room.referee({
          action: action as RefereeAction, actor: who.login, reason: reason.trim(),
          ...(sanctions.has(action) && target ? { seat: target.playerId, nick: target.nick,
            tenure: room.state.players[target.playerId]?.claimedAt, incident } : {}),
        }, revision, snapshot => store.save(snapshot));
        return ok ? { ok } : reply.code(409).send({ error: 'E_REFEREE_CONFLICT' });
      } finally { rooms.release?.(id); }
    },
  });
}
