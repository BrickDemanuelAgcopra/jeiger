/**
 * `conversation_timeline` — one person's inbox, in order (`SOC-1`, PDD §5.1).
 *
 * PDD §5.1 names this table beside `messages`, and the reason it is a table
 * rather than a query is worth stating plainly: the inbox is *"my
 * conversations, most recently active first"*, and the ordering is per person
 * while the activity is per conversation. In PostgreSQL that is a join between
 * `conversation_participants` and `conversations` ordered by a column on the
 * second — fine for one page, and the busiest read in a messaging product.
 * Here it is one partition read.
 *
 * ## The primary key, and why the sort column is part of it
 *
 * `((user_id), last_message_at, conversation_id)` with `CLUSTERING ORDER BY
 * (last_message_at DESC, conversation_id ASC)`. One partition per person,
 * bounded by how many conversations one human is in, clustered by the thing the
 * list is sorted by — so the first page is the first N cells of one partition
 * and nothing is sorted at read time.
 *
 * The cost of that is the cost every Cassandra timeline pays: **a clustering
 * column cannot be updated in place**. Moving a conversation to the top is a
 * delete of the old cell and an insert of the new one, and the delete needs the
 * *old* `last_message_at`. That is what `conversation_timeline_position` is
 * for — a tiny lookup table keyed by `(user_id, conversation_id)` holding where
 * the row currently sits. Without it, a bump would leave the previous cell
 * behind and the inbox would show one conversation once per message ever sent
 * to it.
 *
 * Both writes go in one **unlogged** batch. They share no partition, so a
 * logged batch would buy atomicity at a real coordinator cost on the write path
 * of every message; what it would protect against is a duplicated inbox row,
 * which the next bump repairs, rather than a lost message — the message itself
 * is already durable in `messages` before this runs.
 *
 * ## What the row carries
 *
 * Enough to render an inbox line without reading two other stores: the
 * conversation's kind, a preview of the last message, who sent it, and the
 * participant's own `archived`/`muted` flags so the "unread, not archived"
 * filter is answerable from this partition alone.
 *
 * `unread_count` is **not** here, deliberately. The read cursor
 * (`conversation_participants.last_read_at`) is the fact a client can prove and
 * a counter is a second fact that can disagree with it; the count is derived by
 * comparing the cursor to `last_message_at`, and the exact number — where a
 * client wants one — is counted from `messages` for the one conversation it is
 * looking at.
 *
 * `preview` is a truncated copy of the last message body, which is the one
 * place private text is duplicated. It is bounded rather than full, it is
 * overwritten by every later message, and it goes when the row goes — the
 * erasure and retention paths both delete this partition.
 *
 * A `COMMENT ON` carries no semicolon, deliberately: `splitCqlStatements`
 * treats a semicolon outside a line comment as a terminator.
 */

import type { CqlMigrationSource } from '../../infra/cassandra/cql-migration.runner.js';

export const conversationTimelineMigration: CqlMigrationSource = {
  id: '0002-conversation-timeline',
  cql: `
    CREATE TABLE IF NOT EXISTS conversation_timeline (
      user_id         uuid,
      last_message_at timestamp,
      conversation_id uuid,
      kind            text,
      title           text,
      preview         text,
      last_sender_id  uuid,
      archived        boolean,
      muted           boolean,
      PRIMARY KEY ((user_id), last_message_at, conversation_id)
    ) WITH CLUSTERING ORDER BY (last_message_at DESC, conversation_id ASC)
      AND comment = 'SOC-1 inbox list: one partition per person, clustered by the column the list is sorted by, so a page is the first N cells of one partition. No unread_count: the read cursor in PostgreSQL is the fact a client can prove.';

    CREATE TABLE IF NOT EXISTS conversation_timeline_position (
      user_id         uuid,
      conversation_id uuid,
      last_message_at timestamp,
      PRIMARY KEY ((user_id), conversation_id)
    ) WITH comment = 'Where a conversation currently sits in its owner''s timeline. A clustering column cannot be updated in place, so bumping a conversation is delete-then-insert and the delete needs the old timestamp. Without this the inbox would show one conversation once per message.';
  `,
};
