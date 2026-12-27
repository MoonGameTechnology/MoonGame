import { mergeHeroCopies } from '@void/protocol';
import { heroCollection, heroEntry, saveHero, scientistCollection, scientistThresholds } from './commanderCollection';
import { galacticHeroGrade, heroSkillLayout, isHeroCardId, validHeroPreset, type GameData } from '@void/shared-core';
import { metaEconomyFingerprint } from './metaEconomyIdentity';
import type { MetaEconomyStore } from './metaEconomyStore';
import type { HeroPresetStore } from './profileStore';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Identity } from './matchApi';
import type { ArsenalStore } from './store';

/**
 * ARS-5 — read-only arsenal HTTP API: the hub witryna needs the account's own
 * collection to render (grid + filters), which nothing exposed to the client
 * before now (ARS-1..4 were server/core-only). Session-gated like the corp/medal
 * APIs — the acting identity comes from the session, never a query param, so a
 * player can only ever read their own items.
 *
 *   GET /arsenal/me   my raw items (kind/form/grade/durability/origin — everything
 *                     the witryna needs; the coarse `PlayerArsenal` snapshot used by
 *                     the core build gate is a separate, narrower projection).
 */

export interface ArsenalApiDeps {
  economy?: MetaEconomyStore;
  store: ArsenalStore;
  presets?: { store: HeroPresetStore; data: GameData };
  identify(request: FastifyRequest): Promise<Identity | null>;
}

export function registerArsenalApi(app: FastifyInstance, deps: ArsenalApiDeps): void {
  const identified = async (
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<Identity | null> => {
    const who = await deps.identify(request);
    if (!who) void reply.code(401);
    return who;
  };

  const presets = deps.presets;
  if (presets) {
    const economy = deps.economy;
    if (economy) {
      app.get('/arsenal/scientists', async (req, reply) => {
        const who = await identified(req, reply);
        return who ? { shards: scientistCollection(await economy.read(who.accountId)), thresholds: scientistThresholds } : { error: 'E_AUTH' };
      });
      app.get('/arsenal/hero-stars', async (req, reply) => {
        const who = await identified(req, reply);
        return who ? heroCollection(await economy.read(who.accountId)) : { error: 'E_AUTH' };
      });
      app.post<{ Params: { hero: string }; Body: { from?: number } }>('/arsenal/hero-stars/:hero', async (req, reply) => {
        const who = await identified(req, reply);
        if (!who) return { error: 'E_AUTH' };
        const id = req.params.hero;
        const grade = galacticHeroGrade(id);
        if (!grade || !Number.isInteger(req.body?.from)) return reply.code(400).send({ error: 'E_BAD_PAYLOAD' });
        const ceiling = presets.data.heroGrades[grade]?.skillSlots ?? 1;
        const updated = await economy.transaction([who.accountId], async tx => {
          const account = tx.account(who.accountId);
          const next = mergeHeroCopies(heroEntry(account, id), req.body.from!, ceiling);
          if (!next) return null;
          const key = metaEconomyFingerprint([who.accountId, id, req.body.from]);
          await tx.saveReceipt('value:merge:' + key, key, { hero: id, from: req.body.from });
          saveHero(account, id, next);
          return heroCollection(account);
        }).catch((error: unknown) => {
          if (error instanceof Error && error.message === 'E_VALUE_UNVERIFIED') return undefined;
          throw error;
        });
        if (updated === undefined) return reply.code(503).send({ error: 'E_UNAVAILABLE' });
        return updated ?? reply.code(409).send({ error: 'E_HERO_STAR_UNAVAILABLE' });
      });
    }
    app.get('/arsenal/hero-skills', async (req, reply) => {
      const who = await identified(req, reply);
      return who ? await presets.store.heroPresets(who.accountId) : { error: 'E_AUTH' };
    });
    app.post<{ Params: { hero: string } }>('/arsenal/hero-skills/:hero', async (req, reply) => {
      const who = await identified(req, reply);
      if (!who) return { error: 'E_AUTH' };
      if (!validHeroPreset(req.params.hero, req.body, presets.data)) return reply.code(400).send({ error: 'E_BAD_PAYLOAD' });
      const { basePool, innate } = heroSkillLayout(req.params.hero, presets.data);
      const cards = req.body.map((id, slot) => ({ id, slot })).filter(({ id }) => id && !basePool.includes(id));
      if (cards.length) {
        const account = await economy?.read(who.accountId, 'match').catch(() => undefined);
        if (economy && !account) return reply.code(503).send({ error: 'E_UNAVAILABLE' });
        const stars = account ? heroEntry(account, req.params.hero).stars : 0;
        for (const { id, slot } of cards) {
          const rank = id === 'pursuit' ? account?.pursuitRank : isHeroCardId(id) ? account?.skillRanks?.[id] : undefined;
          if (!rank || rank < 1 || rank > 4 || !Number.isInteger(rank) || slot + Number(!!innate) >= stars)
            return reply.code(403).send({ error: 'E_SKILL_LOCKED' });
        }
      }
      await presets.store.saveHeroPreset(who.accountId, req.params.hero, req.body);
      return { ok: true };
    });
  }
  app.get('/arsenal/me', async (request, reply) => {
    const who = await identified(request, reply);
    if (!who) return { error: 'E_AUTH' as const };
    return { items: await deps.store.listOf(who.accountId) };
  });
}
