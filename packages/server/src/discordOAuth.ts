import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { blockedPublicName, reservedStaffName, validLogin } from '@void/protocol';
import { registerDiscordCommanderSetup } from './discordCommanderSetup';
import { hashPassword } from './password';
import { publicRegistrationTerms, registrationReceipt } from './registrationTerms';
import { pwFingerprint, sessionFingerprint } from './authApi';
import type { UserStore } from './store/types';

/**
 * AC-1.1 — вход/регистрация через Discord OAuth2 (scope `identify`).
 *
 *   GET /auth/discord           → 302 на discord.com/oauth2/authorize (+подписанный state)
 *   GET /auth/discord/callback  → обмен code → профиль @me → аккаунт → сессия → клиент
 *
 * На телефоне ссылку authorize перехватывает само приложение Discord (App Links) —
 * игрок видит родной экран «Разрешить», а не форму пароля.
 *
 * Правила безопасности (инвариант #4, fail-secure):
 *  - state — HMAC-подпись `{nonce, exp}` с TTL 10 минут: чужой/просроченный state
 *    отклоняется ДО обращения к Discord. Ровно один раз code гасит сам Discord
 *    (authorization_code одноразовый), поэтому stateless-state не открывает replay;
 *  - access_token НЕ логируется и никуда, кроме api.discord.com, не уходит;
 *  - любые сбои flow сворачиваются в один исход `#discord=error` без деталей наружу;
 *  - секрет Discord живёт только в env хоста, в ответы и логи не попадает.
 *
 * Сессия возвращается ФРАГМЕНТОМ URL (`#session=…&login=…`), а не query: fragment не
 * уходит в access-логи прокси и в Referer. Клиент сохраняет её через sessionStore и
 * стирает из адресной строки. Отдельной страницы не нужно.
 *
 * Регистрация: логин выводится из Discord-ника (правила `validLogin`, 3–24 символа),
 * при занятости добавляется числовой суффикс. Пароль — случайный неизвестный никому
 * (вход только через Discord; смена/восстановление пароля такому аккаунту недоступны
 * без привязанной почты). Принятие условий записывается как у обычной регистрации:
 * продолжение через кнопку Discord = принятие текущей редакции условий.
 * Стартовый арсенал выдаёт тот же `onRegistered`, что и у `/auth/register`.
 */

export interface DiscordOAuthDeps {
  users: UserStore;
  /** Тот же эмитент сессий, что у `/auth/login` (serverConfig). */
  signSession(accountId: string, login: string, pwfp: string, authTime?: number): Promise<string>;
  /** Стартовые гранты (ARS-2) — общий хук с парольной регистрацией. */
  onRegistered?(accountId: string, login: string): Promise<void>;
  /** Куда вернуть игрока: origin клиента, например `https://play.example.com`. */
  clientOrigin: string;
  clientId: string;
  clientSecret: string;
  /** Публичный callback, зарегистрированный в Discord Developer Portal. */
  redirectUri: string;
  /** Ключ HMAC для state (хост передаёт производную от AUTH_JWT_SECRET). */
  stateSecret: string;
  /** Инъекция для тестов; прод — глобальный fetch. */
  fetchFn?: typeof fetch;
  now?: () => number;
}

const AUTHORIZE_URL = 'https://discord.com/oauth2/authorize';
const TOKEN_URL = 'https://discord.com/api/oauth2/token';
const ME_URL = 'https://discord.com/api/users/@me';
const STATE_TTL_MS = 10 * 60_000;
const STATE_MAX_SKEW_MS = 60_000;

/** Подписанный state: base64url({n, e}) + '.' + hmac. Секрет наружу не выходит. */
type MobileFlow = { app: 'com.voiddominion.player' | 'com.voiddominion.prototype'; challenge: string };

function mintState(secret: string, now: number, mobile?: MobileFlow, setup = false): string {
  const payload = Buffer.from(
    JSON.stringify({ n: randomBytes(16).toString('hex'), e: now + STATE_TTL_MS, mobile, setup }),
  ).toString('base64url');
  return `${payload}.${createHmac('sha256', secret).update(payload).digest('base64url')}`;
}

function verifyState(secret: string, state: unknown, now: number): boolean {
  if (typeof state !== 'string') return false;
  const [payload, mac, extra] = state.split('.');
  if (!payload || !mac || extra !== undefined) return false;
  const expected = createHmac('sha256', secret).update(payload).digest('base64url');
  const a = Buffer.from(mac);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return false;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { e?: unknown };
    if (typeof parsed.e !== 'number') return false;
    // Не новее «сейчас + skew» (часы ушли вперёд — не принимаем) и не старше TTL.
    return parsed.e >= now && parsed.e <= now + STATE_TTL_MS + STATE_MAX_SKEW_MS;
  } catch {
    return false;
  }
}

interface DiscordProfile {
  id: string;
  username: string;
  global_name?: string | null;
}

/** Кандидат в позывной из Discord-ника: буквы/цифры/_/-, 3–24 символа (LOGIN_RE). */
export function discordLoginCandidate(profile: Pick<DiscordProfile, 'id' | 'username' | 'global_name'>): string {
  const raw = (profile.global_name || profile.username || '').trim();
  const cleaned = raw
    .replace(/[\s.]+/g, '-')
    .replace(/[^\p{L}\p{N}_-]/gu, '')
    .replace(/-{2,}/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 24);
  const base = cleaned.length >= 3 && !blockedPublicName(cleaned) && !reservedStaffName(cleaned)
    ? cleaned
    : `cmdr-${profile.id.slice(-6)}`;
  return validLogin(base) ? base : `cmdr-${profile.id.slice(-6)}`;
}

export function registerDiscordOAuth(app: FastifyInstance, deps: DiscordOAuthDeps): void {
  const now = deps.now ?? ((): number => Date.now());
  const fetchFn = deps.fetchFn ?? fetch;
  const clientBase = deps.clientOrigin.replace(/\/+$/, '');

  const setupTicket = registerDiscordCommanderSetup(app, deps, now);
  app.get('/auth/discord', async (request, reply) => {
    const { app, challenge } = request.query as Partial<MobileFlow>;
    let mobile: MobileFlow | undefined;
    if (app || challenge) {
      if ((app !== 'com.voiddominion.player' && app !== 'com.voiddominion.prototype') || typeof challenge !== 'string' || !/^[a-f0-9]{64}$/.test(challenge)) return reply.code(400).send();
      mobile = { app, challenge };
    }
    const url = new URL(AUTHORIZE_URL);
    url.searchParams.set('client_id', deps.clientId);
    url.searchParams.set('redirect_uri', deps.redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', 'identify');
    url.searchParams.set('state', mintState(deps.stateSecret, now(), mobile, (request.query as { setup?: string }).setup === '1'));
    return reply.redirect(url.toString(), 302);
  });

  async function callback(request: FastifyRequest, reply: FastifyReply) {
    const redeem = request.method === 'POST';
    const q = (redeem ? request.body : request.query) as { code?: unknown; state?: unknown; error?: unknown; verifier?: unknown } | null;
    const fail = () => redeem ? reply.code(400).send({error:'E_DISCORD_AUTH'}) : reply.redirect(`${clientBase}/#discord=error`, 302);
    try {
      if (!redeem && q?.error && !verifyState(deps.stateSecret, q.state, now())) return reply.redirect(`${clientBase}/#discord=denied`, 302);
      if (!q || typeof q.state !== 'string' || !verifyState(deps.stateSecret, q.state, now())) return fail();
      const { mobile, setup } = JSON.parse(Buffer.from(q.state.split('.')[0]!, 'base64url').toString()) as {mobile?: MobileFlow; setup?: boolean};
      if (mobile && !redeem) {
        if (!q.error && (typeof q.code !== 'string' || !/^[A-Za-z0-9._~-]{1,512}$/.test(q.code))) return fail();
        const params = new URLSearchParams({state:q.state, ...(q.error ? {error:'denied'} : {code:String(q.code)})});
        const link = `intent://discord/return?${params}#Intent;scheme=averion;package=${mobile.app};end`;
        // Chrome may require a fresh tap before launching another app after an OAuth redirect.
        const launch = "location.replace(document.querySelector('a').href)";
        const hash = createHash('sha256').update(launch).digest('base64');
        return reply.header('Cache-Control','no-store').header('Referrer-Policy','no-referrer')
          .header('Content-Security-Policy',`default-src 'none'; frame-ancestors 'none'; base-uri 'none'; script-src 'sha256-${hash}'`)
          .type('text/html').send(
          `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Averion</title><h1>Averion</h1><p><a href="${link.replaceAll('&','&amp;')}">Вернуться в игру / Return to game</a></p><script>${launch}</script></html>`);
      }
      if (redeem && (!mobile || typeof q.verifier !== 'string' || !/^[a-f0-9]{64}$/.test(q.verifier) ||
          createHash('sha256').update(q.verifier).digest('hex') !== mobile.challenge)) return fail();
      if (q.error) return redeem ? fail() : reply.redirect(`${clientBase}/#discord=denied`, 302);
      if (typeof q.code !== 'string' || !q.code) return fail();
      const success = (token: string, login: string) => redeem
        ? reply.header('Cache-Control','no-store').send({token, login})
        : reply.redirect(`${clientBase}/#session=${encodeURIComponent(token)}&login=${encodeURIComponent(login)}&via=discord`,302);
      const tokenRes = await fetchFn(TOKEN_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: new URLSearchParams({
          client_id: deps.clientId,
          client_secret: deps.clientSecret,
          grant_type: 'authorization_code',
          code: q.code,
          redirect_uri: deps.redirectUri,
        }).toString(),
      });
      if (!tokenRes.ok) return fail();
      const tokenBody = (await tokenRes.json()) as { access_token?: unknown };
      if (typeof tokenBody.access_token !== 'string' || !tokenBody.access_token) {
        return fail();
      }
      const meRes = await fetchFn(ME_URL, {
        headers: { authorization: `Bearer ${tokenBody.access_token}`, accept: 'application/json' },
      });
      if (!meRes.ok) return fail();
      const profile = (await meRes.json()) as Partial<DiscordProfile>;
      if (typeof profile.id !== 'string' || !/^\d{6,32}$/.test(profile.id) ||
          typeof profile.username !== 'string') {
        return fail();
      }

      const existing = await deps.users.findByDiscordId(profile.id);
      if (existing) {
        const token = await deps.signSession(existing.userId, existing.login, sessionFingerprint(existing));
        return success(token, existing.login);
      }

      if (setup || (redeem && (request.body as { setup?: boolean }).setup === true)) {
        const ticket = await setupTicket(profile.id);
        const login = discordLoginCandidate(profile as DiscordProfile);
        reply.header('Cache-Control', 'no-store');
        return redeem ? reply.send({ ticket, login })
          : reply.redirect(`${clientBase}/#${new URLSearchParams({ commander: ticket, login })}`, 302);
      }

      // Новый аккаунт: логин из ника, суффикс при занятости (ограниченный перебор,
      // финальный запасной — по самому discord id, он уникален по определению).
      const receipt = registrationReceipt(publicRegistrationTerms().registrationTerms, now());
      if (receipt === false) return fail();
      const base = discordLoginCandidate(profile as DiscordProfile);
      const candidates = [
        base,
        ...Array.from({ length: 19 }, (_, i) => `${base.slice(0, 24 - String(i + 2).length - 1)}-${i + 2}`),
        `dc-${profile.id}`,
      ];
      for (const login of candidates) {
        // Пароль неизвестен никому: такой аккаунт открывается только через Discord.
        const passHash = await hashPassword(randomBytes(32).toString('hex'));
        const created = await deps.users.createUser(login, passHash, undefined, receipt, {
          discordId: profile.id,
        });
        if (created.ok) {
          // Тот же грант, что у парольной регистрации (ARS-2); сбой хука не роняет вход.
          if (deps.onRegistered) {
            try {
              await deps.onRegistered(created.userId, login);
            } catch {
              /* хук владеет своими логами/повторами */
            }
          }
          const token = await deps.signSession(created.userId, login, pwFingerprint(passHash));
          return success(token, login);
        }
        // E_LOGIN_TAKEN — пробуем следующий суффикс.
      }
      return fail();
    } catch {
      // Детали сбоя (сеть Discord, store) остаются в серверных логах хоста, игроку —
      // одинаковый нейтральный исход, без утечки внутренностей (fail-secure).
      return fail();
    }
  }
  app.get('/auth/discord/callback', callback);
  app.post('/auth/discord/mobile', {bodyLimit:4096}, callback);
}

/** Конфиг из env; `null` — Discord-вход не настроен, маршруты не монтируются. */
export function discordOAuthFromEnv(env: Record<string, string | undefined>): {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
} | null {
  const clientId = env.DISCORD_CLIENT_ID?.trim();
  const clientSecret = env.DISCORD_CLIENT_SECRET?.trim();
  const redirectUri = env.DISCORD_REDIRECT_URI?.trim();
  if (!clientId || !clientSecret || !redirectUri) return null;
  if (!/^https:\/\/[^\s/]+\/auth\/discord\/callback$/.test(redirectUri)) return null;
  return { clientId, clientSecret, redirectUri };
}

/** Origin, на который callback вернёт игрока: явный DISCORD_CLIENT_ORIGIN или первый
 *  ALLOWED_ORIGINS. Пусто — flow бессмысленен (возвращать некуда) и не монтируется. */
function clientOriginOf(env: Record<string, string | undefined>, fallbackOrigin?: string): string {
  return env.DISCORD_CLIENT_ORIGIN?.trim() || fallbackOrigin || '';
}

/** Флаг для `/auth/status`: включён ли Discord при включённых аккаунтах. */
export function discordOAuthEnabled(env: Record<string, string | undefined>, fallbackOrigin?: string): boolean {
  return !!(discordOAuthFromEnv(env) && clientOriginOf(env, fallbackOrigin));
}

/** Монтирование одним вызовом в хостах (SLIM-1: composition root не разрастается).
 *  Возвращает, смонтирован ли flow. */
export function mountDiscordOAuth(
  app: FastifyInstance,
  deps: {
    users: UserStore;
    signSession: DiscordOAuthDeps['signSession'];
    onRegistered?(accountId: string, login: string): Promise<void>;
    fallbackOrigin?: string;
    env?: Record<string, string | undefined>;
  },
): boolean {
  const env = deps.env ?? process.env;
  const discord = discordOAuthFromEnv(env);
  const clientOrigin = clientOriginOf(env, deps.fallbackOrigin);
  if (!discord || !clientOrigin) return false;
  registerDiscordOAuth(app, {
    users: deps.users,
    signSession: deps.signSession,
    onRegistered: deps.onRegistered,
    clientOrigin,
    stateSecret: `${env.AUTH_JWT_SECRET ?? ''}:discord-state`,
    ...discord,
  });
  return true;
}
