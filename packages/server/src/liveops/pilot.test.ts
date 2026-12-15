import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { caseId, hash, iso, report, testers, uid, type Config } from './model';
import { PilotStore } from './store';
import { credentials, playerApi, staffApi, prefix } from './api';
import { feed, enter, runBatch } from './execution';
import { roles, type Action, type Command } from './workflow';

const key = randomBytes(32);
const start = Date.UTC(2027, 1, 5, 16);
const base = { schemaVersion: 1, startsAt: iso(start), endsAt: iso(start + 3600000) } as const;
const subject = { ru: 'Компенсация', en: 'Compensation' };
const reward = { currency: 'warrants', maxRecipients: 20, perAccount: 50, ceiling: 1000 } as const;
const compensation = {
  ...base,
  kind: 'compensation',
  subject,
  reward,
  audienceRef: 'test_incident_20',
} as const;
const card = { ...base, title: subject, body: subject, audience: 'staff_testers' } as const;
const event = {
  ...card,
  kind: 'event',
  condition: 'eligible_pvp_win',
  windowRule: 'created_and_joined',
  settleAfterEnd: true,
  oncePerAccount: true,
  reward,
} as const;
const reason = 'Пилот';
const cleanup: (() => void)[] = [];
afterEach(() => {
  while (cleanup.length) cleanup.pop()!();
});
function pilot() {
  const dir = mkdtempSync(join(tmpdir(), 'liveops-'));
  let time = start;
  const clock = () => time;
  const open = () => new PilotStore(join(dir, 'db'), key, clock);
  let store = open();
  cleanup.push(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  function command(action: Action, id = '', fields: object = {}): Command {
    const w = store.read();
    const version = id === 'safety' ? w.safety.version : w.plans.find((p) => p.id === id)?.version;
    return { actor: roles[action], action, id, version, key: uid(), body: { reason, ...fields } };
  }
  function act(action: Action, id = '', fields: object = {}) {
    return store.command(command(action, id, fields), () => true);
  }
  function prepare(operation: Config) {
    act('create', '', { operation, caseId });
    const id = store.read().plans.at(-1)!.id;
    act('preview', id);
    const preview = store.read().plans.at(-1)!.preview!;
    return command('approve', id, { previewId: preview.id, digest: preview.digest });
  }
  function schedule(operation: Config) {
    const cmd = prepare(operation);
    store.command(cmd, () => true);
    return cmd.id;
  }
  return {
    get store() {
      return store;
    },
    act,
    command,
    schedule,
    prepare,
    clock,
    set: (at: number) => {
      time = at;
    },
    restart() {
      store.close();
      store = open();
    },
  };
}
it('freezes at two letters, restarts, reconciles and claims twenty exactly once', async () => {
  const x = pilot();
  const cmd = x.prepare(compensation);
  x.store.command(cmd, () => true);

  expect(() => x.prepare(compensation)).toThrow('E_BUDGET');
  x.store.tick();
  x.store.emergencyStop();
  x.restart();
  x.store.command(cmd, () => false);
  x.store.tick();
  expect(x.store.read().plans[0]).toMatchObject({
    state: 'paused',
    reserved: 900,
    delivered: testers.slice(0, 2),
  });
  x.act('unfreeze', 'safety', { caseId });
  x.store.tick();
  expect(x.store.read().plans[0]?.delivered).toHaveLength(2);
  x.act('resume', cmd.id);
  for (let i = 0; i < 12; i++) x.store.tick();
  const keys = credentials();
  const app = playerApi(x.store, keys, key, x.clock);
  try {
    for (const [token, id] of keys.game) {
      const claim = () =>
        app.inject({
          method: 'POST',
          url: '/mailbox/' + cmd.id + '/claim',
          headers: { authorization: 'Bearer ' + token },
        });
      const responses = await Promise.all([claim(), claim()]);
      for (const res of responses) expect(res.statusCode).toBe(id === 'observer' ? 404 : 200);
    }
  } finally {
    await app.close();
  }
  const w = x.store.read();
  expect(report(w, w.plans[0]!, x.clock())).toMatchObject({
    planned: 20,
    delivered: 20,
    claimed: 20,
    creditedWarrants: 1000,
    reservedWarrants: 0,
  });
  expect(w.wallets.observer?.warrants).toBe(0);
  expect(
    x.store.history(cmd.id).filter((item) => (item as { action: string }).action === 'claim'),
  ).toHaveLength(20);
});
it('binds reviews to revision, expiry, authorization, idempotency key and budget at approval', () => {
  const x = pilot();
  const cmd = x.prepare(compensation);
  const second = x.prepare(compensation);
  expect(() => x.store.command({ ...cmd, actor: 'editor' }, () => true)).toThrow('E_FORBIDDEN');
  expect(() => x.store.command(cmd, () => false)).toThrow('E_FORBIDDEN');
  x.store.command(cmd, () => true);
  expect(() => x.store.command({ ...cmd, body: {} }, () => true)).toThrow('E_CONFLICT');
  expect(() => x.store.command(second, () => true)).toThrow('E_BUDGET');
  x.act('cancel', cmd.id);
  x.set(start + 600000);
  expect(() => x.store.command(second, () => true)).toThrow('E_PREVIEW_EXPIRED');
  x.act('revise', second.id, { operation: compensation });
  expect(() => x.store.command(second, () => true)).toThrow('E_STALE');
});
it('retains accepted participants until the last eligible result and deduplicates wins', () => {
  const x = pilot();
  x.schedule(event);
  x.store.tick();
  const fact = {
    player: 'pilot_01',
    createdAt: start,
    firstJoinedAt: start,
    match: 'm1',
    officialPvp: true,
    human: true,
  };
  const snapshot = x.store.read();
  enter(snapshot, { ...fact, human: false }, start, key);
  enter(snapshot, { ...fact, createdAt: start - 1 }, start, key);
  enter(snapshot, { ...fact, officialPvp: false }, start, key);
  expect(snapshot.plans[0]?.participants).toEqual({});
  x.store.newMatch('m1', 'series');
  x.store.newMatch('m2', 'series');
  x.store.join('m1', fact.player);
  x.store.join('m2', fact.player);
  x.store.join('m1', 'pilot_05');
  x.set(start + 3600000);
  x.store.join('m1', 'pilot_06');
  x.store.tick();
  expect(x.store.read().plans[0]?.reserved).toBe(100);
  expect(
    feed(x.store.read(), fact.player, 'ru', ['event_v1'], x.clock(), key).cards[0]?.status,
  ).toBe('pending_result');
  x.store.result('m1', 'pilot_05', 'loss');
  x.store.emergencyStop();
  x.store.result('m2', fact.player, 'win');
  x.store.result('m1', fact.player, 'win');
  x.restart();
  x.store.tick();
  expect(x.store.read().plans[0]?.delivered).toEqual([]);
  x.act('unfreeze', 'safety', { caseId });
  x.act('resume', x.store.read().plans[0]!.id);
  x.store.tick();
  expect(x.store.read().plans[0]).toMatchObject({
    delivered: [fact.player],
    reserved: 0,
    state: 'completed',
  });
});
it('targets a scheduled announcement, disappears on expiry and never exposes the roster', () => {
  const x = pilot();
  const cards = (player: string) =>
    feed(x.store.read(), player, 'en', ['announcement_v1'], x.clock(), key).cards;
  x.schedule({
    ...card,
    startsAt: iso(start + 1),
    kind: 'announcement',
    pinned: true,
    action: 'mailbox',
  });
  expect(cards('pilot_01')[0]?.status).toBe('upcoming');
  x.set(start + 1);
  x.store.tick();
  expect(cards('observer')).toEqual([]);
  expect(cards('pilot_01')[0]).toMatchObject({ status: 'active', title: subject.en });
  expect(cards('pilot_01')[0]).not.toHaveProperty('audience');
  x.set(start + 3600000);
  x.store.tick();
  expect(cards('pilot_01')).toEqual([]);
});
it('pins rotation at creation and applies feature targeting only to presentation', () => {
  const x = pilot();
  const rotation = {
    ...base,
    kind: 'rotation',
    mapId: 'ffa-20',
    seriesId: 'test_series',
    speed: 12,
    botFillPercent: 35,
    entryHours: 96,
    appliesTo: 'new_matches',
  } as const;
  x.schedule(rotation);
  expect(() => x.prepare(rotation)).toThrow('E_CONFLICT');
  x.schedule({
    ...base,
    kind: 'feature',
    key: 'hub_event_tile',
    enabled: false,
    cohortPercent: 100,
    audience: 'staff_testers',
  });
  x.schedule(event);
  x.store.tick();
  const snapshot = x.store.newMatch('match1', 'test_series');
  expect(feed(x.store.read(), 'pilot_01', 'ru', ['event_v1'], x.clock(), key).cards).toEqual([]);
  x.store.emergencyStop();
  expect(x.store.newMatch('match2', 'test_series').rotation).toBeUndefined();
  expect(snapshot.rotation).toEqual(rotation);
  expect(x.store.newMatch('match1', 'test_series')).toEqual(snapshot);
});
it('separates staff and player entry points and binds confirmation to the precise command', async () => {
  const x = pilot(),
    keys = credentials();
  const origin = 'http://127.0.0.1:8461';
  const staff = staffApi(x.store, keys, origin, x.clock);
  const game = playerApi(x.store, keys, key, x.clock);
  const [token, access] = [...keys.staff].find(([, v]) => v.role === 'publisher')!;
  const headers = {
    host: '127.0.0.1:8461',
    authorization: 'Bearer ' + token,
    origin,
    'x-csrf-token': access.csrf,
  };
  try {
    expect((await game.inject({ url: prefix + '/catalog', headers })).statusCode).toBe(404);
    expect((await game.inject({ url: '/liveops/v1/feed', headers })).statusCode).toBe(401);
    expect(
      (
        await staff.inject({
          url: prefix + '/catalog',
          headers: { ...headers, authorization: 'Bearer ' + [...keys.game.keys()][0] },
        })
      ).statusCode,
    ).toBe(401);
    expect((await staff.inject({ url: prefix + '/catalog', headers })).statusCode).toBe(200);
    const cmd = x.prepare(compensation);
    const url = prefix + '/operations/' + cmd.id + '/approve';
    const proof = await staff.inject({
      method: 'POST',
      url: prefix + '/proof',
      headers: { ...headers, 'x-pilot-confirm': access.second },
      payload: { digest: hash(cmd) },
    });
    expect(proof.statusCode, proof.body).toBe(200);
    const post = (body: object, from = origin) =>
      staff.inject({
        method: 'POST',
        url,
        payload: body,
        headers: {
          ...headers,
          origin: from,
          'idempotency-key': cmd.key,
          'if-match': '"2"',
          'x-approval-proof': proof.json().proof,
        },
      });
    expect((await post(cmd.body as object, 'http://other.invalid')).statusCode).toBe(403);
    expect((await post({ reason: 'changed' })).statusCode).toBe(403);
    expect((await post(cmd.body as object)).statusCode).toBe(200);
    expect((await post(cmd.body as object)).statusCode).toBe(200);
    keys.staff.delete(token);
    expect((await post(cmd.body as object)).statusCode).toBe(401);
  } finally {
    await Promise.all([staff.close(), game.close()]);
  }
});
it('suspends display separately from delivery and keeps earned rights on cancellation', () => {
  const x = pilot();
  const id = x.schedule(event);
  x.store.tick();
  x.act('pause', id, { scope: 'display' });
  x.store.newMatch('m1', 'series');
  x.store.join('m1', 'pilot_01');
  expect(feed(x.store.read(), 'pilot_01', 'ru', ['event_v1'], x.clock(), key).cards).toEqual([]);
  x.act('resume', id);
  x.act('pause', id, { scope: 'grants' });
  x.store.join('m1', 'pilot_02');
  x.store.result('m1', 'pilot_01', 'win');
  x.store.tick();
  expect(x.store.read().plans[0]?.delivered).toEqual([]);
  x.act('cancel', id);
  x.act('resume', id);
  x.store.join('m1', 'pilot_03');
  x.store.result('m1', 'pilot_02', 'win');
  x.store.result('m1', 'pilot_03', 'win');
  x.store.tick();
  expect(x.store.read().plans[0]).toMatchObject({
    state: 'completed',
    delivered: ['pilot_01', 'pilot_02'],
  });
});
it('rejects configuration outside the declared template and stops on a mismatched seal', () => {
  const x = pilot();
  for (const extra of [
    { unknown: 1 },
    { reward: { ...reward, ceiling: 999 } },
    { endsAt: iso(start) },
    { subject: { ru: '<b>bad</b>', en: 'bad' } },
  ]) {
    expect(() =>
      x.act('create', '', { operation: { ...compensation, ...extra }, caseId }),
    ).toThrow();
  }
  expect(x.store.read().plans).toEqual([]);
  x.schedule(compensation);
  const w = x.store.read();
  w.plans[0]!.targets.push('observer');
  expect(() => runBatch(w, start, key)).toThrow('E_FORBIDDEN');
  expect(w.wallets.observer?.mailbox).toEqual([]);
});
it('reports missed recipients after downtime and releases their unused reserve', () => {
  const x = pilot();
  x.schedule(compensation);
  x.store.tick();
  x.set(start + 3600000);
  x.restart();
  x.store.tick();
  const w = x.store.read();
  expect(report(w, w.plans[0]!, x.clock())).toMatchObject({
    planned: 20,
    delivered: 2,
    failed: 18,
    reservedWarrants: 0,
  });
});
it('uses the exact window before the first tick and requires explicit resume after a global stop', () => {
  const x = pilot();
  const id = x.schedule(event);
  const cards = () => feed(x.store.read(), 'pilot_02', 'ru', ['event_v1'], x.clock(), key).cards;
  expect(cards()[0]?.status).toBe('active');
  x.store.newMatch('early', 'series');
  x.store.join('early', 'pilot_01');
  x.act('pause', id, { scope: 'grants' });
  x.store.emergencyStop();
  expect(cards()).toEqual([]);
  x.act('unfreeze', 'safety', { caseId });
  expect(cards()).toEqual([]);
  x.store.join('early', 'pilot_02');
  x.act('resume', id);
  x.store.join('early', 'pilot_03');
  expect(x.store.read().plans[0]?.participants).toEqual({
    pilot_01: ['early'],
    pilot_03: ['early'],
  });
});
