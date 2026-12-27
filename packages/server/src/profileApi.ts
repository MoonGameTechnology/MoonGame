import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  BOT_PROFILE_HISTORY_LIMIT,
  academyComplete, isGalacticLesson, type GalacticLesson,
  PROFILE_MEDALS,
  defaultAppearance,
  medalGrade,
  ownedLooks,
  parseAppearance,
  seasonMedalsOf,
  type MedalRewardGrant,
  type PlayerProfile,
  type ProfileAppearance,
} from '@void/protocol';
import type { Identity } from './matchApi';
import type { CommanderStore, UserStore, CorpStore, FriendStore } from './store';
import type { ProfileStore } from './profileStore';
import type { RegistrationRewardStore } from './registrationRewardStore';
import { botFriendParty } from './friendService';
import { botProfileTotals } from './botStartingCareer';
import type { BotRosterStore } from './botRoster';
import { slidingWindowIpLimiter } from './rateLimit';
import { lessonTickets } from './lessonTicket';

export interface ProfileApiDeps {
  profiles: ProfileStore;
  friends?: Pick<FriendStore, 'edgesOf'>;
  corporations?: Pick<CorpStore, 'membershipOf' | 'getCorp'>;
  users: Pick<UserStore, 'findUser' | 'findById'>;
  commanders: Pick<CommanderStore, 'xpOf'>;
  bots?: Pick<BotRosterStore, 'findByLogin' | 'recentMatches'>;
  registrationRewards?: RegistrationRewardStore;
  /** A running premium account (Meta): shown as the profile frame. */
  activePremiumUntil?(accountId: string): Promise<number | null>;
  /** The account's meta-economy cosmetics: season looks it may wear and season medals. */
  cosmetics?(accountId: string): Promise<string[]>;
  /** Pays reached medal degrees not paid yet (`medalRewards.ts`). */
  medalRewards?(accountId: string, lesson?: GalacticLesson): Promise<MedalRewardGrant[]>;
  identify(request: FastifyRequest): Promise<Identity | null>;
  /** Key of the lesson tickets (`lessonTicket.ts`); defaults to env `AUTH_JWT_SECRET`. */
  lessonTicketSecret?: string;
  now?(): number;
}

/** The stored look minus anything the account no longer holds: a card never wears what
 *  the account cannot show. */
function wornLooks(stored: ProfileAppearance, owned: readonly string[]): ProfileAppearance {
  const look = Object.fromEntries(Object.entries(stored.look ?? {}).filter(([, id]) => owned.includes(id)));
  const { look: _drop, ...rest } = stored;
  return Object.keys(look).length ? { ...rest, look } : rest;
}

/** Public to other signed-in players; deliberately excludes email, currency and private match state. */
export function registerProfileApi(app: FastifyInstance, deps: ProfileApiDeps): void {
  const now = deps.now ?? Date.now;
  const limited = slidingWindowIpLimiter({ now, max: 120, windowMs: 60_000 });
  const tickets = lessonTickets(deps.lessonTicketSecret ?? process.env.AUTH_JWT_SECRET);
  const view = async (id: string, login: string, owner = true): Promise<PlayerProfile> => {
    const [stored, progress, xp, premiumUntil, cosmetics] = await Promise.all([
      deps.profiles.appearance(id),
      deps.profiles.progress(id),
      deps.commanders.xpOf(id),
      // The frame is decoration: a failed read leaves it off, never the whole profile.
      deps.activePremiumUntil?.(id).catch(() => undefined),
      deps.cosmetics?.(id).catch(() => [] as string[]) ?? ([] as string[]),
    ]);
    const looks = ownedLooks(cosmetics);
    const appearance = wornLooks(stored, looks);
    // Hide an unconfirmed degree without changing the saved arrangement.
    appearance.slots = appearance.slots.map(id =>
      id && PROFILE_MEDALS.some(m => m.id === id) && medalGrade(id, progress) ? id : null,
    );
    const medals = seasonMedalsOf(cosmetics);
    const corporation = deps.corporations
      ? await (async () => {
          const member = await deps.corporations!.membershipOf(id);
          if (!member || member.role === 'recruit') return null;
          const corp = await deps.corporations!.getCorp(member.corpId);
          return corp ? { id: corp.corpId, name: corp.name } : null;
        })().catch(() => undefined)
      : undefined;
    const career = await deps.profiles.career?.(id);
    const frame = {
      ...(premiumUntil ? { premium: true as const } : {}),
      ...(owner && premiumUntil !== undefined ? { premiumUntil } : {}),
      statistics: { matches: progress.matches ?? 0, wins: progress.wins ?? 0 },
      ...(career !== undefined ? { career } : {}),
      ...(corporation !== undefined ? { corporation } : {}),
      ...(medals.length ? { seasonMedals: medals } : {}),
    };
    if (owner) return { login, xp, progress, ...appearance, ...frame, ownedLooks: looks };
    const publicProgress: PlayerProfile['progress'] = {};
    for (const id of appearance.slots) {
      if (!id) continue;
      const grade = medalGrade(id, progress);
      const medal = PROFILE_MEDALS.find((m) => m.id === id)!;
      if (grade)
        publicProgress[medal.metric] = Math.max(
          publicProgress[medal.metric] ?? 0,
          medal.goals[3 - grade]!,
        );
    }
    return { login, xp, progress: publicProgress, ...appearance, ...frame };
  };
  async function friendship(viewerId: string, targetId: string): Promise<PlayerProfile['friendship']> {
    const edges = await deps.friends?.edgesOf(viewerId).catch(() => null);
    if (!edges) return undefined;
    const edge = edges.find(e => e.accountId === targetId);
    return edge?.kind === 'incoming'
      ? { kind: 'incoming', accountId: edge.accountId }
      : { kind: edge?.kind ?? 'none' };
  }

  app.get<{ Querystring: { login?: string } }>('/profiles', async (request, reply) => {
    if (limited(request.ip)) return reply.code(429).send({ error: 'E_RATE_LIMIT' });
    const who = await deps.identify(request);
    if (!who) return reply.code(401).send({ error: 'E_AUTH' });
    reply.header('cache-control', 'no-store');
    const login = request.query.login;
    if (login !== undefined && (typeof login !== 'string' || login.length > 64 || login.includes('\0')))
      return reply.code(400).send({ error: 'E_BAD_REQUEST' });
    const user =
      login === undefined
        ? await deps.users.findById(who.accountId)
        : await deps.users.findUser(login);
    // Real accounts always retain their own profile, even if a roster has a colliding name.
    if (user) {
      const owner = user.userId === who.accountId;
      if (owner || !deps.friends) return view(user.userId, user.login, owner);
      const [profile, relation] = await Promise.all([
        view(user.userId, user.login, false), friendship(who.accountId, user.userId),
      ]);
      if (relation) profile.friendship = relation;
      return profile;
    }
    if (!login || !deps.bots) return reply.code(404).send({ error: 'E_NO_PROFILE' });
    const bot = await deps.bots.findByLogin(login);
    if (!bot) return reply.code(404).send({ error: 'E_NO_PROFILE' });
    const [earnedProgress, history, relation] = await Promise.all([
      deps.profiles.progress(bot.id),
      deps.bots.recentMatches(bot.id, BOT_PROFILE_HISTORY_LIMIT),
      friendship(who.accountId, botFriendParty(bot).accountId),
    ]);
    const totals = botProfileTotals(bot.seed, bot.xp, earnedProgress);
    const earned = PROFILE_MEDALS.filter((medal) => medalGrade(medal.id, totals.progress) !== null);
    const profile: PlayerProfile = {
      corporation: null,
      ...(relation ? { friendship: relation } : {}),
      login: bot.login,
      portrait: bot.portrait,
      xp: totals.xp, progress: totals.progress, statistics: totals.statistics,
      economyTotals: { explored: totals.progress.explored ?? 0, worlds: totals.progress.worlds ?? 0, buildings: totals.progress.buildings ?? 0 },
      slots: defaultAppearance().slots.map((_, i) => earned[i]?.id ?? null),
      // Project explicitly: server-only bot/seat identifiers never cross the public API.
      ...(history.length ? { matchHistory: history.slice(0, BOT_PROFILE_HISTORY_LIMIT).map((match) => ({
        matchId: match.matchId,
        mapId: match.mapId,
        endedAt: match.endedAt,
        outcome: match.outcome,
        xp: match.xp,
        place: match.place,
      })) } : {}),
    };
    return profile;
  });
  app.post('/profiles/me', { bodyLimit: 2048 }, async (request, reply) => {
    if (limited(request.ip)) return reply.code(429).send({ error: 'E_RATE_LIMIT' });
    const who = await deps.identify(request);
    if (!who) return reply.code(401).send({ error: 'E_AUTH' });
    const appearance = parseAppearance(request.body);
    if (!appearance) return reply.code(400).send({ error: 'E_BAD_REQUEST' });
    const progress = await deps.profiles.progress(who.accountId);
    if (appearance.slots.some((id) => id !== null && medalGrade(id, progress) === null))
      return reply.code(403).send({ error: 'E_MEDAL_LOCKED' });
    // Fail-secure: without the cosmetics source nothing counts as owned.
    const owned = appearance.look ? ownedLooks(await (deps.cosmetics?.(who.accountId) ?? [])) : [];
    if (Object.values(appearance.look ?? {}).some((id) => !owned.includes(id)))
      return reply.code(403).send({ error: 'E_LOOK_LOCKED' });
    const user = await deps.users.findById(who.accountId);
    if (!user) return reply.code(401).send({ error: 'E_AUTH' });
    await deps.profiles.save(who.accountId, appearance);
    return view(who.accountId, user.login);
  });
  // A lesson starts with a server ticket; its reward is paid only against that ticket, once
  // the lesson could have been played (`lessonTicket.ts`). The account, reward and cap are
  // server-owned.
  app.post<{ Params: { lesson: string } }>('/profiles/rewards/tutorial/:lesson/start', { bodyLimit: 64 }, async (request, reply) => {
    if (limited(request.ip)) return reply.code(429).send({ error: 'E_RATE_LIMIT' });
    const who = await deps.identify(request);
    if (!who) return reply.code(401).send({ error: 'E_AUTH' });
    const lesson = request.params.lesson;
    if (!isGalacticLesson(lesson)) return reply.code(400).send({ error: 'E_BAD_REQUEST' });
    reply.header('cache-control', 'no-store');
    return { ticket: tickets.issue(who.accountId, lesson, now()) };
  });
  app.post<{ Params: { lesson: string } }>('/profiles/rewards/tutorial/:lesson', { bodyLimit: 256 }, async (request, reply) => {
    if (limited(request.ip)) return reply.code(429).send({ error: 'E_RATE_LIMIT' });
    const who = await deps.identify(request);
    if (!who) return reply.code(401).send({ error: 'E_AUTH' });
    const lesson = request.params.lesson;
    if (!isGalacticLesson(lesson)) return reply.code(400).send({ error: 'E_BAD_REQUEST' });
    const ticket = (request.body as { ticket?: unknown } | null | undefined)?.ticket;
    const checked = tickets.check(who.accountId, lesson, ticket, now());
    if (checked === 'E_LESSON_TICKET') return reply.code(403).send({ error: checked });
    if (checked === 'E_LESSON_TOO_SOON') return reply.code(409).send({ error: checked });
    if (!deps.medalRewards) return reply.code(503).send({ error: 'E_UNAVAILABLE' });
    await deps.medalRewards(who.accountId, lesson);
    await deps.profiles.credit('training:' + lesson, [{ accountId: who.accountId, progress: { [`lesson-${lesson}`]: 1 } }]);
    if (await practiceCompleteFor(deps.profiles, who.accountId))
      await deps.profiles.credit(`tutorial:${who.accountId}`, [{ accountId: who.accountId, progress: { tutorial: 1 } }]);
    reply.header('cache-control', 'no-store');
    return { lesson };
  });
  // The tutorial medal is earned by the practice lessons the server has paid, never by
  // the client's word: this claim only confirms it (the lesson claim above credits it).
  app.post('/profiles/rewards/tutorial', { bodyLimit: 64 }, async (request, reply) => {
    if (limited(request.ip)) return reply.code(429).send({ error: 'E_RATE_LIMIT' });
    const who = await deps.identify(request);
    if (!who) return reply.code(401).send({ error: 'E_AUTH' });
    if (!(await practiceCompleteFor(deps.profiles, who.accountId)))
      return reply.code(403).send({ error: 'E_TUTORIAL_INCOMPLETE' });
    await deps.profiles.credit(`tutorial:${who.accountId}`, [
      { accountId: who.accountId, progress: { tutorial: 1 } },
    ]);
    reply.header('cache-control', 'no-store');
    return { medalId: 'tutorial' };
  });
  // Medal rewards: the server reads the account's own progress, so the claim carries
  // nothing and a repeat pays nothing twice.
  if (deps.medalRewards) {
    const settle = deps.medalRewards;
    app.post('/profiles/rewards/medals', { bodyLimit: 64 }, async (request, reply) => {
      if (limited(request.ip)) return reply.code(429).send({ error: 'E_RATE_LIMIT' });
      const who = await deps.identify(request);
      if (!who) return reply.code(401).send({ error: 'E_AUTH' });
      reply.header('cache-control', 'no-store');
      return { granted: await settle(who.accountId) };
    });
  }
  if (deps.registrationRewards) {
    const rewards = deps.registrationRewards;
    app.get('/profiles/rewards/registration', async (request, reply) => {
      if (limited(request.ip)) return reply.code(429).send({ error: 'E_RATE_LIMIT' });
      const who = await deps.identify(request);
      if (!who) return reply.code(401).send({ error: 'E_AUTH' });
      reply.header('cache-control', 'no-store');
      return { reward: await rewards.ensure(who.accountId) };
    });
    app.post(
      '/profiles/rewards/registration/accept',
      { bodyLimit: 256 },
      async (request, reply) => {
        if (limited(request.ip)) return reply.code(429).send({ error: 'E_RATE_LIMIT' });
        const who = await deps.identify(request);
        if (!who) return reply.code(401).send({ error: 'E_AUTH' });
        const body = request.body as { equip?: unknown } | null;
        if (
          !body ||
          typeof body.equip !== 'boolean' ||
          Object.keys(body).some((key) => key !== 'equip')
        )
          return reply.code(400).send({ error: 'E_BAD_REQUEST' });
        const result = await rewards.accept(who.accountId, body.equip);
        if (!result.ok)
          return reply.code(result.code === 'E_NO_REWARD' ? 404 : 409).send({ error: result.code });
        reply.header('cache-control', 'no-store');
        return { reward: result.reward };
      },
    );
  }
}

// Scope the pending-data path to the tutorial claim. Public profiles and medal
// rewards always read published counters.
async function practiceCompleteFor(profiles: ProfileStore, accountId: string): Promise<boolean> {
  if (profiles.practiceComplete) return profiles.practiceComplete(accountId);
  const progress = await profiles.progress(accountId);
  return academyComplete(id => !!progress[`lesson-${id}`]);
}
