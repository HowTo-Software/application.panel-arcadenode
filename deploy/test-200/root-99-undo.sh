#!/usr/bin/env bash
# As root. Removes ONLY what these scripts created; never touches Ptero's daemon. Default keeps data; --purge-data drops it.
set -euo pipefail
cd "$(dirname "$0")"; . ./config.env; [ -f ./node.env ] && . ./node.env || true
export DOCKER_HOST="unix://$DOCKER_SOCK"
if [ -S "$DOCKER_SOCK" ]; then
  docker compose -p arcadenode --env-file "$BASE/.env" -f "$BASE/src/docker-compose.yml" -f "$BASE/src/deploy/test-200/docker-compose.test.yml" \
    --profile files --profile images --profile maintenance down $([ "${1:-}" = "--purge-data" ] && echo -v) || true
  echo "game containers left (stop from the panel): $(docker ps -aq | wc -l)"
fi
if [ "${1:-}" = "--purge-data" ]; then
  systemctl disable --now arcadenode-docker.service arcadenode-quota.service arcadenode-nat.service 2>/dev/null || true
  for net in $DOCKER_POOL $PANEL_SUBNET; do
    iptables -t nat -D POSTROUTING -s $net ! -d $net -j MASQUERADE 2>/dev/null || true
    iptables -D INPUT -s $net -p tcp -m multiport --dports $DOCKER_MTLS_PORT,$FILES_PORT -j ACCEPT 2>/dev/null || true
    iptables -D FORWARD -s $net -j ACCEPT 2>/dev/null || true
    iptables -D FORWARD -d $net -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT 2>/dev/null || true
  done
  ip link del $DOCKER_BRIDGE 2>/dev/null || true
  rm -f /etc/systemd/system/arcadenode-{docker,quota,nat}.service /usr/local/sbin/arcadenode-nat.sh /etc/docker/plugins/arcadenode-quota.spec
  rm -rf /etc/arcadenode-docker "$DOCKER_DATA"
  umount "$QUOTA_MOUNT" 2>/dev/null || true; sed -i "\#$QUOTA_IMG#d" /etc/fstab; rm -f "$QUOTA_IMG"
  gpasswd -d "$ACCESS_USER" "$DOCKER_GROUP" 2>/dev/null || true
  echo "kept on purpose: $BASE (certs/secrets/source) - remove manually if wanted."
else
  systemctl stop arcadenode-docker.service 2>/dev/null || true
fi
systemctl daemon-reload
