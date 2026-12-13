import type { Identity } from './matchApi';
import { accountCreationRoles } from './accountCreationRoles';

/** Production provisioning belongs to explicitly named account IDs, not display names.
 * A deleted account's name can never transfer this authority to its next owner. */
export function matchCreationAccess(
  env: Record<string, string | undefined>,
  useRoles = true,
): ((identity: Identity) => boolean | Promise<boolean>) | undefined {
  const directory = useRoles ? env.ACCOUNT_CREATION_ROLES_DIR : undefined;
  const production = env.PROD === '1' || env.PROD === 'true';
  if (!production && !env.MATCH_CREATOR_ACCOUNT_IDS && !directory) return undefined;
  const allowed = new Set((env.MATCH_CREATOR_ACCOUNT_IDS ?? '').split(',').map(id => id.trim()).filter(Boolean));
  if (!directory) return identity => allowed.has(identity.accountId);
  const readRole = accountCreationRoles(directory);
  return async identity => (await readRole(identity.accountId, 'network')) ??
    (allowed.has(identity.accountId) || (!production && !env.MATCH_CREATOR_ACCOUNT_IDS));
}
