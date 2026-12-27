#!/bin/bash
# Apply only to the same guarded game database that publishes vd_assets.
set -euo pipefail
umask 077
here=$(cd "$(dirname "$0")" && pwd)
data=${1:?pass the reviewed data directory}
catalog() {
  node -e 'console.log(JSON.stringify(JSON.parse(require("node:fs").readFileSync(process.argv[1]))))' "$data/$1.json"
}
args=(-v "hulls=$(catalog units)" -v "economy=$(catalog metaEconomy)" -v "progression=$(catalog metaModuleProgression)"
  -v "buildings=$(catalog corpBuildings)" -v "recipes=$(catalog corpArsenalRecipes)" -v "formats=$(catalog avaFormats)")
{
  cat <<'SQL'
SELECT set_config('averion.hulls',:'hulls',false),set_config('averion.economy',:'economy',false),set_config('averion.progression',:'progression',false),
  set_config('averion.corp_buildings',:'buildings',false),set_config('averion.corp_recipes',:'recipes',false),
  set_config('averion.ava_formats',:'formats',false);
SQL
  bash "$here/assemble.sh"
} | docker exec -i deploy-postgres-1 sh -ec '
  exec psql -X -qAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" "$@"
' sh "${args[@]}" >/dev/null
# The new opening links must be witnessed before they can confer a benefit.
systemctl start averion-witness.service
docker exec -i deploy-postgres-1 sh -ec '
  exec psql -X -qAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"
' <<'SQL'
DO $$ BEGIN
 IF NOT vd_origins.approved('policy','v1',vd_origins.policy()) THEN RAISE EXCEPTION 'E_ORIGIN_PENDING'; END IF;
END $$;
SQL
