import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const pending = [];
afterEach(() => {
  for (const dir of pending.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scenario() {
  const temp = mkdtempSync(join(tmpdir(), 'av-install-'));
  pending.push(temp);
  const state = join(temp, 'state');
  const work = join(temp, 'work');
  const steps = join(temp, 'fresh');
  for (const dir of [state, work, steps]) mkdirSync(dir);
  const sha = 'a'.repeat(40);
  const game = 'example/game@sha256:' + 'b'.repeat(64);
  const caddy = 'example/caddy@sha256:' + 'c'.repeat(64);
  const id = createHash('sha256')
    .update(game + '\n' + caddy + '\n')
    .digest('hex')
    .slice(0, 24);
  const deploy = join(state, 'releases', id, 'deploy');
  mkdirSync(deploy, { recursive: true });
  const put = (path, body = '') => writeFileSync(path, body, { mode: 0o700 });
  put(join(work, 'revision'), sha);
  put(join(work, 'host'));
  put(join(state, 'server.env'), 'DOMAIN=game.example.org\n');
  put(join(state, 'prepared-release'), 'version=1\nserver=' + game + '\ncaddy=' + caddy + '\n');
  put(join(deploy, 'stack.sh'));
  copyFileSync(join(here, '..', 'release-state.sh'), join(temp, 'release-state.sh'));
  const provision = join(steps, 'provision.sh');
  put(
    provision,
    readFileSync(join(here, 'provision.sh'), 'utf8')
      .replaceAll('/var/lib/averion-fresh', work)
      .replaceAll('/var/lib/moongame', state),
  );
  put(join(temp, 'docker'), '#!/bin/sh\n[ "$1 $2" = "image inspect" ] || exit 13\necho "$REV"\n');
  put(join(steps, 'edge.sh'), 'echo "$1 $2" >> "$LOG"\n');
  put(
    join(steps, 'database.sh'),
    'echo db >> "$LOG"\ntest -n "$VOID_CADDY_IMAGE" && test -f "$RELEASE_DEPLOY/stack.sh" || exit 12\necho test > "$STATE_DIR/migration.env"\n',
  );
  const log = join(temp, 'log');
  put(log);
  return {
    run: (rev = sha) =>
      spawnSync('bash', [provision, sha], {
        env: { PATH: temp + ':/usr/bin:/bin', REV: rev, LOG: log },
        encoding: 'utf8',
      }),
    pinned: () => readFileSync(join(state, 'bootstrap-release'), 'utf8'),
    prepared: () => readFileSync(join(state, 'prepared-release'), 'utf8'),
    events: () => readFileSync(log, 'utf8').trim().split('\n').filter(Boolean),
    work,
  };
}

describe('fresh Ubuntu installation', () => {
  it('displays the plan without provisioning anything and verifies private settings', () => {
    const plan = execFileSync('python3', ['-I', join(here, 'install.py'), '--plan'], {
      encoding: 'utf8',
    });
    expect(plan).toContain('SMTP');
    execFileSync('python3', ['-B', join(here, 'test_install.py')], { stdio: 'pipe' });
  });
  it('refuses another release before issuing database or key commands', () => {
    const s = scenario();
    expect(s.run('d'.repeat(40)).stderr).toContain('E_FRESH_REVISION');
    expect(s.events()).toEqual([]);
  });
  it('uses the verified image pair once and resumes without initializing a second database', () => {
    const s = scenario();
    expect(s.run().status).toBe(0);
    expect(s.run().status).toBe(0);
    expect(s.pinned()).toBe(s.prepared());
    expect(s.events()).toEqual([
      'prepare game.example.org',
      'db',
      'protect game.example.org',
      'protect game.example.org',
    ]);
    writeFileSync(join(s.work, 'database'), 'wrong release');
    expect(s.run().stderr).toContain('E_FRESH_DB_CHANGED');
  });
  it('runs provisioning only after staging and before bringing up the stack', () => {
    const script = readFileSync(join(here, '..', 'install-autodeploy.sh'), 'utf8');
    const prep = script.indexOf('"$HERE/autoupdate.sh" --prepare-bootstrap');
    const provision = script.indexOf('"$HERE/fresh/provision.sh"');
    const start = script.indexOf('"$HERE/autoupdate.sh" --bootstrap');
    expect(prep).toBeGreaterThan(0);
    expect(provision).toBeGreaterThan(prep);
    expect(start).toBeGreaterThan(provision);
  });
});
