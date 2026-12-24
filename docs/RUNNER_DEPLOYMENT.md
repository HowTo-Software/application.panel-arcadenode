# Releases from GitHub

Every push to `main` upgrades the nodes and the panel. The build machine (a self-hosted runner) builds the images and asks each host to install them.

```text
push to main -> checks -> images on GHCR -> one approval -> node -> node -> panel
```

- **Nodes are upgraded first, one at a time.** A new panel may need something an older node does not have.
- **Running games are not stopped.** A node upgrade replaces the file service and, when it changed, the quota driver. New game images are downloaded, and a server uses them when it is created or rebuilt.
- **A failed upgrade undoes itself.** The host returns to its previous release and the workflow stops, so the panel never moves ahead of a node.
- **A file transfer or backup in progress on that node is interrupted.** Large uploads can be resumed; start a backup again.
- **Migrations are not undone.** They run before the new panel starts. If one fails, the running panel stays. Back up the database before a release that changes it.

To go back one release: **Actions → Deploy → Run workflow → rollback**.

## What the deploy key can do

The key works only from the build machine, and only runs `arcadenode-deploy node` or `arcadenode-deploy panel`. The scripts and compose files on each host belong to root, and CI cannot change them. When a release changes one of them, the deploy stops until someone reviews the change and runs `setup-host.sh` again. On a node, the deploy account can reach ArcadeNode's own Docker, not the host's main Docker.

## Set up once

1. **Nodes.** Each needs `arcadenode-docker`, `arcadenode-quota` and `/srv/arcadenode-quota` working ([quota driver](../deploy/quota/README.md)), plus `/etc/arcadenode/files.json` and `/etc/arcadenode/files-tls` ([file service](ARQUIVOS_NODES_PT-BR.md)). In `files.json` use the paths inside the container: `/game-data/managed`, `/backups` and `/restores`.
2. **Key.** On your PC: `ssh-keygen -t ed25519 -N "" -C arcadenode-deploy -f deploy-key`
3. **Hosts.** From a checkout on each host, then fill in `/etc/arcadenode/deploy.env`:

   ```bash
   sudo deploy/ci/setup-host.sh node  --key deploy-key.pub --from <build machine>
   sudo deploy/ci/setup-host.sh panel --key deploy-key.pub --from <build machine> --proxy <reverse proxy>
   ```

   On the panel host, `deploy.env` holds the values of `.env.example`. Leave `Docker.Images` out of `nodes.json`.
4. **GitHub**, under the repository's Settings:

   | Where | Name | Value |
   | --- | --- | --- |
   | Environment `production` | Required reviewers | Who approves releases. Allow only `main`. |
   | Environment `arcadenode-hosts` | Secret `DEPLOY_SSH_KEY` | Contents of `deploy-key`. Allow only `main`. Then delete the file. |
   | Variables | `ARCADENODE_NODES` | JSON list in upgrade order, for example `["192.0.2.11","192.0.2.12"]` |
   | Variables | `ARCADENODE_PANEL` | Address of the panel host |
   | Variables | `DEPLOY_KNOWN_HOSTS` | Output of `ssh-keyscan -t ed25519 <every host>`, after comparing it with each host's own key |

5. **Build machine.** Allow this repository in the job gate and SSH to the nodes in the firewall, then register the runner with the label `build-node`.
6. Run **Deploy** by hand once, starting with a single node in `ARCADENODE_NODES`.

`scripts/security-probes/deploy-smoke.sh` tests the host script with stand-ins for Docker. It does not test a real host.
