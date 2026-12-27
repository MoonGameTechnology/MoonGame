// The attestor has the pinned public key only. Signer input, SQL results and
// the game cannot select a key, a recipient or an exception to the grant rules.
import { createHash } from 'node:crypto';
import { replay } from '../seal.mjs';

export function approval(chain, report, key, now = Date.now()) {
  const { events } = replay(chain, key);
  if (
    !Number.isSafeInteger(report.at) ||
    Math.abs(report.at - now) > 60000 ||
    report.policy !== chain[0].policy ||
    !Array.isArray(report.events) ||
    report.events.length > 100000 ||
    report.events.length !== events.size ||
    ['projections', 'privileges', 'balances', 'admins'].some((k) => report[k] !== true) ||
    !report.events.every((value) => events.delete(value))
  )
    throw Error('E_ASSET_CHECKPOINT');
  return createHash('sha256').update(report.events.join(',')).digest('hex');
}
