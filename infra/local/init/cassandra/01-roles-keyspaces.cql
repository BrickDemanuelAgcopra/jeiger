-- ---------------------------------------------------------------------------
-- Cassandra roles and keyspaces (PDD §5.1 "Wide-column store", CLAUDE.md
-- "Cassandra PasswordAuthenticator + role-scoped keyspaces").
--
-- Four keyspaces, each owning one slice of the high-write time series:
--
--   jeiger_core       feed_impressions, product_action_log, notification_log,
--                     user_audit_trail
--   jeiger_social     messages, conversation_timeline, swipe_actions
--   jeiger_game       rps_game_log (commit/reveal, PDD §9.2)
--   jeiger_analytics  analytics_events
--
-- Tables are created by the CQL migration runner in P05 · TASK-005; this file
-- creates only the containers and the grants, so a role can never reach a
-- keyspace that belongs to another deployable.
--
-- SimpleStrategy RF=1 is a single-node local setting. Staging and prod use
-- NetworkTopologyStrategy with RF=3 across the three-node StatefulSet
-- (PDD §16) — never copy these replication settings upward.
-- ---------------------------------------------------------------------------

-- system_auth holds the role and permission tables themselves; leaving it at
-- RF=1 is correct for one node and is what the auth cache reads on login.
ALTER KEYSPACE system_auth
  WITH replication = {'class': 'SimpleStrategy', 'replication_factor': 1};

CREATE KEYSPACE IF NOT EXISTS jeiger_core
  WITH replication = {'class': 'SimpleStrategy', 'replication_factor': 1};
CREATE KEYSPACE IF NOT EXISTS jeiger_social
  WITH replication = {'class': 'SimpleStrategy', 'replication_factor': 1};
CREATE KEYSPACE IF NOT EXISTS jeiger_game
  WITH replication = {'class': 'SimpleStrategy', 'replication_factor': 1};
CREATE KEYSPACE IF NOT EXISTS jeiger_analytics
  WITH replication = {'class': 'SimpleStrategy', 'replication_factor': 1};

-- Login roles, one per deployable, mirroring the PostgreSQL roles. SUPERUSER
-- is false on every one of them; only the bootstrap 'cassandra' role is a
-- superuser and it is used solely by this script.
--
-- cqlsh has no variable binding, so init.sh substitutes the __*_PASSWORD__
-- placeholders from the container environment before piping this file in.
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
