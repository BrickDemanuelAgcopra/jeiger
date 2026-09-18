/**
 * `messages`, `messages_by_user`, `message_client_tokens`,
 * `conversation_timeline` and `conversation_timeline_position` — the Cassandra
 * half of messaging (`SOC-1`, `INB-1`, PDD §5.1).
 *
 * Everything here goes through `CassandraKeyspaceClient`, which prepares every
 * statement and binds every value; there is no path in this file that builds
 * CQL from anything but a literal (CLAUDE.md, absolute prohibitions).
 *
 * ## The five writes of one message, and why they are two batches
 *
 * Sending a message writes the thread row, the sender index and the dedupe
 * token — one batch, one partition each — and then bumps every recipient's
 * timeline, which is two more writes *per participant*. They are separate
 * because they fail differently and the caller cares about the difference: if
 * the message row is not written there is no message, and the caller is told;
 * if a timeline bump is lost the message exists and is readable in the thread,
 * and one person's inbox ordering is stale until the next message repairs it.
 * Failing a send because one recipient's inbox row did not move would be the
 * wrong trade.
 *
 * Both batches are **unlogged**. A logged batch buys atomicity across
 * partitions at a real coordinator cost, on the hottest write path in a
 * messaging product; what it protects against here is a stale ordering, not a
 * lost message.
 *
 * ## Why the timeline needs two tables
 *
 * `last_message_at` is a *clustering* column, and a clustering column cannot be
 * updated in place — moving a conversation to the top of an inbox is a delete
 * of the old cell and an insert of the new one, and the delete needs the old
 * value. `conversation_timeline_position` holds it. Without that lookup, an
 * inbox would show one conversation once per message ever sent to it, and
 * nothing would say why.
 *
 * ## Reading a thread
 *
 * A page is a slice of one partition — `(conversation_id, bucket)` — clustered
 * newest-first, so the common case is one query. A conversation quiet for
 * months has empty buckets in between, so the reader steps back a month at a
 * time until the page is full, the conversation's own creation month is
 * reached, or `MAX_MESSAGE_BUCKET_SCAN` months have been tried. That bound is
 * what stops a three-year-old dormant thread from costing thirty-six queries to
 * prove empty.
 */

import { Injectable } from '@nestjs/common';
import { MessagePayloadSchema, type MessageKind, type MessagePayload } from '@jeiger/contracts';

import { CassandraService } from '../../../infra/cassandra/cassandra.service.js';
import type { CassandraKeyspaceClient } from '../../../infra/cassandra/cassandra-keyspace.client.js';
import type { CassandraRow } from '../../../infra/cassandra/cassandra.types.js';
import {
  MAX_MESSAGE_BUCKET_SCAN,
  messageBucket,
  messageBucketsBetween,
} from '../social.constants.js';

/** One message as this store returns it. Ids are already strings. */
export interface StoredMessage {
  readonly id: string;
  readonly conversationId: string;
  readonly senderId: string | null;
  readonly kind: MessageKind;
  readonly body: string;
  readonly attachmentIds: readonly string[];
  readonly sentAt: Date;
  readonly editedAt: Date | null;
  readonly deletedAt: Date | null;
  /** P71: a chat extra's structured half; `null` for text, media and system lines. */
  readonly payload: MessagePayload | null;
}

export interface NewMessage {
  readonly conversationId: string;
  readonly senderId: string | null;
  readonly kind: MessageKind;
  readonly body: string;
  readonly attachmentIds: readonly string[];
  readonly sentAt: Date;
  readonly clientToken: string | null;
  readonly payload?: MessagePayload | null | undefined;
}

/** One line of somebody's inbox, straight from their timeline partition. */
export interface TimelineEntry {
  readonly conversationId: string;
  readonly lastMessageAt: Date;
  readonly kind: string;
  readonly title: string | null;
  readonly preview: string | null;
  readonly lastSenderId: string | null;
  readonly archived: boolean;
  readonly muted: boolean;
}

/** What one participant's timeline row is written with. */
export interface TimelineUpdate {
  readonly userId: string;
  readonly conversationId: string;
  readonly lastMessageAt: Date;
  readonly kind: string;
  readonly title: string | null;
  readonly preview: string | null;
  readonly lastSenderId: string | null;
  readonly archived: boolean;
  readonly muted: boolean;
}

const INSERT_MESSAGE = `
  INSERT INTO messages
    (conversation_id, bucket, sent_at, message_id, sender_id, kind, body, attachment_ids, payload)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`;

const INSERT_BY_USER = `
  INSERT INTO messages_by_user (sender_id, sent_at, message_id, conversation_id, bucket)
  VALUES (?, ?, ?, ?, ?)`;

const INSERT_CLIENT_TOKEN = `
  INSERT INTO message_client_tokens (conversation_id, client_token, message_id, sent_at, bucket)
  VALUES (?, ?, ?, ?, ?)`;

/** How long a preview may be before it is truncated into the timeline row. */
const PREVIEW_MAX_LENGTH = 140;

@Injectable()
export class MessageStore {
  private readonly cql: CassandraKeyspaceClient;

  constructor(cassandra: CassandraService) {
    this.cql = cassandra.for('social');
  }

  /**
   * Write one message and its two index rows.
   *
   * The `message_id` is generated **by Cassandra** (`now()`), not by this
   * process: two API replicas with skewed clocks would otherwise produce
   * timeuuids that sort against each other differently from the way their
   * `sent_at` values do, and the ordering inside a partition is the timeuuid's.
   * It is read back with a `SELECT` on the row just written, which is a
   * single-cell single-partition read.
   */
  async append(message: NewMessage): Promise<StoredMessage> {
    const bucket = messageBucket(message.sentAt);

    /*
     * `now()` cannot be bound as a parameter and cannot be read back from an
     * `INSERT`, so the id is produced by a lightweight `SELECT now() FROM
     * system.local` first and then bound into all three statements. That keeps
     * the *generation* server-side — which is the property that matters — while
     * letting one value be written to three partitions.
     */
    const idRow = await this.cql.firstRow('SELECT now() AS id FROM system.local');
    const messageId = String(idRow?.id ?? '');
    /* c8 ignore next 3 -- `system.local` always has exactly one row. */
    if (messageId === '') {
      throw new Error('Cassandra did not return a timeuuid for the message.');
    }

    const attachments = message.attachmentIds.length > 0 ? [...message.attachmentIds] : null;

    const statements = [
      {
        query: INSERT_MESSAGE,
        params: [
          message.conversationId,
          bucket,
          message.sentAt,
          messageId,
          message.senderId,
          message.kind,
          message.body,
          attachments,
          message.payload === undefined || message.payload === null
            ? null
            : JSON.stringify(message.payload),
        ],
      },
      // Only when there is a sender: a `system` message belongs to nobody, and a
      // null partition key is a write Cassandra refuses.
      ...(message.senderId === null
        ? []
        : [
            {
              query: INSERT_BY_USER,
              params: [message.senderId, message.sentAt, messageId, message.conversationId, bucket],
            },
          ]),
      ...(message.clientToken === null
        ? []
        : [
            {
              query: INSERT_CLIENT_TOKEN,
              params: [
                message.conversationId,
                message.clientToken,
                messageId,
                message.sentAt,
                bucket,
              ],
            },
          ]),
    ];

    await this.cql.batch(statements);

    return {
      id: messageId,
      conversationId: message.conversationId,
      senderId: message.senderId,
      kind: message.kind,
      body: message.body,
      attachmentIds: message.attachmentIds,
      sentAt: message.sentAt,
      editedAt: null,
      deletedAt: null,
      payload: message.payload ?? null,
    };
  }

  /**
   * The message a client's token already produced, if any.
   *
   * Asked before every send that carries a token. A client that timed out and
   * retried gets its first message back rather than posting the sentence twice
   * — which is the whole of `message_client_tokens`.
   */
  async findByClientToken(
    conversationId: string,
    clientToken: string,
  ): Promise<StoredMessage | null> {
    const row = await this.cql.firstRow(
      'SELECT message_id, sent_at, bucket FROM message_client_tokens WHERE conversation_id = ? AND client_token = ?',
      [conversationId, clientToken],
    );
    if (row === undefined) return null;
    return this.findOne(
      conversationId,
      String(row.bucket),
      row.sent_at as Date,
      String(row.message_id),
    );
  }

  /** One message, by its partition coordinates. */
  async findOne(
    conversationId: string,
    bucket: string,
    sentAt: Date,
    messageId: string,
  ): Promise<StoredMessage | null> {
    const row = await this.cql.firstRow(
      'SELECT * FROM messages WHERE conversation_id = ? AND bucket = ? AND sent_at = ? AND message_id = ?',
      [conversationId, bucket, sentAt, messageId],
    );
    return row === undefined ? null : toMessage(row);
  }

  /**
   * A page of a thread, newest first.
   *
   * @param before Read strictly older than this instant. Absent means "from the
   * newest end", which is where a thread is opened.
   * @param notBefore The conversation's creation time, so the walk stops at the
   * month the thread began rather than at an arbitrary bound.
   */
  async page(
    conversationId: string,
    limit: number,
    before: Date | undefined,
    notBefore: Date,
  ): Promise<StoredMessage[]> {
    const end = before ?? new Date();
    const buckets = messageBucketsBetween(notBefore, end).slice(0, MAX_MESSAGE_BUCKET_SCAN);

    const collected: StoredMessage[] = [];
    for (const bucket of buckets) {
      const remaining = limit - collected.length;
      if (remaining <= 0) break;

      /*
       * Sequential, and `no-await-in-loop` is disabled deliberately: each query
       * is only issued because the previous bucket did not fill the page, so
       * running them in parallel would mean asking Cassandra for months of
       * history the caller will discard. This is the shape a keyset page has.
       */
      // eslint-disable-next-line no-await-in-loop
      const rows = await this.cql.rows(
        'SELECT * FROM messages WHERE conversation_id = ? AND bucket = ? AND sent_at < ? LIMIT ?',
        [conversationId, bucket, end, remaining],
      );
      collected.push(...rows.map(toMessage));
    }
    return collected;
  }

  /**
   * How many messages arrived after a person's read cursor.
   *
   * Counted rather than stored, for the reason `conversation_participants`'
   * header gives. Bounded by `limit` so an inbox badge on a thread with ten
   * thousand unread messages costs one page rather than a full partition scan —
   * a client renders "99+" long before then.
   */
  async countSince(
    conversationId: string,
    since: Date | null,
    now: Date,
    limit: number,
  ): Promise<number> {
    if (since === null) {
      // Never read: everything counts, still bounded.
      const rows = await this.cql.rows(
        'SELECT message_id FROM messages WHERE conversation_id = ? AND bucket = ? LIMIT ?',
        [conversationId, messageBucket(now), limit],
      );
      return rows.length;
    }

    const buckets = messageBucketsBetween(since, now).slice(0, MAX_MESSAGE_BUCKET_SCAN);
    let total = 0;
    for (const bucket of buckets) {
      if (total >= limit) break;
      // eslint-disable-next-line no-await-in-loop
      const rows = await this.cql.rows(
        'SELECT message_id FROM messages WHERE conversation_id = ? AND bucket = ? AND sent_at > ? LIMIT ?',
        [conversationId, bucket, since, limit - total],
      );
      total += rows.length;
    }
    return total;
  }

  /**
   * Soft-delete one message.
   *
   * A tombstone column rather than a `DELETE`, because §19 asks for deletion and
   * a reader who already has the page has to see it disappear — which a row
   * with a null body can express and a missing row cannot.
   */
  async softDelete(
    conversationId: string,
    bucket: string,
    sentAt: Date,
    messageId: string,
    at: Date,
  ): Promise<void> {
    await this.cql.execute(
      `UPDATE messages SET body = '', attachment_ids = null, payload = null, deleted_at = ?
        WHERE conversation_id = ? AND bucket = ? AND sent_at = ? AND message_id = ?`,
      [at, conversationId, bucket, sentAt, messageId],
    );
  }

  /*
   * --------------------------------------------------------------- timeline
   */

  /**
   * Move a conversation to the top of one person's inbox.
   *
   * Delete the old cell, insert the new one, record where it now is — three
   * writes across two partitions, in one unlogged batch. The delete is a no-op
   * when there was no previous position, which is the first message in a new
   * thread.
   */
  async bumpTimeline(update: TimelineUpdate, previous: Date | null): Promise<void> {
    const statements = [
      ...(previous === null
        ? []
        : [
            {
              query:
                'DELETE FROM conversation_timeline WHERE user_id = ? AND last_message_at = ? AND conversation_id = ?',
              params: [update.userId, previous, update.conversationId],
            },
          ]),
      {
        query: `INSERT INTO conversation_timeline
                  (user_id, last_message_at, conversation_id, kind, title, preview,
                   last_sender_id, archived, muted)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        params: [
          update.userId,
          update.lastMessageAt,
          update.conversationId,
          update.kind,
          update.title,
          truncatePreview(update.preview),
          update.lastSenderId,
          update.archived,
          update.muted,
        ],
      },
      {
        query:
          'INSERT INTO conversation_timeline_position (user_id, conversation_id, last_message_at) VALUES (?, ?, ?)',
        params: [update.userId, update.conversationId, update.lastMessageAt],
      },
    ];

    await this.cql.batch(statements);
  }

  /** Where a conversation currently sits in one person's timeline. */
  async timelinePosition(userId: string, conversationId: string): Promise<Date | null> {
    const row = await this.cql.firstRow(
      'SELECT last_message_at FROM conversation_timeline_position WHERE user_id = ? AND conversation_id = ?',
      [userId, conversationId],
    );
    return row === undefined ? null : (row.last_message_at as Date);
  }

  /**
   * A page of somebody's inbox, newest activity first.
   *
   * One partition read. `before` is the keyset cursor — the `last_message_at`
   * of the last row of the previous page — which is what makes paging stable
   * while new messages arrive at the top.
   */
  async timeline(userId: string, limit: number, before?: Date): Promise<TimelineEntry[]> {
    const rows =
      before === undefined
        ? await this.cql.rows('SELECT * FROM conversation_timeline WHERE user_id = ? LIMIT ?', [
            userId,
            limit,
          ])
        : await this.cql.rows(
            'SELECT * FROM conversation_timeline WHERE user_id = ? AND last_message_at < ? LIMIT ?',
            [userId, before, limit],
          );

    return rows.map(toTimelineEntry);
  }

  /** Rewrite one person's archived/muted flags on a row without moving it. */
  async setTimelineFlags(
    userId: string,
    conversationId: string,
    flags: { archived?: boolean; muted?: boolean },
  ): Promise<void> {
    const position = await this.timelinePosition(userId, conversationId);
    if (position === null) return;

    const assignments: string[] = [];
    const params: unknown[] = [];
    if (flags.archived !== undefined) {
      assignments.push('archived = ?');
      params.push(flags.archived);
    }
    if (flags.muted !== undefined) {
      assignments.push('muted = ?');
      params.push(flags.muted);
    }
    if (assignments.length === 0) return;

    // The assignment list is built from literals in this file, never from
    // caller input; every value is still bound.
    await this.cql.execute(
      `UPDATE conversation_timeline SET ${assignments.join(', ')}
        WHERE user_id = ? AND last_message_at = ? AND conversation_id = ?`,
      [...params, userId, position, conversationId],
    );
  }

  /** Take a conversation out of one person's inbox — leaving, and erasure. */
  async removeFromTimeline(userId: string, conversationId: string): Promise<void> {
    const position = await this.timelinePosition(userId, conversationId);
    const statements = [
      ...(position === null
        ? []
        : [
            {
              query:
                'DELETE FROM conversation_timeline WHERE user_id = ? AND last_message_at = ? AND conversation_id = ?',
              params: [userId, position, conversationId],
            },
          ]),
      {
        query:
          'DELETE FROM conversation_timeline_position WHERE user_id = ? AND conversation_id = ?',
        params: [userId, conversationId],
      },
    ];
    await this.cql.batch(statements);
  }

  /*
   * ------------------------------------------------------ retention, erasure
   */

  /**
   * Delete every message in one conversation's bucket.
   *
   * A partition delete, which is the only cheap delete Cassandra has. The
   * retention sweep and the "conversation is gone" path both use it; deleting
   * message by message would write a tombstone per row and turn a retention run
   * into a compaction problem.
   */
  async dropBucket(conversationId: string, bucket: string): Promise<void> {
    await this.cql.execute('DELETE FROM messages WHERE conversation_id = ? AND bucket = ?', [
      conversationId,
      bucket,
    ]);
  }

  /**
   * The messages one account sent, newest first.
   *
   * `AUTH-6`'s export reads it directly, and the erasure path uses it to find
   * the thread rows it then has to delete one at a time — which is the whole
   * reason `messages_by_user` exists.
   */
  async sentBy(
    senderId: string,
    limit: number,
    before?: Date,
  ): Promise<{ conversationId: string; bucket: string; sentAt: Date; messageId: string }[]> {
    const rows =
      before === undefined
        ? await this.cql.rows('SELECT * FROM messages_by_user WHERE sender_id = ? LIMIT ?', [
            senderId,
            limit,
          ])
        : await this.cql.rows(
            'SELECT * FROM messages_by_user WHERE sender_id = ? AND sent_at < ? LIMIT ?',
            [senderId, before, limit],
          );

    return rows.map((row) => ({
      conversationId: String(row.conversation_id),
      bucket: String(row.bucket),
      sentAt: row.sent_at as Date,
      messageId: String(row.message_id),
    }));
  }

  /**
   * `AUTH-6`: remove everything this account wrote.
   *
   * Walks `messages_by_user` in pages, deletes each named row from the thread,
   * and finally drops the sender partition. Idempotent throughout — a
   * redelivered erasure finds an empty index and succeeds, which is what
   * `ErasureService`'s retry needs.
   */
  async eraseMessagesFrom(senderId: string, pageSize: number): Promise<number> {
    let removed = 0;
    let cursor: Date | undefined;

    for (;;) {
      // eslint-disable-next-line no-await-in-loop
      const page = await this.sentBy(senderId, pageSize, cursor);
      if (page.length === 0) break;

      // eslint-disable-next-line no-await-in-loop
      await this.cql.batch(
        page.map((entry) => ({
          query:
            'DELETE FROM messages WHERE conversation_id = ? AND bucket = ? AND sent_at = ? AND message_id = ?',
          params: [entry.conversationId, entry.bucket, entry.sentAt, entry.messageId],
        })),
      );
      removed += page.length;
      cursor = page.at(-1)?.sentAt;
      if (page.length < pageSize) break;
    }

    await this.cql.execute('DELETE FROM messages_by_user WHERE sender_id = ?', [senderId]);
    return removed;
  }

  /** `AUTH-6`: drop this account's inbox ordering, both tables. */
  async eraseTimelineFor(userId: string): Promise<void> {
    await this.cql.batch([
      { query: 'DELETE FROM conversation_timeline WHERE user_id = ?', params: [userId] },
      {
        query: 'DELETE FROM conversation_timeline_position WHERE user_id = ?',
        params: [userId],
      },
    ]);
  }
}

/** A driver row as the message shape. */
function toMessage(row: CassandraRow): StoredMessage {
  return {
    id: String(row.message_id),
    conversationId: String(row.conversation_id),
    senderId: row.sender_id === null || row.sender_id === undefined ? null : String(row.sender_id),
    kind: row.kind as MessageKind,
    body: typeof row.body === 'string' ? row.body : '',
    attachmentIds: Array.isArray(row.attachment_ids)
      ? row.attachment_ids.map((id) => String(id))
      : [],
    sentAt: row.sent_at as Date,
    editedAt: (row.edited_at as Date | null) ?? null,
    deletedAt: (row.deleted_at as Date | null) ?? null,
    payload: payloadOf(row.payload),
  };
}

/**
 * The stored JSON, parsed against the wire schema. A row written before the
 * column existed, or one whose JSON no longer parses, reads as `null` — one
 * unreadable extra must not fail a whole page of a thread.
 */
export function payloadOf(raw: unknown): MessagePayload | null {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  try {
    const parsed = MessagePayloadSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function toTimelineEntry(row: CassandraRow): TimelineEntry {
  return {
    conversationId: String(row.conversation_id),
    lastMessageAt: row.last_message_at as Date,
    kind: String(row.kind),
    title: (row.title as string | null) ?? null,
    preview: (row.preview as string | null) ?? null,
    lastSenderId:
      row.last_sender_id === null || row.last_sender_id === undefined
        ? null
        : String(row.last_sender_id),
    archived: row.archived === true,
    muted: row.muted === true,
  };
}

/**
 * The one place private text is copied out of the message store.
 *
 * Bounded rather than full, overwritten by every later message, and deleted
 * with the timeline row — see the `conversation_timeline` migration header.
 */
function truncatePreview(body: string | null): string | null {
  if (body === null) return null;
  const collapsed = body.replaceAll(/\s+/gu, ' ').trim();
  return collapsed.length <= PREVIEW_MAX_LENGTH
    ? collapsed
    : `${collapsed.slice(0, PREVIEW_MAX_LENGTH - 1)}…`;
}
