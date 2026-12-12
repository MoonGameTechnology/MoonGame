import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const filter = fileURLToPath(new URL('./trufflehog-report.jq', import.meta.url));
const available = spawnSync('jq', ['--version']).status === 0;
if (process.env.CI && !available) throw new Error('TruffleHog report tests require jq in CI');

function sanitize(input) {
  return spawnSync('jq', ['-Mc', '-f', filter], { input, encoding: 'utf8' });
}

describe.skipIf(!available)('TruffleHog artifact', () => {
  it('keeps scan counts and removes all fields that can carry credential material', () => {
    const report = [
      { DetectorName: 'Postgres', Verified: true, Raw: 'fixture-secret',
        RawV2: 'fixture-secret-v2', Redacted: 'part-of-secret',
        ExtraData: { result: 'provider-response' }, SourceMetadata: { email: 'fixture@example.test' } },
      { DetectorName: 'Box', Verified: false, StructuredData: { raw: 'other-fixture' } },
    ];
    const result = sanitize(report.map((entry) => JSON.stringify(entry)).join('\n'));
    expect(result.status).toBe(0);
    expect(result.stdout.trim().split('\n').map((line) => JSON.parse(line))).toEqual([
      { DetectorName: 'Postgres', Verified: true },
      { DetectorName: 'Box', Verified: false },
    ]);
  });

  it('fails on malformed scanner output and accepts an empty successful scan', () => {
    expect(sanitize('{"Raw":"test"').status).not.toBe(0);
    expect(sanitize('{"Raw":"test"}').status).not.toBe(0);
    expect(sanitize('').status).toBe(0);
    expect(sanitize('').stdout).toBe('');
  });
});
