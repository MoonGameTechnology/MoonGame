import {
  grantHeroCopies,
  grantHeroShards,
  grantAssemblyShards,
  HERO_COPY_SHARDS,
  type HeroCollectionEntry,
  type MetaEconomyAccount,
} from '@void/protocol';
import { galacticHeroGrade, galacticHeroIds } from '@void/shared-core';
import grades from '../../../data/heroGrades.json';
import units from '../../../data/units.json';
import { grantHullShards, hullShardsNeeded, flagshipHullThresholds, type FlagshipUnits } from './flagshipHulls';

export const scientistThresholds: Readonly<Record<string, number>> = {
  overseer: 100,
  bastion_marshal: 100,
  industrial_architect: 200,
  wing_commodore: 200,
  void_admiral: 300,
  ordnance_savant: 300,
  polymath: 400,
  viceroy: 400,
};

export function scientistCollection(account: MetaEconomyAccount): Record<string, number> {
  return Object.fromEntries(
    Object.entries(scientistThresholds).map(([id, threshold]) => [
      id,
      id === 'overseer' ? threshold : (account.scientistShards?.[id] ?? 0),
    ]),
  );
}

export function heroEntry(account: MetaEconomyAccount, id: string): HeroCollectionEntry {
  return (
    account.heroCollection?.[id] ?? { stars: id === 'commander' ? 1 : 0, shards: 0, copies: {} }
  );
}

export function saveHero(account: MetaEconomyAccount, id: string, entry: HeroCollectionEntry) {
  (account.heroCollection ??= {})[id] = entry;
}

export function heroCollection(account: MetaEconomyAccount) {
  return Object.fromEntries(galacticHeroIds.map((id) => [id, { ...heroEntry(account, id), skillRanks: account.skillRanks ?? {}, ...(account.pursuitRank ? { pursuitRank: account.pursuitRank } : {}) }]));
}

export function grantCollectionReward(
  account: MetaEconomyAccount,
  choice: number,
  shards: number,
  copies = 0,
) {
  const heroes = galacticHeroIds.filter(
    (id) =>
      heroEntry(account, id).stars <
      grades[galacticHeroGrade(id) as keyof typeof grades].skillSlots,
  );
  const hero = heroes[Math.floor(choice * heroes.length)];
  let granted = 0;
  if (hero) {
    saveHero(
      account,
      hero,
      grantHeroCopies(grantHeroShards(heroEntry(account, hero), shards), copies),
    );
    granted = shards;
  }
  const scientists = scientistCollection(account);
  const pending = Object.keys(scientists).filter(
    (id) => scientists[id]! < scientistThresholds[id]!,
  );
  const scientist = pending[Math.floor(choice * pending.length)];
  const amount = Math.min(
    shards || HERO_COPY_SHARDS,
    scientist ? scientistThresholds[scientist]! - scientists[scientist]! : 0,
  );
  if (scientist)
    (account.scientistShards ??= {})[scientist] = grantAssemblyShards(
      scientists[scientist]!,
      amount,
      scientistThresholds[scientist]!,
    );
  // HPR-1.7.4: the same reward carries shards of one flagship hull still being assembled.
  const catalog = { units: units as unknown as FlagshipUnits };
  const hulls = Object.keys(flagshipHullThresholds(catalog)).filter((id) => hullShardsNeeded(account, id, catalog) > 0);
  const hull = hulls[Math.floor(choice * hulls.length)];
  const hullShards = hull ? grantHullShards(account, hull, shards || HERO_COPY_SHARDS, catalog) : 0;
  return {
    hero: hero ?? '',
    shards: granted,
    copies: hero ? copies : 0,
    ...(scientist ? { scientist, scientistShards: amount } : {}),
    ...(hull ? { hull, hullShards } : {}),
  };
}
