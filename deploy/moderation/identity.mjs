import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { refuse, transaction } from './cases.mjs';

const digest = (text) => createHash('sha256').update(text).digest('hex');
export function base32(bytes) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0,
    value = 0,
    result = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      result += alphabet[(value >>> bits) & 31];
    }
  }
  return result + (bits ? alphabet[(value << (5 - bits)) & 31] : '');
}
export function otpCode(secret, step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', secret).update(counter).digest();
  const n = mac.readUInt32BE(mac[mac.length - 1] & 15) & 0x7fffffff;
  return String(n % 1_000_000).padStart(6, '0');
}
export const staffName = (s) => typeof s === 'string' && /^[a-zA-Z0-9_-]{1,48}$/.test(s);
export function enroll(db, name, account) {
  if (!staffName(name) || typeof account !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(account))
    throw Error('E_BAD_STAFF');
  const key = randomBytes(32).toString('base64url'),
    secret = randomBytes(20);
  db.prepare('INSERT INTO staff(name,game_account,keyhash,otp) VALUES(?,?,?,?)').run(
    name,
    account,
    digest(key),
    secret,
  );
  return { key, secret: base32(secret) };
}
export function login(db, input, now = Date.now()) {
  const { name, key, code } = input;
  if (
    !staffName(name) ||
    typeof key !== 'string' ||
    key.length > 128 ||
    typeof code !== 'string' ||
    !/^\d{6}$/.test(code)
  )
    refuse(401, 'E_UNAUTHORIZED');
  return transaction(db, () => {
    const staff = db.prepare('SELECT * FROM staff WHERE name=? AND active=1').get(name);
    if (!staff || !timingSafeEqual(Buffer.from(digest(key)), Buffer.from(staff.keyhash)))
      refuse(401, 'E_UNAUTHORIZED');
    const step = Math.floor(now / 30_000);
    const used = [step, step - 1, step + 1].find(
      (s) =>
        s >= 0 &&
        s > staff.last_step &&
        timingSafeEqual(Buffer.from(otpCode(staff.otp, s)), Buffer.from(code)),
    );
    if (used === undefined) refuse(401, 'E_UNAUTHORIZED');
    db.prepare('UPDATE staff SET last_step=? WHERE name=?').run(used, name);
    const token = randomBytes(32).toString('base64url');
    db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(digest(token), name, now + 15 * 60_000);
    return token;
  });
}
export function identity(db, header, now = Date.now()) {
  if (typeof header !== 'string' || !/^Bearer [\w-]{43}$/.test(header))
    refuse(401, 'E_UNAUTHORIZED');
  return (
    db
      .prepare(
        'SELECT s.name,s.game_account FROM sessions t JOIN staff s ON s.name=t.staff WHERE t.hash=? AND t.expires>? AND s.active=1',
      )
      .get(digest(header.slice(7)), now) ?? refuse(401, 'E_UNAUTHORIZED')
  );
}
export function logout(db, header) {
  db.prepare('DELETE FROM sessions WHERE hash=?').run(digest(header.slice(7)));
}
export function disable(db, name) {
  transaction(db, () => {
    const assigned = db
      .prepare("SELECT id FROM cases WHERE state IN ('review','upheld') AND owner=?")
      .all(name);
    const at = Date.now();
    for (const row of assigned)
      db.prepare('INSERT INTO events(case_id,actor,event,at) VALUES(?,?,?,?)').run(
        row.id,
        name,
        'revoked',
        at,
      );
    db.prepare(
      "UPDATE cases SET state='new',owner=NULL,version=version+1,updated=? WHERE state='review' AND owner=?",
    ).run(at, name);
    // Keep the decision timestamp and delivery state when relinquishing a closed case.
    db.prepare(
      "UPDATE cases SET owner=NULL,version=version+1 WHERE state='upheld' AND owner=?",
    ).run(name);
    db.prepare('UPDATE staff SET active=0 WHERE name=?').run(name);
    db.prepare('DELETE FROM sessions WHERE staff=?').run(name);
  });
}
