import { MemoryBotRosterStore, PostgresBotRosterStore, type BotRosterStore } from './botRoster';
import { MemoryMatchLikeStore, PostgresMatchLikeStore, type MatchLikeStore } from './matchLikeStore';
import { MemoryMatchChat, PostgresMatchChat, startChatPruning, type MatchChatStore } from './matchChatStore';
import {
  MemoryRegistrationRewardStore,
  PostgresRegistrationRewardStore,
  type RegistrationRewardStore,
} from './registrationRewardStore';
import { createCorporateServices } from './corporateTransactions';
import {
  MemoryPlayerActivityStore,
  PostgresPlayerActivityStore,
  type PlayerActivityStore,
} from './playerActivity';
import type { MatchRoom } from './matchRoom';
import { prepareRuntimeDatabase } from './databaseSecurity';
import { MemoryProfileStore, PostgresProfileStore, type ProfileStore, type HeroPresetStore } from './profileStore';
import { MemoryMetaMarket, PostgresMetaMarket, type MetaMarket } from './metaMarket';
import {
  MemoryMetaEconomyStore,
  PostgresMetaEconomyStore,
  type MetaEconomyStore,
} from './metaEconomyStore';
import {
  MemoryAccountStore,
  MemoryAnnouncementStore,
  MemoryArsenalStore,
  MemoryAvaChallengeStore,
  MemoryAvaFeedStore,
  MemoryAvaResultStore,
  MemoryAvaRosterStore,
  MemoryAvaSessionStore,
  MemoryCorpRentStore,
  MemoryCommanderStore,
  MemoryCorpStore,
  MemoryDropStore,
  MemoryMatchStore,
  MemoryMedalStore,
  MemoryFriendStore,
  MemoryPushStore,
  MemoryReceiptStore,
  MemoryUserStore,
  PostgresAccountStore,
  PostgresAnnouncementStore,
  PostgresArsenalStore,
  PostgresAvaChallengeStore,
  PostgresAvaFeedStore,
  PostgresAvaResultStore,
  PostgresAvaRosterStore,
  PostgresAvaSessionStore,
  PostgresCorpRentStore,
  PostgresCommanderStore,
  PostgresCorpStore,
  PostgresDropStore,
  PostgresMatchStore,
  PostgresMedalStore,
  PostgresFriendStore,
  PostgresPushStore,
  PostgresReceiptStore,
  PostgresUserStore,
  type AccountStore,
  type AnnouncementStore,
  type ArsenalStore,
  type AvaChallengeStore,
  type AvaFeedStore,
  type AvaResultStore,
  type AvaRosterStore,
  type AvaSessionStore,
  type CorpRentStore,
  type CommanderStore,
  type CorpStore,
  type DropStore,
  type MatchSnapshot,
  type MatchStore,
  type MedalStore,
  type FriendStore,
  type PushStore,
  type ReceiptStore,
  type UserStore,
} from './store';

/**
 * Durability wiring for the dev harness (F8): a `MatchStore` + `ReceiptStore` so a
 * server restart resumes the match instead of losing it, plus the snapshot helper
 * both the action path and the clock driver persist through.
 *
 * Memory stores are the default (a restart still loses the match — dev/test). Set
 * `DATABASE_URL` to swap in the Postgres adapters (durable across restart), which
 * creates tables on boot unless DB_AUTO_MIGRATE=0 selects the separate migration job. See `docs/infra-sizing-roadmap.md`, blocker #1.
 */
export interface Stores {
  playerActivity: PlayerActivityStore;
  corporateServices?: ReturnType<typeof createCorporateServices>;
  profileStore: ProfileStore & HeroPresetStore;
  registrationRewards: RegistrationRewardStore;
  store: MatchStore;
  chatStore: MatchChatStore;
  receiptStore: ReceiptStore;
  /** Nick→seat identity. Durable (Postgres) alongside the match itself, so a returning
   *  nick resumes its own side after a restart — not just the match state (review #6). */
  accountStore: AccountStore;
  /** Login+password accounts (SE-1.x) — the identity the /auth API authenticates. */
  userStore: UserStore;
  /** Corporations (CORP-0) — membership/roles between matches, the AvA org layer. */
  corpStore: CorpStore;
  /** Lifetime commander XP (EC-*) — the account-level progression a new device
   *  inherits; RANK-1's player board ranks exactly this number. */
  commanderStore: CommanderStore;
  /** AvA challenges (AVA-4) — the S0→S2 challenge state machine, durable. */
  challengeStore: AvaChallengeStore;
  /** AvA rosters (AVA-6) — the pause-window roster of an accepted matchup. */
  rosterStore: AvaRosterStore;
  /** AvA results (AVA-8) — recorded outcomes (MM-3.1 match history), durable. */
  resultStore: AvaResultStore;
  /** The public feed (AVA-9, CORP-1) — confirmed matchups + results and a corporation's
   *  own facts (founded, level, medal), no private data. */
  feedStore: AvaFeedStore;
  /** The admin's announcements (CORP-1) — game database, not the corporations one: the
   *  admin routes live in the game process. */
  announcementStore: AnnouncementStore;
  /** AvA sessions (AVA-7) — the live match a locked matchup was raised into + its seating. */
  sessionStore: AvaSessionStore;
  /** Earned medals (MED-1) — permanent per-account achievement record. */
  medalStore: MedalStore;
  /** Personal arsenal (ARS-2) — hulls/modules/fittings an account owns between
   *  sessions; snapshots (ARS-3) and the live build gate (LARS-1) read it. */
  arsenalStore: ArsenalStore;
  /** Corp-arsenal rentals (ARS-6) — which corp-owned item is on loan to whom, for
   *  which war; ownership itself never leaves `arsenalStore` (a corp-owned item is
   *  just a row keyed by the corp's id). */
  corpRentStore: CorpRentStore;
  /** Drop loop (ARS-4) — per-account pity + salvage shards + exactly-once roll claims. */
  dropStore: DropStore;
  /** Аукцион мета-предметов (EC-3): кошелёк Варрантов, лоты, леджер. Фаусет по
   *  умолчанию ВЫКЛЮЧЕН — включается `META_MARKET_FAUCET` и только на стенде. */
  metaMarket: MetaMarket;
  metaEconomy: MetaEconomyStore;
  /** Web Push subscriptions (ONB-5) — one per account, durable so it survives a restart. */
  friendStore: FriendStore;
  /** Likes after a network match (owner 2026-12-02, `matchLikes.ts`). */
  likeStore: MatchLikeStore;
  botRoster: BotRosterStore;
  pushStore: PushStore;
  /** Which backend is active — for the boot log ('memory' loses state on restart). */
  kind: 'memory' | 'postgres';
  close(): Promise<void>;
}

export async function createStores(env: NodeJS.ProcessEnv = process.env): Promise<Stores> {
  // Фаусет аукциона читается ЗДЕСЬ, в композиционном корне, а не внутри модуля рынка:
  // так тесты задают его явно, а прод по умолчанию получает 0 (ARS-0 anti-RMT).
  const faucet = Number(env.META_MARKET_FAUCET ?? 0) || 0;
  const memoryArsenal = new MemoryArsenalStore();
  const memoryMatches = new MemoryMatchStore();
  const url = env.DATABASE_URL;
  if (!url) {
    const memoryDrops = new MemoryDropStore();
    const market = new MemoryMetaMarket(memoryArsenal, undefined, faucet);
    const economy = new MemoryMetaEconomyStore(memoryArsenal, memoryDrops, market);
    market.setEconomy(economy);
    const profiles = new MemoryProfileStore();
    const users = new MemoryUserStore(profiles);
    const chatStore = new MemoryMatchChat();
    const stopChatPruning = startChatPruning(chatStore, memoryMatches);
    const commanders = new MemoryCommanderStore();
    // One feed for both writers: the corp store announces a corp's own facts into it.
    const feed = new MemoryAvaFeedStore();
    // The corp store counts played battles for the level requirements (CORP-6).
    const results = new MemoryAvaResultStore();
    return {
      playerActivity: new MemoryPlayerActivityStore(),
      profileStore: profiles,
      registrationRewards: new MemoryRegistrationRewardStore(users, profiles, commanders),
      store: memoryMatches,
      chatStore, receiptStore: new MemoryReceiptStore(),
      accountStore: new MemoryAccountStore(),
      userStore: users,
      corpStore: new MemoryCorpStore(feed, results),
      commanderStore: commanders,
      challengeStore: new MemoryAvaChallengeStore(),
      rosterStore: new MemoryAvaRosterStore(),
      resultStore: results,
      feedStore: feed,
      announcementStore: new MemoryAnnouncementStore(),
      sessionStore: new MemoryAvaSessionStore(memoryMatches),
      medalStore: new MemoryMedalStore(),
      arsenalStore: memoryArsenal,
      metaMarket: market,
      metaEconomy: economy,
      corpRentStore: new MemoryCorpRentStore(),
      dropStore: memoryDrops,
      botRoster: new MemoryBotRosterStore(),
      friendStore: new MemoryFriendStore(),
      likeStore: new MemoryMatchLikeStore(),
      pushStore: new MemoryPushStore(),
      kind: 'memory',
      close: () => { stopChatPruning(); return Promise.resolve(); },
    };
  }
  // Dynamic import so the memory path never loads `pg` (also kept `external` in
  // dev.mjs so the bundler leaves it for Node to resolve at runtime).
  const { Pool } = await import('pg');
  const pool = new Pool({ connectionString: url });
  await prepareRuntimeDatabase(pool, env);
  const chatStore = new PostgresMatchChat(pool);
  const matchStore = new PostgresMatchStore(pool);
  const stopChatPruning = startChatPruning(chatStore, matchStore);
  const market = new PostgresMetaMarket(pool, undefined, faucet);
  const economy = new PostgresMetaEconomyStore(pool);
  market.setEconomy(economy);
  return {
    playerActivity: new PostgresPlayerActivityStore(pool),
    corporateServices: createCorporateServices(pool),
    profileStore: new PostgresProfileStore(pool),
    registrationRewards: new PostgresRegistrationRewardStore(pool),
    store: matchStore,
    chatStore, receiptStore: new PostgresReceiptStore(pool),
    accountStore: new PostgresAccountStore(pool), // shares the pool; closed by pool.end()
    userStore: new PostgresUserStore(pool),
    corpStore: new PostgresCorpStore(pool),
    commanderStore: new PostgresCommanderStore(pool),
    challengeStore: new PostgresAvaChallengeStore(pool),
    rosterStore: new PostgresAvaRosterStore(pool),
    resultStore: new PostgresAvaResultStore(pool),
    feedStore: new PostgresAvaFeedStore(pool),
    announcementStore: new PostgresAnnouncementStore(pool),
    sessionStore: new PostgresAvaSessionStore(pool),
    medalStore: new PostgresMedalStore(pool),
    arsenalStore: new PostgresArsenalStore(pool),
    metaMarket: market,
    metaEconomy: economy,
    corpRentStore: new PostgresCorpRentStore(pool),
    dropStore: new PostgresDropStore(pool),
    botRoster: new PostgresBotRosterStore(pool),
    friendStore: new PostgresFriendStore(pool),
    likeStore: new PostgresMatchLikeStore(pool),
    pushStore: new PostgresPushStore(pool),
    kind: 'postgres',
    close: () => { stopChatPruning(); return pool.end(); },
  };
}

/** A durable snapshot of the room's current state. Safe to hand to an async `save`:
 *  the core never mutates a `GameState` in place (invariant #2 — the reducer returns
 *  a new object), so this captured reference won't change under a pending write. */
export type PlayerMatchDetails = Pick<MatchSnapshot, 'name' | 'creatorAccountId' | 'allowPress' | 'rosterBots'> & { preparationMinutes?: number; goldActions?: boolean; startingStock?: import('@void/shared-core').StartingStock; randomSpawn?: boolean; darkFog?: boolean };
export function snapshotOf(room: MatchRoom, creation?: PlayerMatchDetails): MatchSnapshot {
  const state = room.state;
  const clock = room.clockSnapshot;
  return {
    matchId: room.id,
    ...(creation?.allowPress ? { allowPress: true } : {}),
    ...(creation?.rosterBots ? { rosterBots: true } : {}),
    ...(creation?.name ? { name: creation.name } : {}),
    ...(creation?.creatorAccountId ? { creatorAccountId: creation.creatorAccountId } : {}),
    dataVersion: state.version.data,
    ...(room.ruleset ? { ruleset: room.ruleset } : {}),
    seq: room.sequence,
    status: state.match.status,
    createdAt: room.createdAt,
    ...(room.endedAt !== undefined ? { endedAt: room.endedAt } : {}),
    state,
    sessionFactions: room.sessionFactionsSnapshot,
    sessionProvinceOwners: room.sessionProvinceOwnersSnapshot,
    economyActivity: room.economyActivitySnapshot,
    career: room.careerSnapshot,
    matchRewardProgress: room.matchRewardSnapshot,
    ...(clock ? { clock } : {}),
  };
}
