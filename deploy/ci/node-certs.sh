#!/usr/bin/env bash
# Creates the private certificate authority of this ArcadeNode installation and the certificates of its nodes. Run it as root
# on the panel host. It keeps what already exists, so it can be run again to add a node.
#   sudo deploy/ci/node-certs.sh <node address> ...
# The panel's client certificates go to /etc/arcadenode/nodes. Each node gets one file, /etc/arcadenode/pki/node-<address>.tar.gz,
# which holds that node's private keys: copy it to the node for prepare-node.sh, then delete the copies.
set -Eeuo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
ETC="${ARCADENODE_ETC:-/etc/arcadenode}"
[[ $EUID -eq 0 || -n "${ARCADENODE_ETC:-}" ]] || { echo "Run with sudo." >&2; exit 1; }
[[ $# -gt 0 ]] || { echo "Usage: node-certs.sh <node address> ..." >&2; exit 1; }
for address in "$@"; do [[ "$address" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || { echo "Not an IPv4 address: $address" >&2; exit 1; }; done
umask 077
PKI="$ETC/pki" CLIENT="$ETC/nodes"
mkdir -p "$PKI"
WORK=$(mktemp -d)
trap 'rm -rf -- "$WORK"' EXIT

if [[ ! -e "$PKI/ca.key" ]]; then
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-384 -nodes -days 3650 -subj "/CN=ArcadeNode CA" -keyout "$PKI/ca.key" -out "$PKI/ca.pem" \
    -addext "keyUsage=critical,keyCertSign,cRLSign" 2>/dev/null
fi
issue() { # <file> <common name> <usage> <alternative name> <days>
  openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -subj "/CN=$2" -keyout "$1.key" -out "$WORK/request" 2>/dev/null
  printf 'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=%s\nsubjectAltName=%s\n' "$3" "$4" > "$WORK/extensions"
  openssl x509 -req -in "$WORK/request" -CA "$PKI/ca.pem" -CAkey "$PKI/ca.key" -set_serial "0x$(openssl rand -hex 16)" -days "$5" \
    -extfile "$WORK/extensions" -out "$1.pem" 2>/dev/null
}
fingerprint() { openssl x509 -in "$1" -noout -fingerprint -sha256 | cut -d= -f2 | tr -d : | tr A-F a-f; }

if [[ ! -e "$CLIENT/client.key" ]]; then
  mkdir -p "$CLIENT"
  issue "$CLIENT/client" arcadenode-panel clientAuth DNS:arcadenode-panel 825
  issue "$CLIENT/files-client" arcadenode-panel-files clientAuth DNS:arcadenode-panel 825
  cp "$PKI/ca.pem" "$CLIENT/ca.pem"
  chmod 0755 "$CLIENT"
  chmod 0644 "$CLIENT"/*.pem
  # 1654 is the user of the API container.
  [[ $EUID -ne 0 ]] || chown 1654 "$CLIENT/client.key" "$CLIENT/files-client.key"
fi
for address in "$@"; do
  bundle="$PKI/node-$address.tar.gz"
  if [[ -e "$bundle" ]]; then echo "Kept      $bundle"; continue; fi
  rm -rf "$WORK/node"
  mkdir -p "$WORK/node"
  issue "$WORK/node/docker" "docker-$address" serverAuth "IP:$address" 825
  issue "$WORK/node/files-node" "files-$address" serverAuth "IP:$address" 825
  cp "$PKI/ca.pem" "$WORK/node/"
  fingerprint "$CLIENT/files-client.pem" > "$WORK/node/panel-sha256"
  fingerprint "$WORK/node/files-node.pem" > "$PKI/node-$address.sha256"
  tar -C "$WORK/node" -czf "$bundle" .
  echo "Created   $bundle"
done
echo "Certificates last 825 days. Keep $PKI/ca.key on this host only."
