import { MAX_CORP_BATCH } from '@void/protocol';
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { CorpArsenalProduction, type CorpArsenalProductionDeps } from './corpArsenalProduction';
import type { CorpArsenalApiDeps } from './corpArsenalApi';
import { slidingWindowIpLimiter } from './rateLimit';

const order = z
  .object({
    quantity: z.number().int().min(1).max(MAX_CORP_BATCH).optional(),
    quote: z.string().regex(/^[a-f0-9]{64}$/),
    requestId: z.string().regex(/^[A-Za-z0-9_-]{8,128}$/),
    recipeId: z.string().regex(/^[a-z][a-z0-9_]{0,79}$/),
  })
  .strict();

export function registerCorpArsenalProductionApi(
  app: FastifyInstance,
  deps: CorpArsenalProductionDeps,
  identify: CorpArsenalApiDeps['identify'],
): void {
  const service = new CorpArsenalProduction(deps);
  const limit = slidingWindowIpLimiter({
    now: Date.now,
    max: 30,
    windowMs: 60_000,
    maxIps: 10_000,
  });
  app.get<{ Params: { corpId: string } }>(
    '/corp-arsenal/:corpId/recipes',
    async (request, reply) => {
      reply.header('cache-control', 'no-store');
      const who = await identify(request);
      if (!who) return reply.code(401).send({ error: 'E_AUTH' });
      try {
        const view = await service.view(who.accountId, request.params.corpId);
        return view ?? reply.code(403).send({ error: 'E_FORBIDDEN' });
      } catch {
        return reply.code(503).send({ error: 'E_UNAVAILABLE' });
      }
    },
  );
  app.post<{ Params: { corpId: string } }>(
    '/corp-arsenal/:corpId/craft',
    { bodyLimit: 1024 },
    async (request, reply) => {
      reply.header('cache-control', 'no-store');
      if (limit(request.ip)) return reply.code(429).send({ error: 'E_RATE_LIMIT' });
      const who = await identify(request);
      if (!who) return reply.code(401).send({ error: 'E_AUTH' });
      const body = order.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: 'E_BAD_REQUEST' });
      try {
        const result = await service.craft(
          who.accountId,
          request.params.corpId,
          body.data.requestId,
          body.data.recipeId,
          body.data.quote,
          body.data.quantity,
        );
        if (result.ok) return result;
        const status =
          result.code === 'E_FORBIDDEN' ? 403 : result.code === 'E_CORP_RECIPE' ? 400 : 409;
        return reply.code(status).send({ error: result.code });
      } catch {
        return reply.code(503).send({ error: 'E_UNAVAILABLE' });
      }
    },
  );
}
