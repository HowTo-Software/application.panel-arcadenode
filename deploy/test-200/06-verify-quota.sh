#!/usr/bin/env bash
# As root. Runs the repository's quota smoke test (creates and removes only its own throwaway arcadenode-* volumes),
# then flips QuotaEnforcementVerified=true in nodes.json. Without a pass, the panel refuses to provision.
set -euo pipefail
cd "$(dirname "$0")"; . ./config.env
docker pull alpine:3.24 >/dev/null
bash "$BASE/src/scripts/security-probes/quota-plugin-smoke.sh" alpine:3.24 arcadenode-quota
sed -i 's/"QuotaEnforcementVerified": false/"QuotaEnforcementVerified": true/' "$BASE/nodes.json"
echo "quota verified; restart the backend if it is already running: docker restart arcadenode-backend-1"
