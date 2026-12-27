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
      await runtime.query("INSERT INTO profile_credits(match_id,account_id) VALUES('fixture','member') ON CONFLICT DO NOTHING");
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
