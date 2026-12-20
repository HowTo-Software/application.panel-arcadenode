#!/usr/bin/env bash
# As root. Starts postgres, applies migrations (+ creates the initial SuperAdmin), starts backend, frontend and files node.
set -euo pipefail
cd "$(dirname "$0")"; . ./config.env
SRC="$BASE/src"
dc() { docker compose -p arcadenode --env-file "$BASE/.env" -f "$SRC/docker-compose.yml" -f "$SRC/deploy/test-200/docker-compose.test.yml" "$@"; }
dc build backend frontend
dc up -d postgres
dc --profile maintenance run --rm migrate
dc up -d backend frontend
dc --profile files up -d files-node
dc ps
echo "panel: https://$HOST_IP:$PANEL_PORT  (self-signed CA: $BASE/certs/ca.pem)"
echo "admin user: admin   password: in $BASE/secrets/initial-admin.txt (root only; change it at first login)"
