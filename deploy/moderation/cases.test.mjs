import { describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { request } from 'node:http';
import {
  openCases,
  submit,
  queue,
  details,
  transition,
  pending,
  acknowledge,
  ownCases,
  expire,
  DAY,
} from './cases.mjs';
import { enroll, login, identity, disable, otpCode } from './identity.mjs';
import { start } from './service.mjs';

const make = (over = {}) => ({
  reporter: 'a',
  target: 'b',
  match: 'm',
  nick: 'Beta',
  request: randomUUID(),
  fingerprint: 'a'.repeat(64),
  reason: 'abuse',
  detail: 'context',
  evidence: { id: 'msg', text: 'original', channel: 'dm', at: 1 },
  ...over,
});
const mod = { name: 'agent1', game_account: 'own1' },
  other = { name: 'agent2', game_account: 'own2' };
describe('report investigation', () => {
  it('deduplicates retries, groups independent reports, binds evidence to assignment and delivers a proportional decision once', () => {
    const db = openCases(':memory:');
    try {
      const input = make(),
        c = submit(db, input, 1000);
      expect(submit(db, input, 1050)).toEqual(c);
      expect(() => submit(db, { ...input, fingerprint: 'b'.repeat(64) }, 1050)).toThrow(
        'E_REPORT_CONFLICT',
      );
      expect(submit(db, { ...input, request: randomUUID() }, 1050).id).toBe(c.id);
      submit(db, make({ reporter: 'c' }), 1200);
      expect(queue(db, mod, 'new', 0)[0]).toMatchObject({ id: c.id, related: 2 });
      expect(queue(db, mod, 'new', 0)[0]).not.toHaveProperty('evidence');
      expect(() => details(db, mod, c.id)).toThrow('E_FORBIDDEN');
      expect(() => transition(db, { ...mod, game_account: 'a' }, c.id, 1, 'claim', '')).toThrow(
        'E_NOT_FOUND',
      );
      transition(db, mod, c.id, 1, 'claim', '');
      expect(() => transition(db, other, c.id, 1, 'claim', '')).toThrow('E_REPORT_CONFLICT');
      expect(() => details(db, other, c.id)).toThrow('E_FORBIDDEN');
      expect(details(db, mod, c.id).evidence.text).toBe('original');
      transition(db, mod, c.id, 2, 'upheld', 'Reviewed original', 'mute1h', 2000);
      transition(db, mod, c.id, 2, 'upheld', 'Reviewed original', 'mute1h', 2010);
      expect(pending(db)).toEqual([
        { id: c.id, target: 'b', reason: 'abuse', measure: 'mute1h', at: 2000 },
      ]);
      expect(ownCases(db, 'a', 0)[0].state).toBe('review');
      acknowledge(db, [{ id: c.id, measure: 'mute1h' }]);
      expect(pending(db)).toEqual([]);
      expect(ownCases(db, 'a', 0)[0]).toMatchObject({ state: 'upheld' });
      expect(ownCases(db, 'a', 0)[0]).not.toHaveProperty('decision');
      expect(ownCases(db, 'b', 0)).toEqual([]);
      transition(db, mod, c.id, 3, 'overturn', 'Appeal accepted', 'none', 2001);
      acknowledge(db, [{ id: c.id, measure: 'mute1h' }]);
      expect(pending(db)[0]).toMatchObject({ id: c.id, measure: 'withdrawn' });
      acknowledge(db, [{ id: c.id, measure: 'withdrawn' }]);
      expect(ownCases(db, 'a', 0)[0].state).toBe('dismissed');
      expire(db, 2001 + 30 * DAY);
      expect(ownCases(db, 'a', 0)).toEqual([]);
      expect(ownCases(db, 'c', 0)).toHaveLength(1);
    } finally {
      db.close();
    }
  });
  it('applies daily intake limit; missing evidence and a game-integrity report cannot mute chat', () => {
    const db = openCases(':memory:');
    try {
      const now = DAY;
      const c = submit(db, make({ reason: 'cheating', evidence: null }), now);
      transition(db, mod, c.id, 1, 'claim', '');
      expect(() => transition(db, mod, c.id, 2, 'upheld', 'reviewed', 'mute24h')).toThrow(
        'E_REPORT_EVIDENCE',
      );
      const nextCase = (i) =>
        make({ target: 'target-' + i, fingerprint: String(i).padStart(64, '0') });
      for (let i = 1; i < 10; i++) submit(db, nextCase(i), now + i * 3_600_000);
      expect(() => submit(db, nextCase(10), now + 10 * 3_600_000)).toThrow('E_RATE_LIMIT');
      expect(submit(db, nextCase(10), now + DAY).state).toBe('new');
    } finally {
      db.close();
    }
  });
  it('keeps short and target quotas across restart, preserving independent witnesses and retries', () => {
    const dir = mkdtempSync(join(tmpdir(), 'vd-report-quota-'));
    const file = join(dir, 'cases.sqlite');
    let db = openCases(file);
    const distinct = (key, extra = {}) => make({ fingerprint: key.repeat(64), ...extra });
    try {
      const first = distinct('1', { nick: "O'Neil", detail: "Signal <1> & O'Neil" });
      const receipt = submit(db, first, 0);
      expect(ownCases(db, first.reporter, 0)[0].nick).toBe(first.nick);
      transition(db, mod, receipt.id, 1, 'claim', '');
      expect(details(db, mod, receipt.id).detail).toBe(first.detail);
      submit(db, distinct('2', { reason: 'other', match: 'elsewhere' }), 1);
      db.close();
      db = openCases(file);
      expect(submit(db, first, 2)).toEqual({ ...receipt, state: 'review' });
      expect(submit(db, { ...first, request: randomUUID() }, 2).id).toBe(receipt.id);
      const third = distinct('3');
      expect(() => submit(db, third, 2)).toThrow('E_RATE_LIMIT');
      expect(submit(db, { ...third, reporter: 'witness' }, 2).state).toBe('new');
      submit(db, distinct('4', { target: 'other' }), 3);
      const fourth = distinct('5', { target: 'another' });
      expect(() => submit(db, fourth, 599_999)).toThrow('E_RATE_LIMIT');
      expect(submit(db, fourth, 600_000).state).toBe('new');
      expect(submit(db, third, DAY).state).toBe('new');
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('checks the staff key and a one-time code and revokes already-open sessions and claims', () => {
    const db = openCases(':memory:');
    try {
      const time = 1_000_000;
      expect(otpCode(Buffer.from('12345678901234567890'), 1)).toBe('287082');
      const { key } = enroll(db, mod.name, mod.game_account);
      const sec = db.prepare('SELECT otp FROM staff').get().otp,
        code = otpCode(sec, Math.floor(time / 30000));
      expect(() => login(db, { name: mod.name, key: 'wrong', code }, time)).toThrow(
        'E_UNAUTHORIZED',
      );
      const token = login(db, { name: mod.name, key, code }, time);
      expect(identity(db, 'Bearer ' + token, time)).toEqual(mod);
      expect(() => login(db, { name: mod.name, key, code }, time)).toThrow('E_UNAUTHORIZED');
      const c = submit(db, make());
      transition(db, mod, c.id, 1, 'claim', '');
      disable(db, mod.name);
      expect(() => identity(db, 'Bearer ' + token, time)).toThrow('E_UNAUTHORIZED');
      expect(queue(db, other, 'new', 0)).toHaveLength(1);
    } finally {
      db.close();
    }
  });
  it('reassigns an upheld appeal after staff revocation without changing the decision time or granting early access', () => {
    const db = openCases(':memory:');
    try {
      enroll(db, mod.name, mod.game_account);
      const c = submit(db, make());
      transition(db, mod, c.id, 1, 'claim', '');
      transition(db, mod, c.id, 2, 'upheld', 'Evidence verified', 'mute24h', 1000);
      const original = pending(db);
      disable(db, mod.name);
      const row = queue(db, other, 'upheld', 0)[0];
      expect(row).toMatchObject({ id: c.id, owner: null, updated: 1000 });
      expect(() => details(db, other, c.id)).toThrow('E_FORBIDDEN');
      expect(() =>
        transition(db, { ...other, game_account: 'b' }, c.id, row.version, 'take-review', ''),
      ).toThrow('E_NOT_FOUND');
      transition(db, other, c.id, row.version, 'take-review', '');
      expect(pending(db)).toEqual(original);
      const review = details(db, other, c.id);
      expect(review.decision).toBe('Evidence verified');
      expect(review.events.some((e) => e.actor === mod.name && e.event === 'upheld')).toBe(true);
      transition(db, other, c.id, review.version, 'overturn', 'New evidence', 'none', 2000);
      expect(pending(db)[0]).toMatchObject({ id: c.id, measure: 'withdrawn' });
    } finally {
      db.close();
    }
  });
  it('keeps intake and staff surfaces separate and retains the case across a cold restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vd-staff-')),
      config = {
        file: join(dir, 'db'),
        socket: join(dir, 'game.sock'),
        port: 0,
        host: '127.0.0.1',
      };
    let svc = await start(config);
    const call = (path, data) =>
      new Promise((ok, fail) => {
        const q = request(
          {
            agent: false,
            socketPath: config.socket,
            path,
            method: 'POST',
            headers: { 'content-type': 'application/json' },
          },
          (res) => {
            let body = '';
            res.on('data', (chunk) => {
              body += chunk;
            });
            res.on('end', () => ok({ status: res.statusCode, body: JSON.parse(body) }));
          },
        );
        q.on('error', fail);
        q.end(JSON.stringify(data));
      });
    try {
      const input = make();
      const c = await call('/submit', input);
      expect(c.status).toBe(200);
      expect((await call('/queue', { reporter: 'a' })).status).toBe(404);
      const priv = await fetch('http://127.0.0.1:' + svc.port + '/queue', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{"state":"new","offset":0}',
      });
      expect(priv.status).toBe(401);
      await svc.close();
      svc = await start(config);
      expect((await call('/mine', { reporter: 'a', offset: 0 })).body.reports[0].id).toBe(
        c.body.id,
      );
    } finally {
      await svc.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
