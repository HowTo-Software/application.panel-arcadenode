#!/usr/bin/env bash
# Second, fully separate Docker daemon for ArcadeNode (own socket, data-root, containerd, bridge, mTLS TCP endpoint).
# Ptero's dockerd is NOT restarted, reconfigured or contacted. The only shared kernel resource is the iptables FORWARD/nat
# table, where we add rules scoped to OUR subnets only (needed because this daemon runs with iptables=false so it can never
# touch Docker's chains used by Ptero).
set -euo pipefail
cd "$(dirname "$0")"; . ./config.env; [ -f ./node.env ] && . ./node.env || true
[ "$(id -u)" = 0 ] || { echo "run as root"; exit 1; }
DD=/etc/arcadenode-docker; C="$BASE/certs"
mkdir -p "$DD" "$DOCKER_DATA"
cat > "$DD/daemon.json" <<JSON
{
  "hosts": ["unix://$DOCKER_SOCK", "tcp://$HOST_IP:$DOCKER_MTLS_PORT"],
  "group": "$DOCKER_GROUP",
  "data-root": "$DOCKER_DATA",
  "exec-root": "/run/arcadenode-docker",
  "pidfile": "/run/arcadenode-docker/dockerd.pid",
  "bridge": "$DOCKER_BRIDGE",
  "default-address-pools": [{"base": "$DOCKER_POOL", "size": 24}],
  "iptables": false, "ip6tables": false, "ip-masq": false, "ip-forward": false, "ipv6": false,
  "userland-proxy": true,
  "tls": true, "tlsverify": true,
  "tlscacert": "$C/ca.pem", "tlscert": "$C/docker-server.pem", "tlskey": "$C/docker-server.key",
  "log-driver": "json-file", "log-opts": {"max-size": "10m", "max-file": "3"},
  "live-restore": false
}
JSON
chmod 640 "$DD/daemon.json"
cat > /etc/systemd/system/arcadenode-docker.service <<UNIT
[Unit]
Description=ArcadeNode isolated Docker daemon
After=network-online.target arcadenode-quota.service arcadenode-nat.service
Wants=network-online.target
[Service]
RuntimeDirectory=arcadenode-docker
RuntimeDirectoryMode=0755
ExecStart=/usr/bin/dockerd --config-file $DD/daemon.json
Restart=on-failure
LimitNOFILE=1048576
LimitNPROC=infinity
TasksMax=infinity
Delegate=yes
KillMode=process
[Install]
WantedBy=multi-user.target
UNIT
# Forward/NAT rules limited to ArcadeNode subnets, applied idempotently at boot (removed by root-99-undo.sh).
cat > /usr/local/sbin/arcadenode-nat.sh <<NAT
#!/bin/sh
set -e
# Own default bridge (dockerd refuses bridge+bip together, so the bridge is created here; name differs from Ptero's docker0).
ip link show $DOCKER_BRIDGE >/dev/null 2>&1 || ip link add $DOCKER_BRIDGE type bridge
ip addr show dev $DOCKER_BRIDGE | grep -q ' $DOCKER_BIP' || ip addr add $DOCKER_BIP dev $DOCKER_BRIDGE
ip link set $DOCKER_BRIDGE up
for net in $DOCKER_POOL $PANEL_SUBNET; do
  iptables -t nat -C POSTROUTING -s \$net ! -d \$net -j MASQUERADE 2>/dev/null || iptables -t nat -I POSTROUTING -s \$net ! -d \$net -j MASQUERADE
  # the panel container must reach the daemon (mTLS) and files node published on the host IP; the host firewall drops them otherwise
  iptables -C INPUT -s \$net -p tcp -m multiport --dports $DOCKER_MTLS_PORT,$FILES_PORT -j ACCEPT 2>/dev/null || iptables -I INPUT -s \$net -p tcp -m multiport --dports $DOCKER_MTLS_PORT,$FILES_PORT -j ACCEPT
  iptables -C FORWARD -s \$net -j ACCEPT 2>/dev/null || iptables -I FORWARD -s \$net -j ACCEPT
  iptables -C FORWARD -d \$net -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT 2>/dev/null || iptables -I FORWARD -d \$net -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT
done
NAT
chmod 755 /usr/local/sbin/arcadenode-nat.sh
cat > /etc/systemd/system/arcadenode-nat.service <<UNIT
[Unit]
Description=ArcadeNode NAT/forward rules (own subnets only)
After=network-online.target
[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/local/sbin/arcadenode-nat.sh
[Install]
WantedBy=multi-user.target
UNIT
# Quota driver: install the unit/spec first (the build below runs inside the NEW daemon, so start it before the driver).
install -m 0644 "$BASE/src/deploy/quota/arcadenode-quota.service" /etc/systemd/system/
mkdir -p /etc/docker/plugins; install -m 0644 "$BASE/src/deploy/quota/arcadenode-quota.spec" /etc/docker/plugins/
sed -i '/^Before=docker.service$/d' /etc/systemd/system/arcadenode-quota.service
systemctl daemon-reload
systemctl reset-failed arcadenode-docker.service 2>/dev/null || true
systemctl enable --now arcadenode-nat.service
systemctl restart arcadenode-nat.service
systemctl enable --now arcadenode-docker.service
for i in $(seq 1 30); do [ -S "$DOCKER_SOCK" ] && break; sleep 1; done
export DOCKER_HOST="unix://$DOCKER_SOCK"
docker info --format 'ArcadeNode daemon: {{.ServerVersion}} root={{.DockerRootDir}}' 
# Build the quota driver inside the new daemon (no dotnet on the host), then start it.
docker run --rm -v "$BASE/src/backend:/src" -v /opt/arcadenode-quota:/out mcr.microsoft.com/dotnet/sdk:10.0 \
  sh -c 'dotnet publish /src/ArcadeNode.Quota -c Release -r linux-x64 --self-contained true -o /out'
systemctl enable --now arcadenode-quota.service
docker network inspect "$GAME_NETWORK" >/dev/null 2>&1 || docker network create --driver bridge --subnet "$GAME_SUBNET" \
  -o com.docker.network.bridge.enable_icc=false "$GAME_NETWORK" >/dev/null
# Access for the SSH user: ONLY this daemon's socket. (Still root-equivalent on the host: any Docker access can bind-mount /.)
usermod -aG "$DOCKER_GROUP" "$ACCESS_USER"
chown "$ACCESS_USER":"$DOCKER_GROUP" "$BASE/run"; chmod 2775 "$BASE/run"
echo "done: ArcadeNode daemon up at $DOCKER_SOCK ; $ACCESS_USER must open a NEW ssh session to pick up the group."
