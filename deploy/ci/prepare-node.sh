#!/usr/bin/env bash
# Prepares a Linux host as an ArcadeNode node, next to whatever already runs on it. Run it as root:
#   sudo deploy/ci/prepare-node.sh --address <this node> --panel <panel host> --bundle node-<address>.tar.gz [--storage 200G] [--game-ports 20000-20999] [--files-port 8444]
# ArcadeNode gets its own Docker daemon, storage with disk quotas and firewall rules. The host's main Docker is not changed or
# restarted. Run setup-host.sh afterwards. The first release installs the quota driver and the file service.
set -Eeuo pipefail
trap 'echo "STOPPED at line $LINENO: $BASH_COMMAND" >&2' ERR
export PATH=/usr/local/sbin:/usr/sbin:/usr/bin:/sbin:/bin
SOURCE="$(cd "$(dirname "$0")" && pwd)"
die() { echo "$*" >&2; exit 1; }
ADDRESS= PANEL= BUNDLE= STORAGE=200G GAME_PORTS=20000-20999 FILES_PORT=8444
while [[ $# -gt 0 ]]; do
  case "$1" in
    --address) ADDRESS="${2:?}" ;; --panel) PANEL="${2:?}" ;; --bundle) BUNDLE="${2:?}" ;;
    --storage) STORAGE="${2:?}" ;; --game-ports) GAME_PORTS="${2:?}" ;; --files-port) FILES_PORT="${2:?}" ;;
    *) die "Unknown option: $1" ;;
  esac
  shift 2
done
IPV4='^[0-9]{1,3}(\.[0-9]{1,3}){3}$'
SOCKET=/run/arcadenode-docker/docker.sock MOUNT=/srv/arcadenode-quota IMAGE=/var/lib/arcadenode/quota.img ETC=/etc/arcadenode
POOL=172.31.0.0/16 GAMES=172.31.0.0/24 BRIDGE=arcadenode0 BRIDGE_ADDRESS=172.31.250.1/24

# ---- Checks. Nothing changes until all of them pass.
[[ $EUID -eq 0 ]] || die "Run with sudo."
[[ "$ADDRESS" =~ $IPV4 && "$PANEL" =~ $IPV4 ]] || die "--address and --panel are required."
[[ "$STORAGE" =~ ^[1-9][0-9]*[GT]$ ]] || die "--storage must look like 200G."
[[ "$FILES_PORT" =~ ^[0-9]{4,5}$ ]] || die "--files-port must be a port."
[[ "$GAME_PORTS" =~ ^([0-9]{4,5})-([0-9]{4,5})$ ]] || die "--game-ports must look like 20000-20999."
FIRST=${BASH_REMATCH[1]} LAST=${BASH_REMATCH[2]}
(( FIRST >= 1024 && LAST <= 65535 && FIRST <= LAST && LAST - FIRST < 5000 )) || die "--game-ports must be at most 5000 ports between 1024 and 65535."
ip -4 -o address show | grep -qF " $ADDRESS/" || die "$ADDRESS is not an address of this host."
[[ -f "$BUNDLE" ]] || die "--bundle is required. Create it with node-certs.sh on the panel host."
for tool in dockerd docker jq curl openssl iptables python3; do command -v "$tool" >/dev/null || die "$tool is missing."; done
if ! systemctl is-active --quiet arcadenode-docker; then
  for port in 2376 "$FILES_PORT"; do [[ -z "$(ss -ltnH "( sport = :$port )")" ]] || die "Port $port is already in use."; done
  BUSY=$(ss -lntuH | awk '{print $5}' | sed 's/.*://' | awk -v a="$FIRST" -v b="$LAST" '$1>=a && $1<=b' | sort -un | head -n 5 | tr '\n' ' ')
  [[ -z "$BUSY" ]] || die "Something already uses ports in $GAME_PORTS: $BUSY"
  python3 - "$POOL" <<'PY' || die "Another network on this host overlaps $POOL."
import ipaddress, json, subprocess, sys
pool = ipaddress.ip_network(sys.argv[1])
routes = json.loads(subprocess.check_output(["ip", "-4", "-j", "route"]))
taken = [r["dst"] for r in routes if r["dst"] != "default"]
sys.exit(any(pool.overlaps(ipaddress.ip_network(t, strict=False)) for t in taken))
PY
fi

# ---- Packages, certificates and settings
command -v mkfs.xfs >/dev/null && command -v xfs_quota >/dev/null || apt-get install -yq xfsprogs >/dev/null
WORK=$(mktemp -d)
trap 'rm -rf -- "$WORK"' EXIT
tar -xzf "$BUNDLE" -C "$WORK" --no-same-owner
for name in ca.pem docker.pem docker.key files-node.pem files-node.key panel-sha256; do [[ -s "$WORK/$name" ]] || die "The bundle has no $name."; done
openssl verify -CAfile "$WORK/ca.pem" "$WORK/docker.pem" "$WORK/files-node.pem" >/dev/null || die "The bundle's certificates do not belong together."
openssl x509 -in "$WORK/docker.pem" -noout -checkip "$ADDRESS" | grep -q 'does match' || die "The bundle belongs to another node."
FINGERPRINT=$(cat "$WORK/panel-sha256")
[[ "$FINGERPRINT" =~ ^[0-9a-f]{64}$ ]] || die "The bundle has no valid panel fingerprint."
install -d -m 0755 "$ETC"
install -d -m 0700 "$ETC/docker-tls"
install -m 0600 "$WORK"/{ca.pem,docker.pem,docker.key} "$ETC/docker-tls/"
install -d -o 10001 -g 10001 -m 0700 "$ETC/files-tls"
install -o 10001 -g 10001 -m 0600 "$WORK/files-node.pem" "$ETC/files-tls/files-node.crt"
install -o 10001 -g 10001 -m 0600 "$WORK/files-node.key" "$ETC/files-tls/files-node.key"
jq -n --arg panel "$FINGERPRINT" '{Files: {Port: 8443, CertificatePath: "/run/secrets/files-node.crt", KeyPath: "/run/secrets/files-node.key",
  PanelCertificateSha256: [$panel], ManagedVolumesDirectory: "/game-data/managed", AllowUploads: true,
  BackupDirectory: "/backups", RestoreDirectory: "/restores"}}' > "$ETC/files.json"
chmod 0644 "$ETC/files.json"
[[ -e "$ETC/deploy.env" ]] || printf 'FILES_BIND_IP=%s\nFILES_PORT=%s\n' "$ADDRESS" "$FILES_PORT" > "$ETC/deploy.env"

# ---- Storage with disk quotas
install -d -m 0755 "$(dirname "$IMAGE")" "$MOUNT"
if [[ ! -e "$IMAGE" ]]; then truncate -s "$STORAGE" "$IMAGE"; chmod 0600 "$IMAGE"; mkfs.xfs -q "$IMAGE"; fi
grep -q "^$IMAGE " /etc/fstab || echo "$IMAGE $MOUNT xfs loop,prjquota,nofail 0 0" >> /etc/fstab
systemctl daemon-reload
mountpoint -q "$MOUNT" || mount "$MOUNT"
findmnt -no OPTIONS "$MOUNT" | grep -q prjquota || die "$MOUNT has no project quotas."

# ---- Network rules, in two chains of their own. Games reach the internet, but not this host or the private network.
cat > /usr/local/sbin/arcadenode-network.sh <<EOF
#!/bin/sh
# Written by prepare-node.sh. "stop" removes the rules.
set -eu
for pair in INPUT:ARCADENODE-IN FORWARD:ARCADENODE-FWD; do
  while iptables -w -D "\${pair%%:*}" -j "\${pair##*:}" 2>/dev/null; do :; done
  iptables -w -F "\${pair##*:}" 2>/dev/null || true
  iptables -w -X "\${pair##*:}" 2>/dev/null || true
done
while iptables -w -t nat -D POSTROUTING -s $POOL ! -d $POOL -j MASQUERADE 2>/dev/null; do :; done
[ "\${1:-start}" = start ] || exit 0
ip link show $BRIDGE >/dev/null 2>&1 || ip link add $BRIDGE type bridge
ip -4 address show dev $BRIDGE | grep -q ' $BRIDGE_ADDRESS' || ip address add $BRIDGE_ADDRESS dev $BRIDGE
ip link set $BRIDGE up
sysctl -qw net.ipv4.ip_forward=1
iptables -w -N ARCADENODE-IN
iptables -w -A ARCADENODE-IN -s $POOL -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
iptables -w -A ARCADENODE-IN -s $POOL -j DROP
iptables -w -A ARCADENODE-IN -s $PANEL -p tcp -m multiport --dports 2376,$FILES_PORT -j ACCEPT
iptables -w -A ARCADENODE-IN -p tcp -m multiport --dports 2376,$FILES_PORT ! -i lo -j DROP
iptables -w -A ARCADENODE-IN -p tcp --dport $FIRST:$LAST -j ACCEPT
iptables -w -A ARCADENODE-IN -p udp --dport $FIRST:$LAST -j ACCEPT
iptables -w -N ARCADENODE-FWD
iptables -w -A ARCADENODE-FWD -d $POOL -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
for private in 10.0.0.0/8 100.64.0.0/10 169.254.0.0/16 172.16.0.0/12 192.168.0.0/16; do
  iptables -w -A ARCADENODE-FWD -s $POOL -d \$private -j DROP
done
iptables -w -A ARCADENODE-FWD -s $POOL -j ACCEPT
iptables -w -I INPUT -j ARCADENODE-IN
iptables -w -I FORWARD -j ARCADENODE-FWD
iptables -w -t nat -A POSTROUTING -s $POOL ! -d $POOL -j MASQUERADE
EOF
chmod 0755 /usr/local/sbin/arcadenode-network.sh
cat > /etc/systemd/system/arcadenode-network.service <<'EOF'
[Unit]
Description=ArcadeNode network rules
After=network-online.target docker.service
Wants=network-online.target
[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/local/sbin/arcadenode-network.sh start
ExecStop=/usr/local/sbin/arcadenode-network.sh stop
[Install]
WantedBy=multi-user.target
EOF

# ---- ArcadeNode's own Docker daemon
getent group arcadenode-docker >/dev/null || groupadd --system arcadenode-docker
install -d -m 0755 /etc/arcadenode-docker
# Public DNS, because games may not reach the private network.
cat > /etc/arcadenode-docker/daemon.json <<EOF
{
  "hosts": ["unix://$SOCKET", "tcp://$ADDRESS:2376"],
  "group": "arcadenode-docker",
  "data-root": "/var/lib/arcadenode-docker",
  "exec-root": "/run/arcadenode-docker",
  "pidfile": "/run/arcadenode-docker/dockerd.pid",
  "bridge": "$BRIDGE",
  "default-address-pools": [{"base": "$POOL", "size": 24}],
  "iptables": false, "ip6tables": false, "ip-masq": false, "ip-forward": false, "ipv6": false,
  "userland-proxy": true,
  "dns": ["1.1.1.1", "9.9.9.9"],
  "tls": true, "tlsverify": true,
  "tlscacert": "$ETC/docker-tls/ca.pem", "tlscert": "$ETC/docker-tls/docker.pem", "tlskey": "$ETC/docker-tls/docker.key",
  "log-driver": "json-file", "log-opts": {"max-size": "10m", "max-file": "3"}
}
EOF
chmod 0640 /etc/arcadenode-docker/daemon.json
dockerd --validate --config-file /etc/arcadenode-docker/daemon.json >/dev/null
cat > /etc/systemd/system/arcadenode-docker.service <<'EOF'
[Unit]
Description=ArcadeNode Docker daemon
After=network-online.target arcadenode-quota.service arcadenode-network.service
Wants=network-online.target
Requires=arcadenode-network.service
[Service]
RuntimeDirectory=arcadenode-docker
RuntimeDirectoryMode=0755
# Both daemons use the host's containerd. Without its own namespaces this one would share the main Docker's images.
ExecStart=/usr/bin/dockerd --config-file /etc/arcadenode-docker/daemon.json --containerd-namespace arcadenode --containerd-plugins-namespace arcadenode-plugins
Restart=on-failure
LimitNOFILE=1048576
LimitNPROC=infinity
TasksMax=infinity
Delegate=yes
KillMode=process
[Install]
WantedBy=multi-user.target
EOF
sed '/^Before=docker.service$/d' "$SOURCE/../quota/arcadenode-quota.service" > /etc/systemd/system/arcadenode-quota.service
install -d -m 0755 /etc/docker/plugins
install -m 0644 "$SOURCE/../quota/arcadenode-quota.spec" /etc/docker/plugins/arcadenode-quota.spec
systemctl daemon-reload
systemctl enable --quiet arcadenode-quota.service
systemctl enable --quiet --now arcadenode-network.service arcadenode-docker.service
for _ in $(seq 1 30); do docker -H "unix://$SOCKET" info >/dev/null 2>&1 && break; sleep 1; done
docker -H "unix://$SOCKET" network inspect arcadenode-games >/dev/null 2>&1 ||
  docker -H "unix://$SOCKET" network create --driver bridge --subnet "$GAMES" arcadenode-games >/dev/null

echo "Prepared $(hostname) ($ADDRESS): Docker $(docker -H "unix://$SOCKET" version --format '{{.Server.Version}}'), $(df -h --output=avail "$MOUNT" | tail -n 1 | tr -d ' ') of game storage, ports $GAME_PORTS."
echo "Delete $BUNDLE, then run setup-host.sh node."
