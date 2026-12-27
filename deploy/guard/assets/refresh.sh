#!/bin/bash
# Cheap pending flag only. Do not constantly replay the history of an idle game.
set -euo pipefail
pending=$(docker exec -i deploy-postgres-1 sh -ec '
  exec psql -X -qAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"
' <<'SQL'
BEGIN READ ONLY;
SET LOCAL ROLE vd_attestor;
SET LOCAL statement_timeout='2s';
SELECT EXISTS (SELECT FROM vd_assets.pending);
COMMIT;
SQL
)
case "$pending" in
  t) systemctl start --no-block averion-witness.service ;;
  f) ;;
  *) exit 1 ;;
esac
