#!/usr/bin/env bash
# As root. Builds the Project Zomboid image + files node, pins the game image by sha256 via a loopback registry, writes nodes.json/files.json.
set -euo pipefail
cd "$(dirname "$0")"; . ./config.env
[ "$(id -u)" = 0 ] || { echo "run as root"; exit 1; }
SRC="$BASE/src"; C="$BASE/certs"
dc() { docker compose -p arcadenode --env-file "$BASE/.env" -f "$SRC/docker-compose.yml" -f "$SRC/deploy/test-200/docker-compose.test.yml" "$@"; }
dc --profile images up -d registry
docker build -t arcadenode/project-zomboid:secure "$SRC/game-servers/project-zomboid"
docker tag arcadenode/project-zomboid:secure localhost:5055/arcadenode/project-zomboid:secure
docker push localhost:5055/arcadenode/project-zomboid:secure >/dev/null
REF="$(docker inspect --format '{{index .RepoDigests 0}}' localhost:5055/arcadenode/project-zomboid:secure)"
case "$REF" in localhost:5055/arcadenode/project-zomboid@sha256:*) ;; *) echo "unexpected digest ref"; exit 1;; esac
docker pull "$REF" >/dev/null
# nodes.json (panel side). QuotaEnforcementVerified stays false until 06-verify-quota.sh passes.
CORES="[$GAME_CPU_CORES]"
cat > "$BASE/nodes.json" <<JSON
{
  "Docker": {
    "Nodes": [{
      "Endpoint": "https://$HOST_IP:$DOCKER_MTLS_PORT",
      "ClientCertificatePath": "/run/node-certs/client.pem",
      "ClientKeyPath": "/run/node-certs/client.key",
      "CaCertificatePath": "/run/node-certs/ca.pem",
      "GameBindAddress": "$HOST_IP",
      "GameNetwork": "$GAME_NETWORK",
      "AllowedCpuCores": $CORES,
      "CpuCapacityPercent": $GAME_CPU_PERCENT,
      "QuotaVolumeDriver": "arcadenode-quota",
      "QuotaSizeOption": "size",
      "QuotaEnforcementVerified": false
    }],
    "Images": [{ "Image": "$REF", "Alias": "arcadenode/project-zomboid:secure", "DataPath": "/home/pzserver" }]
  }
}
JSON
chmod 644 "$BASE/nodes.json"
PANEL_SHA="$(openssl x509 -in "$C/panel-files.pem" -noout -fingerprint -sha256 | cut -d= -f2 | tr -d : | tr A-F a-f)"
cat > "$BASE/files.json" <<JSON
{ "Files": { "Port": 8443, "CertificatePath": "/run/secrets/files-node.crt", "KeyPath": "/run/secrets/files-node.key",
  "PanelCertificateSha256": ["$PANEL_SHA"], "ManagedVolumesDirectory": "/game-data/managed", "AllowUploads": true } }
JSON
chmod 644 "$BASE/files.json"
dc --profile files build files-node
echo "images ready: $REF"
echo "next: bash 06-verify-quota.sh, then 05-up.sh"
