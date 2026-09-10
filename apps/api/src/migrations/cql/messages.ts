/**
 * `messages` — direct, group and business-thread message bodies (`SOC-1`,
 * `INB-1`, PDD §5.1).
 *
 * PDD §5.1 assigns `messages` to Cassandra by name, beside `conversation_
 * timeline`. It belongs there for the reason the store exists: a message is
 * written once, never updated in place by two writers, read back in time order
 * and never joined against anything. What a message needs that Cassandra does
 * not give — "who is allowed to read this thread" — is the `conversations` and
 * `conversation_participants` rows in PostgreSQL, and every read here happens
 * *after* that question has been answered.
 *
 * ## Three tables, and only the first is the one PDD names
 *
 * `messages` is the thread. `messages_by_user` is the same facts keyed by the
 * sender, and it is not a convenience: Cassandra deletes only by primary key,
 * and this table's key is the **conversation**. Without a second copy, "delete
 * everything this person wrote" — `AUTH-6`, a legal deadline — has no way to
 * find the rows, and CLAUDE.md names that failure exactly: a module whose rows
 * survive an erasure does so *silently*. `product_action_log` made the same
 * trade for the same reason and its header is the longer version of this
 * paragraph.
 *
 * `message_client_tokens` is the third, and it is what makes a retried send
 * idempotent. A client that times out on `POST /conversations/:id/messages` has
 * no way to know whether the message landed; without this it retries and the
 * thread shows the sentence twice. The row is keyed by the conversation and the
 * client's own token and carries the id it produced, so the retry returns the
 * first message rather than writing a second. It is the only table here with a
 * TTL, because a dedupe window is a window.
 *
 * ## The partition keys
 *
 * `((conversation_id, bucket), sent_at, message_id)` — the bucket is in the
 * **partition** key, not the clustering key, and it is a month
 * (`YYYY-MM`). A conversation between two chatty people runs for years and a
 * busy group can take thousands of messages a day; a partition per conversation
 * would grow without bound, which is the classic way a Cassandra cluster
 * becomes unqueryable. A month rather than a day because a thread is *read* in
 * pages of tens and a day-bucketed quiet conversation would need a query per
 * day to fill one page.
 *
 * `CLUSTERING ORDER BY (sent_at DESC, message_id ASC)` — a thread is opened at
 * its newest end, always, and paging backwards is the natural direction.
 *
 * `message_id` is a `timeuuid` produced by Cassandra's `now()` server-side, so
 * two API replicas whose clocks differ still order consistently inside a
 * partition and two messages in the same millisecond cannot collide. Generating
 * it here rather than in the process is also what keeps the driver's `TimeUuid`
 * inside `infra` — the rule `user_audit_trail` records.
 *
 * ## What is in the row, and what is deliberately not
 *
 * `body` is the message text and `attachment_ids` are media ids resolved
 * through the `media` module — never URLs, which a client could then have
 * supplied. `deleted_at` is a tombstone column rather than a `DELETE`: §19 asks
 * for message deletion and a reader who has already fetched the page has to see
 * it disappear, which a row that still exists with a null body can express and
 * a deleted row cannot.
 *
 * **No IP address, in any form**, and no user agent — the `user_audit_trail`
 * rule, and it binds hardest here: this is private correspondence, and anything
 * identifying beside it turns a message store into a movement history.
 *
 * **No TTL on the two message tables.** Retention is
 * `messaging.retention_days`, which has *no default* because no design document
 * states a period (PRD §12), and a `default_time_to_live` would be that same
 * unstated decision baked into the schema where no administrator can change it.
 * `MessageRetentionProcessor` deletes by partition when a period is configured.
 *
 * A `COMMENT ON` carries no semicolon, deliberately: `splitCqlStatements`
 * treats a semicolon outside a line comment as a terminator.
 */

import type { CqlMigrationSource } from '../../infra/cassandra/cql-migration.runner.js';

export const messagesMigration: CqlMigrationSource = {
  id: '0001-messages',
  cql: `
    CREATE TABLE IF NOT EXISTS messages (
      conversation_id uuid,
      bucket          text,
      sent_at         timestamp,
      message_id      timeuuid,
      sender_id       uuid,
      kind            text,
      body            text,
      attachment_ids  list<uuid>,
      edited_at       timestamp,
      deleted_at      timestamp,
      PRIMARY KEY ((conversation_id, bucket), sent_at, message_id)
    ) WITH CLUSTERING ORDER BY (sent_at DESC, message_id ASC)
      AND comment = 'SOC-1 / INB-1 message bodies. Partitioned by conversation and month so a long-running thread cannot grow an unbounded partition, and clustered newest-first because a thread is opened at its newest end. No IP address or user agent in any form.';

    CREATE TABLE IF NOT EXISTS messages_by_user (
      sender_id       uuid,
      sent_at         timestamp,
      message_id      timeuuid,
      conversation_id uuid,
      bucket          text,
      PRIMARY KEY ((sender_id), sent_at, message_id)
    ) WITH CLUSTERING ORDER BY (sent_at DESC, message_id ASC)
      AND comment = 'The same messages keyed by their sender, because Cassandra deletes only by primary key and AUTH-6 erasure has to find them. Carries no body: it is an index into the thread, and a second copy of private text is a second place it can leak.';

    CREATE TABLE IF NOT EXISTS message_client_tokens (
      conversation_id uuid,
      client_token    text,
      message_id      timeuuid,
      sent_at         timestamp,
      bucket          text,
      PRIMARY KEY ((conversation_id, client_token))
    ) WITH default_time_to_live = 86400
      AND comment = 'Send-retry dedupe. A client that timed out cannot tell whether its message landed, so this returns the first one instead of writing a second. TTL 24h because a dedupe window is a window.';
  `,
};
