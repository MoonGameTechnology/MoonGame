import { createPublicKey } from 'node:crypto';
import { readFileSync, statSync, writeFileSync, renameSync } from 'node:fs';
import { approval } from './verify.mjs';

function read(path) {
  if (statSync(path).size > 32 * 1024 * 1024) throw Error('E_ASSET_SIZE');
  return JSON.parse(readFileSync(path, 'utf8'));
}

try {
  const key = createPublicKey(readFileSync('/etc/averion-witness/public.pem'));
  const sample = read('/run/averion-witness/events.json');
  const digest = approval(read('/var/lib/averion-witness/history.json'), sample, key);
  const target = '/run/averion-asset-verifier/decision';
  writeFileSync(target + '.tmp', [digest, sample.policy, sample.at].join(' ') + '\n', {
    mode: 0o600,
  });
  renameSync(target + '.tmp', target);
} catch {
  console.error('E_ASSET_CHECKPOINT');
  process.exitCode = 1;
}
