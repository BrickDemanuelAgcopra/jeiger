/**
 * `swipe_actions` — the append-only history of who swiped whom
 * (P66 · TASK-066; `DATE-1`; PDD §5.1, §10; ADR-074 §1).
 *
 * PDD §10 says it in one clause: "Swipes: append to Cassandra `swipe_actions`".
 * The *current* relation between two people — the row the feed excludes on and
 * the pair P67 matches on — is the PostgreSQL `dating_swipes` table; this is
 * the time series beneath it, where a backtrack is a row rather than a column
 * and a re-swipe is a second row rather than an overwrite. It is the only
 * record that a backtrack ever happened.
 *
 * ## `core`, not `social`
 *
 * ADR-002 lists the table under Cassandra and assigns it no keyspace.
 * `jeiger_social` exists so that the credentials that write a metric cannot
 * read every private message; a swipe is engagement history of exactly the
 * `product_action_log` class, and putting it beside the messages would hand
 * the dating write path message-reading credentials for no reason.
 *
 * ## Two tables, and the second is not a convenience
 *
 * Cassandra deletes only by primary key, and the log's key is the *actor*. So
 * with the log alone, `AUTH-6` — "delete everything that names this person" —
 * could remove what they did but not the rows in other people's partitions
 * that name them as the target. `swipes_by_target` is the same facts keyed by
 * the person swiped on: erasure reads it to find the twin rows, and P68's
 * Liked You reads it for "who liked me, newest first".
 *
 * Both are written in one **unlogged** batch after the PostgreSQL row commits,
 * and a failure is logged rather than raised (`ActivityTrailService`'s
 * posture): the state row is the truth, the history is the record of it, and a
 * Cassandra blip must not turn a like into a 500.
 *
 * ## The partition keys
 *
 * `((actor_id), ts, action_id)` — one partition per person, bounded by how
 * much one human can swipe, newest first because every reader wants the recent
 * end. `((target_id), ts, action_id)` — the same, from the other side; a
 * person can be swiped on by many, but only as fast as the feed shows them.
 *
 * `action_id` is a `timeuuid` from `now()` server-side, so two API replicas
 * with drifting clocks still order consistently and two swipes in one
 * millisecond cannot collide (the `product_action_log` rule).
 *
 * **No IP address, in any form**, and no user agent. `region` is the alpha-2
 * country the swipe was made from, for feature map §33's dating funnels by
 * region. **No TTL**: no design document states a retention period for swipe
 * history (PRD §12 q377).
 *
 * A `COMMENT ON` carries no semicolon: `splitCqlStatements` treats a semicolon
 * outside a line comment as a terminator.
 */

import type { CqlMigrationSource } from '../../infra/cassandra/cql-migration.runner.js';

export const swipeActionsMigration: CqlMigrationSource = {
  id: '0004-swipe-actions',
  cql: `
    CREATE TABLE IF NOT EXISTS swipe_actions (
      actor_id  uuid,
      ts        timestamp,
      action_id timeuuid,
      target_id uuid,
      action    text,
      region    text,
      PRIMARY KEY ((actor_id), ts, action_id)
    ) WITH CLUSTERING ORDER BY (ts DESC, action_id ASC)
      AND comment = 'DATE-1 swipe history, one partition per actor, newest first. Append-only: the service offers no update or delete outside AUTH-6 erasure. A backtrack is a row here and a column in dating_swipes. No IP address or user agent in any form.';

    CREATE TABLE IF NOT EXISTS swipes_by_target (
      target_id uuid,
      ts        timestamp,
      action_id timeuuid,
      actor_id  uuid,
      action    text,
      PRIMARY KEY ((target_id), ts, action_id)
    ) WITH CLUSTERING ORDER BY (ts DESC, action_id ASC)
      AND comment = 'The same swipes keyed by the person swiped on, because Cassandra deletes only by primary key and AUTH-6 erasure has to find the rows that name a deleted account. Also P68 Liked You, newest first.';
  `,
};
