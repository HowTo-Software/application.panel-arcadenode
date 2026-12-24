#!/usr/bin/env bash
# Run as root on a node (.200 or .201) to open a RANGE of game ports (TCP+UDP) for ArcadeNode servers.
#   sudo ./root-31-game-ports.sh 20000-20999          # open
#   sudo ./root-31-game-ports.sh --remove 20000-20999 # close again
# Only adds INPUT ACCEPT rules for exactly that range (tagged "arcadenode-game-ports") and a small systemd unit that
# re-applies them at boot. Nothing else is touched: Ptero's rules, dockerd and wings are not read or restarted.
# It REFUSES ranges that overlap Pterodactyl's ports or our own service ports.
# Remember: this only opens the HOST. For players outside the LAN the router must also forward the range to this host,
# and the public domain's DNS must point at the router's public IP.
set -euo pipefail
action=add; [ "${1:-}" = "--remove" ] && { action=remove; shift; }
range="${1:?usage: $0 [--remove] START-END (e.g. 20000-20999)}"
[[ "$range" =~ ^([0-9]{4,5})-([0-9]{4,5})$ ]] || { echo "range must look like 20000-20999" >&2; exit 2; }
start="${BASH_REMATCH[1]}"; end="${BASH_REMATCH[2]}"
(( start >= 1024 && end <= 65535 && start <= end && end - start < 5000 )) || { echo "range must be inside 1024-65535 and at most 5000 ports" >&2; exit 2; }

# Ports that belong to Ptero (taken from its listening sockets) or to this stack: never open or overlap these.
reserved=(2022 2023 2376 3000 4000 4010 8080 8443 8444 11434 "7000-7061" "7103-7113")
for item in "${reserved[@]}"; do
  lo="${item%-*}"; hi="${item#*-}"
  if (( start <= hi && end >= lo )); then echo "refused: $range overlaps reserved ports $item" >&2; exit 3; fi
done

tag="arcadenode-game-ports"
rule() { # $1 = -C | -I | -D, $2 = proto
  iptables "$1" INPUT -p "$2" --dport "$start:$end" -m comment --comment "$tag $range" -j ACCEPT
}
for proto in tcp udp; do
  if [ "$action" = add ]; then rule -C "$proto" 2>/dev/null || rule -I "$proto"
  else while rule -C "$proto" 2>/dev/null; do rule -D "$proto"; done; fi
done

# Persist: one line per range in a file, re-applied by a oneshot unit at boot.
list=/etc/arcadenode-game-ports.list
touch "$list"; chmod 600 "$list"
grep -vxF "$range" "$list" > "$list.tmp" || true; mv "$list.tmp" "$list"
[ "$action" = add ] && echo "$range" >> "$list"
cat > /usr/local/sbin/arcadenode-game-ports.sh <<'APPLY'
#!/usr/bin/env bash
while read -r range; do
  [[ "$range" =~ ^([0-9]+)-([0-9]+)$ ]] || continue
  for proto in tcp udp; do
    iptables -C INPUT -p "$proto" --dport "${BASH_REMATCH[1]}:${BASH_REMATCH[2]}" -m comment --comment "arcadenode-game-ports $range" -j ACCEPT 2>/dev/null ||
      iptables -I INPUT -p "$proto" --dport "${BASH_REMATCH[1]}:${BASH_REMATCH[2]}" -m comment --comment "arcadenode-game-ports $range" -j ACCEPT
  done
done < /etc/arcadenode-game-ports.list
APPLY
chmod 755 /usr/local/sbin/arcadenode-game-ports.sh
cat > /etc/systemd/system/arcadenode-game-ports.service <<'UNIT'
[Unit]
Description=ArcadeNode game port ranges (INPUT accept)
After=network-online.target arcadenode-nat.service
[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/local/sbin/arcadenode-game-ports.sh
[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload; systemctl enable arcadenode-game-ports.service >/dev/null
echo "$action $range done. Active rules:"; iptables -S INPUT | grep "$tag" || echo "(none)"
