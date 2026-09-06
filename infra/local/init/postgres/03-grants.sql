-- ---------------------------------------------------------------------------
-- Deny-by-default privileges for the four application roles.
--
-- PUBLIC loses CONNECT on the database and CREATE on the public schema, so a
-- role gets exactly what is granted below and nothing more. jeiger_api owns the
-- schema because it is the identity that runs migrations (P05 · TASK-005);
-- the other three never issue DDL.
--
-- ALTER DEFAULT PRIVILEGES is what keeps this correct as the schema grows:
-- every table a future migration creates as jeiger_api is automatically
-- readable/writable by the worker and game roles and read-only for the indexer,
-- with no follow-up GRANT to forget.
-- ---------------------------------------------------------------------------

\set db :DBNAME

REVOKE ALL ON DATABASE :"db" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"db" TO jeiger_api, jeiger_worker, jeiger_indexer, jeiger_game;

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
ALTER SCHEMA public OWNER TO jeiger_api;
GRANT USAGE ON SCHEMA public TO jeiger_worker, jeiger_indexer, jeiger_game;

-- PostGIS ships spatial_ref_sys owned by the superuser; every role needs to
-- read it for ST_Transform and SRID lookups.
GRANT SELECT ON TABLE public.spatial_ref_sys TO jeiger_api, jeiger_worker, jeiger_indexer, jeiger_game;

-- Existing objects (none on a fresh volume; correct on a re-run).
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO jeiger_worker, jeiger_game;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO jeiger_indexer;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO jeiger_worker, jeiger_game;

-- Future objects created by the migration role.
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
