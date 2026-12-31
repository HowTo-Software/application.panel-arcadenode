#!/usr/bin/env bash
# Real nftables check in throwaway network namespaces. Needs root, iproute2 and nft. The host firewall is not touched.
set -Eeuo pipefail
cd "$(dirname "$0")"
cleanup() { for ns in ag-node ag-loud ag-player; do ip netns del "$ns" 2>/dev/null || true; done; }
trap cleanup EXIT
cleanup
for ns in ag-node ag-loud ag-player; do ip netns add "$ns"; ip -n "$ns" link set lo up; done
# The guard only blocks public addresses, so the isolated namespaces use two of them.
link() {
  ip link add "$1" netns ag-node type veth peer name eth0 netns "$2"
  ip -n ag-node address add "$3/24" dev "$1"; ip -n ag-node link set "$1" up
  ip -n "$2" address add "$4/24" dev eth0; ip -n "$2" link set eth0 up
}
link loud ag-loud 9.9.9.1 9.9.9.9
link player ag-player 1.1.1.2 1.1.1.1
ip netns exec ag-node python3 smoke_node.py
