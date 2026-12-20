#!/usr/bin/env bash
# Generates random secrets as root-owned files (the access user can traverse the directory but not read them). Prints no secret values; the initial admin password is in $BASE/secrets/initial-admin.txt.
set -euo pipefail
cd "$(dirname "$0")"; . ./config.env; [ -f ./node.env ] && . ./node.env || true
S="$BASE/secrets"; mkdir -p "$S"; chmod 710 "$S"; chgrp "$DOCKER_GROUP" "$S"; umask 077
gen() { [ -f "$S/$1" ] || openssl rand -base64 "$2" | tr -d '\n=+/' | cut -c1-"$3" > "$S/$1"; }
gen jwt.txt 96 64
[ -f "$S/initial-admin.txt" ] || { printf 'Aa1!%s' "$(openssl rand -base64 24 | tr -d '\n=+/' | cut -c1-24)" > "$S/initial-admin.txt"; }
gen pg-migration-password.txt 48 40
gen pg-runtime-password.txt 48 40
M=$(cat "$S/pg-migration-password.txt"); R=$(cat "$S/pg-runtime-password.txt")
CS="Host=postgres;Port=5432;Database=arcadenode;SSL Mode=VerifyFull;Root Certificate=/run/node-certs/ca.pem;Timeout=10"
printf '%s;Username=arcadenode_migration;Password=%s' "$CS" "$M" > "$S/migration-sql.txt"
printf '%s;Username=arcadenode_runtime;Password=%s' "$CS" "$R" > "$S/runtime-sql.txt"
chown 1654:1654 "$S/jwt.txt" "$S/initial-admin.txt" "$S/migration-sql.txt" "$S/runtime-sql.txt"
cat > "$BASE/.env" <<ENV
COMPOSE_PROJECT_NAME=arcadenode
PANEL_HOST=$HOST_IP
PANEL_BIND_IP=$HOST_IP
DATABASE_PROVIDER=PostgreSQL
DATABASE_CONNECTION_FILE=$S/runtime-sql.txt
MIGRATION_CONNECTION_FILE=$S/migration-sql.txt
JWT_KEY_FILE=$S/jwt.txt
ADMIN_PASSWORD_FILE=$S/initial-admin.txt
TLS_CERTIFICATE_FILE=$BASE/certs/panel-tls.pem
TLS_PRIVATE_KEY_FILE=$BASE/certs/panel-tls.key
NODE_CONFIG_FILE=$BASE/run/nodes.json
NODE_CERTS_DIR=$BASE/certs/node-01
PG_MIGRATION_PASSWORD_FILE=$S/pg-migration-password.txt
PG_RUNTIME_PASSWORD_FILE=$S/pg-runtime-password.txt
PG_TLS_DIR=$BASE/certs/pg-tls
FILES_TLS_DIR=$BASE/certs/files-tls
FILES_CONFIG=$BASE/run/files.json
QUOTA_VOLUMES=$QUOTA_MOUNT/volumes
HOST_IP=$HOST_IP
FILES_PORT=$FILES_PORT
Umbrella__AutoUpdate=true
ENV
chown root:"$DOCKER_GROUP" "$BASE/.env"; chmod 640 "$BASE/.env"
echo "secrets ready (values not printed)"
