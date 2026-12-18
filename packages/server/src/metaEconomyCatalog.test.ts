import { medalReward } from './trainingReward';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadShippedData } from './scenario';
import { loadMetaEconomyCatalog, parseMetaEconomyCatalog } from './metaEconomyCatalog';
import { PROFILE_MEDALS, REGISTRATION_REWARD } from '@void/protocol';

const data = loadShippedData();
const raw = (): Record<string, unknown> =>
  JSON.parse(readFileSync('data/metaEconomy.json', 'utf8')) as Record<string, unknown>;

describe('main-game meta content', () => {
  it('quotes the same round units per card for all wheel resources', () => {
    const catalog = loadMetaEconomyCatalog(data);
    const wheel = catalog.store.cardWheel!;
    expect(wheel.tiers.map(t => t.resourceUnits)).toEqual([100, 200, 500, 1000, 2000, 3000, 5000]);
    for (const tier of wheel.tiers) for (const resource of wheel.resources) {
      expect(catalog.materials[`card_${resource}_${tier.minutes}m`]?.card?.units).toBe(tier.resourceUnits);
    }
  });

  it('reserves corporation materials for match rewards, outside craft, store and advertisement grants', () => {
    for (const path of ['match', 'recipe', 'payment', 'store', 'reward-category']) {
      const catalog = loadMetaEconomyCatalog(data);
      if (path === 'match') catalog.rewards.materials.command_cores = 1;
      if (path === 'recipe') catalog.recipes.siege_platform!.ingredients.command_cores = 1;
      if (path === 'payment') catalog.commerce.products.supply_personal!.materials!.command_cores = 1;
      if (path === 'store') Object.values(catalog.store.offers).find((offer) => offer.materials)!.materials = { command_cores: 1 };
      if (path === 'reward-category') catalog.rewards.corporationMaterials.ferroalloys = 1;
      expect(() => parseMetaEconomyCatalog(catalog, data), path).toThrow('E_META_MATERIAL_PURPOSE');
    }
  });
  it('cards (TEC-5): fixed prices for guaranteed packs, never crafting stock', () => {
    const catalog = loadMetaEconomyCatalog(data);
    const cards = Object.entries(catalog.materials).filter(([, m]) => m.purpose === 'card');
    expect(cards.map(([id, m]) => [id, m.card])).toEqual(expect.arrayContaining([
      ['card_speed_15m', { kind: 'speedup', hours: 0.25 }],
      ['card_speed_1h', { kind: 'speedup', hours: 1 }],
      ['card_speed_8h', { kind: 'speedup', hours: 8 }],
      ['card_resources_1h', { kind: 'resources', hours: 1, units: 500 }],
      ['card_resources_4h', { kind: 'resources', hours: 4, units: 1500 }],
    ]));
    const sets = Object.values(catalog.store.offers).filter((o) =>
      Object.keys(o.materials ?? {}).some((id) => catalog.materials[id]?.purpose === 'card'),
    );
    expect(sets).toHaveLength(3);
    expect(sets).toEqual(expect.arrayContaining([
      { category: 'materials', price: 1500, materials: { card_speed_1h: 5 } },
      { category: 'materials', price: 2400, materials: { card_speed_8h: 1 } },
      { category: 'materials', price: 3000, materials: { card_resources_4h: 3 } },
    ]));
    for (const path of ['recipe', 'match']) {
      const broken = loadMetaEconomyCatalog(data);
      if (path === 'recipe') broken.recipes.siege_platform!.ingredients.card_speed_1h = 1;
      else broken.rewards.materials.card_speed_1h = 1;
      expect(() => parseMetaEconomyCatalog(broken, data), path).toThrow('E_META_MATERIAL_PURPOSE');
    }
    const half = raw() as { materials: Record<string, Record<string, unknown>> };
    delete half.materials.card_speed_1h!.card;
    expect(() => parseMetaEconomyCatalog(half, data)).toThrow();
  });

  it('ships five equipment and three corporation materials, nine modules and a complete seasonal track', () => {
    const catalog = loadMetaEconomyCatalog(data);
    expect(Object.values(catalog.materials).filter((m) => !m.purpose)).toHaveLength(5);
    expect(Object.values(catalog.materials).filter((m) => m.purpose === 'corporation')).toHaveLength(3);
    expect(Object.keys(catalog.recipes)).toHaveLength(9); // + revival_pod (HPR-1.8.1)
    expect(catalog.seasons[0]).toMatchObject({ durationDays: 56, levels: 50 });
    // A reward on every level of both tracks (owner, 2026-11-26), three contracts a week.
    const season = catalog.seasons[0]!;
    expect(season.milestones.map((row) => row.level)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
    expect(season.contracts).toHaveLength(24);
    for (let week = 1; week <= 8; week++)
      expect(season.contracts.filter((c) => c.week === week)).toHaveLength(3);
    // The season medal: III mid-track and II at the end for everyone, I only with the pass at 50.
    const medals = season.milestones.flatMap((row) =>
      (['free', 'premium'] as const).filter((t) => row[t].medal).map((t) => [row.level, t, row[t].medal]),
    );
    expect(medals).toEqual([[25, 'free', 3], [50, 'free', 2], [50, 'premium', 1]]);
    // No ship liveries: the idea is not ripe (owner, 2026-11-26). No Sovereigns on the track.
    expect(JSON.stringify(season.milestones)).not.toContain('livery');
    expect(JSON.stringify(season.milestones)).not.toContain('sovereigns');
    expect(season.overflow).toMatchObject({ xp: 400 });
  });

  it('rejects dangling material/module references and salvage multiplication', () => {
    const catalog = loadMetaEconomyCatalog(data);
    expect(() =>
      parseMetaEconomyCatalog(
        {
          ...catalog,
          recipes: {
            ...catalog.recipes,
            bad: { defId: 'missing', ingredients: { ferroalloys: 1 }, salvage: { ferroalloys: 1 } },
          },
        },
        data,
      ),
    ).toThrow('E_META_MODULE');
    expect(() =>
      parseMetaEconomyCatalog(
        { ...catalog, rewards: { ...catalog.rewards, materials: { fake: 3 } } },
        data,
      ),
    ).toThrow('E_META_MATERIAL');
    catalog.recipes.siege_platform!.salvage.ferroalloys = 25;
    expect(() => parseMetaEconomyCatalog(catalog, data)).toThrow('E_META_SALVAGE');
  });

  it('rejects unordered stage budgets and advertising season XP bypasses', () => {
    const catalog = loadMetaEconomyCatalog(data);
    catalog.rewards.stageFractions = [0.5, 0.25];
    expect(() => parseMetaEconomyCatalog(catalog, data)).toThrow('E_META_STAGES');
    const other = loadMetaEconomyCatalog(data);
    other.commerce.products.rewarded_supply!.premiumSeason = other.seasons[0]!.id;
    expect(() => parseMetaEconomyCatalog(other, data)).toThrow('E_META_AD_PRODUCT');
    expect(() => parseMetaEconomyCatalog({ ...raw(), typo: true }, data)).toThrow();
  });

  it('requires a presence rule for every stage, never easing towards later stages', () => {
    const shipped = loadMetaEconomyCatalog(data).rewards.participation;
    expect(shipped).toMatchObject({ stageDays: [3, 7], finalPresence: 0.25 });
    for (const stageDays of [[3], [7, 3]]) {
      const catalog = loadMetaEconomyCatalog(data);
      catalog.rewards.participation.stageDays = stageDays;
      expect(() => parseMetaEconomyCatalog(catalog, data)).toThrow('E_META_PARTICIPATION');
    }
    const catalog = loadMetaEconomyCatalog(data);
    catalog.rewards.participation.finalPresence = 0;
    expect(() => parseMetaEconomyCatalog(catalog, data)).toThrow();
  });

  it('keeps every store offer to one kind of goods with a price the server can compute', () => {
    const shipped = loadMetaEconomyCatalog(data);
    expect(Object.keys(shipped.store.offers).length).toBeGreaterThan(0);
    const mixed = loadMetaEconomyCatalog(data);
    mixed.store.offers.premium_7!.materials = { ferroalloys: 1 };
    expect(() => parseMetaEconomyCatalog(mixed, data)).toThrow('E_META_STORE');
    const unpriced = loadMetaEconomyCatalog(data);
    unpriced.store.offers.pack_full_v2!.modules!.push('cargo_bay');
    expect(() => parseMetaEconomyCatalog(unpriced, data)).toThrow('E_META_STORE');
    const adCurrency = loadMetaEconomyCatalog(data);
    adCurrency.commerce.products.rewarded_supply!.sovereigns = 10;
    expect(() => parseMetaEconomyCatalog(adCurrency, data)).toThrow('E_META_AD_PRODUCT');
  });

  it('sells only the five unique fleet modules individually and in discounted sets', () => {
    const { modulePrices, offers } = loadMetaEconomyCatalog(data).store;
    const fleet = ['intercept_turret', 'mine_layer', 'shield_booster', 'siege_platform', 'targeting_array'];
    expect(Object.keys(modulePrices).sort()).toEqual(fleet);
    for (const id of fleet) {
      expect(data.modules[id]!.rarity).toBe('unique');
      expect(modulePrices[id]).toBe(1500);
      expect(offers[`module_${id}_v2`]?.modules).toEqual([id]);
    }
    const sets = Object.values(offers).filter((o) => o.modules && o.modules.length > 1);
    expect(sets).toHaveLength(4);
    for (const pack of [offers.pack_defense_v2, offers.pack_assault_v2, offers.pack_control_v2]) {
      expect(pack?.modules).toHaveLength(2);
      expect(pack?.discountPercent).toBe(15);
    }
    expect(offers.pack_full_v2?.modules?.slice().sort()).toEqual(fleet);
    expect(offers.pack_full_v2?.discountPercent).toBe(25);
  });

  it('sells each corporation base style once and never the free standard one', () => {
    const shipped = Object.values(loadMetaEconomyCatalog(data).store.offers).filter(
      (offer) => offer.corpStyle,
    );
    expect(shipped.map((offer) => offer.corpStyle).sort()).toEqual([
      'high_tech',
      'imperial',
      'imperial_gothic',
      'soviet_retrofuturism',
    ]);
    expect(shipped.every((offer) => offer.category === 'styles' && offer.price === 2500)).toBe(true);
    const free = loadMetaEconomyCatalog(data);
    free.store.offers.corp_style_high_tech_v2!.corpStyle = 'standard';
    const twice = loadMetaEconomyCatalog(data);
    twice.store.offers.corp_style_high_tech_v2!.corpStyle = 'imperial_gothic';
    const limited = loadMetaEconomyCatalog(data);
    limited.store.offers.corp_style_high_tech_v2!.limit = 1;
    const shelved = loadMetaEconomyCatalog(data);
    shelved.store.offers.corp_style_high_tech_v2!.category = 'premium';
    const unpriced = loadMetaEconomyCatalog(data);
    delete unpriced.store.offers.corp_style_high_tech_v2!.price;
    for (const catalog of [free, twice, limited, shelved, unpriced])
      expect(() => parseMetaEconomyCatalog(catalog, data)).toThrow('E_META_STORE');
  });

  it('sells each backdrop once, never the free one, and never under a style id', () => {
    const shipped = Object.values(loadMetaEconomyCatalog(data).store.offers).filter(
      (offer) => offer.corpBackdrop,
    );
    expect(shipped.map((offer) => offer.corpBackdrop).sort()).toEqual([
      'gas_giant',
      'ice_moon',
      'nebula',
    ]);
    expect(shipped.every((offer) => offer.category === 'styles' && offer.price === 1500)).toBe(true);
    const free = loadMetaEconomyCatalog(data);
    free.store.offers.corp_backdrop_nebula_v2!.corpBackdrop = 'orbit';
    const asStyle = loadMetaEconomyCatalog(data);
    asStyle.store.offers.corp_backdrop_nebula_v2!.corpBackdrop = 'high_tech';
    const both = loadMetaEconomyCatalog(data);
    both.store.offers.corp_backdrop_nebula_v2!.corpStyle = 'other';
    for (const catalog of [free, asStyle, both])
      expect(() => parseMetaEconomyCatalog(catalog, data)).toThrow('E_META_STORE');
  });
});

describe('profile medal rewards', () => {
  it('pays more for each higher degree', () => {
    const { medals } = loadMetaEconomyCatalog(data);
    const { 1: top, 2: middle, 3: first } = medals.grades;
    for (const key of ['sovereigns', 'warrants', 'xp'] as const) {
      expect(first[key]).toBeGreaterThan(0);
      expect(middle[key]).toBeGreaterThan(first[key]);
      expect(top[key]).toBeGreaterThan(middle[key]);
    }
  });

  // Medals earned without a match pay in full since 2026-10-30 (owner): the market gate,
  // not a Sovereigns-only rule, keeps a fresh account from trading on that XP alone. The
  // academy acts are outside this sum (owner 2026-12-02: «можно и больше, ничего
  // страшного»): the whole course may take an account past the gate.
  it('keeps the registration and the free medals below the market gate', () => {
    const { medals, market } = loadMetaEconomyCatalog(data);
    const free = PROFILE_MEDALS.filter((m) => m.id === 'contribution' || m.id === 'tutorial');
    expect(free).toHaveLength(2);
    const xp = free.reduce<number>(
      (sum, m) => sum + medalReward(medals, { medalId: m.id, grade: 3 }).xp,
      REGISTRATION_REWARD.xp,
    );
    expect(xp).toBeLessThan(market.minimumAccountXp);
  });

  it('rejects an unknown medal and a missing degree', () => {
    const catalog = loadMetaEconomyCatalog(data);
    expect(() =>
      parseMetaEconomyCatalog(
        { ...catalog, medals: { ...catalog.medals, sovereignsOnly: ['nonexistent'] } },
        data,
      ),
    ).toThrow('E_META_MEDAL');
    const { 1: _top, ...partial } = catalog.medals.grades;
    expect(() =>
      parseMetaEconomyCatalog({ ...catalog, medals: { ...catalog.medals, grades: partial } }, data),
    ).toThrow();
  });
});
