import { test, expect } from 'vitest';
import { generateKeyPairSync, createHash } from 'node:crypto';
import { advance } from '../seal.mjs';
import { approval } from './verify.mjs';

test('admission requires the entire signed event set, the pinned policy and a fresh healthy sample', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const at = Date.now();
  const a = 'a'.repeat(64),
    b = 'b'.repeat(64);
  const input = {
    at,
    policy: a,
    projections: true,
    balances: true,
    admins: true,
    privileges: true,
    events: [b, a],
  };
  const chain = advance([], input, privateKey, publicKey, true);
  expect(approval(chain, input, publicKey, at)).toBe(
    createHash('sha256')
      .update(b + ',' + a)
      .digest('hex'),
  );
  for (const change of [
    { at: at - 70000 },
    { at: at + 70000 },
    { policy: b },
    { balances: false },
    { events: [a] },
    { events: [a, a] },
    { events: [a, b, 'c'.repeat(64)] },
  ])
    expect(() => approval(chain, { ...input, ...change }, publicKey, at)).toThrow();
  expect(() => approval(chain, input, generateKeyPairSync('ed25519').publicKey, at)).toThrow();
  chain[0].events.reverse();
  expect(() => approval(chain, input, publicKey, at)).toThrow();
});
