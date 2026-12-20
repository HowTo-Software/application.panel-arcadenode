#!/usr/bin/env bash
# Run as root on the PANEL host (.200) to let the panel container reach the daemon/files node on the host IP.
# Rewrites only our own nat script (INPUT rules limited to our subnets and ports 2376/8443) and re-applies it.
set -euo pipefail
cd "$(dirname "$0")"; . ./config.env; [ -f ./node.env ] && . ./node.env || true
# Regenerate arcadenode-nat.sh exactly as root-04 does (same heredoc, taken from that script), with the variables in scope.
eval "$(sed -n '/^cat > \/usr\/local\/sbin\/arcadenode-nat.sh/,/^NAT$/p' root-04-docker.sh)"
chmod 755 /usr/local/sbin/arcadenode-nat.sh
systemctl restart arcadenode-nat.service
iptables -S INPUT | grep -E "$DOCKER_MTLS_PORT" || true
echo "done"
