import type { BoardIdentity, BoardRow, BoardView } from '@void/protocol';
import type { ProfileStore } from './profileStore';
import { utcDay, type PostgresLeaderboard, type RankedPlayer } from './leaderboardData';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { AVA_FORMATS } from './avaFormats';
import type { Identity } from './matchApi';
import type { CommanderStore, CorpStore, CorpSummary, UserStore } from './store';

/**
 * RANK-1 — the leaderboard HTTP API behind the hub's «Рейтинги» tab.
 *
 *   GET /leaderboard   →  { players: {...}, corps: {...} }
 *
 * Two boards, one request: the screen shows them as tabs and switching must not
 * cost a round-trip. Session-gated like the friends/corp APIs — the caller's own
 * standing is part of the answer, and that is per-account, so there is no
 * anonymous form of this route.
 *
 * TWO RULES ARE WORTH STATING because they are what makes a board honest:
 *
 *  1. **Ties share a rank.** `rank` is «how many are strictly above me, +1», not
 *     «my index in the sorted page». With equal scores the index depends on the
 *     tiebreaker, so two players with identical XP would see different places —
 *     the board would be lying about a difference that does not exist.
 *  2. **Own standing is computed over EVERYONE, not over the page.** `me.rank`
 *     comes from a full-population query (`CommanderStore.standingOf`), so a
 *     player outside the top page still learns their true place instead of
 *     «не в списке». `rank: null` means «нет места» — never finished a match —
 *     which is honestly different from last place.
 */

/** How many rows one board page carries. A phone shows ~10 at a time; 50 is a
 *  few flicks of scroll and still one small response. */
export const BOARD_PAGE = 50;

export type { BoardRow, BoardView } from '@void/protocol';

function ratedCorps(corps: readonly CorpSummary[]) {
  const score = (c: CorpSummary) => c.rating ?? AVA_FORMATS.economy.ratingStart;
  const sorted = [...corps].sort((a, b) => score(b) - score(a) || a.name.localeCompare(b.name));
  let rank = 1;
  return sorted.map((c, i) => {
    if (i && score(sorted[i - 1]!) !== score(c)) rank = i + 1;
    return {
      corpId: c.corpId,
      name: c.name,
      members: c.members,
      rank,
      score: score(c),
      ...(c.emblemId ? { emblemId: c.emblemId } : {}),
    };
  });
}

// Keep exact matches visible even if a common substring fills the page.
function matches<T>(rows: T[], name: (r: T) => string, query: string, limit: number) {
  if (!query) return rows.slice(0, limit);
  const exact = (r: T) => Number(name(r).toLowerCase() === query);
  return rows
    .filter((r) => name(r).toLowerCase().includes(query))
    .sort((a, b) => exact(b) - exact(a))
    .slice(0, limit);
}

export function rankCorps(
  corps: readonly CorpSummary[],
  myCorpId: string | null,
  limit = BOARD_PAGE,
  query = '',
): BoardView {
  const all = ratedCorps(corps);
  const mine = all.find((c) => c.corpId === myCorpId);
  return {
    rows: matches(all, (c) => c.name, query.toLowerCase(), limit).map((c) =>
      c === mine ? { ...c, me: true } : c,
    ),
    me: mine
      ? {
          rank: mine.rank,
          score: mine.score,
          name: mine.name,
          corpId: mine.corpId,
          ...(mine.emblemId ? { emblemId: mine.emblemId } : {}),
        }
      : { rank: null, score: 0, name: null },
    total: all.length,
  };
}

export interface LeaderboardApiDeps {
  commanders: CommanderStore & { leaderboard?: PostgresLeaderboard };
  users: UserStore;
  profiles?: Pick<ProfileStore, 'appearance'>;
  corps?: CorpStore;
  identify(request: FastifyRequest): Promise<Identity | null>;
  limit?: number;
}

async function playerPage(
  deps: LeaderboardApiDeps,
  query: string,
  limit: number,
): Promise<RankedPlayer[]> {
  const db = deps.commanders.leaderboard;
  if (query && db) return db.search(query, limit);
  // Only the in-memory playtest host searches in JS.
  const top = await deps.commanders.topXp(query ? Number.MAX_SAFE_INTEGER : limit);
  const names = await deps.users.loginsOf(top.map((r) => r.accountId));
  let rank = 1;
  const rows = top.flatMap((r, i) => {
    if (i && top[i - 1]!.xp !== r.xp) rank = i + 1;
    const login = names[r.accountId];
    return login ? [{ ...r, rank, login }] : [];
  });
  return matches(rows, (r) => r.login, query, limit);
}

function change(previous: number | undefined, current: number | null): BoardIdentity {
  return previous !== undefined && current !== null ? { change: previous - current } : {};
}

function startSnapshots(app: FastifyInstance, db: PostgresLeaderboard, corps?: CorpStore) {
  let completed: number | undefined;
  let running: Promise<void> | undefined;
  let timer: ReturnType<typeof setInterval>;
  const tick = () => {
    const day = utcDay();
    if (running || completed === day) return;
    running = db
      .capture(day, async () => ratedCorps((await corps?.listCorps()) ?? []))
      .then(() => {
        completed = day;
      })
      .catch(() => {
        app.log.warn('E_RANK_SNAPSHOT');
      })
      .finally(() => {
        running = undefined;
      });
  };
  app.addHook('onReady', async () => {
    tick();
    timer = setInterval(tick, 60_000);
    timer.unref();
  });
  app.addHook('onClose', async () => {
    clearInterval(timer);
    await running;
  });
}

export function registerLeaderboardApi(app: FastifyInstance, deps: LeaderboardApiDeps): void {
  const limit = deps.limit ?? BOARD_PAGE;
  const db = deps.commanders.leaderboard;
  if (db) startSnapshots(app, db, deps.corps);
  app.get('/leaderboard', async (request, reply) => {
    const who = await deps.identify(request);
    if (!who) return reply.code(401).send({ error: 'E_UNAUTHORIZED' });
    const raw = (request.query as { q?: unknown }).q ?? '';
    if (typeof raw !== 'string' || raw.length > 64 || raw.includes('\0'))
      return reply.code(400).send({ error: 'E_BAD_REQUEST' });
    const query = raw.trim().toLowerCase();
    const day = utcDay();
    const [page, standing, summaries] = await Promise.all([
      playerPage(deps, query, limit),
      deps.commanders.standingOf(who.accountId),
      deps.corps?.listCorps() ?? [],
    ]);
    const ids = [...new Set([who.accountId, ...page.map((r) => r.accountId)])];
    const byId = new Map(summaries.map((c) => [c.corpId, c]));
    const [members, portraits, pastPlayers] = await Promise.all([
      deps.corps?.affiliationsOf(ids) ?? [],
      db
        ? db.portraits(ids)
        : Promise.all(
            ids.map(async (id) => [id, await deps.profiles?.appearance(id)] as const),
          ).then((entries) => new Map(entries)),
      db?.previous(day, 'players', ids),
    ]);
    const memberCorps = new Map(members.map((m) => [m.accountId, m.corpId]));
    const identity = (id: string, rank: number | null): BoardIdentity => {
      const corp = byId.get(memberCorps.get(id) ?? '');
      const portrait = portraits.get(id);
      return {
        ...change(pastPlayers?.get(id), rank),
        ...(portrait ? { portrait: portrait.portrait } : {}),
        ...(portrait?.look?.portrait === 'frontier_officer_portrait'
          ? { seasonPortrait: true }
          : {}),
        ...(corp ? { corpId: corp.corpId, corpName: corp.name, emblemId: corp.emblemId } : {}),
      };
    };
    const players: BoardView = {
      rows: page.map((r): BoardRow => ({
        rank: r.rank,
        name: r.login,
        score: r.xp,
        ...identity(r.accountId, r.rank),
        ...(r.accountId === who.accountId ? { me: true } : {}),
      })),
      me: {
        rank: standing.rank,
        score: standing.xp,
        name: who.login,
        ...identity(who.accountId, standing.rank),
      },
      total: standing.total,
    };
    const corps = rankCorps(summaries, memberCorps.get(who.accountId) ?? null, limit, query);
    if (db && corps.total) {
      const entries = [...corps.rows, corps.me];
      const past = await db.previous(
        day,
        'corps',
        entries.flatMap((r) => (r.corpId ? [r.corpId] : [])),
      );
      for (const r of entries) if (r.corpId) Object.assign(r, change(past.get(r.corpId), r.rank));
    }
    return { players, corps };
  });
}
