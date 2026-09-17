/**
 * `rps_game_log` — the immutable game log (`RPS-6`; PDD §5.1, §9.2).
 *
 * PDD §9.2 is explicit: *"All commits/reveals are appended to Cassandra
 * `rps_game_log`"*, and `RPS-6` asks for "server-authoritative picks with
 * commit-reveal anti-cheat; **immutable game logs**". This is the first
 * migration in the `jeiger_game` keyspace, which ADR-002 reserved for it.
 *
 * ## What immutable means here, and what enforces it
 *
 * `admin_audit` is immutable because PostgreSQL triggers refuse UPDATE, DELETE
 * and TRUNCATE on it. **Cassandra has no triggers**, so the same word has to be
 * bought a different way, and it is bought in three places rather than one:
 *
 *  1. **The table is append-only by shape.** The clustering key includes `seq`,
 *     a monotonic counter within the game, so two writes never address the same
 *     row — an "update" would need a caller to reconstruct a full primary key it
 *     is never given.
 *  2. **The service offers no way to write one.** `RpsGameLogService` exposes
 *     `append()` and `entriesFor()`. There is no update, no delete, no
 *     `execute()` escape hatch, and `CassandraKeyspaceClient` deliberately does
 *     not expose the driver client (P05).
 *  3. **A test asserts both.** `rps-game-log.test.ts` sweeps the module's source
 *     for `UPDATE`/`DELETE` against this table and fails on either.
 *
 * The honest statement of the guarantee is therefore: *nothing in the
 * application can modify a logged entry*, and a hand at `cqlsh` with the
 * keyspace's credentials can. That is the same guarantee `notification_log` and
 * `user_audit_trail` carry, and the keyspace credentials are role-scoped
 * (CLAUDE.md, Security) precisely so that hand is a small set of people.
 *
 * ## Partitioned by game
 *
 * Every question this table is read for is about one game: "show me this
 * match", "was this reveal really what was committed", "did the server decide
 * this the way it says". Clustered `seq ASC` so a partition read is the match in
 * the order it happened — the opposite of `notification_log`, which is read
 * newest-first because its question is "what did we send this person lately".
 *
 * ## The commit is stored, and so is the nonce
 *
 * The whole value of a commit-reveal log is that a third party can recompute
 * `sha256(pick ‖ nonce)` and check the server's arithmetic. A log that recorded
 * only the outcome would be a log of assertions.
 *
 * **No TTL.** `default_time_to_live` stays 0, for the reason `notification_log`
 * gives: no design document states a retention period for game logs, and
 * `RPS-6` asks for them to be immutable — silently expiring the evidence that a
 * match was fair is not a default worth guessing. PRD §12 carries it; P89 owns
 * retention across the keyspaces.
 */

import type { CqlMigrationSource } from '../../infra/cassandra/cql-migration.runner.js';

export const rpsGameLogMigration: CqlMigrationSource = {
  id: '0001-rps-game-log',
  cql: `
    CREATE TABLE IF NOT EXISTS rps_game_log (
      game_id     uuid,
      seq         bigint,
      logged_at   timestamp,
      cycle_no    int,
      kind        text,
      seat        text,
      actor_id    uuid,
      commit_hash text,
      pick        text,
      nonce       text,
      outcome     text,
      reason      text,
      detail      text,
      PRIMARY KEY ((game_id), seq)
    ) WITH CLUSTERING ORDER BY (seq ASC)
      AND comment = 'PDD 9.2 immutable commit/reveal/resolution log (RPS-6). Append-only: the service offers no update or delete.';
  `,
};
