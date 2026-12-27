#!/bin/bash
set -euo pipefail
umask 077
dir=/run/averion-witness
tmp=$(mktemp "$dir/.seal.XXXXXXXX")
trap 'rm -f -- "$tmp"' EXIT
ok=0
if [[ "${SERVICE_RESULT:-}" == success ]]; then
  ok=1
  if grep -qx initial /etc/averion-witness/bootstrap; then printf '%s\n' active > /etc/averion-witness/bootstrap; fi
else
  logger -p authpriv.crit -t averion-witness 'E_INTEGRITY_CHECK see averion-witness.service'
fi
printf 'moongame_history_verified %d\nmoongame_history_checked_seconds %d\n' "$ok" "$(date +%s)" >"$tmp"
mv -T "$tmp" "$dir/history.prom"
# Publish only the two counters, staging in a directory owned by the operator.
tmp=$(mktemp "$STATE_DIRECTORY/.seal.XXXXXXXX")
cat "$dir/history.prom" > "$tmp"
chmod 0644 "$tmp"
mv -T "$tmp" /var/lib/moongame-metrics/history.prom
