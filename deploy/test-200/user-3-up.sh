#!/usr/bin/env bash
# As the access user. Postgres (TLS), migrations + SuperAdmin, backend, frontend, files node. All in the ArcadeNode daemon.
set -euo pipefail
cd "$(dirname "$0")"; . ./config.env; [ -f ./node.env ] && . ./node.env || true
export DOCKER_HOST="unix://$DOCKER_SOCK"
SRC="$BASE/src"
dc() { docker compose -p arcadenode --env-file "$BASE/.env" -f "$SRC/docker-compose.yml" -f "$SRC/deploy/test-200/docker-compose.test.yml" "$@"; }
dc build backend frontend
dc up -d --wait postgres
docker exec -u root -i arcadenode-postgres sh -s < "$SRC/deploy/test-200/pg-role.sh"
dc --profile maintenance run --rm migrate
dc up -d backend frontend
dc --profile files up -d files-node
dc ps
echo "panel: https://$HOST_IP:$PANEL_PORT (CA: $BASE/certs/ca.pem). User admin; password: $BASE/secrets/initial-admin.txt (read it as root, change at first login)"
