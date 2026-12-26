import { readFileSync } from 'node:fs';
import { Pool } from 'pg';
import { confirmInvite, nextInvite } from '../packages/server/src/ffaInvites';
import { renderInvite } from './ffaInviteText';

async function run() {
  const [, , action, matchId, postId] = process.argv;
  if (!process.env.DATABASE_URL) throw Error('E_INVITE_DATABASE');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    if (action === 'confirm' && matchId && postId) {
      await confirmInvite(pool, matchId, postId);
      return { confirmed: matchId };
    }
    if (action === 'unconfirmed') {
      return (
        await pool.query(
          'SELECT match_id,x_claimed_at FROM ffa_rotation WHERE x_claimed_at IS NOT NULL AND x_post_id IS NULL ORDER BY x_claimed_at',
        )
      ).rows;
    }
    if (action !== 'preview' && action !== 'claim') throw Error('E_INVITE_COMMAND');
    if (process.env.FFA_ROTATION !== '1' || process.env.MATCHES === '0') return null;
    const { available } = JSON.parse(readFileSync(0, 'utf8'));
    if (!Array.isArray(available)) throw Error('E_INVITE_LOBBY');
    const candidate = await nextInvite(pool, available, action === 'claim');
    return candidate && renderInvite(candidate);
  } finally {
    await pool.end();
  }
}

run()
  .then((result) => console.log(JSON.stringify(result)))
  .catch(() => {
    console.error('E_FFA_INVITE');
    process.exitCode = 1;
  });
