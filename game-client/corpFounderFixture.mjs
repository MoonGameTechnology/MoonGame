export async function grantTestFounder(db, id) {
  const until = Date.now() + 86_400_000;
  const entitlement = { premiumUntil: until, premiumAddons: { founder: until } };
  await db.query('INSERT INTO commander_xp(account_id,xp) VALUES ($1,3000) ON CONFLICT(account_id) DO UPDATE SET xp=3000', [id]);
  await db.query(
    `INSERT INTO meta_economy_accounts(account_id,state) VALUES($1,$2::jsonb)
     ON CONFLICT(account_id) DO UPDATE SET state=meta_economy_accounts.state || $3::jsonb`,
    [id, JSON.stringify({ materials: [], season: {}, cosmetics: [], counters: {}, operations: {}, itemSources: {}, ...entitlement }), JSON.stringify(entitlement)],
  );
}
