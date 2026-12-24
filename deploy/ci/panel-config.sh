#!/usr/bin/env bash
# Writes the panel's settings and secrets. Run it as root on the panel host, after node-certs.sh and setup-host.sh:
#   sudo deploy/ci/panel-config.sh --host panel.example.com --address <this host> --database <SQL Server host> --nodes "<node> <node>"
# Secrets are created once and never printed. It also writes /etc/arcadenode/pki/sql-server.tar.gz for configure-sql-server.sh,
# which holds the certificate for SQL Server and the script that creates the database and its two logins.
set -Eeuo pipefail
trap 'echo "STOPPED at line $LINENO: $BASH_COMMAND" >&2' ERR
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
die() { echo "$*" >&2; exit 1; }
ETC="${ARCADENODE_ETC:-/etc/arcadenode}"
HOST= ADDRESS= DATABASE= NODES= PORT=1433
while [[ $# -gt 0 ]]; do
  case "$1" in
    --host) HOST="${2:?}" ;; --address) ADDRESS="${2:?}" ;; --database) DATABASE="${2:?}" ;; --database-port) PORT="${2:?}" ;; --nodes) NODES="${2:?}" ;;
    *) die "Unknown option: $1" ;;
  esac
  shift 2
done
IPV4='^[0-9]{1,3}(\.[0-9]{1,3}){3}$'
[[ $EUID -eq 0 || -n "${ARCADENODE_ETC:-}" ]] || die "Run with sudo."
[[ "$HOST" =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ && "$ADDRESS" =~ $IPV4 && "$DATABASE" =~ $IPV4 && "$PORT" =~ ^[0-9]+$ && -n "$NODES" ]] || die "--host, --address, --database and --nodes are required."
for node in $NODES; do [[ "$node" =~ $IPV4 ]] || die "Not an IPv4 address: $node"; done
[[ -e "$ETC/pki/ca.key" && -e "$ETC/nodes/client.key" ]] || die "Run node-certs.sh first."
own() { [[ $EUID -ne 0 ]] || chown "$@"; }
umask 077
SECRETS="$ETC/secrets" TLS="$ETC/tls"
mkdir -p "$SECRETS" "$TLS"
chmod 0711 "$SECRETS" "$TLS"
WORK=$(mktemp -d)
trap 'rm -rf -- "$WORK"' EXIT

random() { openssl rand -base64 96 | tr -dc 'A-Za-z0-9' | cut -c1-"$1"; }
[[ -e "$SECRETS/jwt.txt" ]] || random 80 > "$SECRETS/jwt.txt"
# The fixed part satisfies the password rules of the panel and of SQL Server.
[[ -e "$SECRETS/initial-admin.txt" ]] || printf 'Aa1!%s' "$(random 24)" > "$SECRETS/initial-admin.txt"
for login in runtime migration; do
  [[ ! -e "$SECRETS/$login-sql.txt" ]] || continue
  printf 'Server=tcp:%s,%s;Database=ArcadeNode;User ID=arcadenode_%s;Password=Aa1!%s;Encrypt=True;TrustServerCertificate=False;ServerCertificate=/run/node-certs/sql-server.pem;Persist Security Info=False;Connect Timeout=10' \
    "$DATABASE" "$PORT" "$login" "$(random 40)" > "$SECRETS/$login-sql.txt"
done
own 1654 "$SECRETS"/*.txt
chmod 0400 "$SECRETS"/*.txt

if [[ ! -e "$ETC/pki/sql-server.key" ]]; then
  openssl req -x509 -newkey rsa:3072 -nodes -days 1825 -subj "/CN=$DATABASE" -addext "subjectAltName=IP:$DATABASE" -addext extendedKeyUsage=serverAuth \
    -keyout "$ETC/pki/sql-server.key" -out "$ETC/pki/sql-server.pem" 2>/dev/null
fi
install -m 0644 "$ETC/pki/sql-server.pem" "$ETC/nodes/sql-server.pem"

if [[ ! -e "$TLS/privkey.pem" ]] || ! openssl x509 -in "$TLS/fullchain.pem" -noout -checkhost "$HOST" | grep -q 'does match'; then
  openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -subj "/CN=$HOST" -keyout "$TLS/privkey.pem" -out "$WORK/request" 2>/dev/null
  printf 'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:%s,IP:%s\n' "$HOST" "$ADDRESS" > "$WORK/extensions"
  openssl x509 -req -in "$WORK/request" -CA "$ETC/pki/ca.pem" -CAkey "$ETC/pki/ca.key" -set_serial "0x$(openssl rand -hex 16)" -days 825 -extfile "$WORK/extensions" -out "$TLS/fullchain.pem" 2>/dev/null
fi
own 101 "$TLS"/*.pem
chmod 0400 "$TLS"/*.pem

if [[ ! -e "$ETC/nodes.json" ]]; then
  # Provisioning stays off until the disk quota of each node has been tested.
  for node in $NODES; do
    jq -n --arg node "$node" '{Endpoint: "https://\($node):2376", ClientCertificatePath: "/run/node-certs/client.pem", ClientKeyPath: "/run/node-certs/client.key",
      CaCertificatePath: "/run/node-certs/ca.pem", GameBindAddress: $node, GameNetwork: "arcadenode-games", QuotaVolumeDriver: "arcadenode-quota",
      QuotaSizeOption: "size", QuotaEnforcementVerified: false}'
  done | jq -s '{Docker: {Nodes: .}, FileNodes: {}}' > "$ETC/nodes.json"
fi
chmod 0644 "$ETC/nodes.json"

CONFIG="$ETC/deploy.env"
set_value() { grep -v "^$1=" "$CONFIG" > "$WORK/config" || true; printf '%s=%s\n' "$1" "$2" >> "$WORK/config"; cat "$WORK/config" > "$CONFIG"; }
touch "$CONFIG"
set_value PANEL_HOST "$HOST"
set_value PANEL_BIND_IP "$ADDRESS"
set_value DATABASE_CONNECTION_FILE "$SECRETS/runtime-sql.txt"
set_value MIGRATION_CONNECTION_FILE "$SECRETS/migration-sql.txt"
set_value JWT_KEY_FILE "$SECRETS/jwt.txt"
set_value ADMIN_PASSWORD_FILE "$SECRETS/initial-admin.txt"
set_value TLS_CERTIFICATE_FILE "$TLS/fullchain.pem"
set_value TLS_PRIVATE_KEY_FILE "$TLS/privkey.pem"
set_value NODE_CONFIG_FILE "$ETC/nodes.json"
set_value NODE_CERTS_DIR "$ETC/nodes"
chmod 0755 "$ETC"

password() { sed -n 's/.*;Password=\([^;]*\);.*/\1/p' "$SECRETS/$1-sql.txt"; }
cat > "$WORK/create-database.sql" <<EOF
SET NOCOUNT ON;
IF DB_ID(N'ArcadeNode') IS NULL CREATE DATABASE [ArcadeNode];
GO
IF SUSER_ID(N'arcadenode_migration') IS NULL CREATE LOGIN [arcadenode_migration] WITH PASSWORD = N'$(password migration)', DEFAULT_DATABASE = [ArcadeNode];
ELSE ALTER LOGIN [arcadenode_migration] WITH PASSWORD = N'$(password migration)';
IF SUSER_ID(N'arcadenode_runtime') IS NULL CREATE LOGIN [arcadenode_runtime] WITH PASSWORD = N'$(password runtime)', DEFAULT_DATABASE = [ArcadeNode];
ELSE ALTER LOGIN [arcadenode_runtime] WITH PASSWORD = N'$(password runtime)';
GO
USE [ArcadeNode];
GO
IF USER_ID(N'arcadenode_migration') IS NULL CREATE USER [arcadenode_migration] FOR LOGIN [arcadenode_migration];
ALTER ROLE [db_owner] ADD MEMBER [arcadenode_migration];
GO
$(sed 's/^\xEF\xBB\xBF//; s/\r$//' "$(dirname "$0")/../grant-runtime.sql")
EOF
cp "$ETC/pki/sql-server.pem" "$ETC/pki/sql-server.key" "$WORK/"
tar -C "$WORK" -czf "$ETC/pki/sql-server.tar.gz" sql-server.pem sql-server.key create-database.sql
echo "Settings are in $CONFIG, secrets in $SECRETS. The first sign-in is admin, with the password in initial-admin.txt."
echo "Next: configure-sql-server.sh on the database host, with $ETC/pki/sql-server.tar.gz."
