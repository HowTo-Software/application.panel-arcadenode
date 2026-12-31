"""Runs inside the ag-node namespace created by smoke_test.sh."""
import ipaddress
import socket
import subprocess
import sys
import tempfile
import threading
import time

import arcadenode_guard as guard

SENDER = """
import socket, sys, time
s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
while True:
    s.sendto(b'x' * 20, (sys.argv[1], 16261))
    time.sleep(float(sys.argv[2]))
"""
received = {}


def listen(address):
    server = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    server.bind((address, 16261))
    while True:
        _, (ip, _) = server.recvfrom(64)
        received[ip] = received.get(ip, 0) + 1


def arrives(ip):
    before = received.get(ip, 0)
    time.sleep(1.5)
    return received.get(ip, 0) > before


def expect(condition, message):
    if not condition:
        sys.exit("FAILED: " + message)
    print("ok:", message)


subprocess.run(["nft", "add", "table", "inet", "unrelated"], check=True)
for address in ("9.9.9.1", "1.1.1.2"):
    threading.Thread(target=listen, args=(address,), daemon=True).start()

config = {**guard.DEFAULTS, "mode": "enforce", "interval": 1, "source_pps": 200, "total_pps": 500,
          "state_file": tempfile.mkdtemp() + "/state.json"}
config["game_ports"] = guard.parse_ports(["16261"])
config["allow"] = [ipaddress.IPv4Network("1.1.1.0/24")]
firewall = guard.Firewall()
service = guard.Guard(config, firewall)
threading.Thread(target=service.run, daemon=True).start()
time.sleep(1)

senders = [subprocess.Popen(["ip", "netns", "exec", ns, "python3", "-c", SENDER, target, delay])
           for ns, target, delay in (("ag-loud", "9.9.9.1", "0.0005"), ("ag-player", "1.1.1.2", "0.05"))]
try:
    time.sleep(6)
    expect(list(service.blocks) == ["9.9.9.9"], "only the loud source was blocked")
    expect(not arrives("9.9.9.9"), "blocked packets do not reach the game")
    expect(arrives("1.1.1.1"), "the normal player still gets through")
    expect(service.detector.incident is not None and service.status["pps"] >= 500, "a blocked flood still counts as ongoing")
    expect(not service.block("1.1.1.1", 60)[0], "an allowed address cannot be blocked")
    config["mode"] = "observe"
    service.unblock("9.9.9.9")
    expect(arrives("9.9.9.9"), "unblocking restores the traffic")
    firewall.block("9.9.9.9", 3)
    expect(not arrives("9.9.9.9"), "a short block applies")
    time.sleep(3)
    expect(arrives("9.9.9.9"), "a block expires by itself")
finally:
    for sender in senders:
        sender.kill()

subprocess.run(["nft", "delete", "table", "inet", guard.TABLE], check=True)
tables = subprocess.run(["nft", "list", "tables"], capture_output=True, text=True, check=True).stdout
expect("unrelated" in tables and guard.TABLE not in tables, "removal touches only the guard's table")
