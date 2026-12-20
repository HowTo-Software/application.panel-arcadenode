#!/usr/bin/env bash
# Run as root on 192.168.1.200: sudo bash root-01-prepare.sh   (bilingual comments / comentários bilíngues)
# Creates ONLY new things: /opt/arcadenode, an XFS image mounted at /srv/arcadenode-quota, two systemd units, a plugin spec.
# Does NOT restart Docker, does NOT touch existing containers/networks/volumes, does NOT run prune.
set -euo pipefail
cd "$(dirname "$0")"; . ./config.env
[ "$(id -u)" = 0 ] || { echo "run as root"; exit 1; }
command -v docker >/dev/null || { echo "docker not found"; exit 1; }

echo "== safety checks / verificações =="
for p in "$PANEL_PORT" "$DOCKER_MTLS_PORT" "$FILES_PORT" 5055; do
  if ss -ltn "( sport = :$p )" | grep -q LISTEN; then echo "port $p already in use - abort / porta em uso"; exit 1; fi
done
overlap() { python3 - "$1" "$2" <<'PY'
import ipaddress,sys; sys.exit(0 if ipaddress.ip_network(sys.argv[1]).overlaps(ipaddress.ip_network(sys.argv[2])) else 1)
PY
}
for net in $(docker network ls -q); do
  for sub in $(docker network inspect "$net" --format '{{range .IPAM.Config}}{{.Subnet}} {{end}}'); do
    for mine in "$GAME_SUBNET" "$PANEL_SUBNET"; do
      case "$sub" in *:*) continue;; esac
      if overlap "$mine" "$sub"; then echo "subnet $mine overlaps Docker network $sub - edit config.env"; exit 1; fi
    done
  done
done
echo "ok: ports and subnets are free"

echo "== packages / pacotes =="
apt-get install -y xfsprogs socat openssl >/dev/null

echo "== XFS quota filesystem =="
mkdir -p "$(dirname "$QUOTA_IMG")" "$QUOTA_MOUNT" "$BASE"
chmod 700 "$BASE"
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
echo "== quota driver (built in a container, no dotnet on the host) =="
docker run --rm -v "$BASE/src/backend:/src" -v /opt/arcadenode-quota:/out mcr.microsoft.com/dotnet/sdk:10.0 \
  sh -c 'dotnet publish /src/ArcadeNode.Quota -c Release -r linux-x64 --self-contained true -o /out'
install -m 0644 "$BASE/src/deploy/quota/arcadenode-quota.service" /etc/systemd/system/
mkdir -p /etc/docker/plugins; install -m 0644 "$BASE/src/deploy/quota/arcadenode-quota.spec" /etc/docker/plugins/
systemctl daemon-reload; systemctl enable --now arcadenode-quota.service
# Docker discovers spec files lazily: no daemon restart is needed.

echo "== game network (new, isolated) =="
docker network inspect "$GAME_NETWORK" >/dev/null 2>&1 || docker network create --driver bridge --subnet "$GAME_SUBNET" \
  -o com.docker.network.bridge.enable_icc=false "$GAME_NETWORK" >/dev/null

echo "done. next: sudo bash root-02-certs.sh"
