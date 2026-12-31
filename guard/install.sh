#!/usr/bin/env bash
# Installs or updates ArcadeNode Guard on this node. Run with sudo. An existing configuration is kept.
set -Eeuo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
SOURCE="$(cd "$(dirname "$0")" && pwd)"
die() { echo "$*" >&2; exit 1; }
[[ $EUID -eq 0 ]] || die "Run with sudo."
for tool in python3 nft systemctl; do command -v "$tool" >/dev/null || die "$tool is missing."; done
install -D -m 0644 "$SOURCE/arcadenode_guard.py" /usr/local/lib/arcadenode-guard/arcadenode_guard.py
install -d -m 0755 /etc/arcadenode
[[ -e /etc/arcadenode/guard.json ]] || install -m 0600 "$SOURCE/guard.example.json" /etc/arcadenode/guard.json
python3 -I /usr/local/lib/arcadenode-guard/arcadenode_guard.py --check >/dev/null || die "Fix /etc/arcadenode/guard.json and run again."
install -m 0644 "$SOURCE/arcadenode-guard.service" /etc/systemd/system/arcadenode-guard.service
systemctl daemon-reload
systemctl enable --quiet arcadenode-guard.service
systemctl restart arcadenode-guard.service
echo "Installed. Settings: /etc/arcadenode/guard.json. Logs: journalctl -u arcadenode-guard -f"
