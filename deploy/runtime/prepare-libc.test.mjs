import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { LIBC, stageLibc } from './prepare-libc.mjs';

let work;
let archive;
const pin = { package: 'libc6', version: '2.41-12+deb13u5', architecture: 'amd64' };

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'void-libc-test-'));
  const pkg = join(work, 'package');
  mkdirSync(join(pkg, 'DEBIAN'), { recursive: true });
  mkdirSync(join(pkg, 'usr/lib/x86_64-linux-gnu'), { recursive: true });
  writeFileSync(
    join(pkg, 'DEBIAN/control'),
    [
      'Package: libc6',
      'Version: 2.41-12+deb13u5',
      'Architecture: amd64',
      'Maintainer: Test <test@example.invalid>',
      'Description: inert test fixture',
      '',
    ].join('\n'),
  );
  // Package maintainer scripts must never run or end up in the runtime layer.
  writeFileSync(join(pkg, 'DEBIAN/postinst'), '#!/bin/sh\nexit 99\n', { mode: 0o755 });
  writeFileSync(join(pkg, 'usr/lib/x86_64-linux-gnu/libc.so.6'), 'patched fixture');
  writeFileSync(join(pkg, 'DEBIAN/md5sums'), 'fixture checksum inventory\n');
  archive = join(work, 'libc6.deb');
  execFileSync('dpkg-deb', ['--build', pkg, archive], { stdio: 'pipe' });
});

afterEach(() => rmSync(work, { recursive: true, force: true }));

it('stages the library and replaces the base inventory entry without maintainer scripts', () => {
  const output = join(work, 'runtime');
  stageLibc(archive, output, pin);
  expect(readFileSync(join(output, 'usr/lib/x86_64-linux-gnu/libc.so.6'), 'utf8')).toBe(
    'patched fixture',
  );
  const status = readFileSync(join(output, 'var/lib/dpkg/status.d/libc6'), 'utf8');
  expect(status).toContain('Version: 2.41-12+deb13u5');
  expect(status).toContain('Status: install ok installed');
  expect(readFileSync(join(output, 'var/lib/dpkg/status.d/libc6.md5sums'), 'utf8')).toBe(
    'fixture checksum inventory\n',
  );
  expect(existsSync(join(output, 'DEBIAN'))).toBe(false);
});

it.each(['package', 'version', 'architecture'])(
  'rejects a mismatched %s before installing any files',
  (field) => {
    const wrong = { package: 'libc-bin', version: '2.41-12+deb13u4', architecture: 'arm64' };
    const output = join(work, 'runtime');
    expect(() => stageLibc(archive, output, { ...pin, [field]: wrong[field] })).toThrow();
    expect(existsSync(output)).toBe(false);
  },
);

it('refuses to stage over an existing output', () => {
  const output = join(work, 'runtime');
  mkdirSync(output);
  expect(() => stageLibc(archive, output, pin)).toThrow();
  expect(existsSync(join(output, 'var'))).toBe(false);
});

it('pins the Debian revision that fixes the base image findings', () => {
  expect(LIBC.package).toBe('libc6');
  execFileSync('dpkg', ['--compare-versions', LIBC.version, 'ge', '2.41-12+deb13u5']);
});
