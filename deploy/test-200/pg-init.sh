#!/bin/sh
# Runs once, on first start of an empty data directory. Creates the least-privilege runtime role.
set -eu
PW="$(cat /run/secrets/pg_runtime)"
psql -v ON_ERROR_STOP=1 -v pw="$PW" -U arcadenode_migration -d arcadenode <<'SQL'
CREATE ROLE arcadenode_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD :'pw';
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE CREATE ON DATABASE arcadenode FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO arcadenode_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE arcadenode_migration IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO arcadenode_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE arcadenode_migration IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO arcadenode_runtime;
SQL
