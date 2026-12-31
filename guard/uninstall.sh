#!/usr/bin/env bash
# Removes ArcadeNode Guard and only its own nftables table. The configuration stays.
set -Eeuo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
[[ $EUID -eq 0 ]] || { echo "Run with sudo." >&2; exit 1; }
systemctl disable --now arcadenode-guard.service 2>/dev/null || true
nft delete table inet arcadeguard 2>/dev/null || true
rm -rf /usr/local/lib/arcadenode-guard /var/lib/arcadenode-guard /etc/systemd/system/arcadenode-guard.service
systemctl daemon-reload
