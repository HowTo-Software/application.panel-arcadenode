#!/usr/bin/env bash
# As the access user (no root). Uses ONLY the ArcadeNode daemon.
set -euo pipefail
cd "$(dirname "$0")"; . ./config.env; [ -f ./node.env ] && . ./node.env || true; . "$BASE/run/fingerprints.env"
export DOCKER_HOST="unix://$DOCKER_SOCK"
SRC="$BASE/src"
dc() { docker compose -p arcadenode --env-file "$BASE/.env" -f "$SRC/docker-compose.yml" -f "$SRC/deploy/test-200/docker-compose.test.yml" "$@"; }
dc --profile images up -d registry
docker build -t arcadenode/project-zomboid:secure "$SRC/game-servers/project-zomboid"
docker tag arcadenode/project-zomboid:secure localhost:5055/arcadenode/project-zomboid:secure
docker push localhost:5055/arcadenode/project-zomboid:secure >/dev/null
REF="$(docker inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' localhost:5055/arcadenode/project-zomboid:secure | grep '^localhost:5055/' | head -1)"
case "$REF" in localhost:5055/arcadenode/project-zomboid@sha256:*) ;; *) echo "unexpected digest ref"; exit 1;; esac
docker pull "$REF" >/dev/null
cat > "$BASE/run/nodes.json" <<JSON
{
  "Docker": {
    "Nodes": [{
      "Endpoint": "https://$HOST_IP:$DOCKER_MTLS_PORT",
      "ClientCertificatePath": "/run/node-certs/client.pem",
      "ClientKeyPath": "/run/node-certs/client.key",
      "CaCertificatePath": "/run/node-certs/ca.pem",
      "GameBindAddress": "$HOST_IP",
      "GameNetwork": "$GAME_NETWORK",
      "AllowedCpuCores": [$GAME_CPU_CORES],
      "CpuCapacityPercent": $GAME_CPU_PERCENT,
      "QuotaVolumeDriver": "arcadenode-quota",
      "QuotaSizeOption": "size",
      "QuotaEnforcementVerified": false
    }],
    "Images": [{ "Image": "$REF", "Alias": "arcadenode/project-zomboid:secure", "DataPath": "/home/pzserver" }]
  }
}
JSON
cat > "$BASE/run/files.json" <<JSON
{ "Files": { "Port": 8443, "CertificatePath": "/run/secrets/files-node.crt", "KeyPath": "/run/secrets/files-node.key",
  "PanelCertificateSha256": ["$PANEL_FILES_SHA256"], "ManagedVolumesDirectory": "/game-data/managed", "AllowUploads": true } }
JSON
chmod 644 "$BASE/run/nodes.json" "$BASE/run/files.json"
dc --profile files build files-node
echo "images ready: $REF"
