#!/usr/bin/env bash
# As the access user, AFTER creating the node in the panel UI (Admin > Nodes) and copying its UUID.
set -euo pipefail
cd "$(dirname "$0")"; . ./config.env; [ -f ./node.env ] && . ./node.env || true; . "$BASE/run/fingerprints.env"
export DOCKER_HOST="unix://$DOCKER_SOCK"
UUID="${1:?usage: user-4-attach-files-node.sh <node-uuid>}"
[[ "$UUID" =~ ^[0-9a-fA-F-]{36}$ ]] || { echo "invalid uuid"; exit 1; }
python3 - "$BASE/run/nodes.json" "$UUID" "$HOST_IP" "$FILES_PORT" "$FILES_NODE_SHA256" <<'PY'
import json,sys
p,u,ip,port,fp=sys.argv[1:]
d=json.load(open(p)); d.setdefault("FileNodes",{})[u]={"Endpoint":f"https://{ip}:{port}","ServerCertificateSha256":fp,
 "ClientCertificatePath":"/run/node-certs/files-client.pem","ClientKeyPath":"/run/node-certs/files-client.key"}
json.dump(d,open(p,"w"),indent=2)
PY
docker restart arcadenode-backend-1
echo "files node attached for $UUID"
