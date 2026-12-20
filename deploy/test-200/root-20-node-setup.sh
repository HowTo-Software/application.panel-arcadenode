#!/usr/bin/env bash
# Run as root on the SECONDARY node (.201): sudo bash root-20-node-setup.sh   (needs /tmp/node-bundle.tar.gz placed by the assistant)
# Same isolated Docker daemon + XFS quota as the panel host, but no panel/Postgres. Ptero's Docker is not touched.
set -euo pipefail
cd "$(dirname "$0")"
cp node-201.env node.env; . ./config.env; . ./node.env
[ "$(id -u)" = 0 ] || { echo "run as root"; exit 1; }
[ -f /tmp/node-bundle.tar.gz ] || { echo "missing /tmp/node-bundle.tar.gz"; exit 1; }
bash root-01-prepare.sh
mkdir -p "$BASE/certs" "$BASE/run"; tar -xzf /tmp/node-bundle.tar.gz -C "$BASE/certs" --no-same-owner
chmod 600 "$BASE/certs/docker-server.key" "$BASE/certs/files-tls/files-node.key"
chown -R 10001:10001 "$BASE/certs/files-tls"; chgrp "$DOCKER_GROUP" "$BASE/certs"; chmod 710 "$BASE/certs"
cp "$BASE/certs/panel.env" "$BASE/run/panel.env"; cp node.env "$BASE/node.env" 2>/dev/null || true
rm -f /tmp/node-bundle.tar.gz
bash root-04-docker.sh
