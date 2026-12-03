import type { FastifyInstance } from 'fastify';
import type { Identity, MatchApiDeps } from './matchApi';

/** The read-only capability and POST /matches use the same live policy. */
export async function matchCreationPermitted(
  identity: Identity | null,
  policy: MatchApiDeps['canCreate'],
): Promise<boolean> {
  return policy ? identity !== null && await policy(identity) === true : true;
}

export function registerMatchCapabilitiesApi(
  app: FastifyInstance,
  deps: Pick<MatchApiDeps, 'identify' | 'canCreate' | 'createMatch' | 'settings' | 'privateRooms' | 'pressEnabled'>,
): void {
  app.get('/matches/capabilities', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    try {
      const identity = deps.identify ? await deps.identify(request) : null;
      if (deps.identify && !identity)
        return reply.code(401).send({ error: 'E_AUTH' });
      const organizer = !!deps.createMatch && await matchCreationPermitted(identity, deps.canCreate);
      const privateRooms = !!identity && !!deps.createMatch && !!(await deps.privateRooms?.entitled(identity.accountId));
      const allowPress = deps.pressEnabled && !!identity && !!deps.canCreate && organizer;
      const canCreate = organizer || privateRooms;
      const settings = { ...deps.settings, ...(privateRooms ? { privateRooms, privateOnly: !organizer } : {}),
        ...(identity && deps.canCreate && organizer ? { preparation: true } : {}),
        ...(allowPress ? { allowPress: true } : {}) };
      return { canCreate, ...(deps.pressEnabled && identity?.press ? { canObserve: true } : {}),
        ...(canCreate && Object.keys(settings).length ? { settings } : {}) };
    } catch {
      return reply.code(503).send({ error: 'E_UNAVAILABLE' });
    }
  });
}
