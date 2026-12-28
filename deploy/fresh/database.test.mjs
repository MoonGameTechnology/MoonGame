import { afterEach, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true });
});

const image = `registry.invalid/game@sha256:${'f'.repeat(64)}`;
const secrets = ['a', 'b', 'c', 'd'].map((s) => s.repeat(64));

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'averion-bootstrap-db-'));
  roots.push(root);
  const local = (file) => join(root, file);
  const put = (file, contents = '') => writeFileSync(local(file), contents, { mode: 0o600 });
  const read = (file) => readFileSync(local(file), 'utf8');
  for (const name of ['issuer', 'gateway']) mkdirSync(local(name));
  put('issuer/session.pem', 'fake');
  put('gateway/session.pub', 'fake');
  put('ca.crt', 'fake');
  put('extra');
  put('transport');
  put('log');
  put(
    'server.env',
    `PROD=1
DOMAIN=fake.invalid
BACKUP_POLICY=deferred-playtest
DB_AUTO_MIGRATE=0
DB_REQUIRE_LEAST_PRIVILEGE=1
DB_RUNTIME_USER=vd_app_v1
POSTGRES_PASSWORD=${secrets[0]}
DB_RUNTIME_PASSWORD=${secrets[1]}
AUTH_IDENTITY_PASSWORD=${secrets[2]}
AUTH_VAULT_PASSWORD=${secrets[3]}
AUTH_DIR=${root}
DB_NETWORK=deploy_database
LOCAL_TLS_CA_FILE=${local('ca.crt')}
COMPOSE_EXTRA_FILE=${local('extra')}
COMPOSE_TRANSPORT_FILE=${local('transport')}
`,
  );

  // Exercise the real stack and production preflight. There is no Docker
  // binary in the fixture PATH. The mock records argv and names, never values.
  for (const cmd of ['bash', 'cat', 'dirname', 'id', 'openssl', 'sed', 'tail']) {
    symlinkSync(`/usr/bin/${cmd}`, local(cmd));
  }
  // Only the private transport overlay would be owned by root on the server.
  // Keep the real mode and all other owner checks on unprivileged CI workers.
  put(
    'stat',
    `#!/bin/bash
if [[ "$*" == "-c %u $STATE_DIR/transport" ]]; then echo 0; else exec /usr/bin/stat "$@"; fi
`,
  );
  chmodSync(local('stat'), 0o700);
  put(
    'docker',
    `#!/bin/bash
set -euo pipefail
echo "$*" >> "$STATE_DIR/log"
case "$1" in
  volume)
    [[ "$*" == 'volume ls --quiet --filter name=^deploy_void-pgdata$' ]]
    echo "$VOLUME" ;;
  compose)
    shift
    while [[ "$1" = -f || "$1" = --env-file ]]; do shift 2; done
    case "$1" in
      up) [[ "\${!#}" = postgres && "$*" = *--wait* ]] ;;
      exec)
        [[ "$*" = 'exec -T --user postgres postgres psql '* && "$*" = *ON_ERROR_STOP=1* ]]
        sql=$(cat)
        echo "$sql" >> "$STATE_DIR/log"
        if [[ "$sql" == *server_version_num* ]]; then echo "$EMPTY"; fi ;;
      *) exit 70 ;;
    esac ;;
  run)
    [[ "$*" == *'--env-file /dev/stdin '* ]]
    while IFS='=' read -r key value; do
      [[ -n "$value" ]] && echo "$key" >> "$STATE_DIR/\${!#}"
      if [[ "$key" = AUTH_OFFLINE ]]; then [[ "$value" = 1 ]]; fi
      if [[ "$key" = DB_MIGRATION_PASSWORD ]]; then
        [[ $(cat "$STATE_DIR/migration.env") = "DB_MIGRATION_URL=postgres://vd_migrate_v1:$value@postgres:5432/void" ]]
      fi
    done
    [[ "$FAIL" != "\${!#}" ]] ;;
  *) exit 71 ;;
esac
`,
  );
  chmodSync(local('docker'), 0o700);
  function run(overrides = {}) {
    const result = spawnSync('/bin/bash', ['deploy/fresh/database.sh'], {
      env: {
        PATH: root,
        STATE_DIR: root,
        RELEASE_DEPLOY: resolve('deploy'),
        VOID_IMAGE: image,
        VOID_CADDY_IMAGE: image.replace('game', 'edge'),
        FAIL: '',
        VOLUME: '',
        EMPTY: 't',
        ...overrides,
      },
      encoding: 'utf8',
      timeout: 10_000,
    });
    if (result.error) throw result.error;
    const out = result.stdout + result.stderr + read('log');
    for (const secret of secrets) expect(out).not.toContain(secret);
    expect(out).not.toContain('postgres://');
    return { status: result.status, stderr: result.stderr };
  }
  return { local, put, read, run };
}

it('prepares only the empty database, activates isolated auth and tests the migration login', () => {
  const { local, read, run } = fixture();
  const result = run();
  expect(result.status, result.stderr).toBe(0);
  const log = read('log');
  const jobs = log.split('\n').filter((s) => s.startsWith('run '));
  expect(jobs.map((s) => s.split(' ').at(-1))).toEqual(['provision', 'auth-cutover', 'migrate']);
  for (const command of jobs) {
    expect(command).toContain('--pull never --read-only --cap-drop ALL');
    expect(command).toContain('--network deploy_database');
    expect(command).toContain(`src=${local('ca.crt')},dst=/run/moongame-db-ca.pem,readonly`);
    expect(command).toContain('PGSSLMODE=verify-full');
    expect(command).toContain('NODE_EXTRA_CA_CERTS=/run/moongame-db-ca.pem');
    expect(command).toContain(`${image} packages/server/dist/database-admin.mjs `);
    expect(command).not.toContain('server.env');
  }
  expect(log).toMatch(
    /server_version_num[\s\S]* provision\n[\s\S]*CREATE DATABASE averion_auth;[\s\S]* auth-cutover\n/,
  );
  expect(log).toContain('CREATE ROLE vd_identity LOGIN NOINHERIT;');
  expect(log).toContain('CREATE ROLE vd_credentials LOGIN NOINHERIT;');
  expect(log).toContain('REVOKE ALL ON DATABASE averion_auth FROM PUBLIC;');
  expect(read('provision').trim().split('\n')).toEqual([
    'DB_ADMIN_URL',
    'DB_RUNTIME_USER',
    'DB_RUNTIME_PASSWORD',
    'DB_MIGRATION_USER',
    'DB_MIGRATION_PASSWORD',
  ]);
  expect(read('auth-cutover').trim().split('\n')).toEqual([
    'DB_ADMIN_URL',
    'AUTH_OFFLINE',
    'AUTH_IDENTITY_PASSWORD',
    'AUTH_VAULT_PASSWORD',
  ]);
  expect(read('migrate')).toBe('DB_MIGRATION_URL\n');
  expect(statSync(local('migration.env')).mode & 0o777).toBe(0o600);
  expect(read('migration.env')).toMatch(
    /^DB_MIGRATION_URL=postgres:\/\/vd_migrate_v1:[a-f0-9]{64}@postgres:5432\/void\n$/,
  );
  expect(read('server.env')).not.toContain('DB_MIGRATION');
  expect(run().stderr).toContain('E_FRESH_DATABASE_EXISTS');
  expect(read('log')).toBe(log);
});

it.each(['migration.env', 'current', 'last-good-image', 'last-good-release'])(
  'refuses a prior installation marker %s before touching Docker',
  (path) => {
    const { put, read, run } = fixture();
    put(path, 'keep');
    expect(run().status).not.toBe(0);
    expect(read(path)).toBe('keep');
    expect(read('log')).toBe('');
  },
);

it('stops before creating roles for an existing volume or a nonempty cluster', () => {
  const { local, read, run } = fixture();
  expect(run({ VOLUME: 'deploy_void-pgdata' }).stderr).toContain('E_FRESH_DATABASE_EXISTS');
  expect(read('log')).not.toContain('compose ');
  expect(run({ EMPTY: 'f' }).stderr).toContain('E_FRESH_DATABASE_NOT_EMPTY');
  expect(read('log')).not.toContain('run ');
  expect(existsSync(local('migration.env'))).toBe(false);
});

it('rejects overrides, reused credentials, weak file modes and missing keys before startup', () => {
  const { local, put, read, run } = fixture();
  expect(run({ DB_RUNTIME_USER: 'void' }).stderr).toContain('E_FRESH_DATABASE_ENV');
  expect(run({ VOID_IMAGE: 'game:latest' }).stderr).toContain('E_FRESH_DATABASE_IMAGE');
  const env = read('server.env');
  put('server.env', env.replace(secrets[2], secrets[3]));
  expect(run().stderr).toContain('E_FRESH_DATABASE_PASSWORD');
  put('server.env', env);
  chmodSync(local('server.env'), 0o644);
  expect(run().stderr).toContain('E_FRESH_DATABASE_ENV');
  chmodSync(local('server.env'), 0o600);
  rmSync(local('issuer/session.pem'));
  expect(run().stderr).toContain('E_FRESH_DATABASE_AUTH');
  expect(read('log')).toBe('');
});

it.each(['provision', 'auth-cutover', 'migrate'])('stops on %s failure', (operation) => {
  const { run, read } = fixture();
  expect(run({ FAIL: operation }).status).not.toBe(0);
  expect(read('log').trim().split(' ').at(-1)).toBe(operation);
  expect(read('log')).not.toContain(' down');
});
