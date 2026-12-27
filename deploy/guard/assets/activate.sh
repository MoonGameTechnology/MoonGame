#!/bin/bash
# Once per installation, after a successful independent verification.
set -euo pipefail
umask 077
here=$(cd "$(dirname "$0")" && pwd)
data=${1:?pass the reviewed data directory}
starters=$(node -e 'console.log(JSON.stringify(JSON.parse(require("node:fs").readFileSync(process.argv[1]))))' "$data/starterArsenal.json")
hulls=$(node -e '
  const units=JSON.parse(require("node:fs").readFileSync(process.argv[1]));
  const shards=Object.entries(units).filter(([,v])=>v.flagshipShards>0);
  console.log(JSON.stringify(Object.fromEntries(shards.map(([k,v])=>[k,{flagshipShards:v.flagshipShards}]))))
' "$data/units.json")
read -r digest policy sampled extra </run/averion-asset-verifier/decision
[[ -z "$extra" && "$digest" =~ ^[0-9a-f]{64}$ && "$policy" =~ ^[0-9a-f]{64}$ && "$sampled" =~ ^[0-9]{13}$ ]]
{
  cat <<'SQL'
SELECT set_config('averion.starters',:'starters',false),set_config('averion.hulls',:'hulls',false),
  set_config('averion.approval',jsonb_build_object('digest',:'digest','policy',:'policy','at',:'sampled')::text,false);
SQL
  cat "$here/install.sql"
} | docker exec -i deploy-postgres-1 sh -ec '
  exec psql -X -qAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" "$@"
' sh -v "starters=$starters" -v "hulls=$hulls" -v "digest=$digest" -v "policy=$policy" -v "sampled=$sampled" >/dev/null
