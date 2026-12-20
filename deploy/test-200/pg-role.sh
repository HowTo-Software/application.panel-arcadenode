#!/bin/sh
# Idempotent. Executed as root INSIDE the postgres container (the secret is root-only there), via `docker exec -u root -i ... sh -s`.
set -eu
PW="$(cat /run/secrets/pg_runtime)"
psql -v ON_ERROR_STOP=1 -v pw="$PW" -U arcadenode_migration -d arcadenode <<'SQL'
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'arcadenode_runtime') THEN
    CREATE ROLE arcadenode_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
END $$;
ALTER ROLE arcadenode_runtime PASSWORD :'pw';
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE CREATE ON DATABASE arcadenode FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO arcadenode_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO arcadenode_runtime;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO arcadenode_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE arcadenode_migration IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO arcadenode_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE arcadenode_migration IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO arcadenode_runtime;
SQL
