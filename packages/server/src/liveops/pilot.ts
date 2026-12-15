import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { existsSync, mkdirSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { credentials, playerApi, staffApi } from './api';
import { PilotStore } from './store';

export async function pilot() {
  process.umask(0o077);
  const directory = join(homedir(), '.averion-liveops-pilot');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const signingPath = join(directory, 'pilot.key');
  const data = join(directory, 'pilot.db');
  if (!existsSync(signingPath) && !existsSync(data))
    writeFileSync(signingPath, randomBytes(32), { flag: 'wx' });
  const key = readFileSync(signingPath);
  if (key.length !== 32) throw Error('E_INVALID');
  const store = new PilotStore(data, key);
  const [, , command, match, subject, outcome] = process.argv;
  if (command === 'new' || command === 'join' || command === 'result') {
    if (!match || !subject) throw Error('E_INVALID');
    if (command === 'new')
      process.stdout.write(JSON.stringify(store.newMatch(match, subject)) + '\n');
    if (command === 'join') store.join(match, subject);
    if (command === 'result') store.result(match, subject, outcome ?? '');
    store.close();
    return;
  }
  if (command === 'freeze') {
    store.emergencyStop();
    store.close();
    process.stdout.write('LiveOps pilot frozen\n');
    return;
  }
  if (command) throw Error('E_INVALID');
  const keys = credentials();
  const host = '127.0.0.1';
  const staff = staffApi(store, keys, 'http://127.0.0.1:8461');
  const game = playerApi(store, keys, key);
  for (const [path, name, type] of [
    ['/', 'console.html', 'text/html'],
    ['/console.js', 'console.js', 'text/javascript'],
    ['/console.css', 'console.css', 'text/css'],
  ] as const) {
    const content = readFileSync('packages/server/src/liveops/' + name);
    staff.get(path, async (req, reply) => reply.type(type + '; charset=utf-8').send(content));
  }
  await staff.listen({ host, port: 8461 });
  await game.listen({ host, port: 8462 });
  const session = mkdtempSync(join(directory, 'session-'));
  for (const [token, access] of keys.staff) {
    writeFileSync(join(session, access.role), token);
    if (['publisher', 'security_owner'].includes(access.role))
      writeFileSync(join(session, access.role + '.confirm'), access.second);
  }
  for (const [token, id] of keys.game) writeFileSync(join(session, id), token);
  process.stdout.write(
    'Pilot http://127.0.0.1:8461 • player API http://127.0.0.1:8462\nLocal test credentials in ' +
      session +
      '\n',
  );
  process.on('exit', () => rmSync(session, { recursive: true, force: true }));
  const timer = setInterval(() => {
    try {
      store.tick();
    } catch {
      clearInterval(timer);
      process.stderr.write('E_PILOT_WORKER_STOPPED\n');
      store.emergencyStop();
    }
  }, 5000);
  const shutdown = async () => {
    clearInterval(timer);
    await Promise.all([staff.close(), game.close()]);
    store.close();
  };
  for (const signal of ['SIGINT', 'SIGTERM'])
    process.once(signal, () => {
      shutdown().catch(() => {
        process.exitCode = 1;
      });
    });
}
