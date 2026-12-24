#!/usr/bin/env bash
# Gives SQL Server in Docker a permanent certificate and creates the ArcadeNode database. Run it on the database host, as a user
# who may use Docker:
#   bash configure-sql-server.sh sql-server.tar.gz [container]
# SQL Server restarts once, only if its certificate has to change. Encryption stays optional for other clients. If it does not
# come back, the previous settings are restored.
set -Eeuo pipefail
trap 'echo "STOPPED at line $LINENO: $BASH_COMMAND" >&2' ERR
BUNDLE="${1:?usage: configure-sql-server.sh sql-server.tar.gz [container]}" CONTAINER="${2:-sqlserver}"
umask 077
WORK=$(mktemp -d)
trap 'rm -rf -- "$WORK"' EXIT
tar -xzf "$BUNDLE" -C "$WORK" --no-same-owner
for name in sql-server.pem sql-server.key create-database.sql; do [[ -s "$WORK/$name" ]] || { echo "The bundle has no $name." >&2; exit 1; }; done

# The administrator password never leaves the container.
query() { docker exec -i "$CONTAINER" sh -c 'tool=$(ls /opt/mssql-tools*/bin/sqlcmd | tail -n 1); SQLCMDPASSWORD="${MSSQL_SA_PASSWORD:-$SA_PASSWORD}" exec "$tool" -S localhost -U sa -C -b -l 5 -h -1 -W "$@"' sh "$@"; }
online() { for _ in $(seq 1 60); do query -Q "SET NOCOUNT ON; IF EXISTS (SELECT 1 FROM sys.databases WHERE state <> 0 AND state <> 6) THROW 51000, 'starting', 1;" >/dev/null 2>&1 && return 0; sleep 2; done; return 1; }
offline_databases() { query -Q "SET NOCOUNT ON; SELECT CONCAT(name COLLATE DATABASE_DEFAULT, ' ', state_desc COLLATE DATABASE_DEFAULT) FROM sys.databases WHERE state <> 0;" | sort; }
inside() { docker exec -i -u 0 "$CONTAINER" sh -ec "$1"; }
# SQL Server ignores Docker's stop signal and would be killed after the timeout. SHUTDOWN saves everything first and is faster.
restart_cleanly() {
  local started state
  started=$(docker inspect -f '{{.State.StartedAt}}' "$CONTAINER")
  query -t 45 -Q "SHUTDOWN" >/dev/null 2>&1 || true
  for _ in $(seq 1 30); do
    state=$(docker inspect -f '{{.State.Running}} {{.State.StartedAt}}' "$CONTAINER")
    if [[ "$state" != "true $started" ]]; then docker start "$CONTAINER" >/dev/null; return 0; fi
    sleep 1
  done
  docker restart -t 10 "$CONTAINER" >/dev/null
}

query -Q "SET NOCOUNT ON; SELECT 1" >/dev/null || { echo "Cannot sign in to SQL Server in $CONTAINER. Nothing was changed." >&2; exit 1; }
BEFORE=$(offline_databases)
CURRENT=$(inside 'cat /var/opt/mssql/secrets/arcadenode-tls.pem 2>/dev/null || true' | sha256sum)
if [[ "$CURRENT" != "$(sha256sum < "$WORK/sql-server.pem")" ]]; then
  if inside 'grep -qi "^ *tlscert" /var/opt/mssql/mssql.conf 2>/dev/null'; then echo "SQL Server already has another certificate configured. Nothing was changed." >&2; exit 1; fi
  inside 'cat > /var/opt/mssql/secrets/arcadenode-tls.pem' < "$WORK/sql-server.pem"
  inside 'umask 077; cat > /var/opt/mssql/secrets/arcadenode-tls.key' < "$WORK/sql-server.key"
  inside 'cd /var/opt/mssql; chown 10001 secrets/arcadenode-tls.*; chmod 0400 secrets/arcadenode-tls.*
    if [ -e mssql.conf ]; then cp -p mssql.conf mssql.conf.before-arcadenode; else touch mssql.conf mssql.conf.was-missing; fi
    if grep -q "^\[network\]" mssql.conf; then sed -i "/^\[network\]/a tlskey = /var/opt/mssql/secrets/arcadenode-tls.key\ntlscert = /var/opt/mssql/secrets/arcadenode-tls.pem" mssql.conf
    else printf "\n[network]\ntlscert = /var/opt/mssql/secrets/arcadenode-tls.pem\ntlskey = /var/opt/mssql/secrets/arcadenode-tls.key\n" >> mssql.conf; fi
    chown 10001 mssql.conf; chmod 0644 mssql.conf'
  echo "Restarting SQL Server"
  STARTED=$SECONDS
  restart_cleanly
  if ! online; then
    echo "SQL Server did not come back. Restoring its previous settings." >&2
    docker logs --tail 15 "$CONTAINER" >&2 || true
    docker start "$CONTAINER" >/dev/null 2>&1 || true
    docker run --rm -u 0 --volumes-from "$CONTAINER" --entrypoint sh "$(docker inspect -f '{{.Image}}' "$CONTAINER")" -ec \
      'cd /var/opt/mssql; rm -f secrets/arcadenode-tls.*; if [ -e mssql.conf.before-arcadenode ]; then mv mssql.conf.before-arcadenode mssql.conf; else rm -f mssql.conf mssql.conf.was-missing; fi'
    docker restart -t 10 "$CONTAINER" >/dev/null
    if online; then echo "SQL Server is running with its previous settings." >&2; else echo "SQL SERVER IS DOWN. See: docker logs $CONTAINER" >&2; fi
    exit 1
  fi
  echo "SQL Server was back after $((SECONDS - STARTED)) seconds"
fi
[[ "$(offline_databases)" == "$BEFORE" ]] || { echo "Warning: these databases are not online:" >&2; offline_databases >&2; }

query < "$WORK/create-database.sql" >/dev/null
echo "Database ready: $(query -d ArcadeNode -Q "SET NOCOUNT ON; SELECT STRING_AGG(name, ', ') FROM sys.database_principals WHERE name LIKE 'arcadenode%'")"
