import edition from '../../protocol/src/registrationTerms.json';
import type { UserRecord, UserStore } from './store/types';

export function publicRegistrationTerms(): { registrationTerms?: string } {
  return process.env.PUBLIC_RELEASE === '1' ? { registrationTerms: edition.sha256 } : {};
}

export function registrationReceipt(value: unknown, now: number): UserRecord['termsAcceptance'] | false {
  if (value === undefined && !publicRegistrationTerms().registrationTerms) return undefined;
  if (value !== edition.sha256) return false;
  return { revision: edition.revision, sha256: edition.sha256, acceptedAt: new Date(now).toISOString() };
}

export async function createRegisteredUser(users: UserStore, login: string, passHash: string,
  email: string | undefined, receipt: UserRecord['termsAcceptance']) {
  const created = await users.createUser(login, passHash, email, receipt);
  // A recovery-address collision must neither disclose its owner nor drop the receipt.
  return !created.ok && created.code === 'E_EMAIL_TAKEN'
    ? users.createUser(login, passHash, undefined, receipt) : created;
}
