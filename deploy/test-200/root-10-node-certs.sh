#!/usr/bin/env bash
# Run as root on the PANEL host (.200), after root-02. Usage: sudo bash root-10-node-certs.sh 192.168.1.201
# Signs server certificates for another node with the existing private CA and writes a bundle readable by the access group
# ($BASE/run/node-<ip>.tar.gz, mode 640). The CA private key never leaves $BASE/certs.
set -euo pipefail
cd "$(dirname "$0")"; . ./config.env
IP="${1:?usage: root-10-node-certs.sh <node-ip>}"; [[ "$IP" =~ ^[0-9.]+$ ]] || { echo "invalid ip"; exit 1; }
[ "$(id -u)" = 0 ] || { echo "run as root"; exit 1; }
C="$BASE/certs"; W="$(mktemp -d)"; trap 'rm -rf "$W"' EXIT; umask 077
leaf() { # name CN SAN
  openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -subj "/CN=$2" -keyout "$W/$1.key" -out "$W/$1.csr" 2>/dev/null
  printf 'basicConstraints=CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\nsubjectAltName=%s\n' "$3" > "$W/$1.ext"
  openssl x509 -req -in "$W/$1.csr" -CA "$C/ca.pem" -CAkey "$C/ca.key" -CAcreateserial -days 365 -extfile "$W/$1.ext" -out "$W/$1.pem" 2>/dev/null
}
leaf docker-server "docker-$IP" "IP:$IP,DNS:localhost"
leaf files-server "files-$IP" "IP:$IP,DNS:files-node"
mkdir -p "$W/b/files-tls"
cp "$C/ca.pem" "$W/b/ca.pem"; cp "$W/docker-server.pem" "$W/docker-server.pem.x"; cp "$W/docker-server.pem" "$W/b/docker-server.pem"; cp "$W/docker-server.key" "$W/b/docker-server.key"
cp "$W/files-server.pem" "$W/b/files-tls/files-node.crt"; cp "$W/files-server.key" "$W/b/files-tls/files-node.key"
. "$BASE/run/fingerprints.env"; echo "PANEL_FILES_SHA256=$PANEL_FILES_SHA256" > "$W/b/panel.env"
FP="$(openssl x509 -in "$W/files-server.pem" -noout -fingerprint -sha256 | cut -d= -f2 | tr -d : | tr A-F a-f)"
echo "FILES_NODE_SHA256_${IP//./_}=$FP" > "$BASE/run/fingerprints-$IP.env"
tar -C "$W/b" -czf "$BASE/run/node-$IP.tar.gz" .
chown "$ACCESS_USER":"$DOCKER_GROUP" "$BASE/run/node-$IP.tar.gz" "$BASE/run/fingerprints-$IP.env"; chmod 640 "$BASE/run/node-$IP.tar.gz"; chmod 644 "$BASE/run/fingerprints-$IP.env"
echo "bundle ready: $BASE/run/node-$IP.tar.gz (contains node private keys; the assistant will move it to the node; delete it afterwards)"
