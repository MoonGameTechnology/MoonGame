import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const deploy = fileURLToPath(new URL('.', import.meta.url));
const composeAvailable = spawnSync('docker', ['compose', 'version'], {
  stdio: 'ignore',
  timeout: 30_000,
}).status === 0;
const bootstrapCapabilities = ['CHOWN', 'DAC_OVERRIDE', 'FOWNER', 'SETGID', 'SETUID'];

describe.skipIf(!composeAvailable)('PostgreSQL container privileges', () => {
  it('grants both database services only the entrypoint capabilities', () => {
    const { services } = JSON.parse(execFileSync('docker', [
      'compose',
      '-f', 'docker-compose.yml',
      '-f', 'docker-compose.corporations.yml',
      'config', '--no-interpolate', '--format', 'json',
    ], { cwd: deploy, encoding: 'utf8', timeout: 30_000 }));

    for (const service of [services.postgres, services['corporations-db']]) {
      expect(service.cap_drop).toEqual(['ALL']);
      expect([...service.cap_add].sort()).toEqual(bootstrapCapabilities);
      expect(service.security_opt).toContain('no-new-privileges:true');
    }
  });
});
