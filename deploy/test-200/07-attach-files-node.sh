#!/usr/bin/env bash
# As root, AFTER creating the node in the panel UI (Admin > Nodes) and copying its UUID. Registers the files node for that UUID.
set -euo pipefail
cd "$(dirname "$0")"; . ./config.env
UUID="${1:?usage: 07-attach-files-node.sh <node-uuid>}"
[[ "$UUID" =~ ^[0-9a-fA-F-]{36}$ ]] || { echo "invalid uuid"; exit 1; }
FP="$(openssl x509 -in "$BASE/certs/files-server.pem" -noout -fingerprint -sha256 | cut -d= -f2 | tr -d : | tr A-F a-f)"
python3 - "$BASE/nodes.json" "$UUID" "$HOST_IP" "$FILES_PORT" "$FP" <<'PY'
import json,sys
p,u,ip,port,fp=sys.argv[1:]
d=json.load(open(p)); d.setdefault("FileNodes",{})[u]={"Endpoint":f"https://{ip}:{port}","ServerCertificateSha256":fp,
 "ClientCertificatePath":"/run/node-certs/files-client.pem","ClientKeyPath":"/run/node-certs/files-client.key"}
json.dump(d,open(p,"w"),indent=2)
PY
docker restart arcadenode-backend-1
echo "files node attached for $UUID"
