-- DBA-only template for PostgreSQL (Database__Provider=PostgreSQL). Run as the migration/owner role, in the ArcadeNode
-- database, AFTER `--migrate`. Create the login role first with your secret manager (no passwords in this file):
--   CREATE ROLE arcadenode_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
-- The migration role (owner of the tables) and the runtime role MUST be different roles, and the runtime role must not be a
-- member of the owner role. The API refuses to start if the runtime role can create objects, owns tables or is a superuser.
-- Modelo para o DBA (PostgreSQL). Rode como o papel de migração, no banco ArcadeNode, DEPOIS do `--migrate`.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE CREATE ON DATABASE arcadenode FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO arcadenode_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO arcadenode_runtime;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO arcadenode_runtime;
-- Tables created by later migrations (run as the owner role):
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO arcadenode_runtime;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO arcadenode_runtime;
