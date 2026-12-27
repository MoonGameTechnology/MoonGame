#!/bin/bash
# Fixed, local read only. The signer itself never sees a Docker socket.
set -euo pipefail
umask 077
dir=/run/averion-witness
install -d -o root -g root -m 0700 "$dir"
tmp=$(mktemp "$dir/.rows.XXXXXXXX")
trap 'rm -f -- "$tmp"' EXIT
docker exec -i deploy-postgres-1 sh -ec '
  exec psql -X -qAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"
' > "$tmp" <<'SQL'
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL ROLE vd_witness;
SET LOCAL search_path=pg_catalog,public;
SET LOCAL statement_timeout='8s';
SET LOCAL lock_timeout='1s';
SET LOCAL work_mem='4MB';
SELECT row_to_json(report) FROM (
 SELECT floor(extract(epoch FROM statement_timestamp())*1000)::bigint AS at, w.* FROM vd_guard.witness w
) report;
COMMIT;
SQL
test -s "$tmp"
chmod 0444 "$tmp"
mv -T "$tmp" "$dir/events.json"
