-- ---------------------------------------------------------------------------
-- Everything the JEIGER database needs that CloudNativePG does not create
-- itself, run once as a superuser inside the `jeiger` database immediately
-- after initdb (`.spec.bootstrap.initdb.postInitApplicationSQLRefs`).
--
-- This is the cluster-side twin of infra/local/init/postgres/{01,02,03}*.
-- The two must stay in step: a privilege that exists locally and not here is a
-- migration that passes on a laptop and fails in staging, and a privilege that
-- exists here and not locally is worse — an application bug nobody can
-- reproduce. When one changes, change both.
--
-- WHAT CLOUDNATIVEPG HAS ALREADY DONE BY THE TIME THIS RUNS:
--   · created the `jeiger` database,
--   · created `jeiger_api` as its owner, with the password from the
--     `pg-jeiger-api` Secret,
--   · created `postgres` and `streaming_replica`, which are the operator's and
--     are never touched from here.
--
-- WHAT .spec.managed.roles DOES AFTERWARDS: it owns the *passwords* and the
-- attributes of the three roles created below, reconciling them continuously
-- from their Secrets. So rotation is a Secret change, not a psql session, and a
-- role edited by hand is put back. That is why the CREATE ROLE statements here
-- set no password at all: a LOGIN role with a NULL password cannot authenticate
-- under scram-sha-256, so the window between bootstrap and the first
-- reconciliation is closed rather than open with a guessable credential.
--
-- Idempotent throughout. `postInitApplicationSQL*` runs only on a fresh initdb,
-- but this file is also the reference an operator applies by hand after a
-- restore, and one that cannot be re-run is one nobody dares run.
-- ---------------------------------------------------------------------------

-- --- Extensions (mirrors 01-extensions.sql) --------------------------------
--
--   postgis   businesses.geom, venues.geom and every GEO-* radius query
--   pgcrypto  gen_random_uuid() for primary keys, digest() for token hashes
--   citext    case-insensitive users.email / businesses.slug uniqueness
--   pg_trgm   the BIZ-1 listing search, BIZ-2 duplicate detection, BIZ-3 themes
--
-- Installed here, by the superuser, because the application roles are not
-- superusers and `CREATE EXTENSION` in a migration would be a permission error.
-- The operand image is built with exactly these four available; see
-- infra/k8s/data/images/postgis.Dockerfile, which fails its own build if one is
-- missing rather than letting the cluster discover it at bootstrap.
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- --- Application roles (mirrors 02-roles.sql) ------------------------------
--
--   jeiger_api      api-core                — owns the schema, runs migrations
--                                             (created by CNPG as the database
--                                             owner; not repeated here)
--   jeiger_worker   api-worker, notification-worker
--   jeiger_indexer  indexer                 — read-only projection into OpenSearch
--   jeiger_game     colyseus (apps/game)
--
-- NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS on every one,
-- so a compromised application container cannot widen its own access. The same
-- attributes are restated in `.spec.managed.roles`, which is what keeps them
-- true after somebody runs an ALTER ROLE by hand.
DO $$
DECLARE
  role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['jeiger_worker', 'jeiger_indexer', 'jeiger_game'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format(
        'CREATE ROLE %I LOGIN '
        'NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS '
        'CONNECTION LIMIT 40',
        role_name);
    END IF;
  END LOOP;
END
$$;

-- --- Privileges (mirrors 03-grants.sql) ------------------------------------
--
-- PUBLIC loses CONNECT on the database and CREATE on the public schema, so a
-- role gets exactly what is granted below and nothing more.
REVOKE ALL ON DATABASE jeiger FROM PUBLIC;
GRANT CONNECT ON DATABASE jeiger TO jeiger_api, jeiger_worker, jeiger_indexer, jeiger_game;

-- AND TO pg_monitor, WHICH IS NOT AN AFTERTHOUGHT. Revoking CONNECT from PUBLIC
-- also revokes it from `cnpg_metrics_exporter`, the role CloudNativePG's own
-- exporter connects as — so every replication metric silently stops collecting
-- and `/metrics` reports, instead of a lag:
--
--   cnpg_errors_total{errorUserQueries="pg_stat_replication on db jeiger:
--     ... FATAL: permission denied for database \"jeiger\" (SQLSTATE 42501)"} 1
--
-- The cluster stays healthy, failover still works, and the only symptom is a
-- dashboard that is empty rather than wrong. P37's acceptance check found it,
-- which is the argument for having the check.
--
-- It is granted to `pg_monitor` rather than to `cnpg_metrics_exporter` because
-- the exporter role does not exist yet when this file runs: CloudNativePG
-- creates it AFTER `postInitApplicationSQL` (its OID is higher than every role
-- created here), so naming it directly would fail the bootstrap. `pg_monitor`
-- is a built-in group that exists from initdb, the exporter is a member of it,
-- and membership is inherited — so this grants CONNECT to whatever the operator
-- decides to call its exporter, now and after an upgrade.
--
-- The privilege given away is small and already implied: `pg_monitor` is
-- PostgreSQL's own "may read every statistics view" role, and reading
-- pg_stat_replication is the entire point of the account.
GRANT CONNECT ON DATABASE jeiger TO pg_monitor;

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
ALTER SCHEMA public OWNER TO jeiger_api;
GRANT USAGE ON SCHEMA public TO jeiger_worker, jeiger_indexer, jeiger_game;

-- PostGIS ships spatial_ref_sys owned by the superuser; every role needs to
-- read it for ST_Transform and SRID lookups.
GRANT SELECT ON TABLE public.spatial_ref_sys
  TO jeiger_api, jeiger_worker, jeiger_indexer, jeiger_game;

-- Existing objects (none on a fresh initdb; correct when this file is re-run
-- by hand after a restore).
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public
  TO jeiger_worker, jeiger_game;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO jeiger_indexer;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO jeiger_worker, jeiger_game;

-- Future objects created by the migration role. This is what keeps the matrix
-- correct as the schema grows: every table a later migration creates as
-- jeiger_api is automatically readable/writable by the worker and game roles
-- and read-only for the indexer, with no follow-up GRANT to forget.
ALTER DEFAULT PRIVILEGES FOR ROLE jeiger_api IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO jeiger_worker, jeiger_game;
ALTER DEFAULT PRIVILEGES FOR ROLE jeiger_api IN SCHEMA public
  GRANT SELECT ON TABLES TO jeiger_indexer;
ALTER DEFAULT PRIVILEGES FOR ROLE jeiger_api IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO jeiger_worker, jeiger_game;
ALTER DEFAULT PRIVILEGES FOR ROLE jeiger_api IN SCHEMA public
  GRANT EXECUTE ON FUNCTIONS TO jeiger_worker, jeiger_indexer, jeiger_game;

-- Append-only stores (admin_audit, coin_ledger, transactions, rps_game_log)
-- get their UPDATE/DELETE revoked table by table in the migration that creates
-- them — CLAUDE.md forbids mutating those rows, and a blanket grant here would
-- be the wrong default to inherit.

-- --- backup-verify ---------------------------------------------------------
--
-- A read-only role the restore-verify CronJob counts rows with. It exists in
-- the *source* database so that it also exists in every restore of it — a
-- restored cluster is a byte copy, and creating the role afterwards would mean
-- the verifier needed superuser credentials to do so.
--
-- NOLOGIN: nothing ever authenticates as this role over the network. The
-- verifier reaches it with `psql` inside the restored pod as the local
-- superuser and does `SET ROLE`, so the counts are taken with exactly these
-- privileges and no more. A login role with no password would be the same
-- privileges plus an authentication surface nobody needs.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'jeiger_backup_verify') THEN
    CREATE ROLE jeiger_backup_verify NOLOGIN
      NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
END
$$;
GRANT USAGE ON SCHEMA public TO jeiger_backup_verify;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO jeiger_backup_verify;
ALTER DEFAULT PRIVILEGES FOR ROLE jeiger_api IN SCHEMA public
  GRANT SELECT ON TABLES TO jeiger_backup_verify;
