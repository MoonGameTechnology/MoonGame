import edition from '../../protocol/src/registrationTerms.json';
import type { UserRecord, UserStore } from './store/types';

// Installed playtest APKs display and submit the last edition under the former name.
const previousPlaytestEdition = {
  revision: '1.0',
  sha256: '22025c1259698346f208efd4baee16f163e7afca88d0b9b70879572f55ca6889',
};

export function publicRegistrationTerms(): { registrationTerms?: string } {
  return process.env.PUBLIC_RELEASE === '1' ? { registrationTerms: edition.sha256 } : {};
}

export function registrationReceipt(value: unknown, now: number): UserRecord['termsAcceptance'] | false {
  const playtest = !publicRegistrationTerms().registrationTerms;
  if (value === undefined && playtest) return undefined;
  const accepted = playtest && value === previousPlaytestEdition.sha256 ? previousPlaytestEdition : edition;
  if (value !== accepted.sha256) return false;
  return { ...accepted, acceptedAt: new Date(now).toISOString() };
}

export async function createRegisteredUser(users: UserStore, login: string, passHash: string,
  email: string | undefined, receipt: UserRecord['termsAcceptance'], portrait?: number, vkId?: string) {
  const create = (address?: string) => users.createUser(login, passHash, address, receipt,
    portrait === undefined && !vkId ? undefined : { portrait, vkId });
  const created = await create(email);
  // A recovery-address collision must neither disclose its owner nor drop the receipt.
  return !created.ok && created.code === 'E_EMAIL_TAKEN'
    ? create() : created;
}
