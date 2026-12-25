import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

import { createRequire } from 'node:module';

// Native N-API binding stays alongside the server bundle, including on Node 22.
const argon = createRequire(import.meta.url)('@node-rs/argon2') as typeof import('@node-rs/argon2');
const profile = { memoryCost: 32768, timeCost: 3, parallelism: 1, outputLen: 32 } as const;
// Accept only parameters issued here. Never allocate from arbitrary PHC metadata.
const encoded = /^\$argon2id\$v=19\$m=32768,t=3,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/;

/** Legacy profile. Explicit overrides are used only by fixtures. */
export interface ScryptParams {
  N: number;
  r: number;
  p: number;
}


const SALT_BYTES = 16;
const KEY_BYTES = 32;
/** node's default scrypt maxmem (32 MiB) is EXACTLY the requirement of N=2^15·r=8 —
 *  give explicit headroom so the derivation never trips the limit. */
const MAX_MEM = 128 * 1024 * 1024;

export class PasswordWorkBusy extends Error {
  constructor() { super('E_AUTH_BUSY'); }
}

/** One process-wide budget across registration, verification, reset and rehash.
 * One active KDF caps memory; sixteen waiting requests bound retained work even
 * when an attacker distributes requests across many addresses. */
export class PasswordWorkQueue {
  private active = 0;
  private readonly waiting: Array<() => void> = [];
  constructor(readonly concurrency = 1, readonly maxWaiting = 16, readonly gapMs = 0) {}

  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.active >= this.concurrency) {
      if (this.waiting.length >= this.maxWaiting) throw new PasswordWorkBusy();
      await new Promise<void>((resolve) => { this.waiting.push(resolve); });
    } else this.active += 1;
    try {
      return await work();
    } finally {
      const next = this.waiting.shift();
      if (next && this.gapMs) setTimeout(next, this.gapMs); // keep the slot reserved during cooldown
      else if (next) next();
      else this.active -= 1;
    }
  }
}

/** Exported for deterministic overload tests; production always shares this instance. */
// Leave CPU time for simulation ticks during sustained bursts on a shared core.
export const passwordWork = new PasswordWorkQueue(1, 16, 30);

function derive(password: string, salt: Buffer, params: ScryptParams): Promise<Buffer> {
  return passwordWork.run(() => new Promise((resolve, reject) => {
    scrypt(
      password,
      salt,
      KEY_BYTES,
      { N: params.N, r: params.r, p: params.p, maxmem: MAX_MEM },
      (err, key) => (err ? reject(err) : resolve(key)),
    );
  }));
}

/** All successful legacy logins migrate to Argon2id in production.
 * The target override is only the existing cheap-test parameter seam. */
export function passwordNeedsRehash(stored: string, target?: ScryptParams): boolean {
  const [scheme, n, r, p] = stored.split('$');
  if (scheme !== 'scrypt') return false;
  if (!target) return true;
  const memory = Number(n) * Number(r);
  const work = memory * Number(p);
  return memory < target.N * target.r || work < target.N * target.r * target.p;
}

/** Hash a password for storage. `params` is injectable for fast tests only —
 *  production callers use the default cost. */
export async function hashPassword(
  password: string,
  params?: ScryptParams,
): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  if (!params) {
    return passwordWork.run(() => argon.hash(password, {
      ...profile, algorithm: 2 /* Argon2id */, salt,
    }));
  }
  const key = await derive(password, salt, params);
  return [
    'scrypt',
    String(params.N),
    String(params.r),
    String(params.p),
    salt.toString('base64url'),
    key.toString('base64url'),
  ].join('$');
}

/** Verify a password against a stored hash. Fail-secure: ANY malformed/unsupported
 *  stored value verifies false; resource saturation throws the separate stable
 *  PasswordWorkBusy signal (never misreported as a wrong password). */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  try {
    if (encoded.test(stored)) {
      return await passwordWork.run(() => argon.verify(stored, password));
    }
    const [scheme, nS, rS, pS, saltS, keyS] = stored.split('$');
    if (scheme !== 'scrypt' || !nS || !rS || !pS || !saltS || !keyS) return false;
    const params: ScryptParams = { N: Number(nS), r: Number(rS), p: Number(pS) };
    if (
      !Number.isInteger(params.N) ||
      !Number.isInteger(params.r) ||
      !Number.isInteger(params.p) ||
      params.N < 2 ||
      params.r < 1 ||
      params.p < 1 || params.p > 10 ||
      128 * params.N * params.r > MAX_MEM // reject a stored record we can't derive safely
    ) {
      return false;
    }
    const salt = Buffer.from(saltS, 'base64url');
    const expected = Buffer.from(keyS, 'base64url');
    if (salt.length === 0 || expected.length !== KEY_BYTES) return false;
    const actual = await derive(password, salt, params);
    return timingSafeEqual(actual, expected);
  } catch (error) {
    if (error instanceof PasswordWorkBusy) throw error;
    return false;
  }
}

/** Unknown logins still pay the current derivation cost. */
export function decoyHash(params?: ScryptParams): Promise<string> {
  return hashPassword(randomBytes(9).toString('base64url'), params);
}
