#!/usr/bin/env bash
# As the access user. Runs the repo's quota smoke test (own throwaway arcadenode-* volumes) then marks the quota verified.
set -euo pipefail
cd "$(dirname "$0")"; . ./config.env; [ -f ./node.env ] && . ./node.env || true
export DOCKER_HOST="unix://$DOCKER_SOCK"
docker pull alpine:3.24 >/dev/null
bash "$BASE/src/scripts/security-probes/quota-plugin-smoke.sh" alpine:3.24 arcadenode-quota
sed -i 's/"QuotaEnforcementVerified": false/"QuotaEnforcementVerified": true/' "$BASE/run/nodes.json"
echo "quota verified"
