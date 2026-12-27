import { createPrivateKey, createPublicKey, randomUUID } from 'node:crypto';
import {
  readFileSync,
  openSync,
  closeSync,
  writeFileSync,
  renameSync,
  fsyncSync,
  statSync,
  existsSync,
} from 'node:fs';
import { join } from 'node:path';
import { advance } from './seal.mjs';

function read(path) {
  if (statSync(path).size > 32 * 1024 * 1024) throw Error('E_SEAL_LIMIT');
  return JSON.parse(readFileSync(path, 'utf8'));
}

function run() {
  const file = join(process.env.STATE_DIRECTORY, 'history.json');
  const credential = (name) => readFileSync(join(process.env.CREDENTIALS_DIRECTORY, name));
  const key = createPrivateKey(credential('signing'));
  const pub = createPublicKey(credential('verifier'));
  const input = read('/run/averion-input/events.json');
  if (!Number.isSafeInteger(input.at) || Math.abs(Date.now() - input.at) > 60000)
    throw Error('E_SEAL_STALE');
  const init = readFileSync('/run/averion-input/bootstrap', 'utf8').trim() === 'initial';
  const past = init && !existsSync(file) ? [] : read(file);
  const next = advance(past, input, key, pub, init);
  if (next !== past) {
    const tmp = join(process.env.STATE_DIRECTORY, randomUUID());
    const fd = openSync(tmp, 'wx', 0o600);
    try {
      writeFileSync(fd, JSON.stringify(next));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, file);
    const dir = openSync(process.env.STATE_DIRECTORY, 'r');
    try {
      fsyncSync(dir);
    } finally {
      closeSync(dir);
    }
    console.log('History verified and signed', next.length, input.events.length);
  }
}

try {
  run();
} catch (error) {
  console.error(/^E_SEAL_[A-Z_]+$/.test(error?.message) ? error.message : 'E_SEAL_IO');
  process.exitCode = 1;
}
