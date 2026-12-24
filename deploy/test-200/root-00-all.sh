#!/usr/bin/env bash
# THE command to run as root on 192.168.1.200 (from this directory):   sudo bash root-00-all.sh
# Runs 01..04 in order. Each step can also be run alone. Read them first; nothing here restarts Ptero's Docker.
set -euo pipefail
cd "$(dirname "$0")"
bash root-01-prepare.sh && bash root-02-certs.sh && bash root-03-secrets.sh && bash root-04-docker.sh
