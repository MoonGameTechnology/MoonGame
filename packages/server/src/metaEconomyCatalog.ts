import { scientistThresholds } from './commanderCollection';
import { readFileSync } from 'node:fs';
import { matchRewardPolicySchema } from './matchRewardPolicy';
import { z } from 'zod';
import type { GameData } from '@void/shared-core';
import { wheelUniversalId, wheelCurrencies, WHEEL_ODDS_BASE, wheelSpeedId, wheelResourceId, CORP_BACKDROP_STANDARD, CORP_STYLE_STANDARD, PROFILE_MEDALS } from '@void/protocol';

const resourceUnits = z.number().int().safe().min(100).multipleOf(100);
const id = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,79}$/)
  .refine((value) => !['constructor', 'prototype', '__proto__'].includes(value));
const amount = z.number().int().min(1).max(1_000_000);
const quantities = z.record(id, amount).refine((v) => Object.keys(v).length > 0);
const grant = z
  .object({
    labelKey: z.string().min(1),
    materials: quantities.optional(),
    module: id.optional(),
    choices: z.array(id).min(1).optional(),
    cosmetic: id.optional(),
    goalMaterials: z.boolean().optional(),
    /** Warrants ⌖ to the auction wallet (season track, 2026-11-26). */
    warrants: amount.optional(),
    /** A degree of the season medal (3 = III, mid-season; 1 = I, the whole season with the
     *  pass): it pays as a profile medal of that degree, once per account. */
    medal: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
  })
  .strict();

const storeOffer = z
  .object({
    category: z.enum(['premium', 'modules', 'materials', 'styles']),
    /** Fixed Sovereign price; module offers take theirs from `modulePrices` instead. */
    price: amount.optional(),
    addon: z.enum(['founder', 'matchHost']).optional(),
    premiumDays: z.number().int().min(1).max(366).optional(),
    premiumSeason: id.optional(),
    modules: z.array(id).min(1).max(20).optional(),
    discountPercent: z.number().int().min(1).max(90).optional(),
    materials: quantities.optional(),
    /** A corporation base style: the head buys it for the whole corporation (`buyCorpStyle`). */
    corpStyle: id.optional(),
    /** A corporation backdrop (CORP-15): bought and applied like a base style. */
    corpBackdrop: id.optional(),
    /** Lifetime purchases per account. */
    limit: z.number().int().min(1).max(100).optional(),
  })
  .strict();

/** What one degree of a profile medal pays, once per account. */
const medalPay = z
  .object({
    sovereigns: z.number().int().min(0).max(1_000_000),
    warrants: z.number().int().min(0).max(1_000_000),
    xp: z.number().int().min(0).max(1_000_000),
  })
  .strict();

const schema = z
  .object({
    version: z.string().min(1),
    finalMatch: matchRewardPolicySchema.optional(),
    materials: z.record(
      id,
      z
        .object({
          nameKey: z.string().min(1),
          purpose: z.enum(['corporation', 'card']).optional(),
          /** A card (TEC-5): speeds a queue up or buys a resource for `hours` of the match's
           *  reference hour, from the same budget K as ◆ (`docs/time-economy-roadmap.md`). */
          card: z
            .object({ kind: z.enum(['speedup', 'resources']), hours: z.number().positive().max(24), units: resourceUnits.optional(), resource: id.optional() })
            .strict()
            .optional(),
        })
        .strict()
        .refine((m) => (m.purpose === 'card') === (m.card !== undefined)),
    ),
    recipes: z.record(
      id,
      z
        .object({
          defId: id,
          ingredients: quantities,
          salvage: quantities,
        })
        .strict(),
    ),
    rewards: z
      .object({
        materials: quantities,
        corporationMaterials: z.record(id, amount).default({}),
        /** Earned cards for a UTC day with the account's own orders in a match (TEC-7). */
        activeDayCards: z.record(id, amount).default({}),
        stageFractions: z.array(z.number().gt(0).lt(1)).min(1).max(10),
        resultBonuses: z.array(
          z.object({ maxPlace: amount, percent: z.number().int().min(0).max(50) }).strict(),
        ),
        seasonXp: amount,
        warrants: amount,
        dailyWarrants: amount,
        participation: z
          .object({
            reconPerPoint: amount,
            logisticsPerPoint: amount,
            defensePerPoint: amount,
            objectivesPerPoint: amount,
            stagePoints: z.array(amount).min(1).max(10),
            // Presence: distinct game days with the player's own orders for each stage,
            // and the closing share of their tenure that must hold one for the final.
            stageDays: z.array(z.number().int().min(0).max(100)).min(1).max(10),
            finalPresence: z.number().gt(0).max(1),
          })
          .strict(),
      })
      .strict(),
    market: z
      .object({
        minimumAccountXp: z.number().int().nonnegative(),
        /** Полка продавца: мест сразу и опыт аккаунта, с которым открывается ещё по месту.
         *  Порог — опыт, а не уровень: формула уровня живёт у клиента
         *  (`decisions/playerCareer.ts`), сервер сравнивает с тем же `xpOf`, что и `minimumAccountXp`. */
        shelf: z
          .object({
            base: z.number().int().min(1).max(50),
            unlockXp: z.array(z.number().int().nonnegative()).max(20),
          })
          .strict()
          .optional(),
        /** Аукцион спрятан (резолюция владельца 2026-12-09): торговля закрыта, выставленное
         *  возвращено владельцам. Клиент читает тот же флаг и прячет входы. Нет поля — открыт. */
        closed: z.boolean().optional(),
      })
      .strict(),
    /** Likes after a network match (owner 2026-12-02): Sovereigns to the GIVER per accepted
     *  like, once per like. Absent in archived catalogs = nothing. */
    likes: z.object({ giverSovereigns: amount }).strict().optional(),
    /** Academy act X (ONB-28): the blueprints and scientists offered once, one of each. */
    graduation: z
      .object({ modules: z.array(id).min(2).max(3), scientists: z.array(id).length(2) })
      .strict()
      .optional(),
    /** Profile medal rewards by degree (3 = class III, the first goal). */
    medals: z
      .object({
        contributionIII: medalPay.optional(),
        academyAct: medalPay.optional(), // Archived catalogs predate the separate act reward.
        grades: z.object({ '1': medalPay, '2': medalPay, '3': medalPay }).strict(),
        /** Medals earned without playing a match (registration, the on-device tutorial):
         *  Warrants and XP there would let a fresh alt account farm the market gate. */
        sovereignsOnly: z.array(id).max(20),
      })
      .strict(),
    seasons: z
      .array(
        z
          .object({
            id,
            nameKey: z.string().min(1),
            startsAt: z.number().int().nonnegative(),
            durationDays: amount,
            levels: amount,
            xpPerLevel: amount,
            /** Season XP for each UTC day the account gives its own orders in a match. */
            dailyXp: amount.optional(),
            milestones: z.array(z.object({ level: amount, free: grant, premium: grant }).strict()),
            /** Past the last level: every `xp` of season XP is one more `reward` (a supply
             *  crate), so the XP of a finished track is not lost. */
            overflow: z.object({ xp: amount, reward: grant }).strict().optional(),
            contracts: z.array(
              z
                .object({
                  id,
                  week: z.number().int().min(1).max(52),
                  metric: z.enum(['matches', 'recon', 'logistics', 'defense', 'objectives']),
                  target: amount,
                  xp: amount,
                })
                .strict(),
            ),
          })
          .strict(),
      )
      .min(1),
    store: z
      .object({
        cardWheel: z.object({
          price: amount,
          universal: z.boolean().optional(),
          currencyPrizes: z.array(z.object({ amount, basisPoints: amount.max(WHEEL_ODDS_BASE) }).strict()).min(1).max(10).optional(),
          tiers: z.array(z.object({ minutes: amount.max(1440), resourceUnits, weight: amount, quantity: amount.max(20) }).strict()).min(1).max(24),
          resources: z.array(z.enum(['metal', 'credits', 'food', 'energy', 'microelectronics'])).min(1).max(5),
        }).strict().optional(),
        modulePrices: z.record(id, amount),
        offers: z.record(id, storeOffer),
        /** What a running premium adds: daily Sovereigns to claim, extra rewarded-ad supplies. */
        premium: z
          .object({
            dailySovereigns: z.number().int().min(0).max(100),
            extraDailyAds: z.number().int().min(0).max(5),
          })
          .strict(),
      })
      .strict(),
    commerce: z
      .object({
        dailyAdLimit: z.number().int().min(0).max(10),
        /** The account's first pack of ◆ credits this many times its amount (TEC-10). */
        firstPackFactor: z.number().min(1).max(5).optional(),
        products: z.record(
          id,
          z
            .object({
              source: z.enum(['payment', 'rewarded_ad']),
              materials: quantities.optional(),
              module: id.optional(),
              premiumSeason: id.optional(),
              sovereigns: amount.optional(),
              bonusSovereigns: amount.optional(),
              /** A rewarded-ad product with its own daily limit, counted apart (TEC-8). */
              dailyAdLimit: z.number().int().min(1).max(10).optional(),
            })
            .strict(),
        ),
      })
      .strict(),
  })
  .strict();

export type MetaEconomyCatalog = z.infer<typeof schema>;
export type MetaSeasonDefinition = MetaEconomyCatalog['seasons'][number];
export type MetaSeasonGrant = MetaSeasonDefinition['milestones'][number]['free'];
export type MetaStoreOffer = MetaEconomyCatalog['store']['offers'][string];

// A release overlay on the validated edition. Leave saved lots, claim keys and receipts intact.
export function withoutConsumableCards(catalog: MetaEconomyCatalog): MetaEconomyCatalog {
  const hasCards = (row: { materials?: Record<string, number> }) =>
    Object.keys(row.materials ?? {}).some(id => catalog.materials[id]?.card);
  const live = structuredClone(catalog);
  for (const [id, material] of Object.entries(live.materials)) {
    if (material.card) delete live.materials[id];
  }
  delete live.store.cardWheel;
  live.rewards.activeDayCards = {};
  for (const [id, offer] of Object.entries(live.store.offers)) {
    if (hasCards(offer)) delete live.store.offers[id];
  }
  for (const [id, product] of Object.entries(live.commerce.products)) {
    if (hasCards(product)) delete live.commerce.products[id];
  }
  // Mirror the normal material levels on each track. View and settlement use the same grant.
  const substitute = (grant: MetaSeasonGrant, premium: boolean): MetaSeasonGrant =>
    !hasCards(grant) ? grant : {
      labelKey: 'meta.reward.materials',
      materials: premium ? { control_circuits: 6 } : { technical_composites: 3 },
    };
  for (const season of live.seasons) {
    for (const level of season.milestones) {
      level.free = substitute(level.free, false);
      level.premium = substitute(level.premium, true);
    }
    if (season.overflow) season.overflow.reward = substitute(season.overflow.reward, false);
  }
  return live;
}

/** Meta content is independent of the deterministic match bundle and validated at boot. */
export function parseMetaEconomyCatalog(
  raw: unknown,
  data: Pick<GameData, 'modules'>,
): MetaEconomyCatalog {
  const catalog = schema.parse(raw);
  const graduation = catalog.graduation;
  if (
    graduation &&
    (graduation.modules.some((m) => !data.modules[m]) ||
      graduation.scientists.some((sci) => !scientistThresholds[sci] || sci === 'overseer'))
  )
    throw new Error('E_META_GRADUATION');
  const wheel = catalog.store.cardWheel;
  if (wheel) {
    if (new Set(wheel.resources).size !== wheel.resources.length) throw new Error('E_META_WHEEL');
    const prizes = wheel.currencyPrizes ?? [];
    if (new Set(prizes.map(p => p.amount)).size !== prizes.length ||
        prizes.reduce((sum, p) => sum + p.basisPoints, 0) * wheelCurrencies.length >= WHEEL_ODDS_BASE) throw new Error('E_META_WHEEL');
    for (const [i, tier] of wheel.tiers.entries()) {
      const previous = wheel.tiers[i - 1];
      if (previous && (previous.minutes >= tier.minutes || previous.weight <= tier.weight || previous.resourceUnits >= tier.resourceUnits)) throw new Error('E_META_WHEEL');
      const speed = catalog.materials[wheelSpeedId(tier.minutes)]?.card;
      if (speed?.kind !== 'speedup' || speed.hours !== tier.minutes / 60) throw new Error('E_META_WHEEL');
      for (const id of [...wheel.resources, ...(wheel.universal ? [undefined] : [])]) {
        const materialId = id ? wheelResourceId(id, tier.minutes) : wheelUniversalId(tier.minutes);
        const card = catalog.materials[materialId]?.card;
        if (card?.kind !== 'resources' || card.resource !== id || card.hours !== tier.minutes / 60) throw new Error('E_META_WHEEL');
        card.units = tier.resourceUnits;
      }
    }
  }
  for (const { card } of Object.values(catalog.materials)) {
    if (card && (card.kind === 'resources') !== (card.units !== undefined)) throw new Error('E_META_CARD_UNITS');
  }
  const materialIds = Object.keys(catalog.materials);
  const equipmentIds = materialIds.filter((key) => catalog.materials[key]!.purpose === undefined);
  const corporationIds = materialIds.filter((key) => catalog.materials[key]!.purpose === 'corporation');
  if (equipmentIds.length !== 5) throw new Error('E_META_MATERIALS');
  /** `cards` — the grant may hold cards: the store, Commerce and season rewards may, a recipe,
   *  its salvage and the match payout may not (cards are not crafting stock). */
  const checkMaterials = (
    values: Record<string, number> | undefined,
    corporation = false,
    cards = false,
  ): void => {
    if (values && Object.keys(values).some((key) => !Object.hasOwn(catalog.materials, key))) {
      throw new Error('E_META_MATERIAL');
    }
    if (values && Object.keys(values).some((key) => {
      const purpose = catalog.materials[key]!.purpose;
      return purpose === 'card' ? !cards : (purpose === 'corporation') !== corporation;
    })) {
      throw new Error('E_META_MATERIAL_PURPOSE');
    }
  };
  const checkModule = (defId: string | undefined): void => {
    if (defId && !Object.hasOwn(data.modules, defId)) throw new Error('E_META_MODULE');
  };
  const uses: Record<string, number> = {};
  const outputs = new Set<string>();
  for (const recipe of Object.values(catalog.recipes)) {
    checkModule(recipe.defId);
    if (outputs.has(recipe.defId)) throw new Error('E_META_DUPLICATE_RECIPE');
    outputs.add(recipe.defId);
    checkMaterials(recipe.ingredients);
    checkMaterials(recipe.salvage);
    for (const [key, quantity] of Object.entries(recipe.salvage)) {
      if (quantity >= (recipe.ingredients[key] ?? 0)) throw new Error('E_META_SALVAGE');
    }
    for (const key of Object.keys(recipe.ingredients)) uses[key] = (uses[key] ?? 0) + 1;
  }
  if (equipmentIds.some((key) => (uses[key] ?? 0) < 2)) throw new Error('E_META_UNUSED_MATERIAL');
  checkMaterials(catalog.rewards.materials);
  if (catalog.finalMatch) {
    if (catalog.finalMatch.materialPool.some((entry) => !Object.hasOwn(catalog.materials, entry.materialId)))
      throw new Error('E_META_MATCH_MATERIAL');
    if (catalog.finalMatch.modulePool.some((entry) => !Object.hasOwn(data.modules, entry.defId)))
      throw new Error('E_META_MATCH_MODULE');
  }
  checkMaterials(catalog.rewards.corporationMaterials, true);
  if (Object.keys(catalog.rewards.activeDayCards).some((key) => catalog.materials[key]?.purpose !== 'card'))
    throw new Error('E_META_MATERIAL_PURPOSE');
  if (corporationIds.some((key) => !catalog.rewards.corporationMaterials[key])) {
    throw new Error('E_META_UNUSED_MATERIAL');
  }
  if (catalog.rewards.dailyWarrants < catalog.rewards.warrants)
    throw new Error('E_META_WARRANT_CAP');
  if (catalog.medals.sovereignsOnly.some((medal) => !PROFILE_MEDALS.some((m) => m.id === medal)))
    throw new Error('E_META_MEDAL');
  if (
    catalog.rewards.resultBonuses.some(
      (row, i, rows) => i > 0 && row.maxPlace <= rows[i - 1]!.maxPlace,
    )
  ) {
    throw new Error('E_META_RESULT_BONUS');
  }
  if (
    catalog.rewards.stageFractions.some((fraction, i, rows) => i > 0 && fraction <= rows[i - 1]!)
  ) {
    throw new Error('E_META_STAGES');
  }
  if (
    catalog.rewards.participation.stagePoints.length !== catalog.rewards.stageFractions.length ||
    catalog.rewards.participation.stagePoints.some(
      (points, i, rows) => i > 0 && points <= rows[i - 1]!,
    ) ||
    catalog.rewards.participation.stageDays.length !==
      catalog.rewards.participation.stagePoints.length ||
    catalog.rewards.participation.stageDays.some((days, i, rows) => i > 0 && days < rows[i - 1]!)
  ) {
    throw new Error('E_META_PARTICIPATION');
  }
  const seasonIds = new Set<string>();
  for (const season of catalog.seasons) {
    if (seasonIds.has(season.id)) throw new Error('E_META_SEASON');
    seasonIds.add(season.id);
    const levels = new Set<number>();
    for (const milestone of season.milestones) {
      if (levels.has(milestone.level) || milestone.level > season.levels)
        throw new Error('E_META_MILESTONE');
      levels.add(milestone.level);
      for (const reward of [milestone.free, milestone.premium]) {
        if (reward.materials && reward.goalMaterials) throw new Error('E_META_MILESTONE');
        checkMaterials(reward.materials, false, true);
        checkModule(reward.module);
        reward.choices?.forEach(checkModule);
      }
    }
    if (season.overflow) {
      const reward = season.overflow.reward;
      if (reward.module || reward.choices || reward.medal || reward.cosmetic) throw new Error('E_META_MILESTONE');
      checkMaterials(reward.materials, false, true);
    }
    if (new Set(season.contracts.map((contract) => contract.id)).size !== season.contracts.length) {
      throw new Error('E_META_CONTRACT');
    }
  }
  for (const product of Object.values(catalog.commerce.products)) {
    checkMaterials(product.materials, false, true);
    checkModule(product.module);
    if (product.premiumSeason && !seasonIds.has(product.premiumSeason))
      throw new Error('E_META_PRODUCT');
    if (
      product.source === 'rewarded_ad' &&
      (product.module || product.premiumSeason || product.sovereigns || !product.materials)
    ) {
      throw new Error('E_META_AD_PRODUCT');
    }
    if (product.bonusSovereigns && !product.sovereigns) throw new Error('E_META_PRODUCT');
    if (product.dailyAdLimit && product.source !== 'rewarded_ad') throw new Error('E_META_PRODUCT');
    if (product.sovereigns && (product.materials || product.module || product.premiumSeason))
      throw new Error('E_META_PRODUCT');
  }
  for (const [defId, price] of Object.entries(catalog.store.modulePrices)) {
    checkModule(defId);
    if (!Number.isSafeInteger(price)) throw new Error('E_META_STORE');
  }
  const corpStyles = new Set<string>();
  for (const offer of Object.values(catalog.store.offers)) {
    // One kind of goods per offer: the store card and the refund rule stay simple.
    const kinds = [
      offer.premiumDays,
      offer.premiumSeason,
      offer.modules,
      offer.materials,
      offer.corpStyle,
      offer.corpBackdrop,
    ].filter((kind) => kind !== undefined);
    if (offer.addon && (offer.category !== 'premium' || !offer.premiumDays)) throw new Error('E_META_STORE');
    if (kinds.length !== 1) throw new Error('E_META_STORE');
    if (offer.modules) {
      if (
        offer.price !== undefined ||
        new Set(offer.modules).size !== offer.modules.length ||
        offer.modules.some((defId) => !Object.hasOwn(catalog.store.modulePrices, defId))
      )
        throw new Error('E_META_STORE');
    } else if (offer.price === undefined || offer.discountPercent !== undefined) {
      throw new Error('E_META_STORE');
    }
    const category = offer.modules
      ? 'modules'
      : offer.materials
        ? 'materials'
        : offer.corpStyle || offer.corpBackdrop
          ? 'styles'
          : 'premium';
    if (offer.category !== category) throw new Error('E_META_STORE');
    const look = offer.corpStyle ?? offer.corpBackdrop;
    if (look) {
      // The free style and backdrop are never sold; a style or a backdrop is owned once, so
      // no purchase limit either. Both share the corporation's list of bought looks, so an
      // id names one of them only.
      if (
        look === CORP_STYLE_STANDARD ||
        look === CORP_BACKDROP_STANDARD ||
        corpStyles.has(look) ||
        offer.limit !== undefined
      )
        throw new Error('E_META_STORE');
      corpStyles.add(look);
    }
    checkMaterials(offer.materials, false, true);
    if (offer.premiumSeason && !seasonIds.has(offer.premiumSeason)) throw new Error('E_META_STORE');
  }
  return catalog;
}

export function loadMetaEconomyCatalog(
  data: Pick<GameData, 'modules'>,
  path = 'data/metaEconomy.json',
): MetaEconomyCatalog {
  return parseMetaEconomyCatalog(JSON.parse(readFileSync(path, 'utf8')) as unknown, data);
}

/** Retain issued payment editions when the current match reward catalog advances. */
export function loadMetaEconomyCatalogHistory(data: Pick<GameData, 'modules'>): MetaEconomyCatalog[] {
  return ['meta-v0.1', 'meta-v0.2'].map((version) =>
    loadMetaEconomyCatalog(data, `data/metaEconomy-history/${version}.json`));
}
