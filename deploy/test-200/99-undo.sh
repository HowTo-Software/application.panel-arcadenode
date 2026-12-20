#!/usr/bin/env bash
# As root. Removes ONLY what these scripts created. Never uses prune, never touches other containers/networks/volumes.
# Keeps data by default; pass --purge-data to also delete the arcadenode volumes and the XFS image.
set -euo pipefail
cd "$(dirname "$0")"; . ./config.env
SRC="$BASE/src"
dc() { docker compose -p arcadenode --env-file "$BASE/.env" -f "$SRC/docker-compose.yml" -f "$SRC/deploy/test-200/docker-compose.test.yml" "$@"; }
echo "Game containers created by the panel (name them yourself if any exist):"; docker ps -a --filter label=arcadenode.managed --format '{{.Names}}'
dc --profile files --profile images --profile maintenance down
systemctl disable --now arcadenode-docker-proxy.service 2>/dev/null || true; rm -f /etc/systemd/system/arcadenode-docker-proxy.service
if [ "${1:-}" = "--purge-data" ]; then
  docker network rm "$GAME_NETWORK" 2>/dev/null || true
  dc down -v
  systemctl disable --now arcadenode-quota.service 2>/dev/null || true
  rm -f /etc/systemd/system/arcadenode-quota.service /etc/docker/plugins/arcadenode-quota.spec
  umount "$QUOTA_MOUNT" 2>/dev/null || true; sed -i "\#$QUOTA_IMG#d" /etc/fstab; rm -f "$QUOTA_IMG"
  echo "left in place on purpose: $BASE (certs/secrets/source). Remove manually if wanted."
fi
systemctl daemon-reload
