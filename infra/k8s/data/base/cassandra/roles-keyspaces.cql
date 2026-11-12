-- ---------------------------------------------------------------------------
-- Cassandra roles and keyspaces for the cluster (PDD §16: three nodes in
-- staging; ONE in production since ADR-178), the cluster-side twin of
-- infra/local/init/cassandra/01-roles-keyspaces.cql.
--
-- The two files differ in exactly one thing, and that file says so itself:
--
--   "SimpleStrategy RF=1 is a single-node local setting. Staging and prod use
--    NetworkTopologyStrategy with RF=3 across the three-node StatefulSet
--    (PDD §16) — never copy these replication settings upward."
--
-- This is the upward version. The grant matrix below is identical to the local
-- one, line for line and comment for comment, and must stay that way: a
-- permission that exists on a laptop and not here is a feature that works in
-- development and returns Unauthorized in staging.
--
-- Tables are created by the CQL migration runner in apps/api (P05 · TASK-005);
-- this file creates only the containers and the grants, so a role can never
-- reach a keyspace that belongs to another deployable.
--
-- `dc1` is the datacenter name CASSANDRA_DC gives every node and
-- CASSANDRA_LOCAL_DATACENTER gives every driver. A keyspace that names a
-- datacenter which does not exist is created without complaint and then has
-- nowhere to put a replica.
--
-- cqlsh has no variable binding, so init.sh substitutes the __*_PASSWORD__
-- placeholders from the container environment before piping this file in.
--
-- The replication factor is a placeholder too, __REPLICATION_FACTOR__, and it
-- is the one number that differs between environments: staging runs three
-- nodes at RF=3 (the Job's CASSANDRA_REPLICATION_FACTOR, base/init-job.yaml);
-- production runs ONE node on one EC2 host (ADR-178 §2, TASK-235) at RF=1,
-- set by overlays/prod/data. One file rather than two, so the grant matrix
-- below cannot drift between them. init.sh refuses a factor larger than the
-- node count it waited for — a keyspace whose RF exceeds its datacenter's
-- nodes refuses every LOCAL_QUORUM write.
-- ---------------------------------------------------------------------------

-- system_auth holds the role and permission tables themselves. RF equal to the
-- node count on purpose (3 of 3 in staging, 1 of 1 in production): at RF=1 on
-- three nodes the loss of one node makes a third of the roles
-- unauthenticatable, and since every connection authenticates, that is a
-- cluster-wide outage caused by losing one replica of a table with four rows.
-- The Cassandra documentation recommends RF equal to the node count for exactly
-- this reason.
ALTER KEYSPACE system_auth
  WITH replication = {'class': 'NetworkTopologyStrategy', 'dc1': __REPLICATION_FACTOR__};

-- The distributed system keyspaces have the same argument: system_distributed
-- holds repair history and the view-build status, system_traces holds traces.
-- Both ship with SimpleStrategy on a fresh cluster, which is the wrong strategy
-- — SimpleStrategy ignores the datacenter, so a second datacenter later would
-- silently place replicas wrongly.
ALTER KEYSPACE system_distributed
  WITH replication = {'class': 'NetworkTopologyStrategy', 'dc1': __REPLICATION_FACTOR__};
ALTER KEYSPACE system_traces
  WITH replication = {'class': 'NetworkTopologyStrategy', 'dc1': __REPLICATION_FACTOR__};

CREATE KEYSPACE IF NOT EXISTS jeiger_core
  WITH replication = {'class': 'NetworkTopologyStrategy', 'dc1': __REPLICATION_FACTOR__};
CREATE KEYSPACE IF NOT EXISTS jeiger_social
  WITH replication = {'class': 'NetworkTopologyStrategy', 'dc1': __REPLICATION_FACTOR__};
CREATE KEYSPACE IF NOT EXISTS jeiger_game
  WITH replication = {'class': 'NetworkTopologyStrategy', 'dc1': __REPLICATION_FACTOR__};
CREATE KEYSPACE IF NOT EXISTS jeiger_analytics
  WITH replication = {'class': 'NetworkTopologyStrategy', 'dc1': __REPLICATION_FACTOR__};

-- Login roles, one per deployable, mirroring the PostgreSQL roles. SUPERUSER
-- is false on every one of them; only the bootstrap 'cassandra' role is a
-- superuser, it is used solely by init.sh, and init.sh moves it off its
-- published default password before anything else happens.
--
-- There is deliberately no ALTER ROLE ... WITH PASSWORD here: Cassandra 5
-- refuses to change a role's password within 5s of setting it, which an
-- unconditional ALTER after CREATE would always trip. init.sh converges a
-- changed password instead, and only for a role that fails to log in.
CREATE ROLE IF NOT EXISTS jeiger_api
  WITH PASSWORD = '__API_PASSWORD__' AND LOGIN = true AND SUPERUSER = false;
CREATE ROLE IF NOT EXISTS jeiger_worker
  WITH PASSWORD = '__WORKER_PASSWORD__' AND LOGIN = true AND SUPERUSER = false;
CREATE ROLE IF NOT EXISTS jeiger_indexer
  WITH PASSWORD = '__INDEXER_PASSWORD__' AND LOGIN = true AND SUPERUSER = false;
CREATE ROLE IF NOT EXISTS jeiger_game
  WITH PASSWORD = '__GAME_PASSWORD__' AND LOGIN = true AND SUPERUSER = false;

-- api-core writes the user-facing time series it owns.
GRANT ALL PERMISSIONS ON KEYSPACE jeiger_core   TO jeiger_api;
GRANT ALL PERMISSIONS ON KEYSPACE jeiger_social TO jeiger_api;

-- ...and produces analytics events on the request path: SRCH-5's search
-- analytics are written by the search that produced them, and every later
-- producer (ad impressions, AI usage, feed impressions) is on that path too.
--
-- Three permissions rather than ALL, and the difference is the point. MODIFY is
-- the write; CREATE and SELECT are there because this is also the role the CQL
-- migration runner uses, and the runner has to create a table and then read its
-- own `cql_migrations` bookkeeping row. What api-core deliberately does *not*
-- get is ALTER and DROP: the roll-up tables P89 adds belong to the worker, and
-- a request-path role should not be able to reshape or remove one.
GRANT SELECT ON KEYSPACE jeiger_analytics TO jeiger_api;
GRANT MODIFY ON KEYSPACE jeiger_analytics TO jeiger_api;
GRANT CREATE ON KEYSPACE jeiger_analytics TO jeiger_api;

-- The RPS game log (P58, ADR-066). It has always been appended by api-core
-- (commits, reveals, cycle openings) and by the worker (the deadline job), and
-- since P59 the room is a view that never touches it (ADR-067). P60's cycle-open
-- burst run found both roles refused — `db:migrate:cql` could not even create
-- the table — so every append outside the test suites had failed and been
-- logged, because the log is best-effort and nothing reads it yet. SELECT and CREATE for the CQL migration
-- runner, which creates the table and reads its bookkeeping; MODIFY is the
-- append. Cassandra cannot grant INSERT without DELETE, so "append-only" stays
-- a property of the code (`rps-game-log.test.ts`), not of the grant.
GRANT SELECT ON KEYSPACE jeiger_game TO jeiger_api;
GRANT MODIFY ON KEYSPACE jeiger_game TO jeiger_api;
GRANT CREATE ON KEYSPACE jeiger_game TO jeiger_api;
GRANT SELECT ON KEYSPACE jeiger_game TO jeiger_worker;
GRANT MODIFY ON KEYSPACE jeiger_game TO jeiger_worker;

-- Workers additionally own the analytics roll-ups and the notification log.
GRANT ALL PERMISSIONS ON KEYSPACE jeiger_core      TO jeiger_worker;
GRANT ALL PERMISSIONS ON KEYSPACE jeiger_social    TO jeiger_worker;
GRANT ALL PERMISSIONS ON KEYSPACE jeiger_analytics TO jeiger_worker;

-- The indexer only ever projects into OpenSearch: read-only everywhere.
GRANT SELECT ON KEYSPACE jeiger_core      TO jeiger_indexer;
GRANT SELECT ON KEYSPACE jeiger_social    TO jeiger_indexer;
GRANT SELECT ON KEYSPACE jeiger_game      TO jeiger_indexer;
GRANT SELECT ON KEYSPACE jeiger_analytics TO jeiger_indexer;

-- The Colyseus server appends the commit/reveal log and reads nothing else.
GRANT ALL PERMISSIONS ON KEYSPACE jeiger_game TO jeiger_game;

-- ---------------------------------------------------------------------------
-- TTLs — what PDD §20 asks for, and why this file does not set them
-- ---------------------------------------------------------------------------
-- PDD §20 mitigates "Cassandra operational load on a VPS cluster" with "3
-- nodes, strict TTLs on logs, roll older analytics into Postgres aggregates".
-- Two of those three were here: three nodes, and the maintenance CronJobs beside
-- this file. Production is one node since ADR-178 (TASK-235), so its third
-- of the mitigation is now the hourly EBS snapshot and the nightly
-- `nodetool snapshot`, not replication.
--
-- The TTLs are NOT, and that is a decision already taken elsewhere rather than
-- an omission. `notification_log`, `product_action_log`, `user_audit_trail`,
-- `analytics_events` and the two message tables each carry
-- `default_time_to_live = 0` *with a written reason* — PRD §12 questions 16,
-- 61, 68 and 85 — and P89 owns retention across these keyspaces. The one TTL in
-- the schema is 24 hours on `message_client_tokens`, because a dedupe window is
-- a window.
--
-- A retention period invented here would silently expire evidence of what the
-- platform sent and what an administrator did. So P37 sizes the cluster for
-- data that does not expire, and PRD §12 records the tension between this file
-- and PDD §20 rather than resolving it in an infrastructure prompt.
