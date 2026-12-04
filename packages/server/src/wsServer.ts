import { spawnCandidates } from './matchSettings';
import { validSeatName } from '@void/protocol';
import { boundedReadiness } from './readiness';
import { registerSafeNotFound } from './httpNotFound';
import type { SecurityAudit } from './securityAudit';
import { playablePlayerIds, type PlayerId } from '@void/shared-core';
import { seatConfirmAction } from './joinSeat';
import { readFileSync } from 'node:fs';
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Duplex } from 'node:stream';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { WebSocket, WebSocketServer, type PerMessageDeflateOptions } from 'ws';
import type { MatchRoom } from './matchRoom';
import { InMemoryRoomRegistry, type RoomRegistry } from './roomRegistry';
import type { AccountStore } from './store';
import { verifyJoinToken, type JoinTokenVerifyConfig, type JoinClaim } from './auth';
import { serializeServerMessage, type ServerErrorCode } from './protocol';
import { detach } from './detach';
import { apiSecurityHeaders, inlineHashes, securityHeaders } from './securityHeaders';
import { assetType, isWorkerAsset } from './staticAssets';
import { slidingWindowIpLimiter } from './rateLimit';
import { isMetricsReaderRequest } from './operatorAccess';

export interface MultiplayerServerOptions {
  securityAudit?: SecurityAudit;
  /** Single-match shortcut. Exactly one of `room` / `registry` must be given; `room`
   *  is sugar for a one-entry registry (backward-compatible with every existing caller). */
  room?: MatchRoom;
  /** Multi-match: host N isolated matches in one process, routed by `${pathPrefix}/:id`.
   *  Any room source fits — the browser `MatchRegistry` implements this structurally. */
  registry?: RoomRegistry;
  host?: string;
  port?: number;
  pathPrefix?: string;
  /** Optional HTML served at `/` and `/index.html` — lets a dev/proto server hand
   *  the client the game itself, so a peer just opens `http://host:port/` (no file
   *  transfer, and the connect overlay auto-fills the same-origin ws:// URL). */
  indexHtml?: string;
  /** Другие HTML-документы хоста — дев-клиент, пульт администратора: маршруты и текст.
   *  Каждый уходит, как и игра, с политикой по СВОИМ инлайновым блокам (SE-7.1). Маршрут,
   *  заведённый мимо этого списка, получил бы политику для JSON, и скрипт документа не
   *  запустился бы вовсе. */
  documents?: readonly { routes: readonly string[]; html: string }[];
  /** Картинки, вынесенные сборкой из документа (`readAssetDir`): имя файла → байты.
   *  Отдаются по `/assets/<имя>` с годовым кэшем — имя несёт хеш содержимого. Есть среди
   *  них поток расчёта соло-мира — документы разрешают свой воркер (`worker-src 'self'`). */
  assets?: ReadonlyMap<string, Buffer>;
  /** Service worker push-уведомлений (UIX-4.4): текст скрипта, отдаётся по `/sw.js`.
   *  С ним документы разрешают свой воркер (`worker-src 'self'`); нет — нет ни маршрута,
   *  ни разрешения. */
  serviceWorker?: string;
  /** Кому разрешено встраивать документ в свой iframe (SE-7.1, правило 5). По умолчанию
   *  никому. Площадка-портал (`YAG`) показывает игру в своём фрейме — её origin
   *  перечисляется здесь, а не вырезанием заголовка. */
  frameAncestors?: readonly string[];
  /** Optional nick-login: when a client connects with `?nick=…` (instead of
   *  `?player=`), the seat is resolved/assigned here so a returning nick gets its
   *  own side back. Absent ⇒ only the direct `?player=` handshake works. */
  accountStore?: AccountStore;
  /** Structured logging: pass `true` (or a pino config) to have Fastify emit JSON logs
   *  for boot/shutdown and requests. Default `false` (quiet — the default for tests). */
  logger?: boolean | object;
  /** Readiness probe for `GET /ready` (SV-0.1): return false while a hard dependency (the
   *  durable store) is unreachable, so a load balancer stops routing new traffic without
   *  failing liveness. Absent ⇒ always ready. `/ready` also reports 503 while draining. */
  ready?: () => boolean | Promise<boolean>;
  /** Build id reported by `GET /health` (ZTP-1.1) — a short commit sha, already vetted by
   *  `buildVersion`. Absent ⇒ `/health` stays `{ ok: true }` (a from-source build). */
  version?: string;
  /** Require a verified join token at the WS handshake (SE-0.1, closes F-01). When set,
   *  the insecure `?player=` / `?nick=` dev handshakes are REFUSED: the token (carried in
   *  `?token=`) is the sole identity, and its claim's `matchId` must match the routed
   *  match and its `playerId` must be a seat in it. Absent ⇒ the dev `?player=`/`?nick=`
   *  handshake (the default for local dev, LAN playtests, and tests). */
  auth?: JoinTokenVerifyConfig;
  /** Password freshness of a join token (under `auth`): the account's CURRENT password
   *  fingerprint, or null when there is no such account (`currentPwfp` in authApi). When
   *  set, a join token must carry `accountId` + `pwfp`, and `pwfp` must still match — a
   *  token minted before a password reset is refused (401), like the session it came
   *  from. A lookup error refuses too. Both hosts wire it whenever accounts exist. */
  accountPwfp?: (accountId: string) => Promise<string | null>;
  /** Current durable seat of an account in a match. A kick/reassignment invalidates
   *  its old join token even while the signature and password fingerprint are live.
   *  Hosts with accounts wire this; dev token-only harnesses may omit it. */
  accountSeat?: (matchId: string, accountId: string) => Promise<string | null>;
  /** Seat lock (REL-5) — protect the nick-login path without accounts. On a nick's
   *  FIRST join the server mints a random seat ticket, stores only its sha256 in the
   *  account store and hands the plaintext to that client in `welcome.seatTicket`;
   *  every LATER join of the same nick must present it back (`?ticket=`) or is
   *  refused (401). The direct `?player=` handshake is refused outright — it would
   *  bypass the lock. A seat claimed before the lock existed is adopted (ticketed)
   *  on its owner's next join. Requires `accountStore`; meaningless under `auth`
   *  (the join token is already the identity there). */
  seatLock?: boolean;
  /** Entry window (SES-2.3): may a NEW player still claim a free seat in this match?
   *  Called ONLY on a nick-login that would take a seat the nick does not already hold
   *  (a first-time claim); a RECONNECT — a nick whose seat exists (`accountStore.seatOf`)
   *  — is never gated, so a seated player always gets back in. Returns false ⇒ the
   *  upgrade is refused (403) BEFORE any seat is assigned, so a rejected newcomer never
   *  consumes a chair. Absent ⇒ no window (every join allowed). The direct `?player=`
   *  dev handshake carries no nick and is not gated. */
  admitNewSeat?: (matchId: string) => boolean | Promise<boolean>;
  /** Origin allowlist (CSWSH defense, F-06). When set, an upgrade whose `Origin` header is
   *  not in the list is rejected (403) before any work. Absent ⇒ no Origin check (dev).
   *  Should ship WITH `auth`: a token gates identity, the Origin check gates which sites
   *  may drive an already-authenticated browser session. */
  allowedOrigins?: readonly string[];
  /** Register extra HTTP routes on the Fastify app (e.g. the match create/join API,
   *  SV-2.4), after `/health` and `/ready`. Keeps this transport module generic — the
   *  routes and their dependencies live with the caller. */
  httpRoutes?: (app: FastifyInstance) => void;
  /** Native TLS termination (RS-5.1). When set, the HTTP server is created as an
   *  `https.Server` (Fastify `https` option) and `listen()` returns a `wss://` URL — the
   *  single-node path to encrypted transport with no reverse proxy in front. Absent ⇒
   *  plain `ws://` (a proxy like Nginx/Caddy may still terminate TLS upstream — see
   *  `deploy/setup-proxy.sh`). Values are the PEM key/cert as Node's TLS layer accepts. */
  tls?: { key: string | Buffer; cert: string | Buffer };
  /** Behind a reverse proxy (Caddy/Nginx terminating TLS), trust `X-Forwarded-For` so
   *  `request.ip` is the CLIENT address, not the proxy's — without this the auth API's
   *  per-IP rate limit would throttle every player behind the proxy as one bucket.
   *  Only enable when a trusted proxy is actually in front (a direct client could
   *  otherwise spoof the header to dodge per-IP limits). Default off.
   *
   *  HTTPS-1.1: включённый флаг ЕЩЁ И ТРЕБУЕТ, чтобы соединение дошло до прокси по
   *  HTTPS — upgrade с `x-forwarded-proto`, отличным от `https` (в том числе без
   *  заголовка вовсе), отбивается 403. См. `forwardedHttps`. */
  trustProxy?: boolean;
  /** Бюджет WS-рукопожатий на адрес клиента (адрес — `upgradeClientAddress`): сверх
   *  `max` за `windowMs` upgrade отбивается 429 до всякой асинхронной работы (проверка
   *  токена, стор, подъём спящего матча). Считается каждая попытка, и отбитая тоже.
   *  По умолчанию `WS_HANDSHAKE_RATE_DEFAULT`. */
  wsHandshakeRate?: { max: number; windowMs: number };
  /** Сколько открытых сокетов держит один адрес одновременно; следующий upgrade
   *  отбивается 429, пока один из открытых не закроется. По умолчанию
   *  `WS_MAX_PER_IP_DEFAULT`. */
  wsMaxPerIp?: number;
  /** `METRICS_TOKEN` for operator access to `GET /metrics` (`operatorAccess.ts`): a bearer
   *  with this token reads it, including on loopback; anyone else gets a 404. Absent
   *  ⇒ loopback only. */
  operatorToken?: string;
  /** Separate bearer for aggregate metrics; grants no raw journal access. */
  metricsReaderToken?: string;
}

/** Рукопожатий на адрес за окно. Плейтест сидит за одним NAT (~10 игроков): каждый
 *  входит одним рукопожатием, а потерявший связь клиент переподключается по графику
 *  1-2-4-8-16-30 с (`packages/client/src/net.ts`) — шесть попыток в первую минуту.
 *  Десять игроков, рвущихся одновременно, — 60; дефолт вдвое выше. */
export const WS_HANDSHAKE_RATE_DEFAULT = { max: 120, windowMs: 60_000 } as const;
/** Открытых сокетов на адрес. Десять игроков под одним NAT, у кого-то по 2-3 вкладки
 *  или устройства, плюс сокеты, ещё не дожатые сердцебиением (до ~30 с), — 32 с запасом. */
export const WS_MAX_PER_IP_DEFAULT = 32;

/**
 * Лимиты WS-рукопожатия из окружения, как `authRateFromEnv`: `WS_RATE_MAX`,
 * `WS_RATE_WINDOW_MS`, `WS_MAX_PER_IP`. Отсутствующее, неразобранное или неположительное
 * значение оставляет дефолт, а не снимает лимит (fail-secure, инвариант #4). Половина
 * пары частоты дополняется дефолтом второй. Срез опций — хост разворачивает его в вызов.
 */
export function wsLimitsFromEnv(
  env: Record<string, string | undefined>,
): Pick<MultiplayerServerOptions, 'wsHandshakeRate' | 'wsMaxPerIp'> {
  const positive = (raw: string | undefined): number | undefined => {
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined;
  };
  const max = positive(env.WS_RATE_MAX);
  const windowMs = positive(env.WS_RATE_WINDOW_MS);
  const perIp = positive(env.WS_MAX_PER_IP);
  return {
    ...(max !== undefined || windowMs !== undefined
      ? {
          wsHandshakeRate: {
            max: max ?? WS_HANDSHAKE_RATE_DEFAULT.max,
            windowMs: windowMs ?? WS_HANDSHAKE_RATE_DEFAULT.windowMs,
          },
        }
      : {}),
    ...(perIp !== undefined ? { wsMaxPerIp: perIp } : {}),
  };
}

/**
 * Доверие прокси для Fastify при `trustProxy`: верим ровно одному хопу — пиру сокета,
 * то есть самому прокси. `trustProxy: true` поверил бы ВСЕЙ цепочке `X-Forwarded-For`,
 * и `request.ip` стал бы её самой левой записью — той, что клиент вписал сам, если
 * прокси дописывает к присланному заголовку (`$proxy_add_x_forwarded_for` в
 * `deploy/setup-proxy.sh`). С одним доверенным хопом `request.ip` — правая запись,
 * которую поставил прокси. Caddy (`deploy/Caddyfile`) чужой заголовок по умолчанию
 * заменяет, там обе записи совпадают. На `request.protocol`/`host` это не влияет: Fastify
 * сверяет с этой функцией только хоп 0.
 */
function trustOneProxy(_address: string, hop: number): boolean {
  return hop === 0;
}

/**
 * Адрес клиента для лимитов WS-рукопожатия — тот же, что `request.ip` у HTTP-маршрутов
 * при `trustOneProxy`: без `trustProxy` — адрес пира сокета; с ним — самая правая
 * непустая запись `X-Forwarded-For` (её дописал наш прокси), а без заголовка — снова
 * пир. Экспортирован ради теста, сверяющего обе стороны.
 */
export function upgradeClientAddress(request: IncomingMessage, trustProxy: boolean): string {
  const peer = request.socket.remoteAddress ?? '';
  if (!trustProxy) return peer;
  const header = request.headers['x-forwarded-for'];
  if (typeof header !== 'string') return peer;
  const hops = header
    .split(',')
    .map((hop) => hop.trim())
    .filter((hop) => hop !== '');
  return hops[hops.length - 1] ?? peer;
}

export interface MultiplayerServerHandle {
  readonly httpServer: HttpServer;
  listen(): Promise<string>;
  close(): Promise<void>;
}

function baseUrl(request: IncomingMessage): string {
  return `http://${request.headers.host ?? 'localhost'}`;
}

/**
 * HTTPS-1.1: пришло ли соединение к прокси по HTTPS.
 *
 * Спрашивается ТОЛЬКО когда `trustProxy` включён — это и есть объявление «передо мной
 * стоит терминирующий прокси». Без него форвард-заголовки не значат ничего (их шлёт
 * кто угодно), и проверять их было бы хуже, чем не проверять: клиент сам бы решал,
 * считать ли своё соединение защищённым.
 *
 * Заголовок может нести цепочку (`https, http`) — исходный протокол клиента идёт
 * ПЕРВЫМ, остальные хопы уже внутри периметра.
 *
 * Отсутствие заголовка — тоже «нет», и это осознанно. `TRUST_PROXY=1` обещает прокси
 * впереди, а обе прокси, которые репозиторий возит с собой, ставят этот заголовок
 * (`deploy/Caddyfile` — Caddy из коробки, `deploy/setup-proxy.sh` — `X-Forwarded-Proto
 * $scheme`). Запрос без него либо обошёл прокси и стучится прямо в открытый plain-порт
 * (то, что HTTPS-2.1 запрещает выставлять наружу), либо прокси настроен неверно —
 * в обоих случаях считать соединение защищённым нельзя (fail-secure, инвариант #4).
 */
/** Ушёл ли ответ по HTTPS: свой TLS или доверенный прокси (SE-7.1, правило 4). */
function overHttps(options: MultiplayerServerOptions, request: IncomingMessage): boolean {
  return !!options.tls || (!!options.trustProxy && forwardedHttps(request));
}

function forwardedHttps(request: IncomingMessage): boolean {
  const raw = request.headers['x-forwarded-proto'];
  const first = Array.isArray(raw) ? raw[0] : raw;
  return (first ?? '').split(',')[0]?.trim().toLowerCase() === 'https';
}

const UPGRADE_REASON: Record<number, string> = {
  401: 'Unauthorized',
  403: 'Forbidden',
  409: 'Conflict',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
};

function rejectUpgrade(socket: Duplex, status: number): void {
  socket.write(`HTTP/1.1 ${status} ${UPGRADE_REASON[status] ?? 'Not Found'}\r\n\r\n`);
  socket.destroy();
}

/** Seat lock: only the sha256 of a ticket is ever stored or compared. */
function hashTicket(ticket: string): string {
  return createHash('sha256').update(ticket).digest('hex');
}

/** Constant-time check of a presented ticket against the stored hash (no
 *  early-exit compare an attacker could time; sha256 makes lengths equal). */
function ticketMatches(presented: string, storedHash: string): boolean {
  const a = createHash('sha256').update(presented).digest();
  const b = Buffer.from(storedHash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Read a native-TLS key/cert pair from the environment (RS-5.1). Returns the PEM
 *  buffers when BOTH `TLS_KEY_FILE` and `TLS_CERT_FILE` point at readable files, else
 *  `undefined` (⇒ plain `ws`, or TLS terminated by a proxy upstream). A PARTIAL config
 *  (only one of the two) throws — a half-configured TLS is a deploy error, not a silent
 *  downgrade to cleartext (fail-secure). Pass the result straight to the `tls` option. */
/** Server-side TLS policy for every native listener (game and corporations). TLS 1.2
 *  stays allowed: Android 9 and older WebViews have no TLS 1.3, and a mobile game cannot
 *  shut those players out. What the 2026-10-10 encryption audit flagged (ECP-04) is the
 *  CBC suites Node still offers under 1.2 — so 1.2 is limited to forward-secret AEAD
 *  (GCM, ChaCha20-Poly1305). TLS 1.3 suites are listed explicitly so the custom string
 *  cannot drop them. */
export const TLS_POLICY = {
  minVersion: 'TLSv1.2',
  ciphers: [
    'TLS_AES_128_GCM_SHA256',
    'TLS_AES_256_GCM_SHA384',
    'TLS_CHACHA20_POLY1305_SHA256',
    'ECDHE-ECDSA-AES128-GCM-SHA256',
    'ECDHE-RSA-AES128-GCM-SHA256',
    'ECDHE-ECDSA-AES256-GCM-SHA384',
    'ECDHE-RSA-AES256-GCM-SHA384',
    'ECDHE-ECDSA-CHACHA20-POLY1305',
    'ECDHE-RSA-CHACHA20-POLY1305',
  ].join(':'),
  honorCipherOrder: true,
} as const;

export function tlsFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): { key: Buffer; cert: Buffer } | undefined {
  const keyFile = env.TLS_KEY_FILE?.trim();
  const certFile = env.TLS_CERT_FILE?.trim();
  if (!keyFile && !certFile) return undefined;
  if (!keyFile || !certFile) {
    throw new Error('TLS misconfigured: set BOTH TLS_KEY_FILE and TLS_CERT_FILE (or neither)');
  }
  return { key: readFileSync(keyFile), cert: readFileSync(certFile) };
}

/**
 * Connection-level flood guard: a coarse per-socket message cap that drops a raw flood
 * BEFORE the (more expensive) parse — protecting CPU from a spam-clicker or a script.
 * The fine-grained, post-parse throttle is MatchRoom's per-action rate limit; this is
 * the cheap outer net (the connection half of audit F-03).
 *
 * EXPORTED because a dropped message gets no reply of any kind — that is the whole
 * point of dropping it before the parse — so a client that outruns the cap simply waits
 * forever. Anything that drives this server in a burst (the multiplayer rehearsal walks
 * the entire action catalogue over one socket) has to pace itself by THESE numbers
 * rather than a copy of them that silently goes stale.
 */
export const SOCKET_FLOOD_WINDOW_MS = 1_000;
/** Messages per window per socket; a legit client sends a few per second (actions + a
 *  2s ping), so 50 is slack. */
export const SOCKET_FLOOD_MAX = 50;

/**
 * Socket compression (permessage-deflate, RFC 7692). A full snapshot (welcome, resync) is
 * about 0.5 MB of JSON on the 831-province map and just over 1 MB on the 1675-province one,
 * and deflates about 6x: on a phone link that is the wait before the map appears, after
 * every reconnect too. A delta is mostly under `threshold` and goes out as is. Browsers
 * inflate natively.
 *
 * - `serverNoContextTakeover`: each message is compressed on its own, so no message's
 *   compressed length depends on another's content (the CRIME family), and ws applies
 *   `threshold` only in this mode.
 * - `serverMaxWindowBits: 12` with `memLevel: 5`: about 0.3-0.4 MB of server memory per
 *   connection instead of 0.5 MB at zlib's defaults, for a snapshot about 1% larger
 *   (measured on both maps). These are also the defaults of Python's `websockets`.
 * - No `clientMaxWindowBits`: WebKit (every iOS browser) offers a bare `permessage-deflate`,
 *   and ws refuses the whole handshake (400) when it has a client window to impose.
 * - Clients may compress their messages too; `maxPayload` bounds the INFLATED size (ws
 *   closes with 1009 past it), so a small compressed bomb cannot grow past the cap.
 */
const SOCKET_DEFLATE: PerMessageDeflateOptions = {
  serverNoContextTakeover: true,
  serverMaxWindowBits: 12,
  zlibDeflateOptions: { memLevel: 5 },
  threshold: 1024,
};

export function createMultiplayerServer(
  options: MultiplayerServerOptions,
): MultiplayerServerHandle {
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 0;
  const pathPrefix = options.pathPrefix ?? '/matches';
  if (!options.room && !options.registry) {
    throw new Error('createMultiplayerServer: pass either `room` or `registry`');
  }
  const registry: RoomRegistry =
    options.registry ?? new InMemoryRoomRegistry([options.room as MatchRoom]);
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 32_768,
    perMessageDeflate: SOCKET_DEFLATE,
  });

  const indexHtml = options.indexHtml;
  const ready = options.ready ? boundedReadiness(options.ready) : undefined;
  let draining = false; // flips at close() so /ready reports 503 during graceful drain

  // SV-0.1: Fastify owns HTTP routing (health/ready now, match create/join later) and
  // brings structured pino logging; the WebSocket upgrade is still handled on the raw
  // underlying server (`app.server`) via the `ws` noServer instance, byte-identically.
  // `disableRequestLogging`: the HTTP surface is tiny (health/ready now, create/join
  // later) while the real traffic is WebSocket — per-request logs would just be a flood
  // of health-poll noise. Boot/shutdown + explicit logs stay; add per-route logging where
  // it earns its keep.
  const app = Fastify({
    logger: options.logger ?? false,
    disableRequestLogging: true,
    trustProxy: options.trustProxy ? trustOneProxy : false,
    // RS-5.1: native TLS — with a key/cert Fastify builds an https.Server (checked at
    // runtime); the `ws` upgrade rides `app.server` byte-identically, so the socket is
    // wss end-to-end. Absent ⇒ plain http/ws (a proxy may still terminate TLS upstream).
    // The spread keeps `app` a single FastifyInstance type; https.Server ⊆ http.Server,
    // so `httpServer: app.server` stays sound.
    ...(options.tls ? { https: { ...TLS_POLICY, ...options.tls } } : {}),
  });

  app.addHook('onRequest', async (request, reply) => {
    const context = options.securityAudit?.request(request, request.ip, request.method,
      request.routeOptions.url ?? 'unmatched');
    if (context?.requestId) {
      reply.header('X-Request-Id', context.requestId);
      reply.header('Access-Control-Expose-Headers', 'X-Request-Id');
    }
  });
  app.addHook('onResponse', async (request, reply) => {
    const audit = options.securityAudit;
    if (!audit) return;
    if (request.routeOptions.url?.startsWith('/auth/') && request.body && typeof request.body === 'object')
      audit.target(request, (request.body as { login?: unknown }).login);
    audit.http(request, reply.statusCode);
  });
  app.addHook('onSend', async (request, reply, payload) => {
    // Only the bounded stable error code crosses into the audit context. No body
    // or successful credential-bearing response is retained.
    if (options.securityAudit && reply.statusCode >= 400 && typeof payload === 'string' && payload.length <= 1024) {
      try { options.securityAudit.result(request, (JSON.parse(payload) as { error?: unknown }).error); }
      catch { /* non-JSON responses have no structured error code */ }
    }
    return payload;
  });
  app.addHook('onListen', async () => { options.securityAudit?.start(); });
  app.addHook('onClose', async () => { await options.securityAudit?.close(); });

  registerSafeNotFound(app);
  // Stable codes only: Fastify defaults reflect exception messages and missing URLs.
  app.setErrorHandler((error, request, reply) => {
    const status = (error as { statusCode?: number }).statusCode;
    // Parser/size/rate failures are client errors, not outages. Keep details private.
    if (status && Number.isInteger(status) && status >= 400 && status < 500) {
      void reply.code(status).send({ error: status === 429 ? 'E_RATE_LIMIT' : 'E_BAD_REQUEST' });
      return;
    }
    // SQL/transport errors may contain email, payloads or credential-bearing URLs.
    request.log.error({ code: 'E_INTERNAL', requestId: request.id }, 'request failed');
    void reply.code(500).send({ error: 'E_INTERNAL' });
  });

  // CORS (audit fix, 2026-07-25): the client's fetch() to /auth/status, /matches,
  // /matches/:id/join is blocked by the browser without Access-Control-Allow-Origin.
  // Fastify doesn't add CORS headers by default, so probeAuthMode's fetch fails →
  // authMode stays false → the client dials ?nick= instead of ?token= → WS handshake
  // fails.
  //
  // SEC-21: этот заголовок был БЕЗУСЛОВНЫМ `*` на всех HTTP-маршрутах, и обоснование
  // рядом («production path is behind a proxy with an explicit Origin allowlist»)
  // держалось на допущении, которое неверно: `ALLOWED_ORIGINS` — это НАШ список, и до
  // сих пор он охранял только WS-рукопожатие (см. `upgrade` ниже), а HTTP-периметр —
  // `/auth/*`, `/matches`, `/corps/*`, `/ava/*`, `/arsenal/me`, `/commander/me` — стоял
  // открытым для любого сайта. Асимметрия и была дефектом: одна и та же сессия
  // защищена на одном транспорте и не защищена на другом. Найдено триажем ZAP-10098.
  //
  // Теперь HTTP уважает ТОТ ЖЕ список, что и рукопожатие:
  //   • список задан → эхо Origin'а, если он в списке, иначе заголовка НЕТ вовсе
  //     (браузер сам заблокирует чтение ответа);
  //   • список не задан → прежний `*`, потому что это дев-харнесс, и ужесточать его
  //     значит ломать `pnpm dev:server` и LAN-плейтест ни за что.
  // `Vary: Origin` обязателен при эхо: без него общий кэш отдаст ответ, выписанный
  // одному origin'у, другому — и ограничение обходится через прокси.
  const allowedOrigins = options.allowedOrigins;
  app.addHook('onRequest', async (req, reply) => {
    const origin = req.headers.origin;
    if (!allowedOrigins) {
      void reply.header('access-control-allow-origin', '*');
    } else {
      void reply.header('vary', 'Origin');
      // Отдаём НАШУ строку из НАШЕГО списка, а не строку из запроса. Значения совпадают
      // (сверка точная), но провенанс разный, и это не стилистика: заголовок, собранный
      // из `req.headers.origin`, — классический CORS-reflection, и отличить безопасную
      // версию от дырявой можно только прочитав сравнение рядом. Здесь читать нечего:
      // в ответ физически попадает элемент `options.allowedOrigins`. Ровно это и просит
      // правило Semgrep `cors-misconfiguration` («use literal values»), которое поймало
      // первую редакцию этой правки на ревью PR #574.
      const match = allowedOrigins.find((o) => o === origin);
      // Обоснование отдельной строкой, директива чистая — конвенция репозитория
      // (см. `wsServer.tls.test.ts`): всё после `nosemgrep:` считается списком rule-id.
      // Причина: правило требует ЛИТЕРАЛ в `Access-Control-Allow-Origin`, а это
      // несовместимо с настраиваемым allowlist'ом в принципе — один заголовок несёт
      // ровно один origin, поэтому при нескольких разрешённых его придётся выбирать
      // на запрос. Опасная форма правила — отражение `req.headers.origin` без сверки
      // (или со слабой, вроде `endsWith`); здесь сверка точная и в ответ уходит элемент
      // НАШЕГО `options.allowedOrigins`, а не строка из запроса. Поведение закреплено
      // тремя тестами в `authHandshake.test.ts` (эхо только разрешённого, `Vary`,
      // preflight), и мутация «эхо любого Origin» их роняет.
      // nosemgrep: javascript.express.security.cors-misconfiguration.cors-misconfiguration
      if (match) void reply.header('access-control-allow-origin', match);
    }
    void reply.header('access-control-allow-methods', 'GET, POST, OPTIONS');
    void reply.header('access-control-allow-headers', 'authorization, content-type');
    // SE-7.1: базовый набор на КАЖДЫЙ ответ — JSON исполнять нечего, и браузер не должен
    // додумывать его тип. HTML-документы (`serveDocument`) ставят поверх свою политику.
    for (const [name, value] of Object.entries(apiSecurityHeaders(overHttps(options, req.raw))))
      void reply.header(name, value);
    // Ответы API персональные: `/commander/me`, `/arsenal/me`, `/corps/me`, весь `/ava/*`
    // отдают состояние КОНКРЕТНОГО игрока, а директив кэширования не ставил никто.
    // Чей это кэш на самом деле — важно не перепутать. ОБЩИЙ кэш аутентифицированный
    // ответ и так не сохранит: сессия ездит в `Authorization: Bearer` (`game-client/src/*`,
    // `packages/client`), а RFC 9111 §3.5 запрещает shared cache хранить ответ на запрос
    // с этим заголовком без явного разрешения. Дыра в другом, в кэше БРАУЗЕРА: `Authorization`
    // на private cache не влияет, а GET-ответ без директив эвристически кэшируем (§4.2.2) —
    // то есть личные данные игрока оседают на диске и переживают выход из аккаунта, а
    // «Назад» показывает чужое состояние на общем устройстве.
    // Ставим одним хуком на весь периметр, а не точечно: маршрутов под девяносто, и список
    // «где важно» разъехался бы с первым же новым эндпойнтом. Цена — публичные `/matches`
    // и `/health` тоже перестают кэшироваться; при отсутствии CDN и на JSON в килобайты
    // это дешевле, чем перечислять исключения и ошибиться в них.
    // Статике не мешает: `/` и `/index.html` ставят СВОЙ `no-store, must-revalidate` в
    // обработчике, а он отрабатывает после хука и перезаписывает значение.
    void reply.header('cache-control', 'no-store');
    // Handle CORS preflight (OPTIONS) inline — Fastify 404s unknown methods by
    // default, and a preflight is an OPTIONS request the browser sends BEFORE the
    // real fetch (when Authorization header is present). Without a 2xx on OPTIONS,
    // the browser blocks the actual request. Reply 204 with the CORS headers.
    if (req.method === 'OPTIONS') {
      void reply.code(204).send('');
    }
  });

  // Liveness: cheap, unauthenticated, and DELIBERATELY contentless — it must not leak
  // match ids/seqs (audit F-13, which the old node:http `/health` did). Readiness is a
  // SEPARATE signal: NOT-ready while a hard dependency is down or the server is draining,
  // so a load balancer stops sending new traffic before shutdown without failing liveness.
  // The one thing it may carry is the build's short commit sha (ZTP-1.1): which image is
  // running must be answerable without logging into the host.
  const health = options.version ? { ok: true, version: options.version } : { ok: true };
  app.get('/health', async () => health);
  app.get('/ready', async (_request: FastifyRequest, reply: FastifyReply) => {
    const ok = !draining && (ready ? await ready() : true);
    void reply.code(ok ? 200 : 503);
    return { ready: ok };
  });
  // Minimal ops metrics (OPS-0.1): AGGREGATE gauges only — live match count and total
  // connected sockets. No match ids (F-13). Richer per-match metrics / a Prometheus
  // exposition are a later ops brick. Requires operator or aggregate-reader access: the live socket
  // count, polled, tells an outsider when players come and go.
  app.get('/metrics', async (request: FastifyRequest, reply: FastifyReply) => {
    const view = { remoteAddress: request.raw.socket.remoteAddress, headers: request.headers };
    if (!isMetricsReaderRequest(view, options.operatorToken, options.metricsReaderToken)) return reply.callNotFound();
    const ids = registry.ids();
    let connections = 0;
    for (const id of ids) connections += registry.get(id)?.peerCount ?? 0;
    return { matches: ids.length, connections,
      ...(options.securityAudit ? { security: options.securityAudit.summary() } : {}) };
  });
  // Правило 9 политики: свой воркер разрешён, только если хост его отдаёт.
  const ownWorker =
    options.serviceWorker !== undefined || [...(options.assets?.keys() ?? [])].some(isWorkerAsset);
  // The single-file client changes every rebuild; never let a browser serve a stale
  // cached copy (else client fixes silently don't reach the player).
  const serveDocument = (html: string, shopBanner = false) => {
    // SE-7.1: политика документа — по хешам его же инлайновых блоков. Считаются ОДИН раз
    // на сборку документа: политика не может разъехаться с тем, что уходит игроку, а на
    // запрос ничего не считается.
    const documentPolicy = { inline: inlineHashes(html), shopBanner };
    // Encode the large self-contained document once. Writing the same Unicode
    // string concurrently makes Node flatten a fresh two-byte string per socket;
    // a login-page burst can exhaust the V8 heap before the container memory cap.
    const body = Buffer.from(html, 'utf8');
    return async (request: FastifyRequest, reply: FastifyReply): Promise<Buffer> => {
      void reply.header('content-type', 'text/html; charset=utf-8');
      void reply.header('cache-control', 'no-store, must-revalidate');
      const headers = securityHeaders({
        ...documentPolicy,
        https: overHttps(options, request.raw),
        ...(options.frameAncestors ? { frameAncestors: options.frameAncestors } : {}),
        ...(ownWorker ? { ownWorker } : {}),
      });
      for (const [name, value] of Object.entries(headers)) void reply.header(name, value);
      return body;
    };
  };
  for (const doc of options.documents ?? []) {
    const serve = serveDocument(doc.html);
    for (const route of doc.routes) app.get(route, serve);
  }
  if (indexHtml !== undefined) {
    const serveIndex = serveDocument(indexHtml, true);
    app.get('/', serveIndex);
    app.get('/index.html', serveIndex);
    // ADDR-3: партия адресуется ПУТЁМ (`/game/<id>`), а не хвостом (`/?join=<id>`), —
    // такой адрес игрок копирует целиком и кладёт в закладку. Клиентской маршрутизации
    // для этого мало: первая — холодная — загрузка по скопированному адресу приходит
    // сюда, и без этого маршрута она упирается в 404. Отдаём тот же клиент, а какую
    // партию открыть, он читает из своего же пути (`decisions/matchAddress.ts`).
    app.get('/game/:matchId', serveIndex);
  }

  const worker = options.serviceWorker;
  if (worker !== undefined) {
    // Скрипт меняется с каждой сборкой, а браузер сверяет его сам при регистрации:
    // `no-cache` не даёт ему держать старый. Политика API с хука (`default-src 'none'`)
    // остаётся — worker'у не нужна сеть, только Cache Storage и уведомления.
    const workerBody = Buffer.from(worker, 'utf8');
    app.get('/sw.js', async (_request: FastifyRequest, reply: FastifyReply) => {
      void reply.header('content-type', 'text/javascript; charset=utf-8');
      void reply.header('cache-control', 'no-cache');
      return reply.send(workerBody);
    });
  }

  const assets = options.assets;
  if (assets !== undefined && assets.size > 0) {
    // Имя несёт хеш содержимого, поэтому кэш на год безопасен: новая картинка придёт под
    // новым именем вместе с новым документом. Политика API (`default-src 'none'`) с хука
    // остаётся: SVG, открытый напрямую, не исполнит ни строчки, а потоку расчёта сеть не
    // нужна — он говорит только со своей страницей.
    app.get('/assets/:file', async (request: FastifyRequest, reply: FastifyReply) => {
      const name = (request.params as { file: string }).file;
      const bytes = assets.get(name);
      if (bytes === undefined) return reply.code(404).send({ error: 'E_NOT_FOUND' });
      void reply.header('content-type', assetType(name));
      void reply.header('cache-control', 'public, max-age=31536000, immutable');
      // Отдаются байты, прочитанные со своего диска при старте, а не ввод клиента: от
      // запроса зависит только выбор ключа в карте. Тип — картинка или скрипт потока из
      // той же сборки, политика `default-src 'none'`: внедрить в ответ нечего.
      // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write
      return reply.send(bytes);
    });
  }

  // Caller-supplied routes (the match create/join API, SV-2.4) — registered after the
  // built-in health/ready so this module stays generic.
  options.httpRoutes?.(app);

  const accountStore = options.accountStore;
  const auth = options.auth;
  // Лимиты рукопожатия на адрес клиента: частота (ограниченная карта адресов внутри
  // лимитера) и число открытых сокетов. Счётчик открытых растёт только на принятом
  // сокете и падает на его 'close' — ровно один раз на сокет; адрес без сокетов из
  // карты удаляется, так что она не больше числа живых соединений.
  const handshakeRate = options.wsHandshakeRate ?? WS_HANDSHAKE_RATE_DEFAULT;
  const handshakeLimited = slidingWindowIpLimiter({
    now: Date.now,
    max: handshakeRate.max,
    windowMs: handshakeRate.windowMs,
  });
  const maxSocketsPerIp = options.wsMaxPerIp ?? WS_MAX_PER_IP_DEFAULT;
  const openPerIp = new Map<string, number>();
  const atSocketCap = (ip: string): boolean => (openPerIp.get(ip) ?? 0) >= maxSocketsPerIp;
  app.server.on('upgrade', (request, socket, head) => {
    const clientIp = upgradeClientAddress(request, !!options.trustProxy);
    options.securityAudit?.request(request, clientIp, 'WS', '/matches/:id');
    const refuseUpgrade = (status: number): void => {
      const context = { ...options.securityAudit?.context(request), status };
      options.securityAudit?.record(status === 429 ? 'rate.limit' : status >= 500 ? 'http.error' :
        status === 401 || status === 403 ? 'ws.reject' : 'http.reject',
        status === 429 ? 'E_RATE_LIMIT' : status >= 500 ? 'E_INTERNAL' :
          status === 401 || status === 403 ? 'E_AUTH' : 'E_BAD_REQUEST', undefined, context);
      rejectUpgrade(socket, status);
    };
    // Node's http server takes its own 'error' listener off the socket before handing it
    // over, and ws adds one only in `handleUpgrade`. A peer that resets the connection while
    // the handshake below awaits (the join token, the account store, a match loading) would
    // raise ECONNRESET with nobody listening: an uncaught exception, on which the hosts'
    // fatal handler (`fatal.ts`) ends the process with every match in it. Nothing is left to
    // do about such an error: the socket is gone, and the handshake finds it destroyed.
    socket.on('error', () => {
      /* see above */
    });
    // Лимиты адреса — до любой асинхронной работы рукопожатия. Попытка списывает бюджет
    // частоты, даже если её потом отобьёт что-то другое.
    if (handshakeLimited(clientIp) || atSocketCap(clientIp)) {
      refuseUpgrade(429);
      return;
    }
    // Async because auth/nick-login resolve identity through the join-token verifier or
    // the (possibly DB-backed) account store before we accept the upgrade. Отказ этого
    // промиса содержан (`detach`): рукопожатие идёт от кого угодно из сети, и уронить им
    // процесс со всеми матчами не должно быть можно. Основной обработчик — `catch` ниже,
    // который честно отвечает 500; `detach` страхует его самого.
    detach('рукопожатие WebSocket', (async () => {
      // NETA2-1: a refusal the client can READ. A browser hides a rejected WS handshake's
      // HTTP status from JS, so `rejectUpgrade` (raw status + destroy) is indistinguishable
      // from "server down". For NON-security reasons that the public `GET /matches` feed
      // already exposes (match full / entry closed), COMPLETE the upgrade, deliver the
      // reason as an `error` frame (mirrors MatchRoom's E_SLOT_TAKEN path), then close —
      // CloseEvent + message ARE readable. Security refusals (auth/origin/ticket) stay
      // `rejectUpgrade` — no socket for an unauthenticated/cross-origin peer, no leak.
      const refuseWithReason = (id: string, code: ServerErrorCode): void => {
        wss.handleUpgrade(request, socket, head, (ws) => {
          // The refused peer can still send a frame ws rejects: the same 'error' as on an
          // admitted socket (see the connection handler), with nothing to report.
          ws.on('error', () => {
            /* refused anyway */
          });
          try {
            ws.send(serializeServerMessage({ type: 'error', matchId: id, code }));
          } catch {
            /* peer vanished before the frame went out — nothing to do */
          }
          ws.close(1008, code); // 1008 = policy violation
        });
      };
      try {
        // HTTPS-1.1: за прокси принимаем только то, что дошло до него по HTTPS. Стоит
        // ПЕРВЫМ: вопрос «на том ли транспорте пришли» решается до всех остальных.
        // Причина печатается в stderr — иначе оператор арендованного сервера увидит
        // «не подключается» и не поймёт, что виноват недонастроенный прокси.
        if (options.trustProxy && !forwardedHttps(request)) {
          process.stderr.write(
            'upgrade refused: TRUST_PROXY=1, но x-forwarded-proto не `https` ' +
              `(получено: ${String(request.headers['x-forwarded-proto'] ?? '<нет заголовка>')}). ` +
              'Проверьте, что прокси терминирует TLS и ставит X-Forwarded-Proto, а plain-порт ' +
              'сервера не выставлен наружу.\n',
          );
          refuseUpgrade(403);
          return;
        }
        // Origin allowlist (F-06): reject a cross-site upgrade up front. A missing Origin
        // (a non-browser client) is not on any allowlist, so it is refused when configured.
        if (allowedOrigins && !allowedOrigins.includes(request.headers.origin ?? '')) {
          refuseUpgrade(403);
          return;
        }
        const url = new URL(request.url ?? '/', baseUrl(request));
        // Route by match id: the path is `${pathPrefix}/<matchId>` (one segment, no
        // nesting). Resolve the target match from the registry — an unknown or
        // not-currently-hosted match is a 404, same as before for the single-room case.
        const prefix = `${pathPrefix}/`;
        if (!url.pathname.startsWith(prefix)) {
          refuseUpgrade(404);
          return;
        }
        let matchId: string;
        try {
          matchId = decodeURIComponent(url.pathname.slice(prefix.length));
        } catch {
          // A malformed %-escape (e.g. `/matches/%zz`) is a bad request path, not a
          // server error — a 404 like any other unroutable path, not a 500.
          refuseUpgrade(404);
          return;
        }
        if (matchId === '' || matchId.includes('/')) {
          refuseUpgrade(404);
          return;
        }
        // Authenticate before loading/advancing a persisted match. Anonymous or
        // revoked callers must not make the lazy registry perform expensive work.
        let joinClaim: JoinClaim | undefined;
        if (auth) {
          const token = url.searchParams.get('token');
          const verified = token ? await verifyJoinToken(token, auth) : null;
          if (!verified?.ok) { refuseUpgrade(401); return; }
          if (verified.claim.matchId !== matchId) { refuseUpgrade(403); return; }
          joinClaim = verified.claim;
          if (options.accountPwfp && (!joinClaim.accountId || !joinClaim.pwfp ||
              await options.accountPwfp(joinClaim.accountId) !== joinClaim.pwfp)) {
            refuseUpgrade(401);
            return;
          }
          if (options.accountSeat && (!joinClaim.accountId ||
              await options.accountSeat(matchId, joinClaim.accountId) !== joinClaim.playerId)) {
            refuseUpgrade(403);
            return;
          }
          if (joinClaim.accountId) options.securityAudit?.identify(request, joinClaim.accountId);
        }
        // Load-on-demand for a lazy registry (an evicted match reloads here); an eager
        // registry has no `resolve`, so fall back to the in-memory `get`.
        const room = registry.resolve
          ? await registry.resolve(matchId)
          : registry.get(matchId);
        if (!room) {
          refuseUpgrade(404);
          return;
        }
        let playerId: string;
        // Доказана ли личность рукопожатием. Только тогда комната позволит перехватить
        // занятое кресло: дев-путь `?player=`/`?nick=` берёт идентификатор ИЗ АДРЕСА и
        // ничего не проверяет, а значит по нему нельзя выселять сидящего.
        let verifiedIdentity = false;
        // LARS-1: the JWT's accountId, when present, so the room can key a live
        // ArsenalStore read to this seat. Only the auth handshake ever carries one —
        // the dev/nick paths have no account.
        let accountId: string | undefined;
        // Plaintext seat ticket minted THIS join (seat lock) — delivered once in
        // `welcome.seatTicket`; the server keeps only the hash.
        let mintedTicket: string | undefined;
        if (joinClaim) {
          // Authenticated handshake (SE-0.1): the join token is the SOLE identity —
          // `?player=`/`?nick=` are ignored so they can't bypass it. The token rides in
          // `?token=` (fully browser-settable on the WS URL, unlike request headers).
          // Recheck after loading (which may await persistence/catch-up). Capture a
          // room revision first: a concurrent kick/logout/reset may finish its sweep
          // before this lookup returns, while this socket is not registered yet.
          const revision = room.admissionRevision;
          if (options.accountPwfp) {
            const { accountId: owner, pwfp } = joinClaim;
            if (!owner || !pwfp || (await options.accountPwfp(owner)) !== pwfp) {
              refuseUpgrade(401);
              return;
            }
          }
          if (options.accountSeat && (!joinClaim.accountId ||
              await options.accountSeat(matchId, joinClaim.accountId) !== joinClaim.playerId)) {
            refuseUpgrade(403);
            return;
          }
          if (room.admissionRevision !== revision) { refuseUpgrade(401); return; }
          playerId = joinClaim.playerId;
          accountId = joinClaim.accountId;
          verifiedIdentity = true;
        } else if (options.seatLock) {
          // Seat lock (REL-5): nick+ticket is the SOLE identity on this path — the
          // direct `?player=` handshake would bypass the lock, so it is refused
          // (the same way `auth` refuses both dev handshakes).
          const nick = url.searchParams.get('nick');
          if (!nick || !validSeatName(nick) || !accountStore) {
            refuseUpgrade(401);
            return;
          }
          // Entry window (SES-2.3): a nick that does NOT already hold a seat is a
          // first-time claim — refuse it once the window has closed, BEFORE resolveSeat
          // assigns (so a rejected newcomer never binds/burns a chair). A returning
          // seat-holder skips this and reconnects as always.
          if (options.admitNewSeat && !(await accountStore.seatOf(room.id, nick))) {
            if (!(await options.admitNewSeat(room.id))) {
              refuseWithReason(room.id, 'E_ENTRY_CLOSED'); // real match, closed to newcomers
              return;
            }
          }
          const seats = playablePlayerIds(room.state) as PlayerId[];
          const seat = await accountStore.resolveSeat(room.id, nick, ...spawnCandidates(seats, room.state.match.randomSpawn));
          if (!seat) {
            refuseWithReason(room.id, 'E_MATCH_FULL'); // every side already taken by another nick
            return;
          }
          playerId = seat.playerId;
          const presented = url.searchParams.get('ticket') ?? '';
          const stored = await accountStore.seatTicket(room.id, nick);
          if (stored === null) {
            // First join of this nick (or a seat claimed before the lock existed):
            // mint + bind. Losing the concurrent-bind race means someone else just
            // ticketed this nick — verify against the winner instead (we hold no
            // ticket → refused); never hand out a second ticket for one seat.
            const ticket = randomBytes(24).toString('base64url');
            const winner = await accountStore.bindSeatTicket(room.id, nick, hashTicket(ticket));
            if (winner === null) {
              refuseUpgrade(401); // seat vanished under us — fail-secure
              return;
            }
            if (winner === hashTicket(ticket)) {
              mintedTicket = ticket; // deliver once in welcome — the client stores it
            } else if (!ticketMatches(presented, winner)) {
              refuseUpgrade(401);
              return;
            }
          } else if (!ticketMatches(presented, stored)) {
            refuseUpgrade(401); // locked seat, no/wrong ticket — no detail leaked
            return;
          }
          verifiedIdentity = true; // билет предъявлен (или только что выдан этому нику)
        } else {
          // Insecure dev handshake: `?player=` directly, or `?nick=` via the account store.
          playerId = url.searchParams.get('player') ?? '';
          const nick = url.searchParams.get('nick');
          if (nick && !validSeatName(nick)) { refuseUpgrade(400); return; }
          if (!playerId && nick && accountStore) {
            // Entry window (SES-2.3), same gate as the seat-lock path: a first-time nick
            // is refused once the window closed; a returning seat-holder is not.
            if (options.admitNewSeat && !(await accountStore.seatOf(room.id, nick))) {
              if (!(await options.admitNewSeat(room.id))) {
                refuseWithReason(room.id, 'E_ENTRY_CLOSED'); // real match, closed to newcomers
                return;
              }
            }
            const seats = playablePlayerIds(room.state) as PlayerId[];
            const seat = await accountStore.resolveSeat(room.id, nick, ...spawnCandidates(seats, room.state.match.randomSpawn));
            if (!seat) {
              refuseWithReason(room.id, 'E_MATCH_FULL'); // every side already taken by another nick
              return;
            }
            playerId = seat.playerId;
          }
        }
        if (!room.hasPlayer(playerId) || room.state.players[playerId]?.npc) {
          refuseUpgrade(403);
          return;
        }
        // Mint a SERVER-owned session id, bound to this connection — never taken from the
        // client (a client-chosen value could reset its own sequence cursor / forge the
        // envelope's session binding, SV-1.1-live-A). A reconnect mints a fresh one.
        const sessionId = randomUUID();
        // Пока рукопожатие ждало, другие с того же адреса могли занять остаток лимита.
        // Отсюда до колбэка `handleUpgrade` всё синхронно, так что проверка и счёт
        // атомарны.
        if (atSocketCap(clientIp)) {
          refuseUpgrade(429);
          return;
        }
        // Identity/store lookups above await: expiry can evict a frozen room in
        // that gap. Never attach a new peer to the already-disposed viewer.
        if (room.state.match.status === 'ended' && registry.get(matchId) !== room) {
          refuseUpgrade(404);
          return;
        }
        wss.handleUpgrade(request, socket, head, (ws) => {
          openPerIp.set(clientIp, (openPerIp.get(clientIp) ?? 0) + 1);
          ws.once('close', () => {
            const left = (openPerIp.get(clientIp) ?? 1) - 1;
            if (left > 0) openPerIp.set(clientIp, left);
            else openPerIp.delete(clientIp);
          });
          wss.emit(
            'connection',
            ws,
            request,
            playerId,
            room,
            sessionId,
            mintedTicket,
            accountId,
            verifiedIdentity,
          );
        });
      } catch {
        refuseUpgrade(500);
      }
    })());
  });

  // Track live sockets so close() can actively drain them: `httpServer.close()`
  // alone waits for in-flight WebSocket connections forever (they never end on
  // their own), so a graceful restart has to close them itself.
  const sockets = new Set<WebSocket>();
  // Liveness tracking. An ungraceful drop (phone Wi-Fi off, app killed, a tunnel
  // dying) sends no TCP FIN, so 'close' never fires on its own — the peer lingers
  // and keeps its player slot occupied, which (with `singlePeerPerPlayer`) would
  // lock the real player out of their own match on reconnect. A ping/pong
  // heartbeat reaps the dead socket: terminate() → 'close' → removePeer frees it.
  const alive = new WeakMap<WebSocket, boolean>();
  const inbound = new WeakMap<WebSocket, { n: number; since: number }>();
  wss.on(
    'connection',
    (
      ws: WebSocket,
      _request: IncomingMessage,
      playerId: string,
      room: MatchRoom,
      sessionId: string,
      mintedTicket?: string,
      accountId?: string,
      /** Личность доказана рукопожатием (токен/билет) — только тогда комната разрешит
       *  перехватить занятое кресло. */
      verifiedIdentity = false,
    ) => {
      options.securityAudit?.bind(ws, options.securityAudit.context(_request), _request);
      options.securityAudit?.record('ws.accept', undefined, room.id, options.securityAudit.context(ws));
      sockets.add(ws);
      alive.set(ws, true);
      ws.on('pong', () => alive.set(ws, true));
      // A frame ws rejects (over `maxPayload`, counted inflated when compressed; malformed)
      // makes it close the socket (1009, 1002) and then emit 'error', and so does a failed
      // compression on our side. Unheard, that error is an uncaught exception, on which
      // the hosts' fatal handler (`fatal.ts`) ends the process with every match in it: one
      // client could stop the server. The socket is closing already; the operator gets a line.
      ws.on('error', (err) => {
        const code = (err as { code?: unknown }).code;
        if (typeof code === 'string' && /^WS_ERR_[A-Z_]+$/.test(code)) {
          options.securityAudit?.record('action.reject',
            ['WS_ERR_UNSUPPORTED_MESSAGE_LENGTH', 'WS_ERR_UNSUPPORTED_DATA_PAYLOAD_LENGTH'].includes(code)
              ? 'E_PAYLOAD_TOO_LARGE' : 'E_BAD_MESSAGE', room.id, options.securityAudit.context(ws));
        }
        process.stderr.write('{"kind":"ws.transport_error","code":"E_WS_TRANSPORT"}\n');
      });
      // Only retain when the peer actually joined — addPeer rejects (and closes the socket)
      // for an unknown player or a duplicate on a single-seat slot, and a spurious retain
      // would disarm a legitimate hibernation countdown, starving eviction under reconnects.
      if (
        room.addPeer(
          playerId,
          ws,
          sessionId,
          mintedTicket ? { seatTicket: mintedTicket } : undefined,
          accountId,
          verifiedIdentity,
        )
      ) {
        registry.retain?.(room.id); // keep the match resident while this socket is connected
        // ENTRY-3 (правило 6): место закрепляется не заявкой, а ПОПАДАНИЕМ НА КАРТУ —
        // `addPeer` вернул true, значит игрок принят и получил мир. До этого момента
        // заявка временная и истекает, иначе взявший место по ссылке и не пришедший
        // запирал бы кресло до конца партии.
        //
        // Подтверждаем только заявленное место: на дев/LAN-пути (вход по нику, без
        // HTTP-джойна) заявки нет вовсе, и слать подтверждение значило бы сыпать
        // отказами на каждом коннекте.
        const claimedAt = room.state.players[playerId]?.claimedAt;
        if (claimedAt !== undefined && room.state.match.status !== 'ended') {
          // `claimedAt` уходит в идентификатор действия: после смены владельца кресла
          // подтверждение нового игрока иначе дедуплится квитанцией предыдущего, и
          // место не закрепляется никогда (см. `seatConfirmAction`).
          detach(
            'подтверждение места',
            (async () => {
              let refusalCode = 'E_RATE_LIMIT';
              // This is a one-shot handshake side effect, unlike periodic drivers.
              // Retry transient admission failures while this socket is live. Keep
              // the deterministic claim-generation id, so a retry cannot double-apply.
              for (let attempt = 0; attempt < 40 && ws.readyState === WebSocket.OPEN; attempt += 1) {
                const current = room.state.players[playerId];
                if (current?.seated) return;
                if (current?.claimedAt !== claimedAt) { refusalCode = 'E_FORBIDDEN'; break; }
                const result = await room.submitServerAction(
                  playerId,
                  seatConfirmAction(room.id, playerId, room.state.time, claimedAt),
                  () => ws.readyState === WebSocket.OPEN
                    && room.state.players[playerId]?.claimedAt === claimedAt,
                );
                if (result.ok) return;
                refusalCode = result.code ?? 'E_INTERNAL';
                if (refusalCode !== 'E_RATE_LIMIT' && refusalCode !== 'E_INTERNAL') break;
                await new Promise<void>((resolve) => {
                  const done = () => { clearTimeout(timer); ws.off('close', done); resolve(); };
                  const timer = setTimeout(done, 250);
                  ws.once('close', done);
                });
              }
              // Do not leave an apparently connected player on an unconfirmed seat.
              // 1013 asks the client to reconnect when the service can admit the work.
              if (ws.readyState === WebSocket.OPEN) ws.close(1013, refusalCode);
            })(),
          );
        }
      }
      ws.on('message', (data) => {
        const now = Date.now();
        const c = inbound.get(ws) ?? { n: 0, since: now };
        if (now - c.since >= SOCKET_FLOOD_WINDOW_MS) {
          c.n = 0;
          c.since = now;
        }
        c.n += 1;
        inbound.set(ws, c);
        if (c.n > SOCKET_FLOOD_MAX) {
          options.securityAudit?.record('rate.limit', 'E_RATE_LIMIT', room.id, options.securityAudit.context(ws));
          return;
        } // drop a raw flood before the parse (cheap)
        const raw = typeof data === 'string' ? data : data.toString('utf8');
        // Pass the server-minted sessionId so a gated room can authorize the envelope's
        // session binding against it (SV-1.1-live-A). Ignored by an un-gated room.
        // Fire-and-forget (ping/persist делают это асинхронным), но отклонение обязано быть
        // СОДЕРЖАНО: Node с 15-й версии убивает процесс на необработанном отклонении
        // промиса, то есть одно неудачное сообщение одного игрока уносило бы вместе с
        // собой все матчи этого процесса. То же рассуждение, что в `hibernate` реестра.
        void room.receive(playerId, ws, raw, sessionId).catch((err: unknown) => {
          process.stderr.write(
            `[ws] receive failed for ${playerId} in match ${room.id}: ${String(err)}\n`,
          );
        });
      });
      ws.on('close', () => {
        sockets.delete(ws);
        room.removePeer(playerId, ws);
        registry.release?.(room.id); // may start the idle→hibernate countdown if unwatched
      });
    },
  );

  // Each round: reap any socket that didn't answer last round's ping, then ping
  // the rest. Reap window is one interval, so a slot frees within ~2×HEARTBEAT.
  const HEARTBEAT_MS = 15_000;
  const heartbeat = setInterval(() => {
    registry.pruneExpired?.();
    for (const ws of sockets) {
      if (alive.get(ws) === false) {
        ws.terminate();
        continue;
      }
      alive.set(ws, false);
      ws.ping();
    }
  }, HEARTBEAT_MS);
  heartbeat.unref(); // never keep the process alive just for the heartbeat

  return {
    httpServer: app.server,
    listen: async () => {
      await app.listen({ host, port });
      const address = app.server.address();
      const boundPort = typeof address === 'object' && address !== null ? address.port : port;
      // Hosting exactly one match ⇒ return its full URL (backward-compatible: callers
      // connect straight to it). Multiple ⇒ return the base prefix; the client appends
      // `/<matchId>`.
      const ids = registry.ids();
      const suffix = ids.length === 1 ? `${pathPrefix}/${ids[0]}` : pathPrefix;
      app.log.info(
        { host, port: boundPort, matches: ids.length, tls: !!options.tls },
        'server listening',
      );
      return `${options.tls ? 'wss' : 'ws'}://${host}:${boundPort}${suffix}`;
    },
    close: async () => {
      draining = true; // /ready now reports 503 so a load balancer drains us first
      app.log.info('server draining');
      clearInterval(heartbeat);
      // Graceful drain: ask every client to close (1001 "going away"), then
      // terminate any straggler after a short grace so close() always resolves.
      for (const ws of sockets) ws.close(1001, 'server shutting down');
      const grace = setTimeout(() => {
        for (const ws of sockets) ws.terminate();
      }, 1000);
      grace.unref();
      // Persist + tear down every live match (lazy registry); a no-op for an eager one,
      // whose rooms the caller stops via its own shutdown handler.
      await registry.shutdown?.();
      // Stop accepting WS upgrades, then let Fastify close the HTTP server + its plugins.
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await app.close();
      clearTimeout(grace);
    },
  };
}
