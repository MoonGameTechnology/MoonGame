import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { configFromEnv } from './serverConfig';
import { credentialRef } from './credentialStore';
import { sessionFingerprint } from './authApi';

const dirs: string[] = [];
function keys() {
  const dir = mkdtempSync(join(tmpdir(), 'auth-keys-'));
  dirs.push(dir);
  const pair = generateKeyPairSync('ed25519');
  writeFileSync(join(dir, 'session.pub'), pair.publicKey.export({ type: 'spki', format: 'pem' }));
  writeFileSync(join(dir, 'session.pem'), pair.privateKey.export({ type: 'pkcs8', format: 'pem' }));
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it('pins the session issuer and separates the game join key from login and recovery', async () => {
  const env = { AUTH_JWT_SECRET: 's'.repeat(48), AUTH_KEYS_DIR: keys() };
  const issuer = configFromEnv({ ...env, AUTH_MODE: 'issuer' });
  rmSync(join(env.AUTH_KEYS_DIR, 'session.pem'));
  const game = configFromEnv({ ...env, AUTH_MODE: 'gateway', AUTH_JWT_SECRET: 'g'.repeat(48) });
  expect(game.signSession).toBeUndefined();
  expect(game.signReset).toBeUndefined();
  const token = await issuer.signSession!('a', 'Pilot', 'stamp');
  expect((await game.verifySession!(token)).ok).toBe(true);
  const reset = await issuer.signReset!('a', 'stamp');
  expect((await game.verifySession!(reset)).ok).toBe(false);
  expect(await issuer.verifyReset!(reset)).toMatchObject({ accountId: 'a' });
  const old = configFromEnv({ AUTH_JWT_SECRET: 'g'.repeat(48) });
  expect((await game.verifySession!(await old.signSession!('a', 'Pilot', 'stamp'))).ok).toBe(false);
  const other = configFromEnv({ ...env, AUTH_MODE: 'gateway', AUTH_KEYS_DIR: keys() });
  expect((await other.verifySession!(token)).ok).toBe(false);
  expect(() => configFromEnv({ ...env, AUTH_MODE: 'issuer' })).toThrow();
  expect(() => configFromEnv({ ...env, AUTH_MODE: 'invalid' })).toThrow();
});

it('the two stores agree on freshness after logout and after password changes', () => {
  for (const sessionNonce of ['', 'logged-out']) {
    const raw = { passHash: 'synthetic', sessionNonce, vaulted: true as const };
    const game = { passHash: credentialRef(raw.passHash), sessionNonce };
    expect(sessionFingerprint(game)).toBe(sessionFingerprint(raw));
    expect(sessionFingerprint(game)).not.toBe(sessionFingerprint({ ...raw, passHash: 'changed' }));
    expect(sessionFingerprint(game)).not.toBe(sessionFingerprint({ ...raw, sessionNonce: 'new' }));
  }
});
