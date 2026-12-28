import { afterEach, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'averion-ops-'));
  roots.push(root);
  const local = (file) => join(root, file);
  const put = (file, contents, mode = 0o600) => {
    mkdirSync(dirname(local(file)), { recursive: true });
    writeFileSync(local(file), contents, { mode });
  };
  const read = (file) => readFileSync(local(file), 'utf8');
  // No host config, Docker, real service manager or installer is available to
  // the fixture. The script under test only sees this explicit command set.
  const source = readFileSync('deploy/fresh/operations.sh', 'utf8')
    .replaceAll('/usr/bin/node', 'fake-node')
    .replaceAll(/\/(?:etc|var|usr|run)\//g, (s) => root + s);
  put('deploy/fresh/operations.sh', source);
  mkdirSync(local('bin'));
  for (const name of [
    'bash',
    'cat',
    'chmod',
    'cp',
    'dirname',
    'flock',
    'grep',
    'mkdir',
    'mktemp',
    'rm',
    'sed',
    'tail',
  ]) {
    symlinkSync('/usr/bin/' + name, local('bin/' + name));
  }
  const command = (name, body) => put('bin/' + name, '#!/bin/bash\nset -eu\n' + body + '\n', 0o700);
  command('sleep', ':');
  command('date', 'echo 100');
  command('git', 'if [[ $3 == rev-parse ]]; then echo "$REV"; fi');
  command(
    'stat',
    `case $2 in
    %u) echo 0 ;;
    %u:%a) echo "0:$(/usr/bin/stat -c %a "$3")" ;;
    *) exec /usr/bin/stat "$@" ;;
  esac`,
  );
  command(
    'install',
    `if [[ $* == *"-o moon-apk"* ]]; then shift 7; /usr/bin/install -d -m 755 "$@";
    else exec /usr/bin/install "$@"; fi`,
  );
  command('useradd', 'echo added > "$ROOT/user"');
  command(
    'id',
    `if [[ $# == 1 ]]; then echo 0; elif [[ -s "$ROOT/user" ]]; then
     if [[ $1 == -Gn ]]; then echo moon-apk; else echo 999; fi
    else exit 1; fi`,
  );
  command(
    'docker',
    `if [[ $1 == inspect ]]; then echo "$REV"; exit; fi
    [[ "$*" == "exec -i deploy-postgres-1 psql -X -qAt -U void -d void -v ON_ERROR_STOP=1" ]]
    query=$(cat)
    case "$query" in
      *'WITH ORDINALITY'*) cat "$ROOT/stage";;
      *'CREATE SCHEMA vd_guard'*) echo guard >> "$ROOT/log"; echo 1000 > "$ROOT/stage";;
      *'CREATE ROLE vd_witness'*) echo reader >> "$ROOT/log";;
      *'vd_origins.approved'*) echo "$VERIFIED";;
      *) exit 20;;
    esac`,
  );
  command(
    'fake-node',
    `case $1 in
      */init.mjs)
        echo init >> "$ROOT/log"
        keys="$ROOT/etc/averion-witness"
        mkdir -m 700 "$keys"
        echo fake > "$keys/signing.pem"; echo fake > "$keys/public.pem"; echo initial > "$keys/bootstrap" ;;
      */security/install.mjs) [[ $2 == --locked ]]; echo security >> "$ROOT/log" ;;
      *) exit 21 ;;
    esac`,
  );
  command(
    'systemctl',
    `echo "$*" >> "$ROOT/log"
    if [[ "$*" == "start averion-witness.service" ]]; then
      mkdir -p "$ROOT/var/lib/averion-witness"
      echo signed > "$ROOT/var/lib/averion-witness/history.json"
      echo active > "$ROOT/etc/averion-witness/bootstrap"
    fi
    if [[ "$*" == "$FAIL" ]]; then exit 22; fi`,
  );
  const state = 'var/lib/moongame';
  const deploy = state + '/current/deploy';
  const copy = (file) => {
    mkdirSync(dirname(local(deploy + '/' + file)), { recursive: true });
    copyFileSync('deploy/' + file, local(deploy + '/' + file));
  };
  for (const file of [
    'release-state.sh',
    'guard/install.sql',
    'guard/reader.sql',
    'guard/run.mjs',
    'guard/status.sh',
    'guard/seal.mjs',
    'guard/averion-witness.timer',
    'guard/averion-witness.service',
    'guard/averion-seal.service',
    'guard/assets/authorize.mjs',
    'guard/assets/verify.mjs',
    'guard/assets/publish.sh',
    'guard/assets/refresh.sh',
    'guard/assets/admission.conf',
    'guard/assets/averion-asset-verifier.service',
    'guard/assets/averion-asset-refresh.service',
    'guard/assets/averion-asset-refresh.timer',
    'resources/guard.service',
    'resources/guard.py',
    'resources/version',
    'resources/guard.timer',
    'resources/preflight.conf',
    'resources/journald.conf',
    'observability/moongame-observer.service',
    'apk/moongame-apk-publish.service',
    'apk/moongame-apk-publish.timer',
  ])
    copy(file);
  command('curl', 'echo \'{"ready":true}\'');
  put(deploy + '/guard/collect.sh', 'echo sample >> "$ROOT/log"');
  for (const [gate, stage] of [
    ['assets', '1100'],
    ['values', '1110'],
    ['origins', '1111'],
  ]) {
    put(
      deploy + '/guard/' + gate + '/activate.sh',
      `
      [[ $1 == "$ROOT/data" ]] || exit 41
      echo ${gate} >> "$ROOT/log"
      echo ${stage} > "$ROOT/stage"
      if [[ "$FAIL" == "${gate}" ]]; then exit 42; fi`,
    );
  }
  put(
    deploy + '/resources/install.sh',
    `grep -qx 'Requires=docker.service' "$(dirname "$0")/guard.service" || exit 43
    echo resources >> "$ROOT/log"`,
  );
  put(deploy + '/moongame.sh', '[[ $1 == integrity ]]');
  put(deploy + '/stack.sh', '[[ $* == "restart server" ]]');
  put('data/example', 'test');
  put('var/lib/averion-fresh/revision', 'f'.repeat(40));
  put('etc/moongame-apk-publish/github-token', 'TEST_ONLY');
  put('stage', '0000');
  put('var/lib/moongame-metrics/host.prom', 'moongame_source_up{source="metrics"} 1');
  put(
    'var/lib/moongame-metrics/security.prom',
    'moongame_security_detector_up 1\nmoongame_security_edge_up 1',
  );
  put('ca.crt', 'fake');
  put(
    state + '/server.env',
    `PROD=1
AUTODEPLOY=0
PUBLIC_RELEASE=0
METRICS_TOKEN=private-operator
METRICS_READER_TOKEN=${'a'.repeat(64)}
TLS_CERT_FILE=/transport/server.crt
LOCAL_TLS_CA_FILE=${local('ca.crt')}
HEALTHCHECK_TLS_SERVERNAME=server
`,
  );
  const run = (args = [], overrides = {}) => {
    const { status, stdout, stderr } = spawnSync(
      '/bin/bash',
      [local('deploy/fresh/operations.sh'), ...args],
      {
        env: {
          ROOT: root,
          PATH: local('bin'),
          REV: 'f'.repeat(40),
          VERIFIED: 't',
          FAIL: '',
          ...overrides,
        },
        cwd: root,
        encoding: 'utf8',
        timeout: 5000,
      },
    );
    expect(stdout + stderr).not.toMatch(/TEST_ONLY|private-operator|a{64}/);
    return { status, stderr };
  };
  return { run, read, put, local };
}

it('cannot adopt a completed installation or a different checkout', () => {
  const { run, put, local } = fixture();
  expect(run([], { REV: 'b'.repeat(40) }).stderr).toContain('E_FRESH_REVISION');
  put('var/lib/averion-fresh/complete', 'installed');
  expect(run().stderr).toContain('E_FRESH_INSTALL_STATE');
  expect(existsSync(local('log'))).toBe(false);
});

it('resumes committed gates in order, preserves the signing key and uses only the reader token', () => {
  const { run, read, local } = fixture();
  for (const FAIL of ['assets', 'values', 'origins']) expect(run([], { FAIL }).status).toBe(42);
  expect(run()).toEqual({ status: 0, stderr: '' });
  expect(run().status).toBe(0);
  const log = read('log');
  expect(log.split('\n').filter((s) => /^(init|guard|assets|values|origins)$/.test(s))).toEqual([
    'init',
    'guard',
    'assets',
    'values',
    'origins',
  ]);
  expect(log).toContain('enable --now averion-witness.timer averion-asset-refresh.timer');
  expect(log).toContain('start moongame-security-monitor.service');
  expect(log).toContain('resources');
  expect(log).not.toContain('apk');
  expect(read('etc/moongame-observability/game-token')).toBe('a'.repeat(64) + '\n');
  expect(existsSync(local('etc/systemd/system/averion-witness.service.d/admission.conf'))).toBe(
    true,
  );
});

it('refuses partial schemas and lost witness state instead of signing a new baseline', () => {
  const { run, put, local } = fixture();
  put('stage', '1010');
  expect(run().stderr).toContain('E_FRESH_GUARD_STATE');
  put('stage', '1111');
  expect(run().stderr).toContain('E_FRESH_WITNESS_KEYS');
  expect(existsSync(local('log'))).toBe(false);
  put('stage', '0000');
  expect(run([], { VERIFIED: 'f' }).stderr).toContain('E_FRESH_GUARD_CHECK');
  rmSync(local('var/lib/averion-witness/history.json'));
  expect(run().stderr).toContain('E_FRESH_HISTORY');
});

it('keeps APK opt-in, requires a private token and propagates publication failures', () => {
  const { run, read, local } = fixture();
  const token = local('etc/moongame-apk-publish/github-token');
  chmodSync(token, 0o644);
  expect(run(['--apk']).stderr).toContain('E_FRESH_APK_TOKEN');
  chmodSync(token, 0o600);
  expect(run(['--apk'], { FAIL: 'start moongame-apk-publish.service' }).status).toBe(22);
  expect(read('log')).not.toContain('enable --now moongame-apk-publish.timer');
  expect(run(['--apk'])).toEqual({ status: 0, stderr: '' });
  expect(read('log')).toContain('enable --now moongame-apk-publish.timer');
});
