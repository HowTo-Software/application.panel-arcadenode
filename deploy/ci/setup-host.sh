#!/usr/bin/env bash
# Prepares a host for releases from GitHub, or updates the deploy files on it. Run it from a reviewed checkout, as root:
#   sudo deploy/ci/setup-host.sh node  --key deploy-key.pub --from 192.0.2.30
#   sudo deploy/ci/setup-host.sh panel --key deploy-key.pub --from 192.0.2.30 --proxy 192.0.2.40
# --from is the build machine, the only address the key works from. --proxy is the reverse proxy in front of the panel.
# It starts, stops and removes nothing.
set -Eeuo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
die() { echo "$*" >&2; exit 1; }
SOURCE="$(cd "$(dirname "$0")" && pwd)"
ROLE="${1:-}"; shift || true
KEY= FROM= PROXY=
while [[ $# -gt 0 ]]; do
  case "$1" in
    --key) KEY="${2:?}"; shift 2 ;;
    --from) FROM="${2:?}"; shift 2 ;;
    --proxy) PROXY="${2:?}"; shift 2 ;;
    *) die "Unknown option: $1" ;;
  esac
done
ADDRESS='^[0-9]{1,3}(\.[0-9]{1,3}){3}$'
[[ $EUID -eq 0 ]] || die "Run with sudo."
[[ $ROLE == node || $ROLE == panel ]] || die "Say which role this host has: node or panel."
[[ -f "$KEY" && "$FROM" =~ $ADDRESS ]] || die "--key and --from are required."
[[ -z "$PROXY" || "$PROXY" =~ $ADDRESS ]] || die "--proxy must be an IPv4 address."
# Windows ends the line with a carriage return.
PUBLIC=$(tr -d '\r' < "$KEY")
[[ "$PUBLIC" =~ ^ssh-ed25519\ [A-Za-z0-9+/=]+(\ [A-Za-z0-9@._-]+)?$ ]] || die "$KEY is not an ed25519 public key."
for tool in docker jq flock curl openssl sha256sum; do command -v "$tool" >/dev/null || die "$tool is missing."; done
docker compose version >/dev/null || die "Docker Compose is missing."

GROUP=docker
if [[ $ROLE == node ]]; then
  # The node's own daemon. The deploy account gets no access to the host's main Docker.
  GROUP=arcadenode-docker
  systemctl is-active --quiet arcadenode-docker && [[ -e /etc/systemd/system/arcadenode-quota.service ]] || die "Run prepare-node.sh first."
  mountpoint -q /srv/arcadenode-quota || die "/srv/arcadenode-quota is not mounted."
  if owner=$(docker -H unix:///run/arcadenode-docker/docker.sock container inspect --format '{{index .Config.Labels "com.docker.compose.project"}}' arcadenode-files 2>/dev/null) &&
    [[ "$owner" != arcadenode-node ]]; then
    die "A container named arcadenode-files was started by hand. Note its settings, remove it and run this again."
  fi
fi
getent group "$GROUP" >/dev/null || die "The group $GROUP does not exist."

ACCOUNT=arcadenode-deploy
id "$ACCOUNT" >/dev/null 2>&1 || useradd --system --create-home --home-dir "/home/$ACCOUNT" --shell /bin/bash "$ACCOUNT"
usermod --append --groups "$GROUP" "$ACCOUNT"

install -d -m 0755 /opt/arcadenode-deploy
install -d -o "$ACCOUNT" -g "$ACCOUNT" -m 0750 /var/lib/arcadenode-deploy
install -d -m 0755 /etc/arcadenode
install -m 0755 "$SOURCE/arcadenode-deploy" /opt/arcadenode-deploy/arcadenode-deploy
if [[ $ROLE == node ]]; then
  install -m 0755 "$SOURCE/arcadenode-quota-update" /opt/arcadenode-deploy/arcadenode-quota-update
  install -m 0644 "$SOURCE/compose.node.yml" /opt/arcadenode-deploy/compose.node.yml
  install -d -o 10001 -g 10001 -m 0700 /var/lib/arcadenode/backups /var/lib/arcadenode/restores
  RULE=$(mktemp)
  echo "$ACCOUNT ALL=(root) NOPASSWD: /opt/arcadenode-deploy/arcadenode-quota-update" > "$RULE"
  visudo -cf "$RULE" >/dev/null || die "sudo refused the rule for the quota driver."
  install -m 0440 "$RULE" /etc/sudoers.d/arcadenode-deploy
  rm -f "$RULE"
else
  install -m 0644 "$SOURCE/../../docker-compose.yml" /opt/arcadenode-deploy/docker-compose.yml
  install -m 0644 "$SOURCE/compose.panel.yml" /opt/arcadenode-deploy/compose.panel.yml
  if [[ -n "$PROXY" ]]; then
    printf 'set_real_ip_from %s;\nreal_ip_header X-Forwarded-For;\n' "$PROXY" > /opt/arcadenode-deploy/real-ip.conf
  elif [[ ! -e /opt/arcadenode-deploy/real-ip.conf ]]; then
    echo '# No reverse proxy.' > /opt/arcadenode-deploy/real-ip.conf
  fi
  chmod 0644 /opt/arcadenode-deploy/real-ip.conf
fi

CONFIG=/etc/arcadenode/deploy.env
if [[ ! -e $CONFIG ]]; then
  if [[ $ROLE == node ]]; then
    printf '%s\n' '# Private address of this node, as listed under FileNodes in the panel configuration.' 'FILES_BIND_IP=' 'FILES_PORT=8443' > $CONFIG
  else cp "$SOURCE/../../.env.example" $CONFIG; fi
fi
chown "root:$ACCOUNT" $CONFIG
chmod 0640 $CONFIG

install -d -o root -g "$ACCOUNT" -m 0750 "/home/$ACCOUNT/.ssh"
echo "restrict,from=\"$FROM\",command=\"/opt/arcadenode-deploy/arcadenode-deploy $ROLE\" $PUBLIC" > "/home/$ACCOUNT/.ssh/authorized_keys"
chown "root:$ACCOUNT" "/home/$ACCOUNT/.ssh/authorized_keys"
chmod 0640 "/home/$ACCOUNT/.ssh/authorized_keys"

echo "Ready: $ROLE. Fill in $CONFIG before the first deploy."
if [[ $ROLE == panel ]]; then
  NODES=$(sed -n 's/^NODE_CONFIG_FILE=//p' $CONFIG | tail -n 1)
  if [[ -f "$NODES" ]] && [[ "$(jq '.Docker.Images // [] | length' "$NODES")" != 0 ]]; then
    echo "Warning: remove Docker.Images from $NODES. Releases set the game images, and that file would override them." >&2
  fi
fi
