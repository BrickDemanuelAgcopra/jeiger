/**
 * `messages.payload` — a chat extra's structured half (`SOC-2`; P71 ·
 * TASK-071; ADR-079).
 *
 * A GIF (the server-resolved provider id and URLs), a voice note (its media
 * id), a Question Game question (its frozen wording) and a verification
 * request each need more than a body and a list of attachments. One `text`
 * column holding the `MessagePayloadSchema` JSON, parsed on every read, rather
 * than a column per extra: a fifth extra is a contracts change and no schema
 * change, and a row with an unreadable payload is read as `null` rather than
 * failing the page.
 *
 * Its own migration rather than an edit to `0001-messages`, so a fresh keyspace
 * and an upgraded one end with the same columns. `ADD IF NOT EXISTS` (Cassandra
 * 5.0's grammar: "the operation is a no-op" when the column exists) keeps it
 * idempotent like every other statement here — the runner records it once in
 * `cql_migrations`, and a crash between the DDL and that record re-runs it
 * harmlessly.
 */

import type { CqlMigrationSource } from '../../infra/cassandra/cql-migration.runner.js';

export const messagesPayloadMigration: CqlMigrationSource = {
  id: '0003-messages-payload',
  cql: `
    ALTER TABLE messages ADD IF NOT EXISTS payload text;
  `,
};
