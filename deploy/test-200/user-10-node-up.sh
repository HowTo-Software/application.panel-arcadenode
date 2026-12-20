#!/usr/bin/env bash
# As the access user on the SECONDARY node, after root-20. Starts the files node and receives the game image (docker load).
set -euo pipefail
. /opt/arcadenode/src/deploy/test-200/config.env; . /opt/arcadenode/src/deploy/test-200/node.env
. "$BASE/run/panel.env"
export DOCKER_HOST="unix://$DOCKER_SOCK"; SRC="$BASE/src"
docker build -t arcadenode-files-node "$SRC/backend/ArcadeNode.Node"
cat > "$BASE/run/files.json" <<JSON
{ "Files": { "Port": 8443, "CertificatePath": "/run/secrets/files-node.crt", "KeyPath": "/run/secrets/files-node.key",
  "PanelCertificateSha256": ["$PANEL_FILES_SHA256"], "ManagedVolumesDirectory": "/game-data/managed", "AllowUploads": true } }
JSON
chmod 644 "$BASE/run/files.json"
docker rm -f arcadenode-files >/dev/null 2>&1 || true
docker run -d --name arcadenode-files --restart unless-stopped --user 10001:10001 --read-only --cap-drop ALL \
  --security-opt no-new-privileges --tmpfs /tmp:size=16m,mode=1777 --memory 512m \
  -v "$BASE/run/files.json:/app/appsettings.Production.json:ro" -v "$BASE/certs/files-tls:/run/secrets:ro" \
  -v "$QUOTA_MOUNT/volumes:/game-data/managed" -e ASPNETCORE_ENVIRONMENT=Production \
  -p "$HOST_IP:$FILES_PORT:8443" arcadenode-files-node
docker ps --filter name=arcadenode-files --format '{{.Names}} {{.Status}} {{.Ports}}'
