import { allowsRosterBots, isPrivateMatch, validMatchName, validSeatName } from '@void/protocol';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { MatchRegistry } from './matchRegistry';
import { slidingWindowIpLimiter } from './rateLimit';
import { validPreparationMinutes } from './matchClock';
import { matchCreationPermitted, registerMatchCapabilitiesApi } from './matchCapabilitiesApi';
import { parseMatchSettings, PLAYER_MATCH_LIMIT, type MatchSettingsPolicy } from './matchSettings';
export { registerMatchCapabilitiesApi };

/**
 * SV-2.4 — the minimal match create/join HTTP API, so players can actually enter a match
 * on the authenticated path: create a match, then exchange your identity for a join token
 * that gates the WebSocket handshake (SE-0.1).
 *
 * Identity comes through the optional `identify` hook. When wired (login+password accounts,
 * SE-1.x — see authApi.ts), BOTH routes require a valid `Authorization: Bearer <session>`:
 * create is a logged-in action, and join claims the seat for the SESSION'S account (its
 * login is the nick) — a `?nick=` query can no longer impersonate anyone. Without `identify`
 * (dev harness), the legacy first-come `?nick=` behaviour applies, which is NOT an
 * authorization boundary. Upgrading to external identity (OIDC) stays a later brick.
 */

export interface CreatedMatch {
  matchId: string;
  /** The seat player ids a client can `join` (e.g. `['green', 'red']`). */
  seats: string[];
}

export interface JoinResult {
  playerId: string;
  /** A short-lived join token to pass as `?token=` on the WS handshake. */
  token: string;
}

/** A stable failure from `join`, mapped to an HTTP status by the route. `E_NOT_ROSTERED`
 *  is the AvA path (AVA-7): the match is an AvA session and the caller is not on its roster.
 *  `E_ENTRY_CLOSED` is the SES-2.3 entry window: a login that does not already hold a seat is
 *  refused once the window has closed (the join impl checks `seatOf` before assigning a chair).
 *  `E_UNKNOWN_FACTION` (ENTRY-1) is the `faction` query param naming a house the shipped data
 *  does not have: the id is a DATA KEY (`data.factions[...]` feeds passives, starting loadout
 *  and radar range), so an unknown one would silently zero every house bonus instead of
 *  failing — the player would think they play that house while playing none.
 *  `E_CLAIM_REFUSED` (PT-09) is the core refusing the seat claim itself (an unknown
 *  scientist, a duplicate council member); `reason` carries the core's code. The seat this
 *  join reserved is released first, so a refused join never keeps a chair. */
export type JoinFailure = {
  error:
    | 'E_NO_MATCH'
    | 'E_UNAVAILABLE'
    | 'E_MATCH_FULL'
    | 'E_AUTH_DISABLED'
    | 'E_NOT_ROSTERED'
    | 'E_ENTRY_CLOSED'
    | 'E_UNKNOWN_FACTION'
    | 'E_CLAIM_REFUSED';
  reason?: string;
};

/** An authenticated caller, as resolved by the `identify` hook. */
export interface Identity {
  officiates?: string[];
  press?: boolean;
  accountId: string;
  login: string;
  /** The session's password fingerprint (present when `identify` is a live session
   *  check). Stamped into the join token so a password reset revokes it too. */
  pwfp?: string;
}

/** Что игрок принёс на вход: кто он и что выбрал на экране входа (ENTRY-2/3).
 *
 *  ИМЕНОВАННЫЙ объект, а не позиционные параметры — и это не стиль. На позиционных
 *  реализация с МЕНЬШИМ числом аргументов совместима с более широкой сигнатурой, поэтому
 *  канонический сервер полгода принимал три параметра из пяти и молча ронял `slot` с
 *  `faction`, а TypeScript этого не видел (ENTRY-1). С объектом реализация получает вход
 *  целиком; забыть поле всё ещё можно, но это видно в коде, а не прячется в сигнатуре. */
export interface JoinRequest {
  /** Ник места. На аутентифицированном пути — логин сессии, чужим им не назовёшься. */
  nick: string;
  accountId?: string | undefined;
  /** Отпечаток пароля сессии — уходит в join-токен (см. `Identity.pwfp`). */
  pwfp?: string | undefined;
  /** Выбранный стартовый мир (кресло). */
  preferredSlot?: string | undefined;
  /** Выбранный дом. */
  preferredFaction?: string | undefined;
  /** Совет учёных в ЭТУ сессию (≤2 — предел держат схема и модуль). */
  preferredScientists?: readonly string[] | undefined;
}

export interface MatchApiDeps {
  pressEnabled?: true;
  /** Seed + persist a new match; returns its id and seat player ids. Optional: when absent
   *  the `POST /matches` route is not registered — a host that only seeds matches out of band
   *  (e.g. the playtest netserver) exposes join without a public create. */
  privateRooms?: ReturnType<typeof import('./privateMatches').privateMatches>;
  createMatch?(request?: {
    reservedId?: string;
    allowPress?: true;
    rosterBots?: true;
    preparationMinutes?: number;
    name?: string;
    creatorAccountId?: string;
    mapId?: string;
    modeId?: string;
    timeScale?: number;
    goldActions?: boolean;
    startingStock?: import('@void/shared-core').StartingStock;
    randomSpawn?: boolean;
    darkFog?: boolean;
  }): Promise<CreatedMatch>;
  /** Настройки, которые хост умеет применить к новой партии (`matchSettings.ts`). */
  settings?: MatchSettingsPolicy;
  /** Optional host policy, evaluated only against a live authenticated identity. */
  canCreate?(identity: Identity): boolean | Promise<boolean>;
  /** Advanced organiser settings can be restricted independently of creation. */
  canConfigure?(identity: Identity): boolean | Promise<boolean>;
  /** Explicit allowlist for user-selected maps; absent = default only. */
  mapIds?: readonly string[];
  /** Explicit allowlist for user-selected game modes (`data.modes`); absent = the host
   *  offers no choice and any `modeId` in the body is refused. Checked HERE rather than
   *  left to `resolveMatchConfig` in the room: an unknown mode there throws after the
   *  session was already seeded and persisted, so the caller would get a 500 and the
   *  store a half-born match. Same shape as `mapIds` — a bad name is a 400, not a
   *  silent fallback to the default mode (BRW-0). */
  modeIds?: readonly string[];
  /** Resolve `nick` to a seat in `matchId` and mint its join token, or a stable failure:
   *  the match does not exist, every seat is taken, or token auth is not configured.
   *  `accountId` is stamped into the join token when the caller is authenticated.
   *  `preferredSlot` (REL-7): the player's chosen slot id (e.g. "p3"); the server
   *  reserves it if free, falls back to any free slot if not. */
  join(matchId: string, req: JoinRequest): Promise<JoinResult | JoinFailure>;
  /** Resolve the caller's identity from the request (session token), or null when the
   *  request carries no valid session. Wired ⇒ create/join REQUIRE identity (401 E_AUTH)
   *  and the session's login IS the nick. Absent ⇒ legacy `?nick=` dev behaviour. */
  identify?(request: FastifyRequest): Promise<Identity | null>;
  /** Ids of the matches still running (`MatchStore.ongoingMatchIds`). Wired together
   *  with `identify`, it turns on the per-account create quota: an account may have at
   *  most `createQuota` running matches that it created through this route. */
  ongoingMatchIds?(): Promise<readonly string[]>;
  /** Production stores enforce this limit atomically at the first save as well. */
  ongoingCreatedMatchIds?(accountId: string): Promise<readonly string[]>;
  /** Per-account quota on running matches it created (default `PLAYER_MATCH_LIMIT`). */
  createQuota?: number;
  /** Injectable clock + limits for the per-IP rate limit (deterministic tests). */
  now?: () => number;
  rateMax?: number;
  rateWindowMs?: number;
}

const STATUS: Record<JoinFailure['error'], number> = {
  E_NO_MATCH: 404,
  E_UNAVAILABLE: 503,
  E_MATCH_FULL: 409,
  E_NOT_ROSTERED: 403,
  E_ENTRY_CLOSED: 403,
  // 400, а не 403: это не «нельзя», а «в запросе чушь» — клиент прислал дом, которого
  // в данных нет. Отличать важно, иначе экран выбора покажет «вас не пускают» там, где
  // на деле разъехались данные клиента и сервера.
  E_UNKNOWN_FACTION: 400,
  // Тоже «в запросе чушь»: ядро не приняло выбор (совет), кресло уже отпущено.
  E_CLAIM_REFUSED: 400,
  E_AUTH_DISABLED: 501,
};

/** Both write routes mutate durable state (seed a match, claim a seat), so both sit
 *  behind a per-IP sliding-window rate limit — a create/join-spray brake mirroring the
 *  auth API's limiter. A bounded map (oldest window evicted first) keeps an
 *  address-spraying client from growing memory. */
const RATE_MAX = 30; // create+join attempts per IP per window (shared budget)
const RATE_WINDOW_MS = 60_000;
const RATE_MAX_IPS = 10_000;

const CREATE_QUOTA_ACCOUNTS = 10_000; // bounded tracker: oldest account evicted first

export function registerMatchApi(app: FastifyInstance, deps: MatchApiDeps): void {
  const identify = deps.identify;
  const now = deps.now ?? ((): number => Date.now());
  const rateMax = deps.rateMax ?? RATE_MAX;
  const rateWindowMs = deps.rateWindowMs ?? RATE_WINDOW_MS;
  const rateLimited = slidingWindowIpLimiter({
    now,
    max: rateMax,
    windowMs: rateWindowMs,
    maxIps: RATE_MAX_IPS,
  });

  // Only mounted when the host seeds matches through the API. A host that seeds out of
  // band (netserver) omits `createMatch` and gets the join route alone.
  const createMatch = deps.createMatch;
  registerMatchCapabilitiesApi(app, deps);
  if (createMatch) {
    const createQuota = deps.createQuota ?? PLAYER_MATCH_LIMIT;
    /** Account → the matches it created here, each with the order it was recorded in
     *  (pruned to the running ones on the account's next create). In memory: after a
     *  restart older matches no longer count, which a player cannot trigger, so the quota
     *  still holds between restarts. */
    const created = new Map<string, Array<{ id: string; order: number }>>();
    let recorded = 0;
    /** Account → creations in flight, so parallel requests cannot all pass the check. */
    const inFlight = new Map<string, number>();
    app.post('/matches', async (request: FastifyRequest, reply: FastifyReply) => {
      if (rateLimited(request.ip)) {
        void reply.code(429);
        return { error: 'E_RATE_LIMIT' as const };
      }
      const who = identify ? await identify(request) : null;
      if (identify && !who) {
        void reply.code(401);
        return { error: 'E_AUTH' as const };
      }
      const password = (request.body as { roomPassword?: unknown } | null)?.roomPassword;
      const privateRoom = password !== undefined;
      if (privateRoom && (typeof password !== 'string' || password.length < 4 || password.length > 128))
        return reply.code(400).send({ error: 'E_BAD_PASSWORD' });
      if (privateRoom ? !who || !deps.privateRooms || !(await deps.privateRooms.entitled(who.accountId)) :
          !(await matchCreationPermitted(who, deps.canCreate))) {
        return reply.code(403).send({ error: 'E_FORBIDDEN' });
      }
      const body = request.body;
      if (body !== undefined && (body === null || typeof body !== 'object' || Array.isArray(body))) {
        void reply.code(400);
        return { error: 'E_BAD_PAYLOAD' as const };
      }
      const mapId = (body as { mapId?: unknown } | undefined)?.mapId;
      if (mapId !== undefined && (typeof mapId !== 'string' || !deps.mapIds?.includes(mapId))) {
        void reply.code(400);
        return { error: 'E_UNKNOWN_MAP' as const };
      }
      const modeId = (body as { modeId?: unknown } | undefined)?.modeId;
      if (modeId !== undefined && (typeof modeId !== 'string' || !deps.modeIds?.includes(modeId))) {
        void reply.code(400);
        return { error: 'E_UNKNOWN_MODE' as const };
      }
      const parsed = parseMatchSettings(body as Record<string, unknown> | undefined, deps.settings ?? {});
      if (!parsed.ok) return reply.code(400).send({ error: parsed.code });
      if (parsed.settings.rosterBots && (privateRoom || modeId !== undefined || !allowsRosterBots(mapId)))
        return reply.code(400).send({ error: 'E_BAD_SETTINGS' });
      const minutes = (body as { preparationMinutes?: unknown } | undefined)?.preparationMinutes;
      if (minutes !== undefined && !validPreparationMinutes(minutes))
        return reply.code(400).send({ error: 'E_BAD_SETTINGS' });
      const allowPress = (body as { allowPress?: unknown } | undefined)?.allowPress;
      if (allowPress !== undefined && typeof allowPress !== 'boolean') return reply.code(400).send({ error: 'E_BAD_PAYLOAD' });
      if (allowPress && !deps.pressEnabled) return reply.code(403).send({ error: 'E_FORBIDDEN' });
      const configure = deps.canConfigure ?? deps.canCreate;
      if ((allowPress || minutes !== undefined) &&
          !(who && configure && await configure(who) && await matchCreationPermitted(who, deps.canCreate)))
        return reply.code(403).send({ error: 'E_FORBIDDEN' });
      const rawName = (body as { name?: unknown } | undefined)?.name;
      if (rawName !== undefined && (typeof rawName !== 'string' || !validMatchName(rawName.trim())))
        return reply.code(400).send({ error: 'E_BAD_MATCH_NAME' });
      const name = rawName?.trim();
      const picked = {
        ...(minutes ? { preparationMinutes: minutes } : {}),
        ...(allowPress === true ? { allowPress: true as const } : {}),
        ...(name ? { name } : {}),
        ...(who && deps.ongoingCreatedMatchIds ? { creatorAccountId: who.accountId } : {}),
        ...(mapId !== undefined ? { mapId } : {}),
        ...(modeId !== undefined ? { modeId } : {}),
        ...parsed.settings,
      };
      const choice = Object.keys(picked).length ? picked : undefined;
      const seed = async () => {
        if (privateRoom) return createMatch({ ...choice, goldActions: false, reservedId: await deps.privateRooms!.reserve(who!, password as string) });
        return choice ? createMatch(choice) : createMatch();
      };
      if (who && deps.ongoingCreatedMatchIds) {
        if ((await deps.ongoingCreatedMatchIds(who.accountId)).length >= createQuota)
          return reply.code(429).send({ error: 'E_MATCH_QUOTA' });
        try { return await seed(); }
        catch (error) {
          if (error instanceof Error && error.message === 'E_MATCH_QUOTA')
            return reply.code(429).send({ error: 'E_MATCH_QUOTA' });
          throw error;
        }
      }
      const listOngoing = deps.ongoingMatchIds;
      if (!who || !listOngoing) return seed();
      const account = who.accountId;
      const listedAfter = recorded;
      const running = new Set(await listOngoing());
      // From here to the reservation below nothing awaits, so the check and the
      // reservation are one step. A match recorded while the list was being read is not
      // in it yet and still counts.
      const mine = (created.get(account) ?? []).filter(
        (m) => running.has(m.id) || m.order >= listedAfter,
      );
      if (mine.length + (inFlight.get(account) ?? 0) >= createQuota) {
        void reply.code(429);
        return { error: 'E_MATCH_QUOTA' as const };
      }
      inFlight.set(account, (inFlight.get(account) ?? 0) + 1);
      try {
        const match = await seed();
        const kept = (created.get(account) ?? []).filter(
          (m) => running.has(m.id) || m.order >= listedAfter,
        );
        created.delete(account); // re-insert: insertion order = last create
        created.set(account, [...kept, { id: match.matchId, order: recorded++ }]);
        if (created.size > CREATE_QUOTA_ACCOUNTS) {
          const oldest = created.keys().next().value;
          if (oldest !== undefined) created.delete(oldest);
        }
        return match;
      } finally {
        const left = (inFlight.get(account) ?? 1) - 1;
        if (left > 0) inFlight.set(account, left);
        else inFlight.delete(account);
      }
    });
  }

  /** Что игрок выбрал ДО входа, из строки запроса (REL-7 место, BF-30 дом, ENTRY-4 совет).
 *
 *  Одна функция на обе ветки роута — аутентифицированную и ник-овую. Копия здесь стоила
 *  бы того же, что стоила везде: ветки разъехались бы, и половина игроков теряла бы выбор
 *  молча (ровно это и было — ник-ветка звала `join` с одним ником).
 *
 *  Совет едет одной строкой через запятую: отдельные повторяющиеся параметры ради двух
 *  значений — лишняя форма, которую пришлось бы разбирать и на клиенте, и здесь. Пустые
 *  куски отбрасываются, чтобы `sci=` и `sci=,` читались как «не выбирал», а не как учёный
 *  с пустым идентификатором. */
function preferencesFrom(query: unknown): {
  preferredSlot?: string;
  preferredFaction?: string;
  preferredScientists?: string[];
} | null {
  const q = (query ?? {}) as { slot?: unknown; faction?: unknown; sci?: unknown };
  const id = (value: unknown): value is string | undefined => value === undefined ||
    (typeof value === 'string' && (value === '' || /^[A-Za-z0-9_.:-]{1,64}$/.test(value)));
  if (!id(q.slot) || !id(q.faction) ||
      (q.sci !== undefined && (typeof q.sci !== 'string' || q.sci.length > 129))) return null;
  const scientists = typeof q.sci === 'string' && q.sci
    ? q.sci
        .split(',')
        .map((x) => x.trim())
        .filter((x) => x !== '')
    : [];
  if (scientists.length > 2 || scientists.some((value) => !id(value))) return null;
  return {
    ...(q.slot ? { preferredSlot: q.slot } : {}),
    ...(q.faction ? { preferredFaction: q.faction } : {}),
    ...(scientists.length > 0 ? { preferredScientists: scientists } : {}),
  };
}

  app.route({ method: ['GET', 'POST'], url: '/matches/:id/join', handler: async (request: FastifyRequest, reply: FastifyReply) => {
    if (rateLimited(request.ip)) {
      void reply.code(429);
      return { error: 'E_RATE_LIMIT' as const };
    }
    const { id } = request.params as { id: string };
    const preferences = preferencesFrom(request.query);
    if (!preferences) return reply.code(400).send({ error: 'E_BAD_REQUEST' });
    if (identify) {
      // Authenticated path: the seat belongs to the SESSION's account — a query nick
      // is ignored, so nobody joins as somebody else.
      const who = await identify(request);
      if (!who) {
        void reply.code(401);
        return { error: 'E_AUTH' as const };
      }
      if (who.officiates?.includes(id)) return reply.code(403).send({ error: 'E_FORBIDDEN' });
      if (isPrivateMatch(id) && !(await deps.privateRooms?.admits(id, who, (request.body as { password?: unknown } | null)?.password)))
        return reply.code(403).send({ error: 'E_ROOM_PASSWORD' });
      const result = await deps.join(id, {
        nick: who.login,
        accountId: who.accountId,
        pwfp: who.pwfp,
        ...preferences,
      });
      if ('error' in result) void reply.code(STATUS[result.error]);
      else if (isPrivateMatch(id)) await deps.privateRooms!.joined(id, who);
      return result;
    }
    if (isPrivateMatch(id)) return reply.code(401).send({ error: 'E_AUTH' });
    const nick = (request.query as { nick?: string }).nick;
    if (typeof nick !== 'string' || nick.trim() === '') {
      void reply.code(400);
      return { error: 'E_NICK_REQUIRED' as const };
    }
    if (!validSeatName(nick)) return reply.code(400).send({ error: 'E_BAD_NICKNAME' });
    // Предпочтения применяются и здесь. Ник-путь — это LAN/дев-рукопожатие без аккаунтов,
    // но выбор игрока от способа опознания не зависит: REL-7 (`?slot=`) старше учёток.
    // Раньше эта ветка звала `join` с одним ником, молча теряя место, дом и совет — ровно
    // тот класс ошибки, на котором погорел ENTRY-1 (реализация принимала меньше, чем ей
    // передавали, и разъезд не проявлялся, пока играли на другом пути).
    const result = await deps.join(id, { nick: nick.trim(), ...preferences });
    if ('error' in result) void reply.code(STATUS[result.error]);
    return result;
  } });
}

/** One open match as the feed reports it. */
export interface OpenMatch {
  name?: string;
  matchId: string;
  seated: number;
  capacity: number;
}

export interface OpenMatchesFeedDeps {
  /** Every ongoing match id (durable — from the store, so hibernated matches count too). */
  listOngoing(): Promise<Array<string | { matchId: string; name?: string }>>;
  /** Occupied seat count for a match. */
  occupiedSeats(matchId: string): Promise<number>;
  /** Seats per match — a match at this occupancy is full and omitted from the feed. */
  capacity: number;
}

/**
 * SV-2.5 — the open-matches feed: `GET /matches/open` lists every ongoing match that
 * still has a free seat, straight from the durable store (so it survives restarts and
 * shows hibernated matches, not only the rooms live in memory). Public and read-only —
 * browsing precedes login; joining still needs a session (SE-1.x). Distinct from the
 * prototype browser's 3-tab `GET /matches`, so both can coexist.
 */
export function registerOpenMatchesFeed(app: FastifyInstance, deps: OpenMatchesFeedDeps): void {
  app.get('/matches/open', async () => {
    const ids = await deps.listOngoing();
    const open: OpenMatch[] = [];
    for (const row of ids) {
      const listing = typeof row === 'string' ? { matchId: row } : row;
      const { matchId } = listing;
      const seated = await deps.occupiedSeats(matchId);
      if (seated < deps.capacity) open.push({ ...listing, seated, capacity: deps.capacity });
    }
    return { open };
  });
}

/** One seat of a match, as the pre-join picker reads it (REL-7). */
export interface SeatView {
  playerId: string;
  name: string;
  faction: string;
  /** The seat's homeworld id — the fog-sensitive field, see {@link registerSeatsApi}. */
  start: string | null;
  taken: boolean;
  /** Who sits in the seat (account login / nick); null for a free one. The client shows
   *  it in diplomacy and opens that player's profile by it. Absent on a host that does
   *  not report it — the client then keeps the house name. */
  nick?: string | null;
}

/** A match's seating, as the host knows it — independent of who is asking. */
export interface SeatLayout {
  entryTerms?: import('@void/protocol').MatchSummary['entryTerms'];
  randomSpawn?: boolean;
  /** Factions offered by the map, independent of occupied players' choices. */
  houses?: string[];
  mapId?: string;
  layoutSeed?: string;
  seats: SeatView[];
  /** The simulation is over: no chair here is claimable any more. */
  ended: boolean;
}

export interface SeatsApiDeps {
  /** The match's seat layout, or null when absent/inaccessible. The verified login
   * arrives before loading so a lazy archive cannot be warmed by a refused caller. */
  seats(matchId: string, login: string | null): Promise<SeatLayout | null>;
  /** SES-2.3 entry window: may a NEWCOMER still claim a seat in this match? Unknown
   *  match ⇒ false (fail-secure), mirroring `MatchRegistry.entryOpen`. */
  entryOpen(matchId: string): boolean | Promise<boolean>;
  /** The seat this login already holds in the match, or null when it holds none. */
  seatOf(matchId: string, login: string): Promise<string | null>;
  /** The same identity hook `registerMatchApi` takes: a verified session, or null.
   *  Absent ⇒ the legacy `?nick=` host (see the authorization note below). */
  identify?(request: FastifyRequest): Promise<Identity | null>;
  /** M5.3: the drawn layout of a generated board (`mapId`, `layoutSeed` of the seat
   *  layout), served as `GET /matches/:id/layout` so a player's preview takes it instead of
   *  redrawing it on the phone. Opaque JSON here; absent ⇒ no such route. */
  layout?(mapId: string, layoutSeed: string): Promise<unknown>;
}

/**
 * ADDR-6 — `GET /matches/:id/seats`: the seat layout, and who may read it.
 *
 * The layout exists for pre-join seat picking (REL-7): before entering, a player needs
 * to see which chairs are free, which house each belongs to and which world it starts
 * on. For a match still open to newcomers that is public information — anyone reading it
 * could simply join and see the same thing.
 *
 * Once a session is closed to newcomers the very same payload becomes intel about
 * strangers: every player's callsign, and `start` — the homeworld ids that
 * `visibleState()` keeps behind fog in the game itself. A match id is not a secret (it
 * rides in the `?join=` deep link, stays in the address bar during play and is listed by
 * `GET /matches/open`), so gating on «did you know the id» gated nothing. CORS does not
 * help either: it constrains a browser on a foreign page and is ignored by `curl`.
 *
 * So the route asks whether the caller may enter, and failing that, whether they are
 * already in. Occupied rivals only expose their public nick. Factions available for picking
 * are a separate map-level list. A match open for entry serves anyone; a closed one serves only a caller
 * who holds a seat in it. Open means a chair is really claimable — the entry window is
 * still up (SES-2.3), the session has not ended and some seat is free.
 *
 * Identity is the `identify` hook, exactly as in {@link registerMatchApi}. Without it
 * (the nick-only host, which has no authentication to offer) participation falls back to
 * `?nick=` — the posture `registerBrowserApi`'s archive intents already take. That is a
 * participation check, not proof of identity, and it is what keeps a seated player able
 * to read their own running session where sessions do not exist.
 */
export function registerSeatsApi(app: FastifyInstance, deps: SeatsApiDeps): void {
  /** The seat layout the caller may read, or the refusal already set on `reply`. */
  const readable = async (
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<{ layout: SeatLayout; ownSeat: string | null } | { error: 'E_NO_MATCH' | 'E_FORBIDDEN' }> => {
    const { id } = request.params as { id: string };
    const login = deps.identify ? (await deps.identify(request))?.login ?? null : nickOf(request);
    const layout = await deps.seats(id, login);
    if (!layout) {
      void reply.code(404);
      return { error: 'E_NO_MATCH' as const };
    }
    const claimable =
      !layout.ended && layout.seats.some((seat) => !seat.taken) && (await deps.entryOpen(id));
    const ownSeat = login ? await deps.seatOf(id, login) : null;
    if (!claimable && ownSeat === null) {
      void reply.code(403);
      return { error: 'E_FORBIDDEN' as const };
    }
    return { layout, ownSeat };
  };
  app.get('/matches/:id/seats', async (request: FastifyRequest, reply: FastifyReply) => {
    const read = await readable(request, reply);
    if ('error' in read) return read;
    const { layout, ownSeat } = read;
    const seats = layout.seats.map(seat => seat.taken && seat.playerId !== ownSeat
      ? { ...seat, name: seat.nick ?? '', faction: '' }
      : seat);
    return { seats, ...(layout.entryTerms ? { entryTerms: layout.entryTerms } : {}), ...(layout.randomSpawn ? { randomSpawn: true } : {}), ...(layout.layoutSeed ? { layoutSeed: layout.layoutSeed } : {}), ...(layout.houses ? { houses: layout.houses } : {}), ...(layout.mapId ? { mapId: layout.mapId } : {}) };
  });
  // M5.3: the board itself, for the same callers as its seats. The layout is a pure
  // function of the map and seed the seats already name, so it tells nothing new.
  const draw = deps.layout;
  if (draw) {
    app.get('/matches/:id/layout', async (request: FastifyRequest, reply: FastifyReply) => {
      const read = await readable(request, reply);
      if ('error' in read) return read;
      const { mapId, layoutSeed } = read.layout;
      const layout = mapId && layoutSeed ? await draw(mapId, layoutSeed) : null;
      if (!layout) {
        void reply.code(404);
        return { error: 'E_NO_LAYOUT' as const };
      }
      return layout;
    });
  }
}

/** A repeated `?nick=a&nick=b` parses to an array and `?nick=` to an empty string —
 *  treat anything but a non-blank string as absent (fail-secure: anonymous view /
 *  E_FORBIDDEN), like the join route's check. */
function nickOf(request: FastifyRequest): string | null {
  const nick = (request.query as { nick?: unknown }).nick;
  return typeof nick === 'string' && nick.trim() !== '' ? nick : null;
}

/**
 * The match-browser read-model + archive intents (docs/main-menu.md §2), served beside
 * the create/join API. A server projection — the client only reads it (A10/fog rule);
 * archive is fail-secure per-player (participants only, stable codes).
 */
export function registerBrowserApi(
  app: FastifyInstance,
  registry: MatchRegistry,
  identify?: (request: FastifyRequest) => Promise<Identity | null>,
): void {
  /**
   * Кто смотрит. С включёнными аккаунтами личность живёт в СЕССИИ, а не в `?nick=`:
   * подставить чужой ник в query нельзя, и читать его как личность значит не узнать
   * никого. Пока этой развилки здесь не было, `list()` всегда получал `null`, а по её
   * собственному правилу «без ника осмысленны только Доступные» вкладка «мои матчи»
   * была пуста ВСЕГДА — не только после рестарта. Полный матч уходит из «доступных»,
   * и вернуться в свой матч из интерфейса становилось нечем.
   *
   * Это ровно та же развилка, что у join-роута выше (`identify` ? сессия : `?nick=`);
   * без `identify` (дев-харнесс, LAN без аккаунтов) остаётся прежнее поведение.
   */
  const viewerOf = async (request: FastifyRequest): Promise<string | null> =>
    identify ? ((await identify(request))?.login ?? null) : nickOf(request);

  // The three tabs (available/active/archived) for one viewer.
  app.get('/matches', async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      return await registry.list(await viewerOf(request));
    } catch {
      void reply.code(503);
      return { ok: false, code: 'E_MATCH_LIST_STORE' };
    }
  });

  const archive = async (request: FastifyRequest, reply: FastifyReply): Promise<unknown> => {
    try {
      const { id, intent } = request.params as { id: string; intent: string };
      const nick = (await viewerOf(request)) ?? '';
      const result =
        intent === 'archive'
          ? await registry.archive(id, nick)
          : await registry.unarchive(id, nick);
      if (!result.ok) void reply.code(result.code === 'E_NO_MATCH' ? 404 : result.code === 'E_ARCHIVE_STORE' ? 503 : 403);
      return result;
    } catch {
      void reply.code(503);
      return { ok: false, code: 'E_ARCHIVE_STORE' };
    }
  };
  app.post('/matches/:id/:intent(archive|unarchive)', archive);
}
