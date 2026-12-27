import {
  ACADEMY_ACTS,
  PRACTICE_LESSONS,
  PROFILE_MEDALS,
  REGISTRATION_REWARD,
} from '@void/protocol';
import { createInitialState } from '@void/shared-core';
import type { Pool } from 'pg';
import { expect } from 'vitest';
import { settleBotMatch } from './botPopulation';
import { BOT_ROSTER_SIZE, PostgresBotRosterStore } from './botRoster';
import { creditCommanderXp, nickSeatAccounts } from './commanderCredit';
import { settleMedalRewards } from './medalRewards';
import { MetaEconomy } from './metaEconomy';
import { loadMetaEconomyCatalog } from './metaEconomyCatalog';
import { PostgresMetaEconomyStore } from './metaEconomyStore';
import { creditProfileMatch } from './profileCredit';
import { PostgresProfileStore } from './profileStore';
import { PostgresRegistrationRewardStore } from './registrationRewardStore';
import { scoped } from './rowScope';
import { loadDropTables, loadShippedData } from './scenario';
import {
  PostgresAccountStore,
  PostgresAvaSessionStore,
  PostgresCommanderStore,
  PostgresMatchStore,
  PostgresMedalStore,
  PostgresUserStore,
} from './store/postgres';
import type { MatchSnapshot } from './store/types';

const accountId = 'origin-pilot';

function completed(matchId: string): MatchSnapshot {
  const state = createInitialState({ seed: matchId, version: { data: 'test', manifest: 'test' } });
  state.mapId = 'nexus';
  state.players.p1 = {
    id: 'p1',
    name: 'Pilot',
    faction: 'f',
    status: 'active',
    resources: {},
    claimedAt: 1,
    seated: true,
  };
  state.match = {
    ...state.match,
    status: 'ended',
    winner: 'p1',
    endedAt: 100,
    rewards: { p1: { place: 1, xp: 100 } },
  };
  return {
    matchId,
    dataVersion: 'test',
    seq: 10,
    state,
    status: 'ended',
    endedAt: 1700000000100,
    career: { since: 9, players: {}, owners: { p1: { accountId, claimedAt: 1 } } },
  };
}

async function testReservedSeats(admin: Pool, runtime: Pool, publish: () => Promise<void>) {
  const commanders = new PostgresCommanderStore(runtime);
  const profiles = new PostgresProfileStore(runtime);
  const matches = new PostgresMatchStore(runtime);
  const accounts = new PostgresAccountStore(runtime);
  const users = new PostgresUserStore(runtime);
  const bots = new PostgresBotRosterStore(runtime);
  const other = 'origin-reserved';
  const before = await commanders.xpOf(accountId);
  await admin.query(
    "INSERT INTO users(id,login,pass_hash) VALUES ($1,'OriginReserved','fixture')",
    [other],
  );
  // Both server entry points credit the full roster, including an account
  // which never connected. Older snapshots may have no career ledger.
  const legacy = completed('origin-nick-seats');
  delete legacy.career;
  legacy.state.players.p2 = {
    id: 'p2',
    name: 'Reserved',
    faction: 'f',
    status: 'active',
    resources: {},
  };
  legacy.state.match.rewards!.p2 = { place: 2, xp: 17 };
  const ava = { ...structuredClone(legacy), matchId: 'origin-ava-seats' };
  const seats = { [accountId]: 'p1', [other]: 'p2' };
  await new PostgresAvaSessionStore(runtime).create({
    matchId: ava.matchId,
    matchupId: 'origin-ava-roster',
    mapId: 'nexus',
    seats,
    at: 1,
  });
  await accounts.resolveSeat(legacy.matchId, 'OriginPilot', ['p1']);
  await accounts.resolveSeat(legacy.matchId, 'OriginReserved', ['p2']);
  // Persistent bots earn their profile statistics from a confirmed assignment
  // and their XP from bot history, outside the human commander leaderboard.
  const [bot] = await bots.assign(legacy.matchId, ['p3'], BOT_ROSTER_SIZE, 1);
  await accounts.resolveSeat(legacy.matchId, bot!.login, ['p3']);
  legacy.state.players.p3 = { ...legacy.state.players.p1!, id: 'p3', ai: true };
  legacy.state.match.rewards!.p3 = { place: 3, xp: 5 };
  for (const snapshot of [legacy, ava]) {
    const { matchId, state } = snapshot;
    await matches.save(snapshot);
    const resolve =
      snapshot === legacy
        ? nickSeatAccounts(accounts, users, matchId)
        : async () => ({ p1: accountId, p2: other });
    for (let attempt = 0; attempt < 2; attempt++) {
      await creditCommanderXp(commanders, resolve, matchId, state.match.rewards);
      await creditProfileMatch(profiles, resolve, matchId, state);
    }
  }
  await settleBotMatch({ snapshot: legacy, bots, profiles, accounts, now: legacy.endedAt! });
  await publish();
  expect(await commanders.xpOf(accountId)).toBe(before + 200);
  expect(await commanders.xpOf(other)).toBe(34);
  expect(await profiles.progress(other)).toEqual({});
  expect(await commanders.xpOf(bot!.botId)).toBe(0);
  expect(await profiles.progress(bot!.botId)).toMatchObject({ matches: 1 });
  expect(await bots.recentMatches(bot!.botId, 1)).toMatchObject([{ xp: 5 }]);
}

async function testMedals(runtime: Pool, publish: () => Promise<void>) {
  const medals = new PostgresMedalStore(runtime);
  // Reuse the settled victory in testCorporations. A standalone result cannot
  // establish eligibility without the corresponding challenge and settlement.
  const { rows } = await runtime.query<{ corp_id: string; account_id: string }>(
    `SELECT m.corp_id,m.account_id FROM corp_members m JOIN ava_results r ON r.winner_corp=m.corp_id
     WHERE m.role='head' AND m.account_id='origin-challenger'`,
  );
  expect(rows).toHaveLength(1);
  const { corp_id: corpId, account_id: head } = rows[0]!;
  const target = { accountId, corpId, medalId: 'ava_first_victory', at: Date.now() };
  await runtime.query(
    `INSERT INTO corp_members(account_id,corp_id,login,role) VALUES($1,$2,'OriginPilot','member')`,
    [accountId, corpId],
  );
  await expect(
    medals.grantWithAudit({ ...target, medalId: 'ava_champion_5' }, head),
  ).rejects.toThrow('E_PROFILE_MEDAL');
  await expect(medals.grant(target)).rejects.toThrow('E_PROFILE_MEDAL');
  await expect(medals.grantWithAudit(target, accountId)).rejects.toThrow('E_PROFILE_MEDAL');
  expect(await medals.grantWithAudit(target, head)).toBe(true);
  expect(await medals.grantWithAudit(target, head)).toBe(false);
  expect(await medals.has(accountId, target.medalId)).toBe(false);
  await publish();
  expect(await medals.medalsOf(accountId)).toEqual([target]);
  await expect(
    runtime.query('DELETE FROM medals WHERE account_id=$1', [accountId]),
  ).rejects.toThrow('E_PROFILE');
}

export async function testProfile(admin: Pool, runtime: Pool, publish: () => Promise<void>) {
  const profiles = new PostgresProfileStore(runtime);
  const commanders = new PostgresCommanderStore(runtime);
  const registration = new PostgresRegistrationRewardStore(runtime);
  const matches = new PostgresMatchStore(runtime);
  const { rows } = await admin.query('SELECT id,metric,goals FROM vd_origins.profile_goals');
  expect(rows).toHaveLength(PROFILE_MEDALS.length);
  expect(rows).toEqual(expect.arrayContaining([...PROFILE_MEDALS]));
  const lessons = (
    await admin.query('SELECT lesson FROM vd_origins.profile_lessons ORDER BY position')
  ).rows;
  expect(lessons.map((row) => row.lesson)).toEqual([...PRACTICE_LESSONS, ...ACADEMY_ACTS]);
  await admin.query(
    `INSERT INTO users(id,login,pass_hash,registration_reward)
    VALUES ($1,'OriginPilot','fixture',true)`,
    [accountId],
  );

  await expect(runtime.query('INSERT INTO commander_xp VALUES($1,1)', [accountId])).rejects.toThrow(
    'E_PROFILE',
  );
  await expect(
    profiles.credit('training:mining', [{ accountId, progress: { 'lesson-mining': 1 } }]),
  ).rejects.toThrow('E_PROFILE');
  await expect(
    commanders.creditMatch('training-xp:origin-pilot:mining', [{ accountId, xp: 5 }]),
  ).rejects.toThrow('E_PROFILE');
  expect(await registration.ensure(accountId)).toMatchObject(REGISTRATION_REWARD);
  expect(await registration.accept(accountId, true)).toMatchObject({ ok: true });
  expect(await commanders.xpOf(accountId)).toBe(0);
  expect(await profiles.progress(accountId)).toEqual({});
  await publish();
  expect(await commanders.xpOf(accountId)).toBe(REGISTRATION_REWARD.xp);
  expect(await profiles.progress(accountId)).toEqual({ registered: 1 });

  const first = completed('origin-first');
  const second = completed('origin-second');
  for (const snapshot of [first, second]) await matches.save(snapshot);
  const credit = (id: string, xp: number) => commanders.creditMatch(id, [{ accountId, xp }]);
  await expect(credit(first.matchId, 101)).rejects.toThrow('E_PROFILE');
  await expect(
    commanders.creditMatch(first.matchId, [{ accountId: 'other', xp: 100 }]),
  ).rejects.toThrow('E_PROFILE');
  await expect(
    commanders.creditMatch(first.matchId, [
      { accountId, xp: 100 },
      { accountId, xp: 100 },
    ]),
  ).rejects.toThrow('E_PROFILE');
  await expect(credit('medal-xp:' + accountId + ':first:3', 50)).rejects.toThrow('E_PROFILE');
  await expect(
    profiles.credit(first.matchId, [{ accountId, progress: { wins: 2 } }]),
  ).rejects.toThrow('E_PROFILE');
  await expect(
    scoped(runtime, { account: accountId }, (db) =>
      db.query("INSERT INTO profile_career VALUES ($1,'{}')", [accountId]),
    ),
  ).rejects.toThrow('E_PROFILE');
  for (const snapshot of [first, second]) {
    expect(await credit(snapshot.matchId, 100)).toBe(true);
    expect(await credit(snapshot.matchId, 100)).toBe(false);
    await creditProfileMatch(
      profiles,
      async () => ({ p1: accountId }),
      snapshot.matchId,
      snapshot.state,
    );
    await profiles.creditCareer(snapshot);
  }
  expect(await commanders.xpOf(accountId)).toBe(25);
  expect((await commanders.standingOf(accountId)).xp).toBe(25);
  expect(await profiles.progress(accountId)).toEqual({ registered: 1 });
  expect(await profiles.career(accountId)).toBeNull();
  await publish();
  expect(await commanders.xpOf(accountId)).toBe(225);
  expect(await profiles.progress(accountId)).toMatchObject({ wins: 2, matches: 2 });
  expect(await profiles.career(accountId)).toMatchObject({ wins: 2, matches: 2, since: 9 });

  const data = loadShippedData();
  const catalog = loadMetaEconomyCatalog(data);
  const store = new PostgresMetaEconomyStore(runtime);
  const economy = new MetaEconomy({
    store,
    catalog,
    dropTables: loadDropTables(data),
    now: () => 1800000000000,
  });
  const deps = { profiles, commanders, economy, table: catalog.medals };
  await expect(economy.claimMedals(accountId, [{ medalId: 'legend', grade: 1 }])).rejects.toThrow(
    'E_PROFILE',
  );
  await expect(
    store.transaction([accountId], async (tx) => {
      tx.account(accountId).cosmetics.push('medal:invented:1');
    }),
  ).rejects.toThrow('E_PROFILE');
  const earned = await settleMedalRewards(deps, accountId);
  expect(earned).toEqual(
    expect.arrayContaining([expect.objectContaining({ medalId: 'first', grade: 3 })]),
  );
  expect(await settleMedalRewards(deps, accountId)).toEqual([]);
  await settleMedalRewards(deps, accountId, 'navigation');
  await settleMedalRewards(deps, accountId, 'navigation');
  await profiles.credit('training:navigation', [
    { accountId, progress: { 'lesson-navigation': 1 } },
  ]);
  await expect(
    profiles.credit('tutorial:' + accountId, [{ accountId, progress: { tutorial: 1 } }]),
  ).rejects.toThrow('E_PROFILE');
  await publish();
  expect(await commanders.xpOf(accountId)).toBe(
    225 + earned.reduce((sum, grant) => sum + grant.xp, 0) + 5,
  );
  expect(await profiles.progress(accountId)).toMatchObject({ 'lesson-navigation': 1 });
  await testMedals(runtime, publish);
  await testReservedSeats(admin, runtime, publish);
}
