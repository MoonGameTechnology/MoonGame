// The signer receives commitments only. No signing RPC or network client.
import { createHash, sign, verify } from 'node:crypto';

const hex = /^[0-9a-f]{64}$/;
const message = (entry) =>
  Buffer.from(
    'averion/history/v1\0' +
      JSON.stringify([entry.parent, entry.index, entry.at, entry.policy, entry.events]),
  );
const fingerprint = (entry) =>
  createHash('sha256').update(message(entry)).update(entry.signature).digest('hex');
const valid = (values) =>
  Array.isArray(values) &&
  values.length <= 100000 &&
  values.every((value) => typeof value === 'string' && hex.test(value));

export function replay(chain, publicKey) {
  if (publicKey.asymmetricKeyType !== 'ed25519' || !Array.isArray(chain) || !chain.length)
    throw Error('E_SEAL_MISSING');
  let parent = null;
  const events = new Set();
  for (const [index, row] of chain.entries()) {
    if (
      row.index !== index ||
      row.parent !== parent ||
      !hex.test(row.policy) ||
      row.policy !== chain[0].policy ||
      !Number.isSafeInteger(row.at) ||
      !valid(row.events) ||
      !/^[A-Za-z0-9+/]{86}==$/.test(row.signature) ||
      !verify(null, message(row), publicKey, Buffer.from(row.signature, 'base64'))
    )
      throw Error('E_SEAL_SIGNATURE');
    for (const value of row.events) {
      if (events.has(value)) throw Error('E_SEAL_DUPLICATE');
      events.add(value);
    }
    parent = fingerprint(row);
  }
  return { parent, events };
}

export function advance(chain, sample, privateKey, publicKey, init = false) {
  if (init !== (chain.length === 0)) throw Error('E_SEAL_BASELINE');
  if (privateKey.asymmetricKeyType !== 'ed25519' || publicKey.asymmetricKeyType !== 'ed25519')
    throw Error('E_SEAL_KEY');
  for (const key of ['balances', 'projections', 'privileges', 'admins'])
    if (sample[key] !== true) throw Error('E_SEAL_' + key.toUpperCase());
  if (!hex.test(sample.policy) || (!init && sample.policy !== chain[0].policy))
    throw Error('E_SEAL_POLICY');
  if (!valid(sample.events)) throw Error('E_SEAL_LIMIT');
  const current = new Set(sample.events);
  if (current.size !== sample.events.length) throw Error('E_SEAL_DUPLICATE');
  const prior = init ? { parent: null, events: new Set() } : replay(chain, publicKey);
  for (const digest of prior.events)
    if (!current.delete(digest)) throw Error('E_SEAL_MISSING_EVENT');
  if (!init && current.size === 0) return chain;
  const row = {
    parent: prior.parent,
    index: chain.length,
    at: Date.now(),
    policy: sample.policy,
    events: [...current],
  };
  const data = message(row);
  const signature = sign(null, data, privateKey);
  if (!verify(null, data, publicKey, signature)) throw Error('E_SEAL_KEY');
  return [...chain, { ...row, signature: signature.toString('base64') }];
}
