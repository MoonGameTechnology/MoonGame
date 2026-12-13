import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { accountCreationRoles } from './accountCreationRoles';
import { matchCreationAccess } from './matchCreationAccess';

it('reads fresh account-specific decisions and fails closed on malformed data', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'account-creation-roles-'));
  const accountId = '93ee7e31-9aba-4490-b89b-ba21847bf8ca';
  const file = join(dir, accountId + '.json');
  const read = accountCreationRoles(dir);
  const canCreate = matchCreationAccess({
    PROD: '1',
    MATCH_CREATOR_ACCOUNT_IDS: accountId,
    ACCOUNT_CREATION_ROLES_DIR: dir,
  })!;
  const identity = { accountId, login: 'Pilot' };
  try {
    expect(await canCreate(identity)).toBe(true);
    await writeFile(file, JSON.stringify({ network: false, solo: true }));
    expect(await canCreate(identity)).toBe(false);
    expect(await read(accountId, 'solo')).toBe(true);
    expect(await read(accountId, 'corporation')).toBeUndefined();
    expect(await read('../outside', 'network')).toBe(false);
    expect(await read('93ee7e31-9aba-4490-b89b-ba21847bf8cb', 'solo')).toBeUndefined();
    await writeFile(file, JSON.stringify({ network: 'true' }));
    expect(await canCreate(identity)).toBe(false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
