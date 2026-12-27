import { testOrigins, testRestoredOrigins } from './originAdmission.contract';
import { registerArsenalApi } from './arsenalApi';
import { registerMailbox, sendCompensation } from './accountMail';
import { hashEntitlementCommand } from './commerceTransport';
import { accountLoadout } from './joinSeat';
import { MatchSovereignLedger } from './matchSovereigns';
import { officialRewardPolicy } from './matchRewardPolicy';
import { MetaEconomy } from './metaEconomy';
import { loadMetaEconomyCatalog } from './metaEconomyCatalog';
import { loadDropTables, loadShippedData } from './scenario';
import { PostgresMetaMarket } from './metaMarket';
import { scoped } from './rowScope';
import { withAdminHistory } from './adminHistory';
import { PostgresProfileStore } from './profileStore';
import { PostgresArsenalStore, PostgresCommanderStore, PostgresPushStore, PostgresFriendStore, PostgresReceiptStore } from './store/postgres';
import Fastify from 'fastify';
import { registerMetaMarketApi } from './metaMarketApi';
import { verifiedArsenalOf } from './arsenal';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Pool } from 'pg';
import { createInitialState } from '@void/shared-core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  APP_TABLES,
  APPEND_ONLY_TABLES,
  migrateDatabase,
  prepareRuntimeDatabase,
  provisionDatabase,
  retireDatabaseLogin,
} from './databaseSecurity';
import { migrate, PostgresUserStore, PostgresMatchStore, PostgresAccountStore } from './store/postgres';
import { PostgresMetaEconomyStore } from './metaEconomyStore';
import { PostgresBotRosterStore, SYSTEM_BOT_ROSTER } from './botRoster';

it('requires an explicit DML grant decision when a migration introduces a table', () => {
  const sql = readFileSync(new URL('./store/postgres/schema.ts', import.meta.url), 'utf8');
  const names = [...sql.matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)].map((m) => m[1]);
  expect([...APP_TABLES].sort()).toEqual(names.sort());
});

it('restore ACL allowlist tracks the application tables', () => {
  const sql = readFileSync('deploy/restore-acl.sql', 'utf8');
  const list = sql.match(/app_tables text\[\] := ARRAY\[([^\]]+)\]/)![1]!;
  expect([...list.matchAll(/'([^']+)'/g)].map((m) => m[1]).sort()).toEqual([...APP_TABLES].sort());
  const history = sql.match(/append_only text\[\] := ARRAY\[([^\]]+)\]/)![1]!;
  expect([...history.matchAll(/'([^']+)'/g)].map((m) => m[1]).sort()).toEqual([...APPEND_ONLY_TABLES].sort());
});

it('rejects injectable role names and non-hex credentials before connecting', async () => {
  const config = {
    DB_RUNTIME_USER: 'vd_app_safe',
    DB_RUNTIME_PASSWORD: 'a'.repeat(64),
    DB_MIGRATION_USER: 'vd_migrate_safe',
    DB_MIGRATION_PASSWORD: 'b'.repeat(64),
  };
  const unusablePool = {} as Pool;
  await expect(
    provisionDatabase(unusablePool, { ...config, DB_RUNTIME_USER: "vd_app_x'; DROP ROLE void;--" }),
  ).rejects.toThrow('E_DB_ROLE_CONFIG');
  await expect(
    provisionDatabase(unusablePool, { ...config, DB_RUNTIME_PASSWORD: "x';--" }),
  ).rejects.toThrow('E_DB_ROLE_CONFIG');
  await expect(retireDatabaseLogin(unusablePool, 'vd_migrate_safe')).rejects.toThrow(
    'E_DB_ROLE_CONFIG',
  );
});

const base = process.env.DATABASE_URL;

it.each([
  { PROD: '1' },
  { PROD: 'true', DB_AUTO_MIGRATE: '1', DB_REQUIRE_LEAST_PRIVILEGE: '1' },
  { PROD: '1', DB_AUTO_MIGRATE: '0', DB_REQUIRE_LEAST_PRIVILEGE: '0' },
])('refuses production before opening a migration connection: %j', async (env) => {
  const connect = vi.fn();
  const end = vi.fn().mockResolvedValue(undefined);
  await expect(prepareRuntimeDatabase({ connect, end } as unknown as Pool, env)).rejects.toThrow('E_DB_BOOT');
  expect(connect).not.toHaveBeenCalled();
  expect(end).toHaveBeenCalledOnce();
});
// Dedicated databases and unique cluster-wide role names: never mutate void_test or a live DB.
describe.skipIf(!base)('least privilege and expand/contract rotation on real PostgreSQL', () => {
  const suffix = randomBytes(6).toString('hex');
  const name = `void_zta_${suffix}_";CREATE ROLE injected;--`;
  const app = `vd_app_${suffix}`;
  const app2 = `vd_app_${suffix}_v2`;
  const migrator = `vd_migrate_${suffix}`;
  const pass = randomBytes(32).toString('hex');
  const pass2 = randomBytes(32).toString('hex');
  const migrationPass = randomBytes(32).toString('hex');
  const snapshot = {
    matchId: 'existing-match', dataVersion: 'test', seq: 17, status: 'ongoing' as const,
    state: createInitialState({ seed: 'existing-match', version: { data: 'test', manifest: 'test' } }),
    clock: { wallTime: 1000, gameTime: 24000, timeScale: 24, running: true },
  };
  const root = new Pool({ connectionString: base, max: 1 });
  let admin: Pool;
  const pools: Pool[] = [];
  const url = (user?: string, password?: string): string => {
    const dbUrl = new URL(base!);
    dbUrl.pathname = `/${name}`;
    if (user) dbUrl.username = user;
    if (password) dbUrl.password = password;
    return dbUrl.toString();
  };
  const connect = (user?: string, password?: string): Pool => {
    const pool = new Pool({ connectionString: url(user, password), max: 1 });
    pools.push(pool);
    return pool;
  };
  const config = (user = app, password = pass) => ({
    DB_RUNTIME_USER: user,
    DB_RUNTIME_PASSWORD: password,
    DB_MIGRATION_USER: migrator,
    DB_MIGRATION_PASSWORD: migrationPass,
  });
  beforeAll(async () => {
    await root.query(`CREATE DATABASE "${name.replaceAll('"', '""')}"`);
    admin = connect();
    // Rehearse an upgrade with real pre-existing tables and a durable account.
    await migrate(admin);
    expect(await new PostgresUserStore(admin).createUser('existing', 'hash')).toMatchObject({
      ok: true,
    });
    await new PostgresMatchStore(admin).save(snapshot);
    await new PostgresAccountStore(admin).resolveSeat('existing-match', 'existing', ['p1']);
    await provisionDatabase(admin, config());
    expect(
      (await root.query("SELECT count(*)::int AS n FROM pg_roles WHERE rolname='injected'")).rows[0]
        .n,
    ).toBe(0);
  }, 30_000);
  afterAll(async () => {
    for (const pool of pools) await pool.end();
    // pg-pool resolves end() before all socket closes finish. Wait for the server to
    // observe closure instead of killing idle clients and creating unhandled 57P01s.
    for (let attempt = 0; attempt < 40; attempt++) {
      const { rows } = await root.query(
        'SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=$1',
        [name],
      );
      if (rows[0].n === 0) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    await root.query(`DROP DATABASE IF EXISTS "${name.replaceAll('"', '""')}"`);
    for (const role of [app, app2, migrator]) await root.query(`DROP ROLE IF EXISTS "${role}"`);
    // vd_schema/vd_runtime are shared group roles, owned by the deployment, not this test.
    await root.end();
  });

  it('can post a reward once but cannot rewrite its receipt or ledger', async () => {
    const runtime = connect(app, pass);
    const economy = new PostgresMetaEconomyStore(runtime);
    const post = () => economy.transaction(['fixture'], async (tx) => {
      if (await tx.receipt('reward-1')) return;
      const balance = await tx.creditWarrants('fixture', 5, 'reward', 'source', 1);
      await tx.saveReceipt('reward-1', 'fingerprint', { balance });
    });
    await post();
    await post();
    await expect(runtime.query('UPDATE meta_market_ledger SET delta=0')).rejects.toMatchObject({ code: '42501' });
    await expect(runtime.query('DELETE FROM meta_economy_receipts')).rejects.toMatchObject({ code: '42501' });
    expect((await runtime.query('SELECT delta FROM meta_market_ledger')).rows).toEqual([{ delta: '5' }]);
    expect(await economy.receipt('reward-1')).toEqual({ fingerprint: 'fingerprint', response: { balance: 5 } });
  });

  it('contracts old history grants, catches column grants and keeps offline maintenance available', async () => {
    const env = { DB_AUTO_MIGRATE: '0', DB_REQUIRE_LEAST_PRIVILEGE: '1' };
    const migration = connect(migrator, migrationPass);
    const refuseBoot = async () => {
      const probe = new Pool({ connectionString: url(app, pass) });
      try {
        await expect(prepareRuntimeDatabase(probe, env)).rejects.toThrow('E_DB_BOOT');
      } finally {
        if (!probe.ended) await probe.end();
      }
    };
    // Previous releases granted broad DML to the group. Reconcile existing
    // grants as well as clean installs, including a login with a live pool.
    const runtime = connect(app, pass);
    await runtime.query('SELECT 1');
    await migration.query('GRANT UPDATE, DELETE ON corp_audit TO vd_runtime');
    await refuseBoot();
    await migrateDatabase(migration);
    await prepareRuntimeDatabase(runtime, env);
    await runtime.query("INSERT INTO corp_audit(corp_id,at,actor,action) VALUES('fixture',1,'member','join')");
    await expect(runtime.query('DELETE FROM corp_audit')).rejects.toMatchObject({ code: '42501' });
    expect((await migration.query("UPDATE corp_audit SET actor='erased' WHERE actor='member'")).rowCount).toBe(1);
    try {
      await admin.query(`GRANT UPDATE(delta) ON meta_market_ledger TO "${app}"`);
      await refuseBoot();
    } finally {
      await admin.query(`REVOKE UPDATE(delta) ON meta_market_ledger FROM "${app}"`);
    }
    await prepareRuntimeDatabase(runtime, env);
  });

  it('migrates bot handles at startup with runtime DML while keeping the deletion ledger protected', async () => {
    const runtime = connect(app, pass);
    await prepareRuntimeDatabase(runtime, { DB_AUTO_MIGRATE: '0', DB_REQUIRE_LEAST_PRIVILEGE: '1' });
    await expect(runtime.query('DELETE FROM account_deletions')).rejects.toMatchObject({ code: '42501' });
    await expect(runtime.query('UPDATE account_deletions SET completed_at=now()')).rejects.toMatchObject({ code: '42501' });
    // Runtime startup migrates permanent bot handles using DML privileges only.
    // Its deletion ledger remains read/append-only throughout the migration.
    const bot = SYSTEM_BOT_ROSTER[0]!;
    await admin.query(
      'INSERT INTO bot_roster_identities(id,login,portrait,seed,xp) VALUES($1,$2,$3,$4,77)',
      [bot.id, '~Orion', bot.portrait, bot.seed],
    );
    const [assignment] = await new PostgresBotRosterStore(admin).assign('runtime-bot-match', ['p2'], 1, 1);
    const botAccounts = new PostgresAccountStore(runtime);
    await botAccounts.resolveSeat('runtime-bot-match', '~Orion', ['p2']);
    await botAccounts.bindSeatTicket('runtime-bot-match', '~Orion', 'retained-bot-ticket');
    const runtimeBots = new PostgresBotRosterStore(runtime);
    await runtimeBots.ensureRoster();
    await runtimeBots.ensureRoster();
    expect(await runtimeBots.findByLogin(bot.login)).toEqual({ ...bot, xp: 77 });
    expect(await runtimeBots.findByLogin('~Orion')).toBeNull();
    expect(await runtimeBots.assignments('runtime-bot-match')).toEqual([
      { ...assignment, login: bot.login },
    ]);
    expect(await botAccounts.seatOf('runtime-bot-match', bot.login)).toBe('p2');
    expect(await botAccounts.seatTicket('runtime-bot-match', bot.login)).toBe('retained-bot-ticket');
    await expect(runtime.query('DELETE FROM account_deletions')).rejects.toMatchObject({ code: '42501' });
    await expect(runtime.query('UPDATE account_deletions SET completed_at=now()')).rejects.toMatchObject({ code: '42501' });
  });

  it('scopes profile, notification, claim and action rows to one transaction and pins evidence', async () => {
    await admin.query(readFileSync('deploy/guard/install.sql','utf8'));
    const runtime = connect(app, pass);
    await admin.query(readFileSync('deploy/guard/reader.sql','utf8'));
    const friends = new PostgresFriendStore(runtime);
    await friends.setHidesMatches('alice', true);
    expect(await friends.hidesMatches('alice')).toBe(true);
    expect(await friends.hidesMatches('bob')).toBe(false);
    const pushes = new PostgresPushStore(runtime);
    await pushes.save('alice',{endpoint:'https://example.test',keys:{auth:'a',p256dh:'b'}});
    expect(await pushes.of('alice')).toBeDefined();
    expect((await runtime.query('SELECT * FROM push_subscriptions')).rows).toHaveLength(0);
    const profiles = new PostgresProfileStore(runtime);
    const rows = [{accountId:'alice',progress:{registered:1}},{accountId:'bob',progress:{registered:1}}];
    await profiles.credit('game',rows);
    await profiles.credit('game',rows);
    expect((await profiles.progress('bob')).registered).toBe(1);
    const receipts = new PostgresReceiptStore(runtime);
    await receipts.save('game',{actionId:'1',playerId:'p1',seq:1,ok:true});
    expect(await receipts.loadAll('game')).toHaveLength(1);
    const commanders = new PostgresCommanderStore(runtime);
    await commanders.creditMatch('game',[]);
    expect(await commanders.hasCredit('game')).toBe(true);
    expect(await commanders.hasCredit('else')).toBe(false);
    await scoped(runtime,{account:'alice',match:'else'},async db=>{
      expect((await db.query('SELECT * FROM receipts')).rowCount).toBe(0);
      expect((await db.query('SELECT * FROM profile_credits')).rowCount).toBe(0);
      expect((await db.query('SELECT * FROM profile_progress')).rowCount).toBe(1);
      expect((await db.query("DELETE FROM profile_progress WHERE account_id='bob'")).rowCount).toBe(0);
    });
    await expect(scoped(runtime,{account:'bob'},db=>db.query("INSERT INTO friend_privacy VALUES('other',true)"))).rejects.toMatchObject({code:'42501'});
    expect((await runtime.query('SELECT * FROM friend_privacy')).rowCount).toBe(0);
    await expect(runtime.query('DELETE FROM vd_guard.events')).rejects.toMatchObject({code:'42501'});
    await expect(runtime.query('DELETE FROM admin_operations')).rejects.toMatchObject({code:'42501'});
    await expect(runtime.query('DELETE FROM drop_claims')).rejects.toMatchObject({code:'42501'});
    await expect(runtime.query("UPDATE meta_wallets SET warrants=100 WHERE account_id='fixture'")).rejects.toThrow('E_WALLET_LEDGER');
    const economy = new PostgresMetaEconomyStore(runtime);
    const arsenal = new PostgresArsenalStore(runtime);
    const item = {itemId:'drop:game:alice',accountId:'alice',origin:'drop',kind:'module',form:'blueprint',acquiredAt:1,defId:'sample',soulbound:false} as const;
    await expect(arsenal.grant(item)).rejects.toThrow('E_GRANT_EVIDENCE');
    await economy.transaction(['alice'],async tx=>{
      expect(await tx.drops.claim('game','alice')).toBe(true);
      await tx.arsenal.grant(item);
      tx.account('alice').itemSources[item.itemId]={source:'match',sourceId:'settlement'};
      await tx.saveReceipt('settlement','id',{ok:true,receipt:{kind:'settlement',itemIds:[item.itemId],drop:{kind:'module',defId:'sample'}}});
      await tx.creditWarrants('alice',10,'reward','game',1);
    });
    const market = new PostgresMetaMarket(runtime, () => 10, 500);
    market.setEconomy(economy);
    expect(await market.balance('bob')).toBe(500);
    const listed = await market.list('alice','Alice',item.itemId,100);
    if (!listed.ok) throw Error('E_LIST');
    const buy = () => market.buy('bob', listed.listing.id,'test-trade');
    expect((await buy()).ok).toBe(true);
    expect((await buy()).ok).toBe(true);
    expect(await market.balance('alice')).toBe(102);
    expect(await market.balance('bob')).toBe(400);
    expect((await runtime.query("SELECT delta FROM meta_market_ledger WHERE account_id='system'")).rows).toEqual([{delta:'8'}]);
    expect(await arsenal.consume(item.itemId,'bob')).toBe(true);
    await expect(arsenal.grant(item)).rejects.toThrow('E_DROP_ALREADY_USED');
    await expect(economy.transaction(['alice'],async tx=>{tx.account('alice').sovereigns=5;})).rejects.toThrow('E_SOVEREIGN_RECEIPT');
    await economy.transaction(['alice'],async tx=>{
      await tx.saveReceipt('like-reward:alice','test',{ok:true});
      tx.account('alice').sovereigns=5;
    });
    expect((await economy.read('alice')).sovereigns).toBe(5);
    await expect(runtime.query(`INSERT INTO admin_operations(request_id,operation,actor,target,phase)
      VALUES(gen_random_uuid(),'kick',repeat('a',64),repeat('b',64),'ok')`)).rejects.toThrow('E_ADMIN_INTENT');
    await withAdminHistory(economy.adminHistory,'kick','admin','nick',async()=>({ok:true}));
    const row=(await admin.query('SELECT * FROM vd_guard.witness')).rows[0];
    expect(row).toMatchObject({projections:true,balances:true,admins:true,privileges:true,policy:expect.stringMatching(/^[a-f0-9]{64}$/)});
    expect(row.events.length).toBeGreaterThan(7);
    await admin.query("ALTER TABLE friend_privacy DISABLE ROW LEVEL SECURITY");
    expect((await admin.query('SELECT policy FROM vd_guard.witness')).rows[0].policy).not.toBe(row.policy);
    await admin.query("ALTER TABLE friend_privacy ENABLE ROW LEVEL SECURITY");
    expect((await admin.query("SELECT reason FROM vd_guard.events WHERE entity='admin_operations' ORDER BY seq")).rows)
      .toEqual([{reason:'kick.started'},{reason:'kick.ok'}]);
    expect((await admin.query("SELECT reason FROM vd_guard.events WHERE entity='arsenal' AND reason<>'opening' ORDER BY seq")).rows)
      .toEqual([{reason:'grant.drop'},{reason:'transfer'},{reason:'DELETE'}]);
    const corpItem = {...item,origin:'craft',itemId:'corp-craft:3:sample',accountId:'team',form:'instance',durability:3,soulbound:true} as const;
    await expect(arsenal.grant(corpItem)).rejects.toThrow('E_GRANT_EVIDENCE');
    await economy.transaction(['corp:team'],async tx=>{
      await tx.arsenal.grant(corpItem);
      await tx.saveReceipt('corp-arsenal:sample','test',{ok:true,itemIds:[corpItem.itemId]});
    });
    const sql = readFileSync('deploy/guard/collect.sh','utf8').split("<<'SQL'\n")[1]!.split('\nSQL')[0]!;
    const results = await admin.query(sql) as unknown as {command:string;rows:{row_to_json:unknown}[]}[];
    expect(results.find(r=>r.command==='SELECT')?.rows[0]?.row_to_json).toMatchObject({
      projections:true,balances:true,admins:true,privileges:true,policy:row.policy,
    });
  },30000);

  it('settles actual matches under the guard, once per grant, and spends the materials on a craft', async () => {
    const runtime = connect(app, pass);
    const data = loadShippedData();
    const catalog = loadMetaEconomyCatalog(data);
    const at = catalog.seasons[0]!.startsAt + 86_400_000;
    const dropTables = loadDropTables(data);
    dropTables.byPlace = [{ maxPlace: 999, chance: 1 }];
    const service = new MetaEconomy({
      store: new PostgresMetaEconomyStore(runtime), catalog, dropTables, now: () => at,
    });
    const accountId = 'collector';
    for (const matchId of ['first', 'second']) {
      const facts = { matchId, accountId, occurredAt: at, participation: true, place: 4, kind: 'final' as const };
      const result = await service.settle(facts);
      expect(result.ok).toBe(true);
      expect(await service.settle(facts)).toEqual(result);
    }
    const order = { requestId: 'made', recipeId: 'shield_booster', allowSoulbound: false };
    const made = await service.craft(accountId, order);
    expect(made.ok).toBe(true);
    expect(await service.craft(accountId, order)).toEqual(made);
    const items = await new PostgresArsenalStore(runtime).listOf(accountId);
    expect(items.filter(i => i.origin === 'craft')).toHaveLength(1);
    expect(items.filter(i => i.origin === 'drop')).toHaveLength(2);
    expect((await admin.query('SELECT projections, balances FROM vd_guard.witness')).rows[0])
      .toEqual({ projections: true, balances: true });
  }, 30000);

  it('admits only a witnessed item version to a match or a locked market sale', async () => {
    const runtime = connect(app, pass);
    const arsenal = new PostgresArsenalStore(runtime);
    let clock = 10;
    const market = new PostgresMetaMarket(runtime, () => clock, 500);
    market.setEconomy(new PostgresMetaEconomyStore(runtime));
    const craft = (await arsenal.listOf('collector')).find((i) => i.origin === 'craft')!;
    const publish = async () => {
      const row = (await admin.query('SELECT policy,events FROM vd_guard.witness')).rows[0];
      const digest = createHash('sha256').update(row.events.join(',')).digest('hex');
      await admin.query('BEGIN ISOLATION LEVEL REPEATABLE READ; SET LOCAL ROLE vd_attestor');
      try {
        await admin.query('SELECT vd_assets.publish($1,$2,$3)', [digest, row.policy, Date.now()]);
        await admin.query('COMMIT');
      } catch (error) {
        await admin.query('ROLLBACK');
        throw error;
      }
    };
    const ddl = readFileSync('deploy/guard/assets/install.sql', 'utf8');
    const { policy, events } = (await admin.query('SELECT policy,events FROM vd_guard.witness'))
      .rows[0];
    const initial = (digest: string) =>
      admin.query(
        `
      SELECT set_config('averion.approval',$1,false), set_config('averion.starters',$2,false),
        set_config('averion.hulls',$3,false)`,
        [
          JSON.stringify({ policy, digest, at: Date.now() }),
          readFileSync('data/starterArsenal.json', 'utf8'),
          readFileSync('data/units.json', 'utf8'),
        ],
      );
    await initial('bad');
    await expect(admin.query(ddl)).rejects.toThrow('E_ASSET_CHECKPOINT');
    await admin.query('ROLLBACK');
    expect(
      (await admin.query("SELECT to_regnamespace('vd_assets') AS installed")).rows[0].installed,
    ).toBeNull();
    await initial(createHash('sha256').update(events.join(',')).digest('hex'));
    await admin.query(ddl);
    await expect(runtime.query('DELETE FROM vd_assets.permits')).rejects.toMatchObject({
      code: '42501',
    });
    await admin.query('BEGIN ISOLATION LEVEL REPEATABLE READ; SET LOCAL ROLE vd_attestor');
    await expect(
      admin.query("SELECT vd_assets.publish('bad',$1,$2)", [policy, Date.now()]),
    ).rejects.toThrow('E_ASSET_CHECKPOINT');
    await admin.query('ROLLBACK');
    const deck = (account: string) => arsenal.listOf(account, 'match');
    expect((await deck('collector')).some((i) => i.itemId === craft.itemId)).toBe(true);
    await expect(arsenal.transfer(craft.itemId, 'collector', 'other')).rejects.toThrow(
      'E_ASSET_SALE',
    );
    const lot = await market.list('collector', 'Collector', craft.itemId, 100);
    if (!lot.ok) throw Error('E_LIST');
    const buy = () => market.buy('new-owner', lot.listing.id, 'trade');
    await admin.query("UPDATE vd_assets.checkpoint SET checked_at=now()-interval '10 minutes'");
    expect((await buy()).ok).toBe(false);
    expect(await market.balance('new-owner')).toBe(500);
    await publish();
    expect((await buy()).ok).toBe(true);
    expect((await buy()).ok).toBe(true);
    expect(await market.balance('new-owner')).toBe(400);
    expect((await deck('collector')).some((i) => i.itemId === craft.itemId)).toBe(false);
    expect(await deck('new-owner')).toHaveLength(0);
    expect((await market.list('new-owner', 'New', craft.itemId, 100)).ok).toBe(false);
    expect(
      (await market.auctionHouse().open('new-owner', 'New', craft.itemId, 420, 460, 12, 6)).ok,
    ).toBe(false);
    await publish();
    expect((await deck('new-owner'))[0]?.itemId).toBe(craft.itemId);
    await expect(
      runtime.query('UPDATE arsenal SET grade=3 WHERE item_id=$1', [craft.itemId]),
    ).rejects.toThrow('E_ASSET_UPGRADE');
    const starter = {
      ...craft,
      origin: 'starter',
      form: 'blueprint',
      soulbound: true,
      accountId: 'beginner',
      defId: 'radar_module',
      itemId: 'starter:beginner:module:radar_module',
    } as const;
    await expect(
      arsenal.grant({ ...starter, defId: 'other', itemId: 'starter:beginner:module:other' }),
    ).rejects.toThrow('E_ASSET_STARTER');
    await arsenal.grant(starter);
    let waiting = 0;
    const starters = () =>
      arsenal.listOf('beginner', 'match', () => {
        waiting++;
      });
    expect(await starters()).toHaveLength(0);
    expect((await verifiedArsenalOf(arsenal, 'beginner')).modules).toEqual([]);
    expect(waiting).toBe(1);
    await publish();
    expect(await starters()).toHaveLength(1);
    expect((await verifiedArsenalOf(arsenal, 'beginner')).modules).toEqual(['radar_module']);
    expect(waiting).toBe(1);
    const auctions = market.auctionHouse();
    const auction = await auctions.open('new-owner', 'New', craft.itemId, 420, 460, 12, 6);
    if (!auction.ok) throw Error(auction.code);
    const bid = () => auctions.bid('bidder', 'Bidder', auction.listing.id, 460, 'bid-1');
    await admin.query("UPDATE vd_assets.checkpoint SET checked_at=now()-interval '10 minutes'");
    expect((await bid()).ok).toBe(false);
    expect(await market.balance('bidder')).toBe(500);
    await publish();
    expect((await bid()).ok).toBe(true);
    expect((await bid()).ok).toBe(true);
    expect(await market.balance('bidder')).toBe(40);
    expect(await deck('bidder')).toHaveLength(0);
    await publish();
    const fixed = await market.list('bidder', 'Bidder', craft.itemId, 50);
    if (!fixed.ok) throw Error('E_LIST');
    const book = market.orderBook();
    await admin.query("UPDATE vd_assets.checkpoint SET checked_at=now()-interval '10 minutes'");
    const order = await book.place(
      'collector2',
      'Second',
      'module:instance:shield_booster',
      60,
      1,
      'order-1',
    );
    expect(order).toMatchObject({ ok: true, fills: [] });
    const http = Fastify();
    const refreshed: string[] = [];
    registerMetaMarketApi(http, {
      market,
      identify: async () => ({accountId: 'collector2', login: 'Second'}),
      onChanged: async who => { refreshed.push(who.accountId); },
      auctionSweepMs: 0,
    });
    try {
      const sweep = () => http.inject({url: '/meta-market'});
      expect((await sweep()).statusCode).toBe(200);
      expect((await arsenal.get(craft.itemId))?.accountId).toBe('bidder');
      expect(refreshed).toEqual([]);
      await publish();
      await Promise.all([sweep(), sweep()]);
      expect(refreshed.sort()).toEqual(['bidder', 'collector2']);
      expect(await book.mine('collector2')).toEqual([]);
    } finally {
      await http.close();
    }
    expect(await market.balance('collector2')).toBe(450);
    expect(await deck('collector2')).toHaveLength(0);
    await publish();
    expect((await deck('collector2'))[0]?.itemId).toBe(craft.itemId);
    const timed = await auctions.open('collector2', 'Second', craft.itemId, 420, 460, 12, 6);
    if (!timed.ok) throw Error(timed.code);
    expect((await auctions.bid('last', 'Last', timed.listing.id, 420, 'bid-2')).ok).toBe(true);
    clock = timed.listing.auction.endsAt + 1;
    await admin.query("UPDATE vd_assets.checkpoint SET checked_at=now()-interval '10 minutes'");
    const clearBid = 'UPDATE meta_market_listings SET bid_account=NULL,bid_login=NULL,bid_amount=NULL';
    await expect(runtime.query(clearBid + ',price=price+1 WHERE bid_account=$1',['last'])).rejects.toThrow('E_ASSET_UNVERIFIED');
    // Simulate the deletion worker while the restored checkpoint is absent.
    const maintenance = await admin.connect();
    try {
      await maintenance.query('BEGIN');
      await maintenance.query('DELETE FROM vd_assets.checkpoint');
      expect((await maintenance.query(clearBid + ' WHERE bid_account=$1',['last'])).rowCount).toBe(1);
    } finally {
      await maintenance.query('ROLLBACK');
      maintenance.release();
    }
    expect(await auctions.settleDue()).toEqual([]);
    expect((await arsenal.get(craft.itemId))?.accountId).toBe('collector2');
    expect(await market.balance('last')).toBe(80);
    await publish();
    expect(await auctions.settleDue()).toHaveLength(1);
    expect(await auctions.settleDue()).toEqual([]);
    expect(await deck('last')).toHaveLength(0);
    await publish();
    expect((await deck('last'))[0]?.itemId).toBe(craft.itemId);

    // The genuine upgrade consumes three copies. Only the newly signed grade
    // should be selectable when the same definition is used in the next order.
    const data = loadShippedData();
    const catalog = loadMetaEconomyCatalog(data);
    const at = catalog.seasons[0]!.startsAt + 86_400_000;
    const store = new PostgresMetaEconomyStore(runtime);
    const service = new MetaEconomy({
      store,
      catalog,
      dropTables: loadDropTables(data),
      moduleData: data,
      now: () => at,
    });
    const accountId = 'smith';
    await store.transaction([accountId], async (tx) => {
      await tx.creditWarrants(accountId, 500, 'test', 'smith', at);
    });
    for (let n = 0; n < 8; n++) {
      const matchId = 'smith-' + n;
      expect(
        (
          await service.settle({
            matchId,
            accountId,
            occurredAt: at,
            participation: true,
            place: 4,
            kind: 'final',
          })
        ).ok,
      ).toBe(true);
      if (n % 2)
        expect(
          (
            await service.craft(accountId, {
              requestId: matchId,
              recipeId: 'shield_booster',
              allowSoulbound: true,
            })
          ).ok,
        ).toBe(true);
    }
    await publish();
    const target = (await deck(accountId)).find((item) => item.origin === 'craft')!;
    const quote = (await service.readModel(accountId)).moduleUpgrades!.find(
      (q) => q.itemId === target.itemId && q.mode === 'stars',
    )!;
    const result = await service.upgradeModule(accountId, {
      requestId: 'upgrade',
      itemId: target.itemId,
      mode: 'stars',
      grade: quote.grade,
      rarity: quote.rarity,
      ingredientIds: quote.ingredientIds,
      allowSoulbound: true,
    });
    expect(result).toMatchObject({ ok: true, receipt: { moduleUpgrade: { success: true } } });
    expect((await deck(accountId)).some((item) => item.itemId === target.itemId)).toBe(false);
    await publish();
    expect((await deck(accountId)).find((item) => item.itemId === target.itemId)?.grade).toBe(1);
    expect(
      (await admin.query('SELECT privileges,projections,balances FROM vd_guard.witness')).rows[0],
    ).toEqual({ privileges: true, projections: true, balances: true });
  }, 30000);

  it('only spends verified funds and admits independently confirmed account skills', async () => {
    const runtime = connect(app, pass);
    const store = new PostgresMetaEconomyStore(runtime);
    const data = loadShippedData();
    const catalog = loadMetaEconomyCatalog(data);
    const now = catalog.seasons[0]!.startsAt + 86_400_000;
    const service = new MetaEconomy({ store, catalog, dropTables: loadDropTables(data), now: () => now });
    const id = 'pilot';
    const market = new PostgresMetaMarket(runtime, () => now, 0);
    market.setEconomy(store);
    const ledger = new MatchSovereignLedger(store);
    const publish = async (install = false) => {
      const row = (await admin.query('SELECT policy,events FROM vd_guard.witness')).rows[0];
      const digest = createHash('sha256').update(row.events.join(',')).digest('hex');
      if (install) {
        await admin.query("SELECT set_config('averion.approval',$1,false),set_config('averion.economy',$2,false)",
          [JSON.stringify({ digest, policy: row.policy, at: Date.now() }), readFileSync('data/metaEconomy.json', 'utf8')]);
        await admin.query(readFileSync('deploy/guard/values/install.sql','utf8'));
        return;
      }
      await admin.query('BEGIN ISOLATION LEVEL REPEATABLE READ; SET LOCAL ROLE vd_attestor');
      try {
        await admin.query('SELECT vd_assets.publish($1,$2,$3)', [digest, row.policy, Date.now()]);
        await admin.query('COMMIT');
      } catch (error) {
        await admin.query('ROLLBACK');
        throw error;
      }
    };
    const like = async (player: string, match: string) => {
      await runtime.query("INSERT INTO match_likes(match_id,from_id,to_id,at) VALUES($1,$2,'recipient',$3)",[match,player,now]);
      return service.claimLikeReward(player,'like:'+match+':recipient');
    };
    expect((await like(id, 'first')).ok).toBe(true);
    await store.transaction(['veteran'], async tx => {
      tx.account('veteran').heroCollection = { commander: { stars: 1, copies: {1: 2}, shards: 0 } };
    });
    expect(await new PostgresMetaMarket(runtime, () => now, 500).balance('prior')).toBe(500);
    await publish(true);
    await prepareRuntimeDatabase(runtime, { DB_AUTO_MIGRATE: '0', DB_REQUIRE_LEAST_PRIVILEGE: '1' });
    await expect(runtime.query('SELECT * FROM vd_values.budget')).rejects.toMatchObject({ code: '42501' });
    const spend = (requestId: string, amount: number) => ledger.spend(id, { requestId, matchId: 'arena',
      order: { amount }, quote: () => ({ ok: true, amount }) });
    expect((await like(id, 'another')).ok).toBe(true);
    expect((await spend('old', 10)).ok).toBe(true);
    expect((await spend('old', 10)).ok).toBe(true);
    await expect(spend('pending', 1)).rejects.toThrow('E_VALUE_UNVERIFIED');
    expect((await store.read(id)).sovereigns).toBe(10);
    await publish();
    expect((await spend('pending', 1)).ok).toBe(true);
    const refund = () => ledger.settle(id, 'arena', 'pending', { ok: false, code: 'E_REJECTED' });
    expect(await refund()).toMatchObject({ refunded: 1 });
    expect(await refund()).toMatchObject({ refunded: 1 });
    await expect(spend('refund', 10)).rejects.toThrow('E_VALUE_UNVERIFIED');
    await expect(store.transaction([id], async tx => {
      await tx.saveReceipt('irrelevant','x',{ ok: true });
      tx.account(id).sovereigns = 21;
    })).rejects.toThrow('E_VALUE_AMOUNT');
    await expect(store.transaction([id], async tx => {
      tx.account(id).skillRanks = { scan: 4 };
    })).rejects.toThrow('E_VALUE_PROGRESS');
    await expect(store.transaction([id], async tx => {
      await tx.creditWarrants(id, 20, 'match_reward', 'no-reward', now);
    })).rejects.toThrow('E_VALUE_CREDIT');

    for (const seed of ['33', '1b3']) {
      const facts = {
        matchId: 'arena_' + seed, accountId: id, occurredAt: now, participation: true, place: 4,
        kind: 'final' as const, finalReward: { policy: officialRewardPolicy(catalog.finalMatch!, 1)!,
          reason: 'eliminated' as const, score: 601, kills: 37, veteranPoints: 0, seed: seed.padStart(64,'0') },
      };
      const result = await service.settle(facts);
      expect(result.ok).toBe(true);
      expect(await service.settle(facts)).toEqual(result);
    }
    const claim = accountLoadout(store, id);
    await expect(claim.scientistAccount()).rejects.toThrow('E_UNAVAILABLE');
    await expect(claim.heroStars!(true)).rejects.toThrow('E_UNAVAILABLE');
    expect(await market.balance(id)).toBeGreaterThan(0);
    await expect(market.orderBook().place(id, 'Pilot', 'module:instance:shield_booster', 10, 1, 'first-order'))
      .rejects.toThrow('E_VALUE_UNVERIFIED');
    await publish();
    const verified = accountLoadout(store, id);
    expect(await verified.scientistAccount()).toMatchObject({ pursuitRank: 1, skillRanks: { scan: 1 } });
    expect(await verified.heroStars!(true)).toHaveProperty('commander');
    const order = await market.orderBook().place(id, 'Pilot', 'module:instance:shield_booster', 10, 1, 'first-order');
    if (!order.ok) throw Error(order.code);
    expect((await market.orderBook().cancel(id, order.order.id)).ok).toBe(true);
    expect((await like(id,'after')).ok).toBe(true);
    expect((await store.read(id,'match')).pursuitRank).toBe(1);
    await admin.query("UPDATE vd_assets.checkpoint SET checked_at=now()-interval '10 minutes'");
    await expect(store.read(id,'match')).rejects.toThrow('E_UNAVAILABLE');
    await expect(spend('expired', 1)).rejects.toThrow('E_VALUE_UNVERIFIED');
    await publish();
    expect((await spend('expired', 1)).ok).toBe(true);

    // Order fill, price improvement, outbid refund, buyout and resale.
    const arsenal = new PostgresArsenalStore(runtime);
    const item = (await arsenal.listOf('last', 'match'))[0]!;
    const offer = await market.list('last', 'Last', item.itemId, 50);
    if (!offer.ok) throw Error(offer.code);
    const placed = await market.orderBook().place('new-owner', 'New', 'module:instance:shield_booster', 60, 1, 'order-b');
    expect(placed).toMatchObject({ ok: true, order: { filled: 1 } });
    await publish();
    const auction = await market.auctionHouse().open('new-owner', 'New', item.itemId, 420, 460, 12, 6);
    if (!auction.ok) throw Error(auction.code);
    const bidderBalance = await market.balance('prior');
    expect((await market.auctionHouse().bid('prior', 'Prior', auction.listing.id, 420, 'auction-a')).ok).toBe(true);
    expect((await market.auctionHouse().bid('collector2', 'Second', auction.listing.id, 460, 'auction-b')).ok).toBe(true);
    expect(await market.balance('prior')).toBe(bidderBalance);
    await publish();
    const back = await market.list('collector2', 'Second', item.itemId, 50);
    if (!back.ok) throw Error(back.code);
    expect((await market.buy('last', back.listing.id, 'return')).ok).toBe(true);
    await publish();
    expect((await admin.query('SELECT * FROM vd_values.held')).rowCount).toBe(0);

    // Distinct pools race for the same verified 10. Another 10 is still pending.
    const race = 'parallel';
    expect((await like(race,'first')).ok).toBe(true);
    await publish();
    expect((await like(race,'second')).ok).toBe(true);
    const second = new MatchSovereignLedger(new PostgresMetaEconomyStore(connect(app,pass)));
    const replies = await Promise.allSettled([ledger,second].map((l,i) => l.spend(race, {
      matchId:'race', requestId:String(i), order:i, quote:() => ({ ok:true,amount:10 }),
    })));
    expect(replies.filter(r => r.status==='fulfilled' && r.value.ok)).toHaveLength(1);
    expect(replies.filter(r => r.status==='rejected' && r.reason.message==='E_VALUE_UNVERIFIED')).toHaveLength(1);
    expect((await store.read(race)).sovereigns).toBe(10);

    const player = 'veteran';
    const http = Fastify();
    const identify = async () => ({ accountId: player, login: 'Veteran' });
    registerArsenalApi(http, { store: arsenal, economy: store, identify, presets: { data, store: new PostgresProfileStore(runtime) } });
    registerMailbox(http, store, identify);
    try {
      const upgrade = await http.inject({ method: 'POST', url: '/arsenal/hero-stars/commander', payload: { from: 1 } });
      expect(upgrade.statusCode).toBe(200);
      await expect(store.read(player, 'match')).rejects.toThrow('E_UNAVAILABLE');
      await publish();
      expect((await store.read(player, 'match')).heroCollection!.commander).toMatchObject({ stars: 2, copies: { 1: 0 } });
      await sendCompensation(store, player, 'support', { requestId: 'ticket', login: 'Veteran', subject: 'Test',
        sovereigns: 20, warrants: 90 }, now);
      const mail = (await store.read(player)).mailbox![0]!;
      for (let i=0; i<2; i++) expect((await http.inject({ method: 'POST', url: '/mailbox/'+mail.id+'/claim' })).statusCode).toBe(200);
      expect(await market.balance(player)).toBe(90);
      expect((await store.read(player)).sovereigns).toBe(20);
    } finally { await http.close(); }

    const student = 'graduate';
    expect((await service.claimTrainingLesson(student, 'graduation')).ok).toBe(true);
    expect((await service.claimGraduationReward(student, { requestId: 'graduate', module: 'shield_booster',
      scientist: 'bastion_marshal' })).ok).toBe(true);
    for (let d=0; d<52; d++) {
      const day = catalog.seasons[0]!.startsAt/86_400_000+d;
      expect((await service.settleActiveDay(student, day)).ok).toBe(true);
    }
    const choice = { requestId: 'award', seasonId: catalog.seasons[0]!.id, level: 10, defId: 'shield_booster' };
    expect((await service.chooseSeasonReward(student, choice)).ok).toBe(true);
    await publish();
    const skilled = await store.read(student, 'match');
    expect(skilled.scientistShards?.bastion_marshal).toBe(100);
    expect(skilled.season[catalog.seasons[0]!.id]!.claimed).toContain('free:10');
    expect(skilled.season[catalog.seasons[0]!.id]!.claimed).toContain('free:25');

    // Test transport only. No provider, external credentials or purchases.
    const pack = { version: 1 as const, commandId: 'pack', kind: 'grant' as const, source: 'payment' as const,
      orderId: 'order_pack', provider: 'fixture', providerTransactionId: 'tx_pack',
      accountId: 'subscriber', productId: 'sovereigns_100', catalogVersion: catalog.version, at: now };
    expect((await service.applyEntitlement({ ...pack, payloadHash: hashEntitlementCommand(pack) })).ok).toBe(true);
    expect((await store.read(pack.accountId)).sovereigns).toBe(250);
    await publish();
    const revoke = { ...pack, kind: 'revoke' as const, originalCommandId: 'pack', commandId: 'revocation' };
    expect(await service.applyEntitlement({ ...revoke, payloadHash: hashEntitlementCommand(revoke) }))
      .toMatchObject({ ok: true, receipt: { status: 'revoked' } });
    expect((await store.read(pack.accountId)).sovereigns).toBe(0);

    expect((await admin.query('SELECT projections,balances FROM vd_guard.witness')).rows[0])
      .toEqual({ projections: true, balances: true });
    await testOrigins(admin, runtime, publish, pools);
  }, 30000);

  it('backup/restore retains data and runtime DML while refusing schema ownership', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'restore-acl-'));
    const run = promisify(execFile);
    const env = { ...process.env, DATABASE_URL: url(), BACKUP_DIR: dir, BACKUP_PLAINTEXT: '1' };
    try {
      await run('bash', ['deploy/backup.sh'], { env });
      const archive = join(dir, readdirSync(dir).find((name) => name.endsWith('.sql.gz'))!);
      await admin.query("DELETE FROM users WHERE login='existing'");
      await run('bash', ['deploy/restore.sh', archive], { env });
      const blocked = connect(app, pass);
      await expect(prepareRuntimeDatabase(blocked, { DB_AUTO_MIGRATE: '0', DB_REQUIRE_LEAST_PRIVILEGE: '1' })).rejects.toThrow('E_DB_BOOT');
      pools.pop(); // failed boot closed it
      // Empty fixture deletion ledger: the worker's replay is covered separately.
      await admin.query('UPDATE account_erasure_guard SET required=false WHERE id=1');
      const runtime = connect(app, pass);
      await prepareRuntimeDatabase(runtime, { DB_AUTO_MIGRATE: '0', DB_REQUIRE_LEAST_PRIVILEGE: '1' });
      await expect(runtime.query('UPDATE meta_market_receipts SET result=NULL')).rejects.toMatchObject({ code: '42501' });
      await expect(runtime.query('DELETE FROM profile_credits')).rejects.toMatchObject({ code: '42501' });
      await scoped(runtime,{account:'member',match:'fixture'},db=>db.query("INSERT INTO profile_credits(match_id,account_id) VALUES('fixture','member') ON CONFLICT DO NOTHING"));
      expect((await runtime.query('SELECT * FROM profile_credits')).rowCount).toBe(0);
      expect((await admin.query("SELECT pg_get_userbyid(proowner) AS owner FROM pg_proc WHERE oid='vd_guard.capture()'::regprocedure")).rows[0].owner).toBe('vd_schema');
      expect((await admin.query('SELECT projections FROM vd_guard.witness')).rows[0].projections).toBe(true);
      await expect(runtime.query('SELECT * FROM vd_guard.events')).rejects.toMatchObject({code:'42501'});
      await expect(runtime.query('SELECT * FROM vd_assets.permits')).rejects.toMatchObject({code:'42501'});
      expect((await admin.query('SELECT * FROM vd_assets.checkpoint')).rowCount).toBe(0);
      await expect(new PostgresMetaEconomyStore(runtime).read('pilot','match')).rejects.toThrow('E_UNAVAILABLE');
      await expect(runtime.query('SELECT * FROM vd_values.skills')).rejects.toMatchObject({ code:'42501' });
      const restored = new PostgresArsenalStore(runtime);
      expect(await restored.listOf('last')).toHaveLength(1);
      expect(await restored.listOf('last','match')).toHaveLength(0);
      await testRestoredOrigins(admin, runtime);
      await expect(runtime.query("UPDATE meta_wallets SET warrants=111 WHERE account_id='fixture'")).rejects.toThrow('E_WALLET_LEDGER');
      expect(await new PostgresUserStore(runtime).findUser('existing')).toMatchObject({ passHash: 'hash' });
      await expect(runtime.query('UPDATE account_erasure_guard SET required=false')).rejects.toMatchObject({ code: '42501' });
      await expect(runtime.query('DELETE FROM account_deletions')).rejects.toMatchObject({ code: '42501' });
      await expect(runtime.query('UPDATE account_deletions SET completed_at=now()')).rejects.toMatchObject({ code: '42501' });
      await new PostgresUserStore(runtime).createUser('delete-fixture', 'hash');
      const stored = await new PostgresUserStore(runtime).findUser('delete-fixture');
      const deletion = await new PostgresUserStore(runtime).requestDeletion(stored!);
      expect(deletion).toBeTruthy();
      expect(await new PostgresUserStore(runtime).deletionStatus(stored!.userId, deletion!)).toBe(true);
      // The pre-cutover match, clock, sequence and seat survive provisioning,
      // backup/restore and a fresh runtime connection; subsequent saves still work.
      const matches = new PostgresMatchStore(runtime);
      expect(await matches.load(snapshot.matchId)).toEqual({ ...snapshot, createdAt: expect.any(Number) });
      expect(await new PostgresAccountStore(runtime).seatOf(snapshot.matchId, 'existing')).toBe('p1');
      await matches.save({ ...snapshot, seq: 18 });
      expect((await matches.load(snapshot.matchId))?.seq).toBe(18);
      await expect(runtime.query('ALTER TABLE users ADD COLUMN forbidden_restore int')).rejects.toMatchObject({ code: '42501' });
      await expect(runtime.query('SET ROLE vd_schema')).rejects.toMatchObject({ code: '42501' });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 30_000);

  it('legacy restore cannot inherit a current marker from a provisioned destination', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'restore-legacy-'));
    const run = promisify(execFile);
    try {
      await admin.query('ALTER TABLE matches DROP COLUMN clock');
      const { stdout } = await run('pg_dump', ['--no-owner', '--no-acl', '--clean', '--if-exists', '--exclude-table=public.vd_schema_revision', '-d', url()]);
      const bytes = gzipSync(stdout);
      const archive = join(dir, 'legacy.sql.gz');
      writeFileSync(archive, bytes);
      writeFileSync(archive + '.sha256', createHash('sha256').update(bytes).digest('hex') + '  legacy.sql.gz\n');
      // The destination is current before the OLD archive is applied.
      await migrateDatabase(admin);
      await run('bash', ['deploy/restore.sh', archive], { env: { ...process.env, DATABASE_URL: url() } });
      const runtime = connect(app, pass);
      await expect(prepareRuntimeDatabase(runtime, { DB_AUTO_MIGRATE: '0', DB_REQUIRE_LEAST_PRIVILEGE: '1' })).rejects.toThrow('E_DB_BOOT');
      pools.pop(); // fail-closed boot already closed it
      await migrateDatabase(admin);
      expect((await admin.query('SELECT required FROM account_erasure_guard WHERE id=1')).rows[0].required).toBe(true);
      await admin.query('UPDATE account_erasure_guard SET required=false WHERE id=1');
      await prepareRuntimeDatabase(connect(app, pass), { DB_AUTO_MIGRATE: '0', DB_REQUIRE_LEAST_PRIVILEGE: '1' });
      expect((await admin.query("SELECT column_name FROM information_schema.columns WHERE table_name='matches' AND column_name='clock'")).rows).toHaveLength(1);
    } finally { await migrateDatabase(admin); rmSync(dir, { recursive: true, force: true }); }
  }, 30_000);

  it('serves durable users with DML only and rejects DDL, role escalation and truncation', async () => {
    const runtime = connect(app, pass);
    await prepareRuntimeDatabase(runtime, {
      DB_AUTO_MIGRATE: '0',
      DB_REQUIRE_LEAST_PRIVILEGE: '1',
    });
    const store = new PostgresUserStore(runtime);
    expect(await store.findUser('existing')).toMatchObject({ login: 'existing' });
    expect(await store.createUser('new', 'hash')).toMatchObject({ ok: true });
    expect(await store.findUser('new')).toMatchObject({ login: 'new' });
    const account = (await store.findUser('new'))!;
    await store.revokeSessions(account.userId);
    expect((await store.findById(account.userId))?.sessionNonce).toBeTruthy();
    for (const query of [
      'CREATE TABLE public.forbidden(id int)',
      'ALTER TABLE users ADD COLUMN forbidden int',
      'DROP TABLE users',
      'DROP FUNCTION public.protect_match_ruleset()',
      'TRUNCATE users',
      'CREATE SCHEMA forbidden',
      'CREATE TEMP TABLE forbidden(id int)',
      'SET ROLE vd_schema',
      'CREATE ROLE forbidden',
      "UPDATE public.vd_schema_revision SET fingerprint='forged' WHERE id=1",
    ])
      await expect(runtime.query(query)).rejects.toMatchObject({ code: '42501' });
  });
  it('migrates under the stable owner on one connection and survives repeated/concurrent migrations', async () => {
    const migration = connect(migrator, migrationPass);
    await Promise.all([
      migrateDatabase(migration),
      migrateDatabase(connect(migrator, migrationPass)),
    ]);
    const { rows } = await migration.query(
      "SELECT tableowner FROM pg_tables WHERE schemaname='public'",
    );
    expect(new Set(rows.map((r: { tableowner: string }) => r.tableowner))).toEqual(
      new Set(['vd_schema']),
    );
    expect((await migration.query("SELECT pg_get_userbyid(proowner) AS owner FROM pg_proc WHERE oid='public.protect_match_ruleset()'::regprocedure")).rows[0].owner).toBe('vd_schema');
    expect((await migration.query('SELECT current_user AS name')).rows[0].name).toBe(migrator);
    const runtime = connect(app, pass);
    await runtime.query(
      "INSERT INTO corp_audit(corp_id, at, actor, action) VALUES ('c',1,'a','test')",
    );
  });
  it('keeps old and new login roles usable through cutover/rollback, then revokes only the old login', async () => {
    await provisionDatabase(admin, config(app2, pass2));
    const old = connect(app, pass);
    const next = connect(app2, pass2);
    expect((await old.query('SELECT count(*) FROM users')).rows).toEqual(
      (await next.query('SELECT count(*) FROM users')).rows,
    );
    await prepareRuntimeDatabase(next, { DB_AUTO_MIGRATE: '0', DB_REQUIRE_LEAST_PRIVILEGE: '1' });
    await retireDatabaseLogin(admin, app);
    expect(await next.query('SELECT 1')).toMatchObject({ rowCount: 1 });
    await expect(old.query('SELECT * FROM public.users')).rejects.toMatchObject({ code: '42501' });
    await expect(connect(app, pass).query('SELECT 1')).rejects.toMatchObject({ code: '28000' });
  });
  it('refuses a privileged runtime with a stable error before executing DDL', async () => {
    await expect(
      prepareRuntimeDatabase(connect(), { DB_AUTO_MIGRATE: '0', DB_REQUIRE_LEAST_PRIVILEGE: '1' }),
    ).rejects.toThrow('E_DB_BOOT');
    await expect(
      prepareRuntimeDatabase(connect(), { DB_REQUIRE_LEAST_PRIVILEGE: '1' }),
    ).rejects.toThrow('E_DB_BOOT');
    // These pools were closed by prepareRuntimeDatabase's fail-closed path.
    pools.splice(pools.length - 2);
  });
  it('refuses a shared database without changing passwords, roles or tables', async () => {
    await admin.query('CREATE TABLE public.unrelated(id int)');
    await expect(provisionDatabase(admin, config())).rejects.toThrow('E_DB_NOT_DEDICATED');
    await admin.query('DROP TABLE public.unrelated');
    expect(await connect(app2, pass2).query('SELECT 1')).toMatchObject({ rowCount: 1 });
  });

  it('refuses a missing/stale migration marker and restores readiness through the migration executable', async () => {
    await admin.query("UPDATE public.vd_schema_revision SET fingerprint='stale' WHERE id=1");
    const runtime = connect(app2, pass2);
    await expect(
      prepareRuntimeDatabase(runtime, { DB_AUTO_MIGRATE: '0', DB_REQUIRE_LEAST_PRIVILEGE: '1' }),
    ).rejects.toThrow('E_DB_BOOT');
    pools.pop(); // the fail-closed boot already closed this pool
    await migrateDatabase(connect(migrator, migrationPass));
    await prepareRuntimeDatabase(connect(app2, pass2), {
      DB_AUTO_MIGRATE: '0',
      DB_REQUIRE_LEAST_PRIVILEGE: '1',
    });
  });

  it('refuses powerful inherited PostgreSQL roles even without a superuser flag', async () => {
    await admin.query(`GRANT pg_read_server_files TO "${app2}"`);
    try {
      await expect(
        prepareRuntimeDatabase(connect(app2, pass2), {
          DB_AUTO_MIGRATE: '0',
          DB_REQUIRE_LEAST_PRIVILEGE: '1',
        }),
      ).rejects.toThrow('E_DB_BOOT');
      pools.pop();
    } finally {
      await admin.query(`REVOKE pg_read_server_files FROM "${app2}"`);
    }
    await prepareRuntimeDatabase(connect(app2, pass2), {
      DB_AUTO_MIGRATE: '0',
      DB_REQUIRE_LEAST_PRIVILEGE: '1',
    });
  });
});

// Playtest 2026-10-08 PT-05: two processes booting on one fresh database used to race
// the unlocked `CREATE TABLE IF NOT EXISTS`, and the loser failed on 23505.
describe.skipIf(!base)('boot-time migration on a fresh database', () => {
  it('lets several processes migrate the same empty database at once', async () => {
    const name = `void_boot_${randomBytes(6).toString('hex')}`;
    const root = new Pool({ connectionString: base, max: 1 });
    const dbUrl = new URL(base!);
    dbUrl.pathname = `/${name}`;
    await root.query(`CREATE DATABASE "${name}"`);
    const pools = Array.from({ length: 4 }, () => new Pool({ connectionString: dbUrl.toString(), max: 1 }));
    try {
      const results = await Promise.allSettled(pools.map((pool) => prepareRuntimeDatabase(pool, {})));
      expect(results.map((r) => r.status)).toEqual(pools.map(() => 'fulfilled'));
      const { rows } = await pools[0]!.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM pg_tables WHERE schemaname='public' AND tablename = ANY($1::text[])",
        [APP_TABLES],
      );
      expect(rows[0]!.n).toBe(APP_TABLES.length);
    } finally {
      for (const pool of pools) await pool.end().catch(() => undefined);
      // Same drain as above: let the server see the closes before dropping the database.
      for (let attempt = 0; attempt < 40; attempt++) {
        const { rows } = await root.query(
          'SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=$1',
          [name],
        );
        if (rows[0].n === 0) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      await root.query(`DROP DATABASE IF EXISTS "${name}"`);
      await root.end();
    }
  }, 30_000);
});
