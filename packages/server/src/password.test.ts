import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword, passwordNeedsRehash, PasswordWorkQueue, PasswordWorkBusy, type ScryptParams } from './password';

// Cheap parameters for tests — the FORMAT and the verify logic are what's under test,
// not the production cost (which one dedicated case below pins).
const FAST: ScryptParams = { N: 2 ** 12, r: 8, p: 1 };

describe('SE-1.x · password hashing', () => {
  it('round-trips: a hashed password verifies, a wrong one does not', async () => {
    const stored = await hashPassword('correct horse battery', FAST);
    expect(await verifyPassword('correct horse battery', stored)).toBe(true);
    expect(await verifyPassword('correct horse battery!', stored)).toBe(false);
    expect(await verifyPassword('', stored)).toBe(false);
  });

  it('salts: hashing the same password twice yields different records (both verify)', async () => {
    const a = await hashPassword('same password', FAST);
    const b = await hashPassword('same password', FAST);
    expect(a).not.toBe(b);
    expect(await verifyPassword('same password', a)).toBe(true);
    expect(await verifyPassword('same password', b)).toBe(true);
  });

  it('embeds its parameters: verification re-derives with the STORED cost', async () => {
    const stored = await hashPassword('upgradable', FAST);
    const [scheme, n, r, p, salt, key] = stored.split('$');
    expect(scheme).toBe('scrypt');
    expect(Number(n)).toBe(FAST.N);
    expect(Number(r)).toBe(FAST.r);
    expect(Number(p)).toBe(FAST.p);
    expect(salt!.length).toBeGreaterThan(0);
    expect(Buffer.from(key!, 'base64url')).toHaveLength(32);
  });

  it('is fail-secure on malformed or hostile stored values (false, never a throw)', async () => {
    for (const bad of [
      '', // empty
      'plaintext', // no structure
      'bcrypt$10$abc$def', // unknown scheme
      'scrypt$notanumber$8$1$c2FsdA$a2V5', // NaN params
      'scrypt$4096$8$1$$a2V5', // empty salt
      'scrypt$4096$8$1$c2FsdA$', // empty key
      'scrypt$1073741824$8$1$c2FsdA$a2V5', // absurd N → would exceed the memory cap
      'scrypt$4096$8$1$c2FsdA', // missing field
    ]) {
      expect(await verifyPassword('whatever', bad)).toBe(false);
    }
  });

  it('uses Argon2id with a fresh salt and fixed production cost', async () => {
    const stored = await hashPassword('production cost check');
    expect(stored.startsWith('$argon2id$v=19$m=32768,t=3,p=1$')).toBe(true);
    expect(await hashPassword('production cost check')).not.toBe(stored);
    expect(passwordNeedsRehash(stored)).toBe(false);
    expect(await verifyPassword('wrong', stored)).toBe(false);
    expect(await verifyPassword('production cost check', stored.replace('32768', '999999'))).toBe(false);
    expect(await verifyPassword('production cost check', stored)).toBe(true);
  });

  it('migrates every scrypt profile', () => {
    expect(passwordNeedsRehash('scrypt$32768$8$1$salt$key')).toBe(true);
    expect(passwordNeedsRehash('scrypt$32768$8$3$salt$key')).toBe(true);
    expect(passwordNeedsRehash('scrypt$65536$8$2$salt$key')).toBe(true);
    expect(passwordNeedsRehash('scrypt$131072$8$1$salt$key')).toBe(true);
  });

  it('bounds active and waiting password work and releases capacity after failures', async () => {
    const queue = new PasswordWorkQueue(2, 2);
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let active = 0;
    let peak = 0;
    const work = () => queue.run(async () => {
      active += 1;
      peak = Math.max(peak, active);
      await held;
      active -= 1;
    });
    const admitted = [work(), work(), work(), work()];
    try {
      await expect(work()).rejects.toBeInstanceOf(PasswordWorkBusy);
      expect(active).toBe(2);
    } finally {
      release();
      await Promise.all(admitted);
    }
    expect(peak).toBe(2);
    await expect(queue.run(async () => { throw new Error('fixture'); })).rejects.toThrow('fixture');
    await expect(queue.run(async () => 'recovered')).resolves.toBe('recovered');
  });
});
