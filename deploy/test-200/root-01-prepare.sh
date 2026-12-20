#!/usr/bin/env bash
# Run as root on 192.168.1.200: sudo bash root-01-prepare.sh   (bilingual comments / comentários bilíngues)
# Checks, then creates ONLY new things: /opt/arcadenode and an XFS image mounted at /srv/arcadenode-quota.
# Does NOT restart Docker, does NOT touch existing containers/networks/volumes, does NOT run prune.
set -euo pipefail
cd "$(dirname "$0")"; . ./config.env; [ -f ./node.env ] && . ./node.env || true
[ "$(id -u)" = 0 ] || { echo "run as root"; exit 1; }
command -v dockerd >/dev/null || { echo "dockerd not found"; exit 1; }

echo "== safety checks / verificações =="
for p in ${NODE_ONLY:+} $([ -z "${NODE_ONLY:-}" ] && echo "$PANEL_PORT") "$DOCKER_MTLS_PORT" "$FILES_PORT" 5055; do
  if ss -ltn "( sport = :$p )" | grep -q LISTEN; then echo "port $p already in use - abort / porta em uso"; exit 1; fi
done
overlap() { python3 - "$1" "$2" <<'PY'
import ipaddress,sys; sys.exit(0 if ipaddress.ip_network(sys.argv[1]).overlaps(ipaddress.ip_network(sys.argv[2])) else 1)
PY
}
for net in $(docker network ls -q 2>/dev/null); do
  for sub in $(docker network inspect "$net" --format '{{range .IPAM.Config}}{{.Subnet}} {{end}}'); do
    for mine in "$DOCKER_POOL" "$PANEL_SUBNET"; do
      case "$sub" in *:*) continue;; esac
      if overlap "$mine" "$sub"; then echo "subnet $mine overlaps Docker network $sub - edit config.env"; exit 1; fi
    done
  done
done
echo "ok: ports and subnets are free"

getent group "$DOCKER_GROUP" >/dev/null || groupadd --system "$DOCKER_GROUP"

echo "== packages / pacotes =="
apt-get install -y xfsprogs openssl iptables >/dev/null

echo "== XFS quota filesystem =="
mkdir -p "$(dirname "$QUOTA_IMG")" "$QUOTA_MOUNT" "$BASE"
chmod 710 "$BASE"; chgrp "$DOCKER_GROUP" "$BASE"
if [ ! -e "$QUOTA_IMG" ]; then truncate -s "$QUOTA_IMG_SIZE" "$QUOTA_IMG"; mkfs.xfs -q "$QUOTA_IMG"; fi
if ! grep -qs " $QUOTA_MOUNT " /proc/mounts; then
  grep -q "$QUOTA_IMG" /etc/fstab || echo "$QUOTA_IMG $QUOTA_MOUNT xfs loop,prjquota,nofail 0 0" >> /etc/fstab
  mount "$QUOTA_MOUNT"
fi
mkdir -p "$QUOTA_MOUNT/volumes"; chmod 755 "$QUOTA_MOUNT"
grep " $QUOTA_MOUNT " /proc/mounts | grep -q prjquota || { echo "prjquota not active"; exit 1; }

echo "== copy repository to $BASE/src (without .git/node_modules/build output) =="
SRC="$(cd ../.. && pwd)"
mkdir -p "$BASE/src"
tar -C "$SRC" --exclude=.git --exclude=node_modules --exclude=bin --exclude=obj --exclude=dist -cf - . | tar -C "$BASE/src" -xf -
cp config.env "$BASE/config.env"
mkdir -p "$BASE/run"
echo "done."
