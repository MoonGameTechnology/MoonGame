// Local synthetic exercise only. No imports from the production server entry point.
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

mkdirSync('packages/server/dist', { recursive: true });
const directory = mkdtempSync('packages/server/dist/pilot-');
const outfile = join(directory, 'run.cjs');
try {
  await build({
    entryPoints: ['packages/server/src/liveops/pilot.ts'],
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    outfile,
    external: ['fastify', '@fastify/rate-limit', 'pg', 'ws', 'web-push', 'nodemailer'],
  });
  await createRequire(import.meta.url)(resolve(outfile)).pilot();
} finally {
  rmSync(directory, { force: true, recursive: true });
}
