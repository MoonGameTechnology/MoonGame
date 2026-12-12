#!/usr/bin/env bash
# The client files are read-only to both groups. Only the corporation group
# starts database-backed services. Keep its DB scenarios sequential.
set -euo pipefail

client() {
  node game-client/browsertest.mjs
  node game-client/apksitetest.mjs
  node game-client/hubnavigationtest.mjs
  node game-client/troopselectiontest.mjs
  node game-client/playeractivitytest.mjs
  node game-client/onboardingtest.mjs
}

corporations() {
  export HARNESS_OUT=.playwright-mcp/corporation
  node game-client/corptest.mjs --identity-only
  for smoke in corptest avatest corpstyletest corpmaterialstest newstest; do
    node "game-client/$smoke.mjs"
  done
}

client &
client_pid=$!
corporations &
corp_pid=$!
failed=0
wait "$client_pid" || { echo "::error::Client browser checks failed"; failed=1; }
wait "$corp_pid" || { echo "::error::Corporation browser checks failed"; failed=1; }
exit "$failed"
