#!/bin/bash
# Keep a single account reconciliation rule for upgrades and clean installs.
set -euo pipefail
cd "$(dirname "$0")"
guard=$(sed -n '/^-- BEGIN shared account guard$/,/^-- END shared account guard$/p' ../values/install.sql)
[[ "$guard" == *'CREATE OR REPLACE FUNCTION vd_values.account_change()'* &&
   "$guard" == *'vd_origins.ava_source('* && "$guard" == *'-- END shared account guard' ]]
cat {install,inventory,materials,matches,season,profile,corporations}.sql
printf '\n%s\n' "$guard"
cat finish.sql
