import type { AccountStore, UserStore } from './store';
import type { BotRosterStore } from './botRoster';

/** A null nick still occupies its seat. Authentication lookups already exclude
 * pending deletion; reuse that rule before publishing account callsigns. */
export async function publicSeatNicks(
  accounts: Pick<AccountStore, 'seatedNicks'>,
  users: Pick<UserStore, 'findUser'> | undefined,
  matchId: string,
  bots?: Pick<BotRosterStore, 'assignments'>,
): Promise<Map<string, string | null>> {
  const rows = await accounts.seatedNicks(matchId);
  // A collision can leave a bot on its former handle. Check actual ownership,
  // never infer that a missing human profile is a bot from its spelling alone.
  const assignments = users && bots && rows.length ? await bots.assignments(matchId) : [];
  const botLogins = new Map(assignments.map((a) => [a.playerId, a.login]));
  return new Map(
    await Promise.all(
      rows.map(
        async ({ playerId, nick }) =>
          [
            playerId,
            !users ||
            botLogins.get(playerId) === nick ||
            (await users.findUser(nick))
              ? nick
              : null,
          ] as const,
      ),
    ),
  );
}
