-- ---------------------------------------------------------------------------
-- One login role per deployable (PDD §16 images, CLAUDE.md "least-privilege DB
-- roles per deployable"). None of them is a superuser, and none may create
-- databases or roles, so a compromised app container cannot widen its own
-- access. Passwords arrive as psql variables from 00-run.sh.
--
--   jeiger_api      api-core                — owns the schema, runs migrations
--   jeiger_worker   api-worker, notification-worker
--   jeiger_indexer  indexer                 — read-only projection into OpenSearch
--   jeiger_game     colyseus (apps/game)
--
-- Idempotent: CREATE for roles that do not exist, ALTER ... PASSWORD for those
-- that do, so re-running the file against a live database is safe.
-- ---------------------------------------------------------------------------

-- Session-lifetime temp table: psql wraps each statement in its own
-- transaction, so ON COMMIT DROP would discard it before the next statement.
CREATE TEMP TABLE jeiger_app_roles(rolename text PRIMARY KEY, password text);

INSERT INTO jeiger_app_roles(rolename, password) VALUES
  ('jeiger_api',     :'api_password'),
  ('jeiger_worker',  :'worker_password'),
  ('jeiger_indexer', :'indexer_password'),
  ('jeiger_game',    :'game_password');

-- 80 here, 40 in the cluster's bootstrap.sql: this stack also serves a whole
-- Playwright shard, whose specs and reindex scripts open their own pools as
-- jeiger_api beside api-core's; at 40, a hosted web shard ran out ("too many
-- connections for role", runs 46902860966 ×2). Production keeps its 40.
SELECT format(
         'CREATE ROLE %I LOGIN PASSWORD %L '
         'NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS '
         'CONNECTION LIMIT 80',
         r.rolename, r.password)
FROM jeiger_app_roles r
WHERE NOT EXISTS (SELECT 1 FROM pg_roles p WHERE p.rolname = r.rolename)
\gexec

SELECT format('ALTER ROLE %I WITH LOGIN PASSWORD %L', r.rolename, r.password)
FROM jeiger_app_roles r
WHERE EXISTS (SELECT 1 FROM pg_roles p WHERE p.rolname = r.rolename)
\gexec

-- Proof, printed into the container log, that nothing here is privileged.
SELECT rolname, rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls
FROM pg_roles
WHERE rolname LIKE 'jeiger\_%'
ORDER BY rolname;

DROP TABLE jeiger_app_roles;
