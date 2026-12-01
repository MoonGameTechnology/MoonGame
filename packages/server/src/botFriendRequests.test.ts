import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { MemoryBotRosterStore, SYSTEM_BOT_ROSTER } from './botRoster';
import { BOT_FRIEND_REQUEST_MS, FriendService } from './friendService';
import { MemoryFriendStore, MemoryUserStore, type FriendStore } from './store';
import { migrate, PostgresFriendStore } from './store/postgres';

const bot = SYSTEM_BOT_ROSTER[0]!;
async function check(store: () => FriendStore) {
  const users = new MemoryUserStore();
  const bots = new MemoryBotRosterStore();
  await bots.ensureRoster();
  const alice = await users.createUser('Alice', 'hash');
  const bob = await users.createUser('Bob', 'hash');
  if (!alice.ok || !bob.ok) throw Error('fixture');
  const who = { accountId: alice.userId, login: 'Alice' };
  let now = Date.UTC(2026, 11, 1, 21, 0);
  const connect = () => new FriendService({ friends: store(), users, bots, now: () => now });
  let service = connect();
  expect(await service.request(who, bot.login.toUpperCase())).toEqual({ ok: true });
  expect(await service.request(who, 'Bob')).toEqual({ ok: true });
  const outgoing = () => service.list(who.accountId);
  const row = (await outgoing()).find(edge => edge.login === bot.login)!;
  expect(row.kind).toBe('outgoing');
  expect(row.accountId).toMatch(/^[a-f0-9-]{36}$/);
  expect(await service.accept(row.accountId, who.accountId)).toEqual({ ok: false, code: 'E_NO_EDGE' });
  service = connect(); // new server/service, same durable store
  now += BOT_FRIEND_REQUEST_MS - 1;
  expect(await service.request(who, bot.login)).toEqual({ ok: false, code: 'E_EXISTS' });
  expect((await outgoing()).map(e => e.login)).toContain(bot.login);
  now++;
  expect((await outgoing()).map(e => e.login)).toEqual(['Bob']);
  const retried = await Promise.all([service.request(who,bot.login), service.request(who,bot.login)]);
  expect(retried.filter(r => r.ok)).toHaveLength(1);
  await service.expireRequests();
  expect((await outgoing()).map(e => e.login)).toContain(bot.login);
  expect(await service.drop(who.accountId, row.accountId)).toEqual({ ok: true });
  expect(await service.request(who, bot.login)).toEqual({ ok: true });
  now += BOT_FRIEND_REQUEST_MS;
  await service.expireRequests();
  expect((await outgoing()).map(e => e.login)).toEqual(['Bob']);
  expect(await service.accept(bob.userId, who.accountId)).toEqual({ ok: true });
  expect(await service.areFriends(who.accountId, bob.userId)).toBe(true);
}

it('declines roster requests at the real-time deadline and preserves human requests', async () => {
  const friends = new MemoryFriendStore();
  await check(() => friends);
});
describe.skipIf(!process.env.DATABASE_URL)('durable roster friend requests', () => {
  let pool: Pool;
  beforeAll(async () => {
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
    await migrate(pool);
  });
  afterAll(() => pool?.end());
  it('survives adapter recreation, renews atomically and prunes expired rows', async () => {
    await check(() => new PostgresFriendStore(pool));
    expect((await pool.query('SELECT count(*)::int AS n FROM friend_edges WHERE decline_at IS NOT NULL')).rows[0].n).toBe(0);
  });
});
