// Explicit, one-time, offline key provisioning. Never rotate on startup.
import { generateKeyPairSync } from 'node:crypto';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
const dir = '/etc/averion-witness';
mkdirSync(dir, { mode: 0o700 });
const key = generateKeyPairSync('ed25519');
const options = { mode: 0o600, flag: 'wx' };
writeFileSync(
  dir + '/signing.pem',
  key.privateKey.export({ format: 'pem', type: 'pkcs8' }),
  options,
);
writeFileSync(dir + '/public.pem', key.publicKey.export({ format: 'pem', type: 'spki' }), options);
writeFileSync(dir + '/bootstrap', 'initial\n', { ...options, mode: 0o444 });
chmodSync(dir + '/bootstrap', 0o444);
