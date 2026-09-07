/**
 * `notification_log` — the Cassandra half of the PDD §12 pipeline (`NOT-1`).
 *
 * ADR-002 assigns `notification_log` to Cassandra and PDD §5.1 gives the reason:
 * it is a high-write time series. Every trigger writes one row per recipient per
 * channel, whether or not anything was sent — a suppressed address and a
 * throttled template are exactly the rows an operator needs when a user says
 * "I never got the email", and a log that only records successes cannot answer.
 *
 * **Partitioned by recipient.** The question this table is read for is always
 * "what did we send *this* recipient, most recent first". Clustering by
 * `sent_at DESC` makes that a single-partition slice; `notification_id` breaks
 * ties so two channels of one trigger cannot collide within the same
 * millisecond.
 *
 * `recipient_key` rather than a `uuid`: not every recipient is a user. An
 * invitation goes to an email address that has no account (`CS-5`), so the key
 * is the user id as text where one exists and `addr:<sha256>` where one does
 * not — see `recipientKey()` in `notification-log.service.ts`.
 *
 * **No address, ever.** `address_hash` is a SHA-256 of the normalised
 * destination. It is enough to answer "did this address receive it?" and to
 * join a provider bounce webhook back to a send, and it means a Cassandra
 * keyspace — which has no column encryption — never holds an email address or a
 * phone number (CLAUDE.md, Security: PII column-encrypted and log-redacted).
 *
 * A `COMMENT ON` carries no semicolon, deliberately: `splitCqlStatements` treats
 * a semicolon outside a line comment as a terminator, and Cassandra has no
 * dollar-quoting to hide one inside a string.
 *
 * **No TTL.** `default_time_to_live` is left at 0 because no design document
 * states a retention period for delivery logs, and silently expiring evidence
 * of what was sent is not a default worth guessing. Recorded as PRD §12
 * question 16; P89 owns retention across the analytics keyspace and can `ALTER`
 * this table when the number exists.
 */

import type { CqlMigrationSource } from '../../infra/cassandra/cql-migration.runner.js';

export const notificationLogMigration: CqlMigrationSource = {
  id: '0001-notification-log',
  cql: `
    CREATE TABLE IF NOT EXISTS notification_log (
      recipient_key       text,
      sent_at             timestamp,
      notification_id     uuid,
      template_key        text,
      category            text,
      channel             text,
      locale              text,
      outcome             text,
      provider            text,
      provider_message_id text,
      attempt             int,
      error               text,
      address_hash        text,
      correlation_id      text,
      PRIMARY KEY ((recipient_key), sent_at, notification_id)
    ) WITH CLUSTERING ORDER BY (sent_at DESC, notification_id ASC)
      AND comment = 'PDD 12 delivery log (NOT-1). One row per recipient per channel per attempt. address_hash is a SHA-256, never the address.';

    -- The operator's other question: "what happened to *this* send?". One
    -- trigger fans out to several channels, so the notification id is a
    -- partition of its own rather than a secondary index on the table above --
    -- a global index on a high-write table is the anti-pattern ADR-002 avoids.
    CREATE TABLE IF NOT EXISTS notification_log_by_id (
      notification_id     uuid,
      channel             text,
      recipient_key       text,
      template_key        text,
      outcome             text,
      provider            text,
      provider_message_id text,
      attempt             int,
      error               text,
      sent_at             timestamp,
      PRIMARY KEY ((notification_id), channel)
    ) WITH comment = 'PDD 12 delivery log, keyed by notification id (NOT-1).';
  `,
};
