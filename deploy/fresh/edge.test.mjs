import { describe, expect, it, onTestFinished } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const deploy = fileURLToPath(new URL('../', import.meta.url));
const read = (file) => readFileSync(file, 'utf8');
const envLine =
  'DOMAIN=test.example.org\nPROD=1\nPOSTGRES_PASSWORD=test-only\nDB_RUNTIME_USER=vd_app_v1\nDB_RUNTIME_PASSWORD=fixture\n';
const trap = 'DO_NOT_ECHO_FAKE_SECRET';
const noDaemon = {
  PATH: process.env.PATH,
  DOCKER_HOST: 'unix:///nonexistent/absent.sock',
  DOCKER_CONFIG: '/nonexistent',
};
const compose =
  spawnSync('docker', ['compose', 'version'], { env: noDaemon, timeout: 5000 }).status === 0;
const yaml = spawnSync('/usr/bin/python3', ['-IB', '-c', 'import yaml']).status === 0;

// The installed script has no test mode. Scope the alternate filesystem and
// simulated systemd, Docker, credentials and network to this temporary copy.
function fixture(apk = false) {
  const root = mkdtempSync(join(tmpdir(), 'edge-fixture-'));
  onTestFinished(() => rmSync(root, { force: true, recursive: true }));
  const bin = join(root, 'bin');
  const ops = join(root, 'opt/moongame-ops/deploy');
  const state = join(root, 'var/lib/moongame');
  const release = join(state, 'releases/fixture/deploy');
  const prod = join(root, 'var/lib/moongame-transport/prod');
  const gate = join(prod, 'edge/access.caddy');
  const units = join(root, 'etc/systemd/system');
  for (const dir of [bin, ops, state, release, units]) mkdirSync(dir, { recursive: true });
  for (const name of [
    'Caddyfile',
    'docker-compose.auth.yml',
    'auth-keys.sh',
    'transport',
    'apk/ingress.mjs',
  ]) {
    cpSync(join(deploy, name), join(ops, name), { recursive: true });
  }
  for (const name of [
    'stack.sh',
    'release-state.sh',
    'docker-compose.yml',
    'docker-compose.tls.yml',
    'docker-compose.release.yml',
    'docker-compose.release-tls.yml',
  ])
    cpSync(join(deploy, name), join(release, name));
  // Both the simulated stack and the real offline Compose check need the
  // production owner for this one file. Still test its actual permissions.
  const ownership = join(root, 'ownership');
  mkdirSync(ownership);
  writeFileSync(
    join(ownership, 'stat'),
    `#!/bin/bash
if [[ "$*" == "-c %u $SANDBOX/var/lib/moongame-transport/prod/compose.yml" ]]; then echo 0; else exec /usr/bin/stat "$@"; fi
`,
    { mode: 0o700 },
  );
  const offlinePath = ownership + ':' + process.env.PATH;
  const profile = join(ops, 'transport/profile.example.json');
  const spec = JSON.parse(read(profile));
  spec.app.uid = spec.db.uid = process.getuid();
  writeFileSync(profile, JSON.stringify(spec));
  writeFileSync(join(state, 'server.env'), envLine, { mode: 0o600 });
  if (apk) {
    mkdirSync(join(root, 'etc/moongame-apk-publish'));
    writeFileSync(join(root, 'etc/moongame-apk-publish/github-token'), trap);
    mkdirSync(join(root, 'var/lib/moongame-apk/public'), { recursive: true });
  }
  const file = join(root, 'edge.sh');
  const code = read(join(deploy, 'fresh/edge.sh'))
    .replace('ROOT = Path("/")', 'ROOT = Path(os.environ["SANDBOX"])')
    .replace('os.geteuid() == 0', 'os.geteuid() == ' + process.getuid());
  expect(code).toContain('ROOT = Path(os.environ["SANDBOX"])');
  writeFileSync(file, code);
  for (const name of ['docker', 'id', 'systemctl', 'chown', 'openssl', 'curl'])
    writeFileSync(join(bin, name), mock, { mode: 0o755 });
  const env = {
    PATH: bin + ':' + offlinePath,
    SANDBOX: root,
    STATE_DIR: state,
    RELEASE_DEPLOY: release,
    VOID_IMAGE: 'game@sha256:' + 'b'.repeat(64),
    VOID_CADDY_IMAGE: 'caddy@sha256:' + 'c'.repeat(64),
    GATE: gate,
    DOCKER_HOST: 'unix://' + join(root, 'absent.sock'),
    DOCKER_CONFIG: root,
    HOME: root,
  };
  const run = (action, domain = 'test.example.org') => {
    const result = spawnSync('bash', [file, action, domain], {
      env,
      encoding: 'utf8',
      timeout: 10000,
    });
    expect(result.error).toBeUndefined();
    expect(result.stdout + result.stderr).not.toContain(trap);
    return result.status === 0 ? 'ok' : result.stderr.trim();
  };
  const config = () =>
    JSON.parse(
      execFileSync('bash', [join(release, 'stack.sh'), 'config', '--format', 'json'], {
        env: { ...env, PATH: offlinePath },
        cwd: root,
        timeout: 10000,
      }),
    );
  return { root, state, prod, gate, units, run, config };
}

const mock = String.raw`#!/bin/bash
set -eu
case "$(basename "$0")" in
  chown) exit 0;;
  id) if [[ $* == "-u moon-observer" ]]; then echo 987; else exec /usr/bin/id "$@"; fi;;
  systemctl) echo "$*" >>"$SANDBOX/control";;
  openssl)
    if [[ $1 == rand ]]; then
      echo n >> "$SANDBOX/random"
      printf '%064d\n' "$(wc -l < "$SANDBOX/random")"
    else
      while (( $# )); do
        if [[ $1 == -keyout || $1 == -out ]]; then shift; echo fixture > "$1"; fi
        shift
      done
    fi;;
  curl)
    [[ $* == *"--resolve test.example.org:443:127.0.0.1"* ]]
    for last; do :; done
    case "$last" in
      */health) echo '{"ok":true}'; echo 200;;
      */ready) echo '{"ready":true}'; echo 200;;
      */metrics) echo 404;;
      */) if grep -q '503' "$GATE"; then echo 503; else echo 200; fi;;
      *) exit 9;;
    esac;;
  docker)
    echo "$*" >> "$SANDBOX/commands"
    case "$1 $2" in
      'network ls') cat "$SANDBOX/networks" 2>/dev/null || true;;
      'network create') for last; do :; done; echo "$last" >>"$SANDBOX/networks";;
      'network inspect')
        internal=false
        if [[ $3 == deploy_database && ! -f $SANDBOX/wrong ]]; then internal=true; fi
        echo '[{"Driver":"bridge","EnableIPv6":false,"Internal":'"$internal"'}]';;
      'compose --env-file') [[ $* == *'config --quiet' || $* == *'create --no-recreate --no-build --pull never' ]];;
      'inspect --format')
        if [[ $3 == *Health* ]]; then
          for i in {1..5}; do echo healthy; done
        else
          case "$4" in
            deploy-server-1) echo '{"deploy_default":{},"deploy_database":{}}';;
            deploy-postgres-1) echo '{"deploy_database":{}}';;
            deploy-caddy-1) echo '{"deploy_default":{}}';;
            deploy-auth-1) echo '{"deploy_database":{},"deploy_auth-out":{}}';;
            deploy-moderation-1) echo '{"deploy_staff":{}}';;
          esac
        fi;;
      'exec deploy-server-1') [[ "$*" == *"minVersion:'TLSv1.3'"* && "$*" == *"rejectUnauthorized:true"* ]];;
      'exec deploy-caddy-1')
        if [[ $3 == curl && ! -f $SANDBOX/no-waf ]]; then echo 'SecRuleEngine On'; fi
        if [[ $4 == reload && -f $SANDBOX/fail-reload ]]; then
          rm "$SANDBOX/fail-reload"
          echo DO_NOT_ECHO_FAKE_SECRET >&2
          exit 3
        fi;;
      *) exit 20;;
    esac;;
esac`;
describe.skipIf(!yaml)('fresh edge', () => {
  it('prepares TLS and the isolated issuer before creating containers, preserves keys on retry', () => {
    const { run, state, root, prod, units } = fixture();
    expect(run('prepare')).toBe('ok');
    const before = read(join(state, 'server.env'));
    expect(run('prepare')).toBe('ok');
    expect(read(join(state, 'server.env'))).toBe(before);
    expect(before).toContain('DB_NETWORK=deploy_database');
    expect(read(join(root, 'random')).trim().split('\n')).toHaveLength(3);
    expect(read(join(root, 'networks')).trim().split('\n')).toEqual([
      'deploy_default',
      'deploy_database',
    ]);
    expect(read(join(root, 'commands'))).not.toContain('create --no-recreate');
    const extra = JSON.parse(
      execFileSync('/usr/bin/python3', [
        '-IB',
        '-c',
        'import yaml,sys,json;print(json.dumps(yaml.safe_load(open(sys.argv[1]))))',
        join(prod, 'edge.yml'),
      ]),
    );
    expect(extra.services.auth.networks).toEqual(['transport-db', 'auth-out']);
    expect(extra.services.auth.environment).toMatchObject({
      AUTH_MODE: 'issuer',
      PGSSLMODE: 'verify-full',
      NODE_EXTRA_CA_CERTS: '/transport/ca.crt',
    });
    expect(extra.services.auth.volumes.at(-1)).toMatchObject({
      source: join(prod, 'public'),
      read_only: true,
    });
    expect(extra.services.server.environment).toMatchObject({
      AUTH_MODE: 'gateway',
      SMTP_PASSWORD: '',
    });
    expect(extra.services.caddy.networks).toEqual(['transport-front']);
    expect(extra.services.caddy.volumes).toHaveLength(2);
    for (const item of Object.values(extra.services))
      expect(item.security_opt).toContain('apparmor=moongame-container');
    expect(read(join(prod, 'compose.yml'))).toContain('networks: !override [transport-db]');
    expect(read(join(prod, 'pg_hba.conf'))).toContain('hostnossl all all 0.0.0.0/0 reject');
    expect(read(join(units, 'moongame-host-access.service'))).toContain('Requires=docker.service');
    expect(run('protect')).toBe('ok');
    expect(read(join(root, 'commands'))).toContain('create --no-recreate --no-build --pull never');
  }, 20000);

  it('keeps WAF, APK and TLS behind the gate until verification, recloses after a reload failure', () => {
    const { run, state, root, prod, gate } = fixture(true);
    expect(run('prepare')).toBe('ok');
    const text = read(join(state, 'Caddyfile'));
    expect(text).toContain('import /etc/caddy/security/edge.caddy');
    expect(text).toContain('reverse_proxy https://server:8788');
    expect(text).toContain('tls_trust_pool file /etc/caddy/edge/prod-ca.crt');
    expect(text.indexOf('access.caddy')).toBeLessThan(
      text.indexOf('handle_path /downloads/android/'),
    );
    expect(read(join(prod, 'edge.yml'))).toContain('/srv/moongame-apk');
    expect(run('verify')).toBe('ok');
    expect(read(gate)).toContain('503');
    writeFileSync(join(root, 'fail-reload'), '');
    expect(run('open')).toBe('E_EDGE_DOCKER');
    expect(read(gate)).toContain('503');
    expect(run('open')).toBe('ok');
    expect(read(gate)).not.toContain('503');
    expect(run('verify')).toBe('ok');
  }, 20000);

  it('rejects a wrong domain, a public DB network or an absent WAF', () => {
    const { root, run, gate } = fixture();
    expect(run('prepare', 'other.example.org')).toBe('E_EDGE_DOMAIN');
    writeFileSync(join(root, 'wrong'), '');
    expect(run('prepare')).toBe('E_EDGE_NETWORK');
    rmSync(join(root, 'wrong'));
    expect(run('prepare')).toBe('ok');
    writeFileSync(join(root, 'no-waf'), '');
    expect(run('open')).toBe('E_EDGE_WAF');
    expect(read(gate)).toContain('503');
  }, 20000);

  it.skipIf(!compose)(
    'renders the real Compose merge offline, without a daemon',
    () => {
      const { run, config, state } = fixture(true);
      expect(run('prepare')).toBe('ok');
      const { services, networks } = config();
      expect(networks['transport-db']).toMatchObject({ external: true, name: 'deploy_database' });
      expect(networks['transport-front']).toMatchObject({ external: true, name: 'deploy_default' });
      expect(Object.keys(services.postgres.networks)).toEqual(['transport-db']);
      expect(Object.keys(services.server.networks).sort()).toEqual([
        'transport-db',
        'transport-front',
      ]);
      expect(Object.keys(services.auth.networks).sort()).toEqual(['auth-out', 'transport-db']);
      expect(Object.keys(services.caddy.networks)).toEqual(['transport-front']);
      expect(services.caddy.volumes.find((v) => v.target === '/etc/caddy/Caddyfile')).toMatchObject(
        { source: join(state, 'Caddyfile'), read_only: true },
      );
      for (const s of Object.values(services)) {
        expect(s.security_opt).toContain('apparmor=moongame-container');
        expect(s.security_opt).toContain('no-new-privileges:true');
        if (s !== services.caddy)
          for (const port of s.ports ?? []) expect(port.host_ip).toBe('127.0.0.1');
      }
      for (const s of [services.server, services.auth])
        expect(s.environment.PGSSLMODE).toBe('verify-full');
    },
    20000,
  );
});
