import { test } from 'vitest';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { advance, replay } from './seal.mjs';

const key = generateKeyPairSync('ed25519');
const a = 'a'.repeat(64),
  b = 'b'.repeat(64);
const input = {
  policy: a,
  projections: true,
  admins: true,
  balances: true,
  privileges: true,
  events: [a],
};
const next = (prior, sample = input) => advance(prior, sample, key.privateKey, key.publicKey);

test('bootstrap is explicit, repeated samples are idempotent and commits can arrive out of sequence', () => {
  assert.throws(() => next([]));
  const first = advance([], input, key.privateKey, key.publicKey, true);
  assert.throws(() => advance(first, input, key.privateKey, key.publicKey, true));
  assert.deepEqual(next(first), first);
  const second = next(first, { ...input, events: [b, a] });
  assert.equal(second.length, 2);
  assert.equal(replay(second, key.publicKey).events.size, 2);
  assert.throws(() => next(second));
  assert.throws(() => next(second, { ...input, events: [b, b] }));
  assert.throws(() => next(first, { ...input, policy: b }));
  assert.throws(() => replay([...second].reverse(), key.publicKey));
  assert.throws(() => replay(second, generateKeyPairSync('ed25519').publicKey));
  second[1].events = [a];
  assert.throws(() => replay(second, key.publicKey));
});
test('never signs a bad projection, unbalanced account, permission drift or an unresolved admin operation', () => {
  for (const name of ['projections', 'balances', 'privileges', 'admins'])
    assert.throws(() =>
      advance([], { ...input, [name]: false }, key.privateKey, key.publicKey, true),
    );
});
