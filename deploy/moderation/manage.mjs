import { openCases } from './cases.mjs';
import { enroll, disable, staffName } from './identity.mjs';

const [command, name, ownGameAccount] = process.argv.slice(2);
if (!staffName(name) || !['enroll', 'disable'].includes(command))
  throw Error('Usage: enroll STAFF GAME_ACCOUNT_ID | disable STAFF');
process.umask(0o077);
const db = openCases('/app/report-data/cases.sqlite');
try {
  if (command === 'disable') disable(db, name);
  else {
    if (!process.stdout.isTTY) throw Error('E_INTERACTIVE_ENROLLMENT');
    const { key, secret } = enroll(db, name, ownGameAccount);
    console.log('Personal access key:', key);
    console.log(
      'Authenticator setup:',
      `otpauth://totp/VoidDominion:${encodeURIComponent(name)}?issuer=VoidDominion&secret=${secret}`,
    );
  }
} finally {
  db.close();
}
