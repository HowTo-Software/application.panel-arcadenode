#!/usr/bin/env bash
# Private CA + leaf certificates. Private keys never leave $BASE/certs (root, 0600/0700). Nothing is printed except fingerprints.
set -euo pipefail
cd "$(dirname "$0")"; . ./config.env
[ "$(id -u)" = 0 ] || { echo "run as root"; exit 1; }
C="$BASE/certs"; mkdir -p "$C"; chmod 700 "$C"; cd "$C"
if [ ! -f ca.key ]; then
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-384 -nodes -days 825 -subj "/CN=ArcadeNode test CA" \
    -keyout ca.key -out ca.pem -addext "basicConstraints=critical,CA:true" -addext "keyUsage=critical,keyCertSign,cRLSign" 2>/dev/null
fi
leaf() { # name  CN  SAN  EKU
  [ -f "$1.key" ] && return 0
  openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -subj "/CN=$2" -keyout "$1.key" -out "$1.csr" 2>/dev/null
  printf 'basicConstraints=CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=%s\nsubjectAltName=%s\n' "$4" "$3" > "$1.ext"
  openssl x509 -req -in "$1.csr" -CA ca.pem -CAkey ca.key -CAcreateserial -days 365 -extfile "$1.ext" -out "$1.pem" 2>/dev/null
  rm -f "$1.csr" "$1.ext"
}
leaf docker-server  docker-proxy   "IP:$HOST_IP,DNS:localhost" serverAuth
leaf panel-docker   arcadenode-panel "DNS:arcadenode-panel" clientAuth
leaf files-server   files-node     "IP:$HOST_IP,DNS:files-node" serverAuth
leaf panel-files    arcadenode-panel-files "DNS:arcadenode-panel" clientAuth
leaf postgres       postgres       "DNS:postgres" serverAuth
leaf panel-tls      panel          "IP:$HOST_IP,DNS:panel.local" serverAuth
chmod 600 *.key
# Layout expected by the panel container (/run/node-certs/node-01/...): ca.pem, client.pem, client.key
mkdir -p node-01 files-tls pg-tls
cp ca.pem node-01/ca.pem; cp panel-docker.pem node-01/client.pem; cp panel-docker.key node-01/client.key
cp panel-files.pem node-01/files-client.pem; cp panel-files.key node-01/files-client.key
cp files-server.pem files-tls/files-node.crt; cp files-server.key files-tls/files-node.key
cp postgres.pem pg-tls/server.crt; cp postgres.key pg-tls/server.key; cp ca.pem pg-tls/ca.pem
chown -R 1654:1654 node-01   # the panel runs as the .NET image APP_UID (1654)
chown -R 10001:10001 files-tls   # the files node runs as 10001
chown 101:101 panel-tls.key panel-tls.pem   # nginx in the frontend image
chown 999:999 pg-tls/server.key pg-tls/server.crt pg-tls/ca.pem; chmod 600 pg-tls/server.key
chmod 755 node-01 files-tls pg-tls
echo "panel client cert sha256: $(openssl x509 -in panel-files.pem -noout -fingerprint -sha256 | cut -d= -f2 | tr -d : | tr A-F a-f)"
echo "files-node cert sha256:   $(openssl x509 -in files-server.pem -noout -fingerprint -sha256 | cut -d= -f2 | tr -d : | tr A-F a-f)"
# Docker mTLS proxy in front of the EXISTING docker.sock (no daemon restart). Only clients signed by this CA can connect.
cat > /etc/systemd/system/arcadenode-docker-proxy.service <<UNIT
[Unit]
Description=ArcadeNode mTLS proxy to the local Docker socket
After=docker.service
Requires=docker.service
[Service]
ExecStart=/usr/bin/socat OPENSSL-LISTEN:$DOCKER_MTLS_PORT,bind=$HOST_IP,reuseaddr,fork,method=TLS1.2,cert=$C/docker-server.pem,key=$C/docker-server.key,cafile=$C/ca.pem,verify=1 UNIX-CONNECT:/var/run/docker.sock
Restart=on-failure
NoNewPrivileges=true
[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload; systemctl enable --now arcadenode-docker-proxy.service
echo "done. next (as root): bash 03-secrets.sh"
