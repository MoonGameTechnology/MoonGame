import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export type CreationRole = 'network' | 'solo' | 'corporation';

const ACCOUNT_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

/** Missing entries preserve existing eligibility. Invalid records fail closed. */
export function accountCreationRoles(directory = process.env.ACCOUNT_CREATION_ROLES_DIR) {
  return async (accountId: string, role: CreationRole): Promise<boolean | undefined> => {
    if (!directory) return undefined;
    if (!ACCOUNT_ID.test(accountId)) return false;
    try {
      const raw = await readFile(join(directory, accountId + '.json'), 'utf8');
      const decisions: unknown = JSON.parse(raw);
      if (!decisions || typeof decisions !== 'object' || Array.isArray(decisions) ||
          Object.entries(decisions).some(([key, value]) =>
            !['network', 'solo', 'corporation'].includes(key) || typeof value !== 'boolean')) return false;
      return (decisions as Partial<Record<CreationRole, boolean>>)[role];
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : false;
    }
  };
}
