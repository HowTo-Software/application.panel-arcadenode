import ipaddress
import json
import os
import tempfile
import time
import unittest

import arcadenode_guard as guard

# Real public addresses are needed because documentation ranges are not "global"; these are public resolvers.
SOURCE, OTHER = "9.9.9.9", "1.1.1.1"


class FakeFirewall:
    def __init__(self):
        self.blocked = {}

    def setup(self, ports):
        pass

    def block(self, ip, seconds):
        self.blocked[ip] = seconds

    def unblock(self, ip):
        self.blocked.pop(ip, None)


def make(**settings):
    directory = tempfile.mkdtemp()
    config = {**guard.DEFAULTS, "state_file": os.path.join(directory, "state.json"), **settings}
    config["game_ports"] = guard.parse_ports(config["game_ports"])
    config["allow"] = [ipaddress.IPv4Network(item) for item in config["allow"]]
    return guard.Guard(config, FakeFirewall())


def sample(packets, sources):
    return packets, packets * 64, {(ip, 16261): count for ip, count in sources.items()}


class GuardTests(unittest.TestCase):
    def test_ports_are_validated_and_merged(self):
        self.assertEqual(guard.parse_ports(["20-30", "25-40", "41", 7014]), [(20, 41), (7014, 7014)])
        for bad in (["0"], ["70000"], ["9-1"], ["x"], []):
            with self.assertRaises(ValueError):
                guard.parse_ports(bad)

    def test_only_public_addresses_outside_the_allow_list_can_be_blocked(self):
        allow = [ipaddress.IPv4Network("1.1.1.0/24")]
        self.assertEqual(guard.blockable(SOURCE, allow), SOURCE)
        for address in (OTHER, "192.168.1.1", "10.0.0.1", "127.0.0.1", "100.64.0.1", "224.0.0.1",
                        "0.0.0.0", "255.255.255.255", "::1", "9.9.9.0/24", "a; drop", None):
            self.assertIsNone(guard.blockable(address, allow), address)

    def test_normal_play_opens_no_incident(self):
        service = make()
        for second in range(1, 10):
            service.tick(second * 5, sample((second - 1) * 1500, {}), sample(second * 1500, {SOURCE: second * 210}), 5)
        self.assertFalse(service.events)

    def test_observe_reports_and_does_not_block(self):
        service = make()
        for second in range(1, 4):
            service.tick(second * 5, sample((second - 1) * 100_000, {SOURCE: (second - 1) * 100_000}),
                         sample(second * 100_000, {SOURCE: second * 100_000}), 5)
        self.assertEqual([e["type"] for e in service.events], ["start"])
        self.assertEqual(service.events[0]["sources"][0], {"ip": SOURCE, "pps": 20000, "port": 16261, "blocked": False})
        self.assertFalse(service.firewall.blocked)

    def test_enforce_blocks_only_the_loud_source_after_two_samples(self):
        service = make(mode="enforce")
        first = sample(0, {})
        second = sample(100_000, {SOURCE: 99_000, OTHER: 200})
        third = sample(200_000, {SOURCE: 198_000, OTHER: 400})
        service.tick(5, first, second, 5)
        self.assertFalse(service.firewall.blocked)
        service.tick(10, second, third, 5)
        self.assertEqual(list(service.firewall.blocked), [SOURCE])

    def test_many_loud_sources_are_reported_but_not_blocked(self):
        service = make(mode="enforce", max_auto_sources=1, source_pps=100)
        service.tick(5, sample(0, {}), sample(100_000, {SOURCE: 5000, OTHER: 5000}), 5)
        service.tick(10, sample(100_000, {}), sample(200_000, {SOURCE: 5000, OTHER: 5000}), 5)
        self.assertTrue(service.events)
        self.assertFalse(service.firewall.blocked)

    def test_incident_ends_after_a_quiet_minute(self):
        service = make()
        service.tick(5, sample(0, {}), sample(100_000, {}), 5)
        service.tick(10, sample(100_000, {}), sample(200_000, {}), 5)
        service.tick(40, sample(200_000, {}), sample(200_000, {}), 5)
        service.tick(75, sample(200_000, {}), sample(200_000, {}), 5)
        self.assertEqual([e["type"] for e in service.events], ["start", "end"])

    def test_attacker_stays_listed_until_after_the_incident_ends(self):
        service = make(mode="enforce")
        service.tick(5, sample(0, {}), sample(100_000, {SOURCE: 100_000}), 5)
        service.tick(10, sample(100_000, {SOURCE: 100_000}), sample(200_000, {SOURCE: 200_000}), 5)
        self.assertTrue(service.events[-1]["sources"][0]["blocked"])
        service.tick(80, sample(200_000, {}), sample(200_000, {OTHER: 100}), 5)
        end = service.events[-1]
        self.assertEqual(end["type"], "end")
        self.assertEqual((end["sources"][0]["ip"], end["sources"][0]["pps"]), (SOURCE, 20000))

    def test_a_failed_sample_does_not_stop_the_service(self):
        class Broken(FakeFirewall):
            def read(self):
                raise OSError("nft")

        service = make()
        service.firewall = Broken()
        self.assertEqual(service.step("before", 1), ("before", 1))

    def test_commands_run_once_and_blocks_survive_a_restart(self):
        service = make(max_blocks=1)
        service.run_command({"id": "a", "action": "block", "ip": SOURCE, "ttl": 10 ** 9})
        self.assertEqual(service.firewall.blocked[SOURCE], guard.MAX_TTL)
        service.firewall.blocked.clear()
        service.run_command({"id": "a", "action": "block", "ip": SOURCE})
        self.assertFalse(service.firewall.blocked)
        self.assertEqual(service.block(OTHER, 60), (False, "The block list is full."))
        restarted = guard.Guard(service.config, FakeFirewall())
        restarted.start()
        self.assertIn(SOURCE, restarted.firewall.blocked)
        restarted.run_command({"id": "b", "action": "unblock", "ip": SOURCE})
        self.assertFalse(restarted.firewall.blocked)

    def test_expired_blocks_are_forgotten(self):
        service = make()
        service.blocks[SOURCE] = time.time() - 1
        service.tick(time.time(), sample(0, {}), sample(0, {}), 5)
        self.assertFalse(service.blocks)

    def test_events_stay_queued_while_the_bot_is_unreachable(self):
        class Down:
            def send(self, payload):
                raise OSError("down")

        service = make()
        service.reporter = Down()
        service.events.append({"type": "start"})
        with self.assertRaises(OSError):
            service.report()
        self.assertEqual(len(service.events), 1)

    def test_signature_matches_the_vector_shared_with_the_bot(self):
        self.assertEqual(guard.sign("s" * 32, "req", "node-a", "1700000000", "abc", body=b"{}"),
                         "d46c5e04169f9c2fefb0e5ad84f11892fa7297c0874249a4c5231845cc3339a2")

    def test_url_rules(self):
        guard.check_url("https://bot.example.test")
        guard.check_url("http://127.0.0.1:8800")
        for bad in ("http://example.com", "http://8.8.8.8", "ftp://127.0.0.1", "bot"):
            with self.assertRaises(ValueError):
                guard.check_url(bad)

    def test_counters_are_read_from_the_nft_listing(self):
        listing = json.loads("""[{"counter":{"name":"game_udp","packets":7,"bytes":448}},
          {"set":{"name":"seen","elem":[{"elem":{"val":{"concat":["9.9.9.9",16261]},"counter":{"packets":7,"bytes":448}}}]}}]""")
        self.assertEqual(guard.parse_table(listing), (7, 448, {("9.9.9.9", 16261): 7}))


if __name__ == "__main__":
    unittest.main()
