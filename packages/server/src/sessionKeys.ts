import { createPrivateKey, createPublicKey } from 'node:crypto';
import { readFileSync } from 'node:fs';

/** Both sides pin Ed25519. The game has no signing path for session/reset JWTs. */
export function sessionKeys(env: NodeJS.ProcessEnv) {
  const dir = env.AUTH_KEYS_DIR;
  const remote = env.AUTH_MODE === 'gateway';
  const issuer = env.AUTH_MODE === 'issuer';
  if (!remote && !issuer) {
    if (env.AUTH_MODE || dir) throw Error('E_AUTH_MODE');
    return undefined;
  }
  if (!dir || !env.AUTH_JWT_SECRET || env.AUTH_JWT_SECRET.length < 32) throw Error('E_AUTH_CONFIG');
  const pem = readFileSync(dir + '/session.pub', 'utf8');
  if (!pem.startsWith('-----BEGIN PUBLIC KEY-----')) throw Error('E_AUTH_KEY');
  const key = createPublicKey(pem);
  const signing = issuer ? createPrivateKey(readFileSync(dir + '/session.pem')) : undefined;
  if (key.asymmetricKeyType !== 'ed25519' || (signing && !key.equals(createPublicKey(signing))))
    throw Error('E_AUTH_KEY');
  return { key, signing };
}
