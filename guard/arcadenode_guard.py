#!/usr/bin/env python3
"""ArcadeNode Guard: watches UDP traffic to the game ports of one node, reports floods and drops blocked sources.

Runs as a host service with CAP_NET_ADMIN only and uses its own nftables table. See README.md.
"""
import argparse
import collections
import hashlib
import hmac
import ipaddress
import json
import logging
import os
import re
import secrets
import socket
import subprocess
import threading
import time
import urllib.parse
import urllib.request

TABLE = "arcadeguard"
MAX_BODY = 64 * 1024
MAX_TTL = 7 * 24 * 3600
log = logging.getLogger("arcadenode-guard")

DEFAULTS = {
    "mode": "observe",          # observe: report only. enforce: also block the loudest sources on its own.
    "game_ports": ["7000-7100", "16261-16300", "20000-20999"],
    "allow": [],                # never blocked, on top of every non-public address
    "total_pps": 5000,          # UDP packets/s to all game ports that opens an incident
    "total_mbps": 80,           # or Mbit/s
    "source_pps": 2000,         # one source above this opens an incident and is the only kind blocked automatically
    "block_seconds": 3600,
    "max_blocks": 500,
    "max_auto_sources": 200,    # more loud sources than this looks spoofed: report, do not block on its own
    "interval": 5,
    "node": socket.gethostname(),
    "url": "",                  # base URL of the security bot; empty keeps everything local
    "secret": "",
    "state_file": "/var/lib/arcadenode-guard/state.json",
}


# ---- Settings and addresses

def parse_ports(items):
    ranges = []
    for item in items:
        match = re.fullmatch(r"(\d{1,5})(?:-(\d{1,5}))?", str(item))
        if not match:
            raise ValueError(f"Invalid port range: {item}")
        first, last = int(match[1]), int(match[2] or match[1])
        if not 1 <= first <= last <= 65535:
            raise ValueError(f"Invalid port range: {item}")
        ranges.append((first, last))
    ranges.sort()
    merged = []
    for first, last in ranges:
        if merged and first <= merged[-1][1] + 1:
            merged[-1] = (merged[-1][0], max(last, merged[-1][1]))
        else:
            merged.append((first, last))
    if not merged:
        raise ValueError("Configure at least one game port.")
    return merged


def blockable(address, allow):
    """A single public IPv4 address that is not on the allow list, or None."""
    try:
        ip = ipaddress.IPv4Address(address)
    except ValueError:
        return None
    if not ip.is_global or ip.is_multicast or any(ip in network for network in allow):
        return None
    return str(ip)


def load_config(path):
    with open(path, encoding="utf-8") as file:
        given = json.load(file)
    unknown = set(given) - set(DEFAULTS)
    if unknown:
        raise ValueError(f"Unknown settings: {', '.join(sorted(unknown))}")
    config = {**DEFAULTS, **given}
    if config["mode"] not in ("observe", "enforce"):
        raise ValueError("mode must be observe or enforce.")
    if not re.fullmatch(r"[A-Za-z0-9._-]{1,64}", config["node"]):
        raise ValueError("node may only use letters, digits, dot, dash and underscore.")
    for key in ("total_pps", "total_mbps", "source_pps", "block_seconds", "max_blocks", "max_auto_sources", "interval"):
        if not isinstance(config[key], int) or config[key] < 1:
            raise ValueError(f"{key} must be a positive whole number.")
    config["game_ports"] = parse_ports(config["game_ports"])
    config["allow"] = [ipaddress.IPv4Network(item) for item in config["allow"]]
    if config["url"]:
        check_url(config["url"])
        if len(config["secret"]) < 32:
            raise ValueError("secret needs at least 32 characters.")
    return config


def check_url(url):
    """HTTPS anywhere; plain HTTP only to a literal private or loopback address."""
    parts = urllib.parse.urlsplit(url)
    if parts.scheme == "https" and parts.hostname:
        return
    if parts.scheme == "http" and parts.hostname:
        try:
            address = ipaddress.ip_address(parts.hostname)
        except ValueError:
            address = None
        if address and (address.is_private or address.is_loopback):
            return
    raise ValueError("url must use https, or http with a private IP address.")


# ---- Protocol shared with the bot

def sign(secret, *parts, body):
    message = "\n".join([*parts, hashlib.sha256(body).hexdigest()]).encode()
    return hmac.new(secret.encode(), message, hashlib.sha256).hexdigest()


class Reporter:
    def __init__(self, url, node, secret, timeout=10):
        self.url, self.node, self.secret, self.timeout = url.rstrip("/") + "/v1/report", node, secret, timeout

    def send(self, payload):
        """Posts one report and returns the bot's commands. Raises OSError or ValueError."""
        body = json.dumps(payload, separators=(",", ":")).encode()
        stamp, nonce = str(int(time.time())), secrets.token_hex(16)
        request = urllib.request.Request(self.url, data=body, method="POST", headers={
            "Content-Type": "application/json",
            "X-Guard-Node": self.node,
            "X-Guard-Time": stamp,
            "X-Guard-Nonce": nonce,
            "X-Guard-Signature": sign(self.secret, "req", self.node, stamp, nonce, body=body),
        })
        with urllib.request.urlopen(request, timeout=self.timeout) as response:
            answer = response.read(MAX_BODY + 1)
            given = response.headers.get("X-Guard-Signature", "")
        # The answer is bound to this request's nonce, so an old one cannot be replayed.
        if len(answer) > MAX_BODY or not hmac.compare_digest(given, sign(self.secret, "res", self.node, nonce, body=answer)):
            raise ValueError("The bot's answer is not signed with this node's secret.")
        return json.loads(answer)["commands"]


# ---- nftables

def ruleset(ports):
    elements = ", ".join(str(a) if a == b else f"{a}-{b}" for a, b in ports)
    # "table; delete table; table" replaces only this table, in one transaction.
    return f"""table inet {TABLE}
delete table inet {TABLE}
table inet {TABLE} {{
    set blocked {{ type ipv4_addr; flags timeout; }}
    set seen {{ type ipv4_addr . inet_service; size 16384; flags dynamic,timeout; timeout 30s; }}
    counter game_udp {{ }}
    counter dropped {{ }}
    chain ingress {{
        type filter hook prerouting priority -300; policy accept;
        udp dport {{ {elements} }} counter name game_udp
        meta nfproto ipv4 udp dport {{ {elements} }} update @seen {{ ip saddr . udp dport counter }}
        # After counting, so that a blocked flood still shows as ongoing.
        ip saddr @blocked counter name dropped drop
    }}
}}
"""


class Firewall:
    def _nft(self, *args, stdin=None):
        return subprocess.run(["nft", *args], input=stdin, capture_output=True, text=True, check=True, timeout=20).stdout

    def setup(self, ports):
        self._nft("-f", "-", stdin=ruleset(ports))

    def block(self, ip, seconds):
        # Delete first so that a repeated block takes the new expiry.
        self.unblock(ip)
        self._nft("add", "element", "inet", TABLE, "blocked", f"{{ {ip} timeout {int(seconds)}s }}")

    def unblock(self, ip):
        try:
            self._nft("delete", "element", "inet", TABLE, "blocked", f"{{ {ip} }}")
        except subprocess.CalledProcessError:
            pass  # not there

    def read(self):
        """(total packets, total bytes, {(source, port): packets}) since the table was created."""
        listing = json.loads(self._nft("-j", "list", "table", "inet", TABLE))["nftables"]
        return parse_table(listing)


def parse_table(listing):
    packets = size = 0
    sources = {}
    for item in listing:
        counter = item.get("counter")
        if counter and counter.get("name") == "game_udp":
            packets, size = counter["packets"], counter["bytes"]
        current = item.get("set")
        if current and current.get("name") == "seen":
            for entry in current.get("elem", []):
                element = entry["elem"]
                ip, port = element["val"]["concat"]
                sources[(ip, port)] = element.get("counter", {}).get("packets", 0)
    return packets, size, sources


# ---- Detection

def rates(before, after, seconds):
    pps = max(0, after[0] - before[0]) / seconds
    mbps = max(0, after[1] - before[1]) * 8 / seconds / 1e6
    by_source = collections.defaultdict(lambda: [0.0, collections.Counter()])
    for key, count in after[2].items():
        old = before[2].get(key, 0)
        # An entry that expired and came back starts again from zero.
        rate = (count - old if count >= old else count) / seconds
        if rate > 0:
            by_source[key[0]][0] += rate
            by_source[key[0]][1][key[1]] += rate
    top = sorted(by_source.items(), key=lambda item: -item[1][0])
    return pps, mbps, [(ip, value[0], value[1].most_common(1)[0][0]) for ip, value in top]


class Detector:
    """Opens an incident after two loud samples and closes it after a quiet minute."""

    def __init__(self, config, repeat=30, quiet=60):
        self.config, self.repeat, self.quiet = config, repeat, quiet
        self.loud = 0
        self.incident = None

    def feed(self, now, pps, mbps, sources):
        c = self.config
        noisy = pps >= c["total_pps"] or mbps >= c["total_mbps"] or (sources and sources[0][1] >= c["source_pps"])
        self.loud = self.loud + 1 if noisy else 0
        if noisy and (self.incident or self.loud >= 2):
            new = self.incident is None
            if new:
                self.incident = {"id": secrets.token_hex(6), "started": int(now), "peak_pps": 0, "peak_mbps": 0, "sent": 0, "top": {}}
            state = self.incident
            state["last"] = now
            state["peak_pps"] = max(state["peak_pps"], round(pps))
            state["peak_mbps"] = max(state["peak_mbps"], round(mbps, 1))
            # Peaks are kept for the whole incident: the last sample usually holds only players.
            top = state["top"]
            for ip, rate, port in sources[:100]:
                if rate > top.get(ip, (0, 0))[0]:
                    top[ip] = (rate, port)
            if len(top) > 100:
                state["top"] = dict(sorted(top.items(), key=lambda item: -item[1][0])[:100])
            if new or now - state["sent"] >= self.repeat:
                state["sent"] = now
                return self._event("start" if new else "update", pps, mbps, sources)
        elif self.incident and now - self.incident["last"] >= self.quiet:
            event = self._event("end", pps, mbps, sources)
            self.incident = None
            return event
        return None

    def _event(self, kind, pps, mbps, sources):
        state = self.incident
        return {
            "type": kind, "incident": state["id"], "started": state["started"],
            "pps": round(pps), "mbps": round(mbps, 1),
            "peak_pps": state["peak_pps"], "peak_mbps": state["peak_mbps"],
            "source_count": len(sources),
            "sources": [{"ip": ip, "pps": round(rate), "port": port} for ip, (rate, port)
                        in sorted(state["top"].items(), key=lambda item: -item[1][0])[:15]],
        }


# ---- The service

class Guard:
    def __init__(self, config, firewall, reporter=None):
        self.config, self.firewall, self.reporter = config, firewall, reporter
        self.detector = Detector(config)
        self.blocks = {}   # ip -> expiry (epoch)
        self.events = collections.deque(maxlen=200)
        self.results = {}  # command id -> result, resent until the bot stops asking
        self.commands = collections.deque()
        self.status = {"pps": 0, "mbps": 0.0}
        self.lock = threading.Lock()

    def start(self):
        self.firewall.setup(self.config["game_ports"])
        try:
            with open(self.config["state_file"], encoding="utf-8") as file:
                saved = json.load(file)
        except (OSError, ValueError):
            saved = {}
        now = time.time()
        for ip, expires in saved.items():
            if expires - now > 1 and blockable(ip, self.config["allow"]):
                self.firewall.block(ip, expires - now)
                self.blocks[ip] = expires

    def _save(self):
        path = self.config["state_file"]
        with open(path + ".new", "w", encoding="utf-8") as file:
            json.dump(self.blocks, file)
        os.replace(path + ".new", path)

    def block(self, address, seconds):
        ip = blockable(address, self.config["allow"])
        if ip is None:
            return False, "Address is private, reserved, invalid or on the allow list."
        with self.lock:
            if ip not in self.blocks and len(self.blocks) >= self.config["max_blocks"]:
                return False, "The block list is full."
            seconds = max(60, min(int(seconds), MAX_TTL))
            self.firewall.block(ip, seconds)
            self.blocks[ip] = time.time() + seconds
            self._save()
        return True, f"Blocked for {seconds}s."

    def unblock(self, address):
        try:
            ip = str(ipaddress.IPv4Address(address))
        except ValueError:
            return False, "Invalid address."
        with self.lock:
            self.firewall.unblock(ip)
            found = self.blocks.pop(ip, None)
            self._save()
        return True, "Unblocked." if found else "It was not blocked."

    def run_command(self, command):
        key = str(command.get("id", ""))
        if not key or key in self.results:
            return
        try:
            if command.get("action") == "block":
                ok, message = self.block(command.get("ip"), command.get("ttl") or self.config["block_seconds"])
            elif command.get("action") == "unblock":
                ok, message = self.unblock(command.get("ip"))
            else:
                ok, message = False, "Unknown action."
        except (OSError, subprocess.SubprocessError, TypeError, ValueError) as error:
            ok, message = False, f"Failed: {type(error).__name__}"
        log.info("Command %s %s %s: %s", key, command.get("action"), command.get("ip"), message)
        self.results[key] = {"id": key, "ok": ok, "message": message}
        while len(self.results) > 200:
            del self.results[next(iter(self.results))]

    def tick(self, now, before, after, seconds):
        now_blocked = {ip: expires for ip, expires in self.blocks.items() if expires > now}
        with self.lock:
            self.blocks = now_blocked
        while self.commands:
            self.run_command(self.commands.popleft())
        pps, mbps, sources = rates(before, after, seconds)
        self.status = {"pps": round(pps), "mbps": round(mbps, 1)}
        event = self.detector.feed(now, pps, mbps, sources)
        if self.detector.incident and self.config["mode"] == "enforce":
            loud = [ip for ip, rate, _ in sources if rate >= self.config["source_pps"]]
            if len(loud) <= self.config["max_auto_sources"]:
                for ip in loud:
                    if ip not in self.blocks and self.block(ip, self.config["block_seconds"])[0]:
                        log.warning("Blocked %s automatically.", ip)
        if event:
            for source in event["sources"]:
                source["blocked"] = source["ip"] in self.blocks
            log.warning("Incident %s %s: %s pps, %s Mbit/s, %s sources", event["incident"], event["type"],
                        event["pps"], event["mbps"], event["source_count"])
            log.warning("Loudest sources: %s", ", ".join(f"{s['ip']} {s['pps']}p/s :{s['port']}" for s in event["sources"][:5]))
            self.events.append(event)

    def report(self):
        """One exchange with the bot. Events stay queued until the bot has them."""
        events = list(self.events)[:20]
        with self.lock:
            blocked = [{"ip": ip, "expires": int(expires)} for ip, expires in list(self.blocks.items())[:500]]
        payload = {"mode": self.config["mode"], **self.status, "blocked": blocked,
                   "events": events, "results": list(self.results.values())[-50:]}
        commands = self.reporter.send(payload)
        for event in events:
            if self.events and self.events[0] is event:
                self.events.popleft()
        self.commands.extend(commands)

    def report_forever(self):
        while True:
            try:
                self.report()
            except Exception as error:  # this thread must survive anything the network does
                log.warning("Could not reach the bot: %s: %s", type(error).__name__, error)
            time.sleep(self.config["interval"])

    def run(self):
        self.start()
        if self.reporter:
            threading.Thread(target=self.report_forever, daemon=True).start()
        before, then = self.firewall.read(), time.monotonic()
        log.info("Watching UDP game ports in %s mode.", self.config["mode"])
        while True:
            time.sleep(self.config["interval"])
            before, then = self.step(before, then)

    def step(self, before, then):
        """One sample. A failure is logged and skipped, so the open incident and queued events survive."""
        try:
            after, now = self.firewall.read(), time.monotonic()
            self.tick(time.time(), before, after, now - then)
        except Exception:
            log.exception("Sample failed")
            return before, then
        return after, now


def main():
    parser = argparse.ArgumentParser(description="ArcadeNode Guard")
    parser.add_argument("--config", default="/etc/arcadenode/guard.json")
    parser.add_argument("--check", action="store_true", help="validate the settings and print the nftables rules")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    config = load_config(args.config)
    if args.check:
        print(ruleset(config["game_ports"]))
        return
    reporter = Reporter(config["url"], config["node"], config["secret"]) if config["url"] else None
    Guard(config, Firewall(), reporter).run()


if __name__ == "__main__":
    main()
