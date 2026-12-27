import { pinChartCells } from '@void/shared-core';
import { hostMatchSettings, spawnCandidates, withMatchRules } from './matchSettings';
import { privateMatches } from './privateMatches';
import { registerMailbox } from './accountMail';
import { corpFoundingReader } from './corpFounding';
import { officialRewardPolicy } from './matchRewardPolicy';
import { registerVkLogin, vkLoginConfig, vkRegistrationVerifier } from './vkOAuth';
import { publicRegistrationTerms } from './registrationTerms';
import { createPinnedStores } from './rulesets/persistence';
import { matchCreationAccess } from './matchCreationAccess';
import { CorpMaterials } from './corpMaterials';
import { registerCorpMaterialsApi } from './corpMaterialsApi';
import {
  corporateEndpoint,
  registerCorporateGateway,
  registerCorporateMaintenance,
} from './corporateTransport';
import { useRemoteCorporations } from './corporateRemote';
import { securityAuditFromEnv } from './securityAudit';
import rateLimit from '@fastify/rate-limit';
import { registerProfileApi } from './profileApi';
import { registerMatchLikesApi } from './matchLikes';
import { settleMedalRewards } from './medalRewards';
import { registerPlayerActivityApi } from './playerActivityApi';
import { creditProfileMatch } from './profileCredit';
import { nickSeatAccounts } from './commanderCredit';
import {
  createDevMatch,
  loadAvaMaps,
  loadDropTables,
  loadShippedData,
  loadStarterArsenal,
  MODULE_MANIFEST_VERSION,
} from './scenario';
import { mountPressMatches } from './pressMatches';
import { arsenalSnapshotOf, grantStarterArsenal } from './arsenal';
import { grantAssembledHulls } from './flagshipHulls';
import { salvageFromEvents } from './dropRoller';
import { MetaEconomy } from './metaEconomy';
import { loadMetaEconomyCatalog, loadMetaEconomyCatalogHistory } from './metaEconomyCatalog';
import { registerMetaEconomyApi } from './metaEconomyApi';
import { registerMatchSpeedupApi } from './matchSpeedup';
import { MatchSovereignLedger } from './matchSovereigns';
import { cardPriceBand } from './cardMarket';
import { matchTreasury } from './corpMatchMaterials';
import { createMetaRewardDelivery } from './metaEconomyDelivery';
import { registerCommerceOffersRoute } from './commerceCatalog';
import { registerMetaCommerce } from './metaCommerce';
import { initializeOrdinaryArsenal, syncAccountArsenal } from './mainGameArsenal';
import { createMultiplayerServer, tlsFromEnv, wsLimitsFromEnv } from './wsServer';
import { preparationClock } from './matchClock';
import { snapshotOf, type PlayerMatchDetails } from './persistence';
import { accountHeroStars, admitSeat, seatClaim } from './joinSeat';
import { checkProductionReadiness, configFromEnv } from './serverConfig';
import { isMetricsReaderRequest, metricsReaderTokenFromEnv, operatorTokenFromEnv } from './operatorAccess';
import { createAvaRoom, createMatchLoader, declareAvaWar } from './serverWiring';
import { creditCommanderXp, ordinaryMatchExtras, type SeatAccounts } from './commanderCredit';
import { freeMatchId } from './matchId';
import {
  registerMatchApi,
  registerOpenMatchesFeed,
  type MatchApiDeps,
  type CreatedMatch,
} from './matchApi';
import {
  registerAuthApi,
  liveSession,
  currentPwfp,
  authRateFromEnv,
  type RecoveryMailer,
} from './authApi';
import { discordOAuthEnabled, mountDiscordOAuth } from './discordOAuth';
import { registerPlayerReports } from './playerReportApi';
import { registerAdminApi, adminLoginsFromEnv } from './adminApi';
import { kickSeat } from './seatKick';
import { registerCorpApi } from './corpApi';
import { MS_PER_DAY, type PlayerReward } from '@void/shared-core';
import { registerFriendApi } from './friendApi';
import { registerLeaderboardApi } from './leaderboardApi';
import { FriendService } from './friendService';
import { CorpService } from './corpService';
import { registerAvaApi, registerAvaFeed } from './avaApi';
import { registerNewsApi } from './newsApi';
import { AvaService } from './avaService';
import { registerMedalApi } from './medalApi';
import { MedalService } from './medalService';
import { registerArsenalApi } from './arsenalApi';
import { registerMetaMarketApi } from './metaMarketApi';
import { shelfByXp } from './auctionShelf';
import { CorpArsenalService } from './corpArsenalService';
import { registerCorpArsenalProductionApi } from './corpArsenalProductionApi';
import { registerCorpArsenalApi } from './corpArsenalApi';
import { registerAvaWarApi } from './avaWarApi';
import { configurePushDelivery } from './pushDelivery';
import { loadMedalCatalog } from './medalCatalog';
import { AvaOrchestrator, avaDeniedAction } from './avaOrchestrator';
import { createAvaSweeps } from './avaSweeps';
import { MatchKeeper } from './matchFactory';
import { LazyRoomRegistry, revokeAccountConnections } from './roomRegistry';
import { buildVersion } from './buildVersion';

export async function startServer({
  sendRecoveryMail, registrationMail,
}: { sendRecoveryMail?: RecoveryMailer; registrationMail?: import('./authApi').Mailer } = {}): Promise<void> {
/**
 * Runnable server entrypoint on the real simulation core. Hosts MANY matches from one
 * process via a LazyRoomRegistry (SV-4.0): each match is loaded from the store on the
 * first connection and hibernated (persisted + evicted) when idle, so live memory scales
 * with concurrently-active matches, not the total ever created. A per-match clock driver
 * advances the world 24/7 while live; the registry wakes a hibernated match for its due
 * events. Every match is persisted commit-before-broadcast and resumes across a restart.
 *
 *   pnpm dev:server                              # 127.0.0.1:8787, in-memory (restart loses state)
 *   DATABASE_URL=postgres://…  pnpm dev:server   # durable: matches resume on restart
 *   HOST=0.0.0.0 PORT=9000 pnpm dev:server       # reachable from other LAN devices
 *   AUTH_JWT_SECRET=… GATE=1  pnpm dev:server    # authenticated handshake + validated envelopes
 *
 * With AUTH_JWT_SECRET set the server also exposes login+password accounts (SE-1.x):
 * `POST /auth/register` / `POST /auth/login` mint a session token, and the create/join
 * API requires it (`Authorization: Bearer`) — the session's login is the seat identity.
 * The `dev` match is still seeded on boot for continuity.
 */
const host = process.env.HOST ?? '127.0.0.1';
const port = Number(process.env.PORT ?? 8787);
const bootTime = Date.now();
// REL-5: nick's first join mints a secret seat ticket (only its hash is stored); every
// later join for that nick must present it, so `?player=` alone can't steal a taken seat.
// Ported from the prototype netserver (netserver.ts) — wasn't wired here yet (MP-1 audit).
const SEAT_LOCK = process.env.SEAT_LOCK === '1' || process.env.SEAT_LOCK === 'true';

// Security composition from the environment (all switches OFF by default → dev harness):
// AUTH_JWT_SECRET (authenticated handshake + token minting + login/password accounts),
// ALLOWED_ORIGINS (CSWSH), GATE=1 (validated action.v1 envelopes). See serverConfig.ts.
const {
  auth,
  allowedOrigins,
  signToken,
  signSession,
  verifySession,
  signReset,
  verifyReset,
  resetBaseUrl,
  gateFactory,
} = configFromEnv(process.env);

// MP-1: secure-by-default launch guard. `PROD=1` refuses to boot at all — not just log a
// warning — unless auth+gate+TLS+seat-lock are ALL explicitly on. `PROD` unset is the
// existing dev harness, untouched (opt-in only, see serverConfig.ts).
const readiness = checkProductionReadiness(process.env);
if (!readiness.ok) {
  process.stderr.write(
    `PROD=1 refuses to start: missing ${readiness.missing.join(', ')}. ` +
      'Set every release-posture switch, or unset PROD for the dev harness.\n',
  );
  process.exit(1);
}

const data = loadShippedData();
// ARS-2: the starter blueprint set, validated against the shipped catalogs at boot
// (a template naming content that does not ship refuses to start — fail-secure).
const starterArsenal = loadStarterArsenal(data);
// ARS-4: the F2P drop loop — chances/pool/pity/salvage are data, validated at boot.
const dropTables = loadDropTables(data);
const { stores, matchRulesets } = await createPinnedStores();
const push = configurePushDelivery(stores.pushStore, process.env);
const metaCatalog = loadMetaEconomyCatalog(data);
let refreshGrantedArsenal: (accountId: string) => Promise<void> = async () => {};
const metaEconomy = new MetaEconomy({ moduleData: data, store: stores.metaEconomy, catalog: metaCatalog, catalogHistory: loadMetaEconomyCatalogHistory(data), dropTables, now: Date.now,
  onEvent: (event) => {
    process.stdout.write(`${JSON.stringify({ t: 'meta-economy', ...event })}\n`);
    void refreshGrantedArsenal(event.accountId).catch((error) => process.stderr.write(`meta live catalog refresh failed: ${String(error)}\n`));
  },
});
const rewardDelivery = createMetaRewardDelivery({
  career: (snapshot) => stores.profileStore.creditCareer?.(snapshot) ?? Promise.resolve(),
  store: stores.metaEconomy,
  matches: stores.store,
  seats: (matchId) => async () => {
    if (!auth || !signSession) return {};
    const session = await stores.sessionStore.byMatch(matchId);
    return session
      ? Object.fromEntries(Object.entries(session.seats).map(([account, player]) => [player, account]))
      : nickSeatAccounts(stores.accountStore, stores.userStore, matchId)();
  },
  rewardCorpAt: matchTreasury(stores),
  settle: (facts) => metaEconomy.settle(facts),
  activeDay: (accountId, day) => metaEconomy.settleActiveDay(accountId, day),
  stageCount: metaCatalog.rewards.stageFractions.length,
  participation: metaCatalog.rewards.participation,
  onError: (error) => process.stderr.write(`meta reward delivery failed: ${String(error)}\n`),
});
stores.store = rewardDelivery.matches;
  const corporationsEndpoint = corporateEndpoint(process.env);
  const remoteAva = corporationsEndpoint ? useRemoteCorporations(stores, corporationsEndpoint) : undefined;
rewardDelivery.start();
const securityAudit = securityAuditFromEnv(process.env);

// The registry's match loader — the persist/observe/driver wiring lives in
// serverWiring.ts so tests exercise the real composition, not a mirror of it.
const loadMatch = createMatchLoader({
  stores, rulesets: matchRulesets,
  data,
  securityAudit,
  careerAccounts: async (matchId) => {
    const session = await stores.sessionStore.byMatch(matchId);
    return session ? Object.fromEntries(Object.entries(session.seats).map(([account,player])=>[player,account])) : nickSeatAccounts(stores.accountStore, stores.userStore, matchId)();
  },
  onTerminalState: async (matchId, state) => {
    if (!auth || !signSession) return;
    const session = await stores.sessionStore.byMatch(matchId);
    const seats = session
        ? async () =>
            Object.fromEntries(
              Object.entries(session.seats).map(([account, player]) => [player, account]),
            )
      : nickSeatAccounts(stores.accountStore, stores.userStore, matchId);
    await creditProfileMatch(stores.profileStore, seats, matchId, state);
  },
  gateFactory,
  // LARS-1: a unit.build the boot-time snapshot would reject gets one fresh live
  // read before that — a module bought mid-match becomes buildable without a new
  // match/snapshot (LARS-0.2: only the build catalog goes live).
  arsenalStore: stores.arsenalStore,
  ...(push.observe ? { onObservation: push.observe } : {}),
  onStall: (matchId) =>
    process.stderr.write(
      `match ${matchId}: world clock stalled (a same-instant scheduling loop) — ` +
        'check for a module scheduling events at its own instant.\n',
    ),
  // An AvA session (AVA-8): the orchestrator owns the diplomacy stances (peace S5 →
  // war S6 by timer), so PLAYER declarations are refused at the wire; and the match
  // end is handed to the settlement (exactly-once by the matchup's own transition —
  // a replayed `end` no-ops). `avaOrchestrator` is initialized below, before any
  // connection can trigger a load.
  matchExtras: async (matchId) => {
    // SES-2 (остаток кирпича): опыт командира банкуется на КАЖДОМ матче, а не только на
    // AvA. Раньше начисление жило внутри этой ветки, а у обычного матча `extras` = null —
    // рядовая партия заканчивалась, и пожизненный опыт аккаунта не двигался (прототипный
    // хост при этом начислял всегда). Правила банковки — `commanderCredit.ts`, один на
    // оба пути; отличается только резолвер «кто сидит за местом».
    const bankXp = (seatAccounts: SeatAccounts, rewards?: Record<string, PlayerReward>): void => {
      void creditCommanderXp(stores.commanderStore, seatAccounts, matchId, rewards).catch(
        (err: unknown) => {
          process.stderr.write(
            `commander xp credit failed for ${matchId} — ${err instanceof Error ? err.message : String(err)}\n`,
          );
        },
      );
    };
    const avaSession = await stores.sessionStore.byMatch(matchId);
    if (!avaSession) {
      // Обычный матч: личность места — позывной (в режиме учёток он и есть логин).
      // Функция вынесена и покрыта тестом — `null` отсюда больше не возвращается.
      return ordinaryMatchExtras(stores, matchId, (m) => process.stderr.write(`${m}\n`));
    }
    // ARS-4: seat (slotId) → account, for the drop roll and the salvage credit.
    const seatAccount: Record<string, string> = {};
    for (const [accountId, slotId] of Object.entries(avaSession.seats)) {
      seatAccount[slotId] = accountId;
    }
    return {
      denyPlayerActions: avaDeniedAction,
      // The battle deck is locked with the roster (ARS-3, corp handouts ARS-6): no live
      // re-read of the personal arsenal mid-battle.
      frozenArsenal: true,
      // ARS-4 salvage: shards to each battle's winner, priced by the fallen enemy
      // composition — credited durably per observed batch (server-side, outside the
      // reducer; bots have no account and earn nothing).
      onEvents: (events) => {
        for (const [winner, shards] of salvageFromEvents(events, dropTables)) {
          const accountId = seatAccount[winner];
          if (!accountId) continue;
          void stores.dropStore.addShards(accountId, shards).catch((err: unknown) => {
            process.stderr.write(
              `salvage credit failed for ${accountId} — ${err instanceof Error ? err.message : String(err)}\n`,
            );
          });
        }
      },
        onEnd: (_winner: string | null, rewards) => {
          void avaSweeps.deliverResults().catch((err: unknown) => {
            process.stderr.write(`ava result delivery failed: ${String(err)}\n`);
        });
        // Meta rewards and the pity-guarded drop are delivered independently
        // from committed snapshots; this observer retains commander XP only.
        if (rewards) {
          // Commander XP (SES-2): та же банковка, что у обычного матча, но карта мест —
          // РОСТЕР сессии, а не посадочные записи: AvA-игрок, ни разу не подключившийся,
          // кресло в матче держит, а посадочной записи не оставил, и по позывному его
          // не найти.
          bankXp(async () => seatAccount, rewards);
        }
      },
    };
  },
});

// Seed the `dev` match into the store on boot if absent, so the registry can load it on the
// first connection (dev continuity — a real match is created via the SV-2.4 /matches API).
if (!(await stores.store.load('dev'))) {
  const seed = createDevMatch(data, { id: 'dev', time: bootTime, matchRewardPolicy: officialRewardPolicy(metaCatalog.finalMatch, 1) });
  const snapshot = snapshotOf(seed);
  if (auth) snapshot.state = initializeOrdinaryArsenal(snapshot.state, data);
  await stores.store.save(snapshot);
}

const registry = new LazyRoomRegistry({ load: loadMatch });
const refreshAccountArsenal = async (who: { accountId: string; login: string }): Promise<void> => {
  // HPR-1.7.3: a hull whose shards reached the threshold enters the arsenal before the
  // snapshot is taken (idempotent, so it also repairs a grant lost between two writes).
  await grantAssembledHulls(stores.arsenalStore, who.accountId, await stores.metaEconomy.read(who.accountId), data, Date.now());
  await syncAccountArsenal({ ...who, arsenal: stores.arsenalStore, accounts: stores.accountStore, registry,
    isOrdinary: async (id) => !(await stores.sessionStore.byMatch(id)) });
};
refreshGrantedArsenal = async (accountId) => {
  const user = await stores.userStore.findById(accountId);
  if (user) await refreshAccountArsenal({ accountId, login: user.login });
};

// The dev-grade match create/join API (SV-2.4): a nick claims a seat first-come (shared
// with the ?nick= WS login) and gets a short-lived join token for the authenticated
// handshake. NOT an authorization boundary — see matchApi.ts. It is only exposed when auth
// is configured (its whole job is minting join tokens), so a default dev server has no
// unauthenticated HTTP write surface; a per-process creation cap bounds abuse until a real
// deployment gates creation behind identity + a rate-limit.
const accountStore = stores.accountStore; // durable alongside the match when DATABASE_URL is set
const MAX_MATCHES = 1000;
let matchCount = 1; // the seeded 'dev' match

// AvA orchestrator (AVA-7): turns a LOCKED matchup into a live AvA session — pick a map,
// seat the roster into fixed slots (allies grouped, empty slots → AI), build a peaceful
// (S5) state, and raise the room by persisting its first snapshot (the lazy registry loads
// it on connect, like any match). `resolveAvaSeat` then sits each rostered account in ITS
// slot on join; the sweep raises sessions for freshly-locked matchups with no client needed.
// Corp-arsenal rentals (ARS-6): a head/officer hands a corp-owned item to a rostered
// fighter before lock; the orchestrator merges it into that seat's ARS-3 snapshot at
// launch, and the war-end hook (matchExtras.onEnd, below) returns every active
// rental for the matchup exactly once (durability sink, ARS-0.3 — always returns,
// win or lose).
const corpArsenalService = new CorpArsenalService({
  corpStore: stores.corpStore,
  arsenalStore: stores.arsenalStore,
  rentStore: stores.corpRentStore,
  challengeStore: stores.challengeStore,
  rosterStore: stores.rosterStore,
});

const avaMaps = loadAvaMaps(data);
const avaOrchestrator = new AvaOrchestrator({
  challengeStore: stores.challengeStore,
  rosterStore: stores.rosterStore,
  sessionStore: stores.sessionStore,
  data,
  maps: avaMaps.pool,
  retiredMaps: avaMaps.retired,
  manifest: MODULE_MANIFEST_VERSION, // the module graph `createMatchLoader` resumes under
  createRoom: createAvaRoom({ stores, data }),
  // CORP-4: no map fits the locked roster — cancel the battle and refund the challenge.
  cancel: (matchupId) => avaService.cancelLocked(matchupId),
  // AVA-8 (S6): the peace period, then the war opens on a timer. Env-tunable for
  // playtests (a real day is too long to watch); the MVP default is 24h.
  peaceMs: Number(process.env.AVA_PEACE_MS ?? '') || undefined,
  // Open the war on the LIVE room: load it through the registry (a hibernated match
  // wakes), submit the system declarations via the server-action path (past the wire
  // deny — the orchestrator owns the stances). Deterministic action ids make a
  // re-submitted batch idempotent; false on any transient failure → the sweep retries.
    isMatchEnded: async (matchId) => (await stores.store.load(matchId))?.status === 'ended',
  escalateWar: async (matchId) => {
    const room = await registry.resolve?.(matchId);
    if (!room) return false; // snapshot missing/unloadable — retry next sweep
    return declareAvaWar(room, matchId);
  },
  // AVA-8 (S7): settle the ended war — archive the matchup, record the outcome,
  // award influence to the winning corp (exactly-once by the locked→ended gate).
  // CORP-9: with the battle's breakdown, counted from its ended snapshot.
  settle: (matchupId, winnerSide, report) => avaService.settleMatch(matchupId, winnerSide, report),
  endedState: async (matchId) => (await stores.store.load(matchId))?.state ?? null,
  loginsOf: (accountIds) => stores.userStore.loginsOf(accountIds),
  // ARS-3: snapshot each rostered account's arsenal at launch — the seat builds
  // only what it owned at the lock (GDD §2); later purchases wait for LARS-1.
  arsenalOf: async (accountId) => arsenalSnapshotOf(await stores.arsenalStore.listOf(accountId, 'match')),
  // ARS-6: whatever the corp rented this account for THIS war rides in too.
    corpRentalOf: (accountId, matchupId) =>
      corpArsenalService.rentedArsenalOf(accountId, matchupId),
});

// Identity gate (SE-1.x): resolve the caller from the session token. Shared by the
// match API (create/join claim seats for the session's account) and the corp API
// (every corp intent acts as the session's account).
const identify: MatchApiDeps['identify'] = verifySession
  ? async (request) => {
      const header = request.headers.authorization;
      if (typeof header !== 'string' || !header.startsWith('Bearer ')) return null;
      const verified = await verifySession(header.slice('Bearer '.length).trim());
      // Signature is not enough: re-check the session against the CURRENT password so a
      // password reset revokes older sessions at the seat gate (SE-1.x).
      const identity = verified.ok ? await liveSession(verified.claim, stores.userStore) : null;
      if (identity) securityAudit?.identify(request, identity.accountId);
      return identity;
    }
  : undefined;

// Named so the match factory (below) can invoke it directly — `MatchApiDeps.createMatch` is
// optional (a host may seed out of band), so the deps field alone reads as possibly-undefined.
const createMatch = async (official = false, reservedId?: string, timeScale = 1, metadata?: PlayerMatchDetails): Promise<CreatedMatch> => {
  if (matchCount >= MAX_MATCHES) throw new Error('match capacity reached'); // → 500, bounded
  const matchId = reservedId ?? await freeMatchId(async (id) => (await stores.store.load(id)) !== null);
  const time = Date.now();
  const clock = preparationClock(metadata?.preparationMinutes, time, timeScale, time);
  const seed = createDevMatch(data, { id: matchId, time, startingStock: metadata?.startingStock, ...(clock ? { initialClock: clock } : {}), ...(clock || reservedId || timeScale !== 1 ? { initiallyStarted: true, timeScale } : {}), matchRewardPolicy: officialRewardPolicy(metaCatalog.finalMatch, timeScale, official) });
  const snapshot = snapshotOf(seed, metadata);
  snapshot.state = withMatchRules(snapshot.state, metadata?.goldActions, metadata?.randomSpawn, metadata?.darkFog);
  pinChartCells(snapshot.state);
  if (auth) snapshot.state = initializeOrdinaryArsenal(snapshot.state, data);
  await stores.store.save(snapshot);
  matchCount += 1;
  return { matchId, seats: Object.keys(seed.state.players) };
};
const matchApi: MatchApiDeps = {
  settings: hostMatchSettings(1),
  createMatch: request => createMatch(false, request?.reservedId, request?.timeScale, request),
  // Per-account create quota: running matches an account created through the route.
  ongoingCreatedMatchIds: account => stores.store.ongoingMatchIds(account),
  // ENTRY-1: `preferredSlot`/`preferredFaction` доезжают до резолвера и до состояния.
  // Раньше эта реализация принимала ТРИ параметра из пяти, объявленных `MatchApiDeps`, и
  // два последних молча роняла: функция с меньшим числом параметров совместима с более
  // широкой сигнатурой, поэтому TypeScript такое пропускает. Прототипный хост
  // (`game-client/netserver.ts`) BF-30 реализовывал, канонический — нет, и разъезд не
  // проявлялся ровно потому, что играли на прототипном.
    join: async (
      matchId,
      { nick, accountId, pwfp, preferredSlot, preferredFaction, preferredScientists },
    ) => {
    const snap = await stores.store.load(matchId);
    if (!snap) return { error: 'E_NO_MATCH' };
    if (!signToken) return { error: 'E_AUTH_DISABLED' }; // no token auth configured
    // AvA session (AVA-7): a rostered account plays its FIXED slot; a non-rostered one is
    // refused. `null` ⇒ an ordinary match → the normal first-come seat resolver.
    const ava = accountId ? await avaOrchestrator.resolveAvaSeat(matchId, accountId) : null;
    if (ava && !ava.ok) return { error: 'E_NOT_ROSTERED' };
    // Резолвер зовём ТОЛЬКО вне AvA: у рострованного место фиксировано, а лишний вызов
    // занял бы ему второе кресло.
    const resolved = ava
      ? undefined
      : await accountStore.resolveSeat(
          matchId,
          nick,
          ...spawnCandidates(Object.keys(snap.state.players), snap.state.match.randomSpawn, preferredSlot),
        );
    const seatId = ava?.playerId ?? resolved?.playerId;
    const claim = seatClaim({
      avaPlayerId: ava?.playerId,
      resolved,
      // Возврат решает состояние, а не хранилище: бронь без заявки — это всё ещё первый
      // захват (правило 6 в joinSeat.ts). На AvA-месте брони нет вовсе (правило 1).
        claimed: seatId !== undefined
          ? snap.state.players[seatId]?.claimedAt !== undefined
          : undefined,
      preferredFaction,
      // Дома ЭТОГО матча — ровно то, что сервер отдаёт в `/matches/:id/seats` и из чего
      // клиент рисует выбор. Проверять по каталогу данных было бы шире предложенного
      // (см. правило 4 в joinSeat.ts).
      knownFactions: [...new Set(Object.values(snap.state.players).map((p) => p.faction))],
    });
    // ENTRY-3: заявка идёт ДЕЙСТВИЕМ через редьюсер, а не записью в состояние.
    // Мутация мимо редьюсера не попадает в лог реплея — воспроизведение выдавало бы
    // дом из стартового снимка, то есть другие пассивки и другой радиус радара.
    // Комнату могло не поднять (снимок недоступен) — тогда вход всё равно состоится,
    // просто без применённого выбора: отказывать во входе из-за этого нельзя.
    // Отказ на любом шаге отпускает кресло, которое забронировал этот вход (PT-09).
    const room = claim.ok ? await registry.resolve?.(matchId) : undefined;
    const seat = await admitSeat({
      matchId,
      claim,
      reserved: resolved?.isNew === true,
      release: () => accountStore.releaseSeat(matchId, nick),
      room,
      scientists: preferredScientists,
      ...(accountId ? { scientistAccount: () => stores.metaEconomy.read(accountId) } : {}),
      ...(accountId && !ava ? { heroPresets: () => stores.profileStore.heroPresets(accountId), heroStars: collection => accountHeroStars(stores.metaEconomy, accountId, collection) } : {}),
    });
      if (!seat.ok)
        return { error: seat.error, ...(seat.reason !== undefined ? { reason: seat.reason } : {}) };
    if (room) await stores.store.save(snapshotOf(room));
    if (accountId && !ava) {
      await grantStarterArsenal(stores.arsenalStore, accountId, starterArsenal, Date.now());
      await refreshAccountArsenal({ accountId, login: nick });
    }
    return {
      playerId: seat.playerId,
      token: await signToken(matchId, seat.playerId, accountId, pwfp),
    };
  },
  // Wired ⇒ create/join require a session from /auth/login — the session's login IS
  // the seat nick, so nobody claims a seat as somebody else.
  identify,
};

if (auth) await stores.botRoster.ensureRoster();
if (auth && !allowedOrigins) {
  process.stderr.write(
    'warning: AUTH is on but ALLOWED_ORIGINS is unset — no Origin allowlist (CSWSH). ' +
      'Set ALLOWED_ORIGINS before exposing this beyond a trusted network.\n',
  );
}

// The medal catalog (MED-1) is fixed data (`data/medals.json`), validated once at boot:
// the medal service grants from it, and the AvA settlement announces a corp reaching a
// corp medal's condition in the news feed (CORP-1).
const medalCatalog = loadMedalCatalog();

// AvA service (AVA-2/3/4/6/8): readiness pool + challenge state machine + roster window
// + settlement over the durable stores. One instance is shared by the HTTP API and the
// sweeps.
  const avaService =
    remoteAva ??
    stores.corporateServices?.ava ??
    new AvaService({
  corpStore: stores.corpStore,
  challengeStore: stores.challengeStore,
  rosterStore: stores.rosterStore,
  resultStore: stores.resultStore,
  feedStore: stores.feedStore,
  medals: medalCatalog,
});

// Medals (MED-1, corporations.md §3): objective, server-checked corp achievements from the
// AvA match history, over the catalog above; the service authorizes the head/officer
// manual-grant path over the durable stores.
  const medalService =
    stores.corporateServices?.medals ??
    new MedalService({
  corpStore: stores.corpStore,
  resultStore: stores.resultStore,
  medalStore: stores.medalStore,
  catalog: medalCatalog,
});

// The AvA background loop (avaSweeps.ts, shared with the players' host): result
// delivery, the war clock, expiry and roster windows, sessions for locked matchups and
// the return of a cancelled battle's handouts. Built before the server listens, so a
// match that ends on its first load already finds it; started once the server is up.
const avaSweeps = createAvaSweeps({
  collectionStore: stores.metaEconomy,
  sessionStore: stores.sessionStore,
  resultStore: stores.resultStore,
  ava: avaService,
  orchestrator: avaOrchestrator,
  corpArsenal: corpArsenalService,
  maintenance: () => process.env.CORPORATIONS_MAINTENANCE === '1',
  log: (message) => process.stderr.write(`${message}\n`),
});

// Match factory (SV-2.5): keep OPEN_MATCHES joinable matches available so the feed is
// never empty — when one fills or ends, seed another. The open count is read from the
// durable store, so a restart reconciles instead of over-creating. OPEN_MATCHES=0 off.
const OPEN_MATCHES = Number(process.env.OPEN_MATCHES ?? '3') || 0;
// ADM-1: logins that may command a match roster (`ADMIN_LOGINS=alice,bob`). Authority
// sits on the ACCOUNT, not on a shared token: the log names who kicked whom, and a
// password reset revokes it along with the session. Empty ⇒ no admin routes at all.
const ADMIN_LOGINS = adminLoginsFromEnv(process.env.ADMIN_LOGINS);
const MATCH_CAPACITY = 2; // createDevMatch seats green/red — a match is full at 2
const keeper =
  OPEN_MATCHES > 0
    ? new MatchKeeper({
        target: OPEN_MATCHES,
        max: MAX_MATCHES,
        capacity: MATCH_CAPACITY,
        listOngoing: () => stores.store.ongoingMatchIds(),
        occupiedSeats: (id) => accountStore.occupiedSeats(id),
        create: async () => {
          await createMatch(true);
        },
        onError: (err) =>
          process.stderr.write(
            `match factory: seed failed — ${err instanceof Error ? err.message : String(err)}\n`,
          ),
      })
    : null;

const server = createMultiplayerServer({
  registry,
  host,
  port,
  logger: true, // structured pino logs for boot/shutdown (dev harness → prod entrypoint)
  // Behind a TLS-terminating proxy (Caddy), set TRUST_PROXY=1 so request.ip (and the
  // auth API's per-IP rate limit) sees the client, not the proxy.
  trustProxy: process.env.TRUST_PROXY === '1',
  // Лимиты WS-рукопожатия на адрес (`WS_RATE_MAX` / `WS_RATE_WINDOW_MS` / `WS_MAX_PER_IP`);
  // без переменных — дефолты `wsServer.ts`.
  ...wsLimitsFromEnv(process.env),
  // RS-5.1: native TLS — set TLS_KEY_FILE+TLS_CERT_FILE to serve wss:// in-process (no
  // proxy needed). Unset ⇒ undefined ⇒ plain ws (a proxy may still terminate upstream).
  tls: tlsFromEnv(process.env),
  // /ready is red while the durable store is unreachable, so a load balancer stops
  // routing new traffic without failing liveness (/health).
  ready: () => stores.store.ping?.() ?? Promise.resolve(true),
  // ZTP-1.1: /health names the running build (short commit sha baked in by image.yml).
  version: buildVersion(process.env.GIT_SHA),
  // Aggregate metrics also accept the separate observer credential.
  operatorToken: operatorTokenFromEnv(process.env),
  metricsReaderToken: metricsReaderTokenFromEnv(process.env),
  auth,
  // A join token is bound to the account's password: a reset refuses the old one here.
  ...(auth
    ? {
        accountPwfp: (accountId: string) => currentPwfp(stores.userStore, accountId),
        accountSeat: async (matchId: string, accountId: string) => {
          const ava = await avaOrchestrator.resolveAvaSeat(matchId, accountId);
          if (ava) return ava.ok ? ava.playerId : null;
          const user = await stores.userStore.findById(accountId);
          return user ? accountStore.seatOf(matchId, user.login) : null;
        },
      }
    : {}),
  allowedOrigins,
  securityAudit,
  accountStore, // dev ?nick= WS login (when auth is off)
  seatLock: SEAT_LOCK, // REL-5: nick+ticket identity; `?player=` alone is refused when on
  httpRoutes: (app) => {
    const vk = auth && signSession ? vkLoginConfig(process.env) : null;
    const discordOn = !!auth && !!signSession && discordOAuthEnabled(process.env, allowedOrigins?.[0]);
    app.get('/auth/status', async (_request, reply) => reply.header('Cache-Control', 'no-store').send({
      ...publicRegistrationTerms(), vk: !!vk, enabled: !!auth, accountDeletion: !!auth && !!process.env.DATABASE_URL && process.env.ACCOUNT_DELETION_ENABLED === '1', discord: discordOn,
    }));
    // The open-matches feed is PUBLIC and read-only — browsing joinable matches precedes
    // login and works with or without auth. Joining still needs a session (SE-1.x).
    registerOpenMatchesFeed(app, {
      listOngoing: () => stores.store.ongoingMatchListings?.() ?? stores.store.ongoingMatchIds(),
      occupiedSeats: (id) => accountStore.occupiedSeats(id),
      capacity: MATCH_CAPACITY,
    });
    // The public AvA feed (AVA-9) — confirmed matchups + results, read-only, no session.
    registerAvaFeed(app, { service: avaService });
    // The news feed (CORP-1) — the admin's announcements + corporation and battle facts,
    // public like the AvA feed it grew from.
    registerNewsApi(app, { feed: stores.feedStore, announcements: stores.announcementStore,
      monumentsOf: (ids) => stores.corpStore.monumentsOf(ids),
      playerMedals: stores.metaEconomy, identify,
      membershipOf: (id) => stores.corpStore.membershipOf(id) });
    // The account + match WRITE surface only when auth is on (it mints tokens); no auth ⇒
    // the insecure dev ?player= handshake only. It sits behind @fastify/rate-limit in an
    // ENCAPSULATED scope so the coarse per-IP backstop covers only these write routes —
    // liveness probes (/health, /ready) and the feed on the parent app stay unthrottled
    // for load balancers. The route modules keep their own tighter, uniform-401-preserving
    // per-endpoint budgets on top (defence in depth on the auth path).
    // ARS-2: общий грант новичка — один для парольной регистрации и Discord (AC-1.1).
    const onRegistered = async (accountId: string) => {
      try { await stores.registrationRewards.ensure(accountId); }
      catch { process.stderr.write(`registration reward deferred for ${accountId}\n`); }
      try {
        await grantStarterArsenal(stores.arsenalStore, accountId, starterArsenal, Date.now());
      } catch (err) {
        process.stderr.write(
          `starter arsenal grant failed for ${accountId} — ${err instanceof Error ? err.message : String(err)}\n`,
        );
      }
    };
    if (auth && signSession) {
      void app.register(async (scope) => {
        registerMetaCommerce(scope, metaEconomy, stores.metaEconomy);
        await scope.register(rateLimit, { max: 100, timeWindow: '1 minute' });
        const verifyRegistration = registerAuthApi(scope, {
          verifyVkRegistration: vk ? vkRegistrationVerifier(vk) : undefined,
          securityAudit,
          users: stores.userStore,
          sendRecoveryMail, registrationMail: registrationMail ?? null,
          signSession,
          verifySession,
          accountDeletionEnabled: process.env.ACCOUNT_DELETION_ENABLED === '1' && !!process.env.DATABASE_URL,
          onSessionsRevoked: async (accountId) => {
            revokeAccountConnections(registry, accountId);
            await stores.pushStore.revokeAndroid(accountId);
          },
          // A new password closes the account's open game sockets in every live match.
          onPasswordChanged: async (accountId) => {
            revokeAccountConnections(registry, accountId);
            await stores.pushStore.revokeAndroid(accountId);
          },
          // Retunable per deployment (`AUTH_RATE_MAX` / `AUTH_RATE_WINDOW_MS`): behind a
          // proxy every player shares one source address, so the default budget — sized
          // for one lobby — is the thing a bigger deployment raises first.
          ...authRateFromEnv(process.env),
          // Recovery (SE-1.x): mounts /auth/recover + /auth/reset only when RESET_BASE_URL
          // and the SMTP transport is configured; missing transport refuses startup.
          ...(signReset && verifyReset && resetBaseUrl
            ? { signReset, verifyReset, resetBaseUrl }
            : {}),
          // ARS-2: every fresh account starts with the data-driven blueprint set —
          // "an empty arsenal" never exists. Idempotent end to end (deterministic
          // item ids + first-write-wins grant), so a crashed grant re-runs safely.
          onRegistered,
        });
        if (vk) registerVkLogin(scope, vk, stores.userStore, signSession);
        if (discordOn) mountDiscordOAuth(scope, { verifyRegistration, users: stores.userStore, signSession, onRegistered, fallbackOrigin: allowedOrigins?.[0] });
        registerMatchApi(scope, { ...matchApi, ...(identify ? { pressEnabled: true } : {}), privateRooms: privateMatches(stores.metaEconomy, id => metaEconomy.hasAddon(id, 'matchHost'), (id, login) => stores.accountStore.seatOf(id, login)), canCreate: matchCreationAccess(process.env), canConfigure: matchCreationAccess(process.env, false) ?? (() => false) });
        // Corporations (CORP-0) — session-gated on every route: the acting identity
        // comes from the session, so the API only exists where sessions do.
        if (identify) {
          mountPressMatches(scope, identify, { matches: stores.store, rooms: registry, accounts: stores.accountStore, users: stores.userStore, bots: stores.botRoster });
          registerPlayerActivityApi(scope, {
            store: stores.playerActivity,
            identify,
            operator: (req) => isMetricsReaderRequest({remoteAddress:req.raw.socket.remoteAddress,headers:req.headers},operatorTokenFromEnv(process.env),metricsReaderTokenFromEnv(process.env)),
            ...(allowedOrigins ? { allowedOrigins } : {}),
          });
          registerCorporateMaintenance(scope, process.env.CORPORATIONS_MAINTENANCE === '1');
          const founding = corpFoundingReader(stores.metaEconomy, stores.commanderStore);
          if (corporationsEndpoint) {
            registerCorporateGateway(scope, corporationsEndpoint, identify, { founding });
          } else {
            registerCorpApi(scope, {
              founding,
              service: stores.corporateServices?.corp ?? new CorpService({ store: stores.corpStore }),
              identify,
            });
            registerAvaApi(scope, { service: avaService, identify });
            registerMedalApi(scope, { service: medalService, identify });
          }
          // Arsenal witryna (ARS-5) — read-only, session-gated: my own items only.
          registerMailbox(scope, stores.metaEconomy, identify);
          registerArsenalApi(scope, { store: stores.arsenalStore, economy: stores.metaEconomy, presets: { store: stores.profileStore, data }, identify });
          registerCorpMaterialsApi(scope, new CorpMaterials({ store: stores.metaEconomy, catalog: metaCatalog, corps: stores.corpStore }), identify, process.env.CORPORATIONS_MAINTENANCE !== '1');
          registerMetaEconomyApi(scope, {
            economy: metaEconomy,
            identify,
            onChanged: refreshAccountArsenal,
            corpOf: (accountId) => stores.corpStore.membershipOf(accountId),
          });
          // TEC-3.1: a queue speed-up paid in ◆ — debited under a receipt, refunded on refusal.
          registerMatchSpeedupApi(scope, { ledger: new MatchSovereignLedger(stores.metaEconomy), identify, seatOf: (id, login) => accountStore.seatOf(id, login), rooms: registry, card: (id) => metaCatalog.materials[id]?.card ?? null });
          registerCommerceOffersRoute(scope);
          registerMatchLikesApi(scope, { likes: stores.likeStore, profiles: stores.profileStore, load: (id) => stores.store.load(id), canRewardLike: rewardDelivery.canRewardLike, reward: (id, like) => metaEconomy.claimLikeReward(id, like), rewardSovereigns: metaCatalog.likes?.giverSovereigns, identify });
            registerProfileApi(scope, {
              friends: stores.friendStore, bots: stores.botRoster,
              corporations: stores.corpStore,
              profiles: stores.profileStore,
              registrationRewards: stores.registrationRewards,
              users: stores.userStore,
              commanders: stores.commanderStore,
              activePremiumUntil: (accountId) => metaEconomy.activePremiumUntil(accountId),
              cosmetics: (accountId) => metaEconomy.cosmetics(accountId),
              medalRewards: (accountId, lesson) =>
                settleMedalRewards(
                  {
                    profiles: stores.profileStore,
                    commanders: stores.commanderStore,
                    economy: metaEconomy,
                    table: metaCatalog.medals,
                    news: { users: stores.userStore, corps: stores.corpStore },
                  },
                  accountId, lesson,
                ),
              identify,
            });
          // MetaMarket (EC-3) — аукцион мета-предметов: кошелёк, лоты, покупка с
          // атомарной передачей и сжиганием комиссии. Пишущие маршруты под per-IP
          // лимитом (EC-0.3 wash-trading), фаусет по умолчанию выключен.
          registerMetaMarketApi(scope, { market: stores.metaMarket, identify,
            onChanged: refreshAccountArsenal, materialPriceBand: (id, n) => cardPriceBand(metaCatalog.materials[id]?.card, n, data.timeValue.warrantsPerHour),
            canTrade: async (accountId) => (await stores.commanderStore.xpOf(accountId)) >= metaCatalog.market.minimumAccountXp,
            minimumAccountXp: metaCatalog.market.minimumAccountXp, closed: metaCatalog.market.closed === true, ...shelfByXp(metaCatalog.market.shelf, (accountId) => stores.commanderStore.xpOf(accountId)) });
          // Corp-arsenal rentals (ARS-6) — head/officer hands out a corp item.
          registerCorpArsenalProductionApi(scope, { store: stores.metaEconomy, corps: stores.corpStore }, identify);
          registerCorpArsenalApi(scope, { service: corpArsenalService, identify });
          // CORP-9 — the war of one side for the hub's «Битвы»: served here, where the
          // battle runs, not by the corporations authority. A battle nobody plays this
          // minute wakes for the reading, like for an admin's roster, and with nobody at
          // its table goes back to sleep after the idle window.
          registerAvaWarApi(scope, {
            identify,
            corps: stores.corpStore,
            challenges: stores.challengeStore,
            sessions: stores.sessionStore,
            users: stores.userStore,
            battle: async (matchId) => {
              const room = registry.get(matchId) ?? (await registry.resolve(matchId));
              if (!room) return undefined;
              registry.release(matchId);
              return { state: room.state, victoryRules: room.victoryRules };
            },
            data,
          });
          // Friends (FRIENDS-1) — roster + requests, session-gated. Presence is read
          // from the LIVE registry at request time (never stored): a friend seated in
          // a running match reads as «в матче · день N».
          registerFriendApi(scope, {
            service: new FriendService({
              friends: stores.friendStore, bots: stores.botRoster,
              users: stores.userStore,
            }),
            identify,
            matches: {
              // Only LOADED rooms are consulted: a hibernated match means nobody is
              // playing it this second, which is exactly what presence asks about.
              // Waking rooms to answer a friend-list paint would be the tail wagging
              // the dog (and would defeat hibernation entirely).
              seatOf: async (login) => {
                for (const id of registry.ids()) {
                  if (!(await stores.accountStore.seatOf(id, login))) continue;
                  const room = registry.get(id);
                  if (!room) continue;
                  const days = Math.floor(room.state.time / MS_PER_DAY);
                  return { matchId: id, days };
                }
                return null;
              },
              // FRIENDS-2: an invite is valid only into a match its sender plays.
              holdsSeat: async (matchId, login) =>
                (await stores.accountStore.seatOf(matchId, login)) !== null,
            },
          });
          // Leaderboards (RANK-1) — «Рейтинги» in the hub: commander XP + corp
          // influence in ONE response, because the screen shows them as tabs and
          // switching a tab must not cost a round-trip.
          registerLeaderboardApi(scope, {
            commanders: stores.commanderStore, profiles: stores.profileStore,
            users: stores.userStore,
            corps: stores.corpStore,
            identify,
          });
          registerPlayerReports(scope,{identify,seats:stores.accountStore,users:stores.userStore,measures:stores.chatStore.measures,
            room:async id=> registry.get(id) ?? await registry.resolve?.(id)});
          registerAdminApi(scope, {
            mailbox: stores.metaEconomy,
            identify,
            admins: ADMIN_LOGINS,
            users: stores.userStore,
            announcements: stores.announcementStore,
            roster: async (matchId) => {
              // Load-on-demand: a hibernated match still has a roster to command —
              // an admin asking about it is exactly a reason to wake it.
              const room = registry.get(matchId) ?? (await registry.resolve?.(matchId));
              if (!room) return null;
              const bySeat = new Map(
                (await stores.accountStore.seatedNicks(matchId)).map(
                  (s) => [s.playerId, s.nick] as const,
                ),
              );
              const online = new Set(room.connectedPlayers());
              const ended = room.state.match.status === 'ended';
              const occupied = await stores.accountStore.occupiedSeats(matchId);
              return {
                matchId,
                day: Math.floor(room.state.time / MS_PER_DAY),
                ended,
                // No entry window on this host (SES-2.3 lives on the playtest one):
                // a newcomer can take a freed chair while the match runs and has room.
                entryOpen: !ended && occupied < MATCH_CAPACITY,
                  seats: Object.values(room.state.players)
                    .filter((p) => !p.npc)
                    .map((p) => ({
                  playerId: p.id,
                  name: p.name,
                  faction: p.faction,
                  nick: bySeat.get(p.id) ?? null,
                  seated: p.seated === true,
                  connected: online.has(p.id),
                })),
              };
            },
            kick: async (matchId, nick) => {
              const room = registry.get(matchId) ?? (await registry.resolve?.(matchId));
                const out = await kickSeat({ matchId, room, accounts: stores.accountStore }, nick);
              // The freed chair has to survive a restart: without this the room could
              // hibernate (or the process die) with the kick living only in memory,
              // and the player would come back to a seat the store no longer gives
              // them and the state still holds.
              if (out.ok && room) await stores.store.save(snapshotOf(room));
              return out;
            },
          });
          push.register(scope, identify);
        }
      });
    }
  },
});

const wsBase = await server.listen(); // ws://host:port/matches (multi-match → the base prefix)
const httpUrl = wsBase.replace(/^ws/, 'http').replace(/\/matches.*$/, '');

// Start the factory once the server is up: seed toward OPEN_MATCHES now, then reconcile
// on an interval (a slow, cheap safety net; joins fill matches between ticks).
keeper?.start(30_000);

// AvA sweeps on one interval (avaSweeps.ts) — the same no-client-needed model as the
// offline scheduler. Unref'd so it never holds the process open; each sweep logs its
// own failure, so one bad sweep can't crash the server or hold back the others.
avaSweeps.start(60_000);

process.stdout.write(
  [
    'Void Dominion — server (real core, multi-match)',
    `  state  : ${stores.kind}${stores.kind === 'memory' ? ' (restart loses matches — set DATABASE_URL for durability)' : ' (durable — matches resume on restart)'}`,
    `  matches: lazy registry (load on connect, hibernate when idle, wake for events)`,
    `  factory: ${keeper ? `keeps ${OPEN_MATCHES} open match(es) available · GET ${httpUrl}/matches/open` : 'off (OPEN_MATCHES=0)'}`,
    `  auth   : ${auth ? 'on (join token required — connect with ?token=<jwt>)' : 'off (insecure dev ?player=/?nick=)'}`,
    `  gate   : ${gateFactory ? 'ON (clients MUST send action.v1 envelopes echoing welcome.sessionId)' : 'off (bare actions)'}`,
    `  seats  : ${SEAT_LOCK ? 'locked (nick+ticket identity; a taken seat refuses a bare ?player=)' : 'open — any nick takes any free seat (set SEAT_LOCK=1 for the release posture)'}`,
    `  health : ${httpUrl}/health`,
    ...(auth
      ? [
          `  account: POST ${httpUrl}/auth/register  ·  POST ${httpUrl}/auth/login  {login, password}`,
          `  join   : POST ${httpUrl}/matches  ·  GET ${httpUrl}/matches/dev/join  (Authorization: Bearer <session>)`,
          `           (the session's login is your nick; the seat is claimed for YOUR account)`,
          `  corps  : GET/POST ${httpUrl}/corps  ·  POST ${httpUrl}/corps/:id/<intent>  (session required)`,
          `  ava    : GET ${httpUrl}/ava/pool  ·  POST ${httpUrl}/ava/ready/{corp,player}  ·  POST ${httpUrl}/ava/challenge  (session required)`,
          ADMIN_LOGINS.size > 0
            ? `  admin  : GET ${httpUrl}/admin/matches/:id/roster  ·  POST …/kick {nick}  (commanded by: ${[...ADMIN_LOGINS].join(', ')})`
            : '  admin  : off — set ADMIN_LOGINS=<login,...> to command a match roster (kick)',
        ]
      : [`  dev    : ${wsBase}/dev?player=green  ·  ${wsBase}/dev?player=red`]),
    host === '0.0.0.0'
      ? '  (bound to 0.0.0.0 — connect other devices via this machine’s LAN IP)'
      : '  (set HOST=0.0.0.0 to reach this from another device on the LAN)',
    '',
  ].join('\n'),
);

let shuttingDown = false;
const shutdown = (): void => {
  if (shuttingDown) return; // SIGINT + SIGTERM can both arrive
  shuttingDown = true;
  keeper?.stop(); // stop reconciling before we drain
  // server.close() drains sockets and awaits registry.shutdown() (persist + stop every
  // live match's driver), so there is no separate driver to stop here.
  // Выключение обязано ДОЙТИ до выхода. Раньше цепочка висела без `catch`: сбой закрытия
  // сокетов или пула означал не «вышли с ошибкой», а необработанное отклонение — процесс
  // умирал, не дойдя до `process.exit`, и оркестратор добивал его по таймауту SIGKILL.
  server
    .close()
    .then(() => rewardDelivery.stop())
    .then(() => stores.close())
    .then(() => process.exit(0))
    .catch((err: unknown) => {
      process.stderr.write(`shutdown failed: ${String(err)}\n`);
      process.exit(1);
    });
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
}
