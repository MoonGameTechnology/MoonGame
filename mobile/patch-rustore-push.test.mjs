import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it('binds tools:node on a clean player manifest and keeps the push patch idempotent', () => {
  const root = mkdtempSync(join(tmpdir(), 'averion-push-'));
  try {
    const main = join(root, 'android/app/src/main');
    const java = join(main, 'java/com/voiddominion/player');
    const manifest = join(main, 'AndroidManifest.xml');
    mkdirSync(java, { recursive: true });
    mkdirSync(join(root, 'android/gradle'));
    mkdirSync(join(root, 'native'));
    for (const file of [
      'patch-rustore-push.mjs',
      'distribution.json',
      'native/rustore-verification.xml',
      'native/AverionPushApp.java',
      'native/AverionPushPlugin.java',
      'native/AverionMessagingService.java',
    ]) {
      copyFileSync(new URL(file, import.meta.url), join(root, file));
    }
    writeFileSync(join(root, 'capacitor.config.json'), '{"appId":"com.voiddominion.player"}');
    writeFileSync(join(root, 'android/build.gradle'), 'allprojects {\n    repositories {}\n}');
    writeFileSync(join(root, 'android/app/build.gradle'), 'dependencies {}');
    writeFileSync(join(java, 'MainActivity.java'), 'super.onCreate(savedInstanceState);');
    writeFileSync(
      manifest,
      '<manifest xmlns:android="http://schemas.android.com/apk/res/android"><application></application></manifest>',
    );
    const patch = () => {
      execFileSync(process.execPath, ['patch-rustore-push.mjs'], {
        cwd: root,
        env: { RUSTORE_PUSH_PROJECT_ID: '' },
      });
      return readFileSync(manifest, 'utf8');
    };
    const first = patch();
    expect(first).toMatch(/<manifest\b[^>]*xmlns:tools="http:\/\/schemas.android.com\/tools"/);
    expect(first).toMatch(/<provider\b[^>]*RuStorePushClientInitProvider[^>]*tools:node="remove"/);
    expect(patch()).toBe(first);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
