# Test stack on 192.168.1.200 / Pilha de teste no 192.168.1.200

**EN** — Runs ArcadeNode in Docker next to Pterodactyl on the same host, to test provisioning, downloads and Project Zomboid. Nothing here has been run yet: it was written and syntax-checked (`bash -n`) on Windows. Read each script before running it.
**PT** — Sobe o ArcadeNode em Docker ao lado do Pterodactyl, no mesmo host, para testar provisionamento, downloads e Project Zomboid. Nada disto foi executado ainda: foi escrito e conferido (`bash -n`) no Windows. Leia cada script antes de rodar.

## What it does NOT touch / O que NÃO toca
- Docker daemon is **not restarted**; no existing container, network or volume is changed; no `prune`, no `compose down` of other projects.
- Ptero ports 22, 53, 111, 2022, 7000–7061, 8080, 11434 are not used. New listeners: `443` (panel), `2376` (Docker mTLS), `8443` (files node), `127.0.0.1:5055` (local registry). `root-01` aborts if any is taken or if a subnet overlaps.
- Everything created by Compose is prefixed `arcadenode` (project name), games use the new network `arcadenode-games`.

## Trade-off you accepted (option A) / Compromisso (opção A)
The panel reaches Docker through an mTLS proxy (`socat`) in front of the **existing** `docker.sock`. Only clients signed by the private CA can connect, but that client certificate is **root-equivalent on the whole host, including the Ptero containers** (see deploy/README.md). Acceptable for tests; for production use a dedicated daemon/node. Keep `2376` firewalled to the LAN you trust. The CPU cores for ArcadeNode games are limited by `GAME_CPU_CORES` in `config.env` (default 32–35, i.e. 4 of the 36 threads).

## Order / Ordem (all as root on .200, from this directory; copy the repo there first)
| # | Command | What / O quê |
|---|---|---|
| 1 | `sudo bash root-01-prepare.sh` | checks ports/subnets, installs `xfsprogs socat`, sparse XFS image (`prjquota`) at `/srv/arcadenode-quota`, builds+installs the quota driver (in a container), creates network `arcadenode-games`, copies the repo to `/opt/arcadenode/src` |
| 2 | `sudo bash root-02-certs.sh` | private CA + leaf certs, starts `arcadenode-docker-proxy.service` |
| 3 | `sudo bash 03-secrets.sh` | random secrets + `/opt/arcadenode/.env` (no value printed) |
| 4 | `sudo bash 04-images.sh` | builds the PZ image, pins its sha256 via a loopback registry, writes `nodes.json` / `files.json` |
| 5 | `sudo bash 06-verify-quota.sh` | quota smoke test (own throwaway volumes); only then sets `QuotaEnforcementVerified=true` |
| 6 | `sudo bash 05-up.sh` | Postgres 17 (TLS, `VerifyFull`), migrations + SuperAdmin, backend, frontend, files node |
| 7 | in the UI: Admin → Nodes → add the node (endpoint `https://192.168.1.200:2376`), copy its UUID, then `sudo bash 07-attach-files-node.sh <uuid>` | enables the Files tab and downloads |
| 8 | create a Project Zomboid server in the UI | cartridge `project-zomboid`, image alias `arcadenode/project-zomboid:secure` |
| — | `sudo bash 99-undo.sh` (`--purge-data` to also drop volumes and the XFS image) | removes only what these scripts created |

Panel: `https://192.168.1.200` (self-signed CA at `/opt/arcadenode/certs/ca.pem`). User `admin`; the initial password is in `/opt/arcadenode/secrets/initial-admin.txt` (root only) — change it at first login.

## Database / Banco
Test stack uses its own Postgres container (`Database__Provider=PostgreSQL`), **not** the .212 machine (to be agreed with Hank). The runtime role is least-privilege (`pg-init.sh`); the migration role owns the tables.

## Known unverified points / Pontos não verificados
- Docker discovering the quota plugin without a daemon restart (it reads `/etc/docker/plugins/*.spec` lazily; confirm with `06-verify-quota.sh`).
- The backend container reaching `192.168.1.200:2376` (a host firewall may block bridge → host traffic; allow it only from `172.30.0.0/24`).
- ext4 root: the XFS image is a loop file; performance is fine for tests, not for production.
- Game ports: check which range the panel allocates for the node (Admin → Nodes) and that it does not overlap Ptero's 7000–7061.
- Steam/PZ download needs outbound internet from the game container.
