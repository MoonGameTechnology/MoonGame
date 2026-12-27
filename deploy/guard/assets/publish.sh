#!/bin/bash
# Called only after the current seal and independent public-key replay succeed.
set -euo pipefail
read -r digest policy sampled extra </run/averion-asset-verifier/decision
[[ -z "$extra" && "$digest" =~ ^[0-9a-f]{64}$ && "$policy" =~ ^[0-9a-f]{64}$ && "$sampled" =~ ^[0-9]{13}$ ]]
docker exec -i deploy-postgres-1 sh -ec '
  exec psql -X -qAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" "$@"
' sh -v "digest=$digest" -v "policy=$policy" -v "sampled=$sampled" <<'SQL'
BEGIN ISOLATION LEVEL REPEATABLE READ;
SET LOCAL ROLE vd_attestor;
SET LOCAL statement_timeout='8s';
SET LOCAL lock_timeout='1s';
SET LOCAL work_mem='4MB';
SELECT vd_assets.publish(:'digest',:'policy',:'sampled'::bigint);
COMMIT;
SQL
