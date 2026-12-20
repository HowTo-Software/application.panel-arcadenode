# Test stack on 192.168.1.200 / Pilha de teste no 192.168.1.200

**EN** — Runs ArcadeNode in Docker next to Pterodactyl on the same host, to test provisioning, downloads and Project Zomboid. Nothing here has been run yet: it was written and syntax-checked (`bash -n`) on Windows. Read each script before running it.
**PT** — Sobe o ArcadeNode em Docker ao lado do Pterodactyl, no mesmo host, para testar provisionamento, downloads e Project Zomboid. Nada disto foi executado ainda: foi escrito e conferido (`bash -n`) no Windows. Leia cada script antes de rodar.

## Design: a second, separate Docker daemon / Desenho: um segundo Docker separado
ArcadeNode runs in **its own `dockerd`** (`arcadenode-docker.service`): own socket (`/run/arcadenode-docker/docker.sock`), data-root (`/var/lib/arcadenode-docker`), containerd, bridge (`arcadenode0`) and mTLS endpoint (`192.168.1.200:2376`). Ptero's daemon is not restarted, reconfigured or contacted; its containers, networks and volumes are invisible to ours. The new daemon runs with `iptables=false` so it never touches Docker's chains that Ptero uses; instead `arcadenode-nat.service` adds MASQUERADE/FORWARD rules **scoped to our subnets only** (`172.31.0.0/16`, `172.30.0.0/24`) in the shared kernel table (removed by `root-99-undo.sh`). Published ports use the userland proxy.
- New listeners: `443` (panel), `2376` (daemon mTLS), `8443` (files node), `127.0.0.1:5055` (registry). `root-01` aborts if any is taken or a subnet overlaps an existing Docker network. Ptero ports (22, 53, 111, 2022, 7000-7061, 8080, 11434) are not used. Game ports: pick free ones from Ptero's unused range in the panel.
- Everything Compose creates is prefixed `arcadenode`; games use the network `arcadenode-games`.

## Commands / Comandos
**Root, once (this is what enables the assistant):**
```
sudo bash root-00-all.sh
```
It creates the group `arcadenode-docker`, adds the SSH user `asc` to it (**only this daemon's socket**; any Docker access is root-equivalent on the host through bind mounts, so grant it deliberately), installs the XFS quota image + driver, certificates, secrets and the daemon. `asc` must open a new SSH session afterwards.

**As `asc` (no root), run by the assistant:** `user-1-images.sh` (build PZ image, pin sha256) → `user-2-verify-quota.sh` → `user-3-up.sh` → create the node in the UI → `user-4-attach-files-node.sh <uuid>`.
**Undo:** `sudo bash root-99-undo.sh` (`--purge-data` also removes the daemon, volumes and XFS image).

Panel: `https://192.168.1.200` (private CA at `/opt/arcadenode/certs/ca.pem`); user `admin`, initial password in `/opt/arcadenode/secrets/initial-admin.txt` (root only, change at first login). CPU for games: `GAME_CPU_CORES` in `config.env` (default 32-35).

## Database / Banco
Own Postgres 17 container (TLS `VerifyFull`, least-privilege runtime role in `pg-init.sh`); **not** the .212 machine (to be agreed with Hank).

## Unverified / Não verificado
- Written and `bash -n` checked on Windows only; never run on Linux.
- Port publishing with `iptables=false` (userland proxy) on Docker 29, and containers reaching `192.168.1.200:2376` (host firewall) - verified on first run.
- `docker compose` plugin must exist on the host.
- Docker discovering the quota plugin (checked by `user-2-verify-quota.sh`).
- ext4 root: the XFS image is a loop file; fine for tests, not for production.
- Steam/PZ download needs outbound internet from the game container (works through the MASQUERADE rule).
