/**
 * `conversations` and `conversation_participants` — the only code that reads
 * either table.
 *
 * The relational half of messaging: who is in a thread, what it is about, and
 * where a business thread sits in feature map §24's lead taxonomy. The messages
 * themselves are Cassandra (`MessageStore`).
 *
 * Three things this file is careful about.
 *
 * **A participant read is an authorization read.** `participantOf` is called
 * before every message write, every thread read and every socket join, and it
 * returns the row rather than a boolean so the caller can also see whether the
 * person has left. A caller that only wanted "yes/no" would have to ask twice.
 *
 * **`last_message_at` moves under a lock.** Two messages landing in the same
 * millisecond both want to bump the conversation, and the column also orders
 * the Cassandra timeline that is written from the value this returns. A
 * `RETURNING` on a conditional update is what makes the bump atomic without a
 * transaction round trip.
 *
 * **A direct conversation between two people is found, not created twice.**
 * `findDirectBetween` is what stops the second "message this person" from
 * opening a parallel thread — there is no unique index that could express it
 * (the pair lives in a child table), so it is a query the service runs inside
 * the same transaction as the insert.
 */

import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Repository } from 'typeorm';
import {
  NO_THREAD_SUBJECT,
  type BusinessThreadStatus,
  type ConversationKind,
  type ConversationParticipantRole,
} from '@jeiger/contracts';

import { ConversationParticipantRow } from '../entities/conversation-participant.entity.js';
import { ConversationRow } from '../entities/conversation.entity.js';

export interface NewConversation {
  readonly kind: ConversationKind;
  readonly businessId: string | null;
  readonly subjectType: string | null;
  readonly subjectId: string | null;
  readonly title: string | null;
  readonly status: BusinessThreadStatus | null;
  readonly createdBy: string;
}

export interface NewParticipant {
  readonly userId: string;
  readonly role: ConversationParticipantRole;
}

/** What the business inbox filters by (feature map §24: status, search). */
export interface InboxFilter {
  readonly businessId: string;
  readonly status?: BusinessThreadStatus | undefined;
  readonly query?: string | undefined;
  /**
   * What the thread is *about* (P54): a `BusinessThreadSubjectType`, or
   * `'none'` for a thread with no subject — a customer's own message.
   *
   * A filter rather than something the caller sifts out of a page, because
   * sifting after pagination returns a page that is short by however many rows
   * did not match, which is how "no venue requests" gets rendered for a
   * business that has three on page two.
   */
  readonly subjectType?: string | undefined;
}

@Injectable()
export class ConversationStore {
  constructor(
    @InjectRepository(ConversationRow)
    private readonly conversations: Repository<ConversationRow>,
    @InjectRepository(ConversationParticipantRow)
    private readonly participants: Repository<ConversationParticipantRow>,
  ) {}

  private conversationRepo(manager?: EntityManager): Repository<ConversationRow> {
    return manager?.getRepository(ConversationRow) ?? this.conversations;
  }

  private participantRepo(manager?: EntityManager): Repository<ConversationParticipantRow> {
    return manager?.getRepository(ConversationParticipantRow) ?? this.participants;
  }

  async create(
    input: NewConversation,
    people: readonly NewParticipant[],
    manager: EntityManager,
  ): Promise<ConversationRow> {
    const conversation = await manager.getRepository(ConversationRow).save(
      manager.getRepository(ConversationRow).create({
        ...input,
        messageCount: 0,
        lastMessageAt: null,
        aiSummary: null,
      }),
    );

    await manager
      .getRepository(ConversationParticipantRow)
      .insert(people.map((person) => ({ conversationId: conversation.id, ...person })));

    return conversation;
  }

  find(id: string, manager?: EntityManager): Promise<ConversationRow | null> {
    return this.conversationRepo(manager).findOne({ where: { id } });
  }

  /**
   * The thread about one subject — P44's venue request or theme notice.
   *
   * `conversations_subject_key` makes the pair unique, so this is the lookup
   * that lets a redelivered trigger find the thread it already opened.
   */
  findBySubject(
    subjectType: string,
    subjectId: string,
    manager?: EntityManager,
  ): Promise<ConversationRow | null> {
    return this.conversationRepo(manager).findOne({ where: { subjectType, subjectId } });
  }

  /**
   * This person's row on this conversation, or `null` when they were never in
   * it. A row with `leftAt` set is still returned — "you left" and "you were
   * never here" are different answers and only the caller knows which matters.
   */
  participantOf(
    conversationId: string,
    userId: string,
    manager?: EntityManager,
  ): Promise<ConversationParticipantRow | null> {
    return this.participantRepo(manager).findOne({ where: { conversationId, userId } });
  }

  /** Everyone in the thread, including those who have left. */
  participantsOf(
    conversationId: string,
    manager?: EntityManager,
  ): Promise<ConversationParticipantRow[]> {
    return this.participantRepo(manager).find({
      where: { conversationId },
      order: { joinedAt: 'ASC' },
    });
  }

  /** Everyone still in the thread — who a message is delivered to. */
  activeParticipantsOf(
    conversationId: string,
    manager?: EntityManager,
  ): Promise<ConversationParticipantRow[]> {
    return this.participantRepo(manager)
      .createQueryBuilder('participant')
      .where('participant.conversation_id = :conversationId', { conversationId })
      .andWhere('participant.left_at IS NULL')
      .orderBy('participant.joined_at', 'ASC')
      .getMany();
  }

  /**
   * The business threads a customer is in with one business (TASK-332): what
   * lets inbox automation find the thread of somebody who just booked. The
   * customer is the `member`; a team member's own row is a `business` one.
   */
  async businessThreadIdsOf(businessId: string, customerId: string): Promise<string[]> {
    const rows: { id: string }[] = await this.conversations
      .createQueryBuilder('conversation')
      .select('conversation.id', 'id')
      .where(`conversation.kind = 'user_business'`)
      .andWhere('conversation.business_id = :businessId', { businessId })
      .andWhere(
        `EXISTS (SELECT 1 FROM conversation_participants p
                  WHERE p.conversation_id = conversation.id AND p.user_id = :customerId
                    AND p.role = 'member' AND p.left_at IS NULL)`,
        { customerId },
      )
      .getRawMany();
    return rows.map((row) => row.id);
  }

  /**
   * The existing one-to-one thread between two people, if there is one.
   *
   * Two `EXISTS` sub-queries plus a participant count of exactly two, which is
   * what "these two and nobody else" means. Run inside the opener's
   * transaction, so two clients pressing "message" at once produce one thread —
   * the second blocks on the first's row lock rather than inserting beside it.
   */
  async findDirectBetween(
    a: string,
    b: string,
    manager?: EntityManager,
  ): Promise<ConversationRow | null> {
    return this.conversationRepo(manager)
      .createQueryBuilder('conversation')
      .where(`conversation.kind = 'direct'`)
      .andWhere(
        `EXISTS (SELECT 1 FROM conversation_participants p
                  WHERE p.conversation_id = conversation.id AND p.user_id = :a)`,
        { a },
      )
      .andWhere(
        `EXISTS (SELECT 1 FROM conversation_participants p
                  WHERE p.conversation_id = conversation.id AND p.user_id = :b)`,
        { b },
      )
      .andWhere(
        `(SELECT count(*) FROM conversation_participants p
            WHERE p.conversation_id = conversation.id) = 2`,
      )
      .getOne();
  }

  /**
   * Record a new message against the thread.
   *
   * `last_message_at` only ever moves **forward**: `GREATEST` rather than an
   * assignment, so a message that arrives out of order — a retry, a slow
   * replica — cannot pull the inbox ordering backwards. The count is
   * incremented rather than recomputed, because recomputing it means counting a
   * Cassandra partition.
   */
  async recordMessage(conversationId: string, sentAt: Date, manager: EntityManager): Promise<Date> {
    // A CTE, because TypeORM answers a bare `UPDATE … RETURNING` as `[rows, rowCount]` (q1007).
    const rows: { last_message_at: Date }[] = await manager.query(
      `WITH updated AS (
         UPDATE conversations
            SET last_message_at = GREATEST(coalesce(last_message_at, $2), $2),
                message_count   = message_count + 1,
                updated_at      = now()
          WHERE id = $1
        RETURNING last_message_at
       ) SELECT last_message_at FROM updated`,
      [conversationId, sentAt],
    );
    /* c8 ignore next 3 -- unreachable: the caller has already loaded the row. */
    if (rows[0] === undefined) throw new Error(`Conversation ${conversationId} disappeared.`);
    return rows[0].last_message_at;
  }

  /** Feature map §24's lead status. Only `user_business` threads have one (a `CHECK`). */
  async setStatus(
    conversationId: string,
    status: BusinessThreadStatus,
    manager?: EntityManager,
  ): Promise<void> {
    await this.conversationRepo(manager).update({ id: conversationId }, { status });
  }

  /**
   * `INB-1`'s AI lead summary (P84b).
   *
   * A plain update rather than a conditional one: the summary is derived text
   * with no state machine behind it, so the last writer wins and both writers
   * are the same job re-running. It is deliberately **not** cleared when the
   * flag goes off — the read decides what is rendered, and a switch that
   * destroyed a column would make an operator's incident control irreversible.
   */
  async setAiSummary(
    conversationId: string,
    aiSummary: string | null,
    manager?: EntityManager,
  ): Promise<void> {
    await this.conversationRepo(manager).update({ id: conversationId }, { aiSummary });
  }

  /*
   * ------------------------------------------------------- participant state
   */

  async markRead(
    conversationId: string,
    userId: string,
    readAt: Date,
    messageId: string | null,
  ): Promise<void> {
    /*
     * `GREATEST` again, and for a sharper reason than the conversation bump: a
     * read cursor that can move backwards is a way to mark a conversation
     * unread by replaying an old request, and the unread badge is what a person
     * uses to decide whether to open it.
     */
    await this.participants.query(
      `UPDATE conversation_participants
          SET last_read_at         = GREATEST(coalesce(last_read_at, $3), $3),
              last_read_message_id = CASE
                WHEN last_read_at IS NULL OR $3 >= last_read_at THEN $4
                ELSE last_read_message_id END
        WHERE conversation_id = $1 AND user_id = $2`,
      [conversationId, userId, readAt, messageId],
    );
  }

  async setArchived(conversationId: string, userId: string, archived: boolean): Promise<void> {
    await this.participants.update(
      { conversationId, userId },
      { archivedAt: archived ? new Date() : null },
    );
  }

  async setMuted(conversationId: string, userId: string, until: Date | null): Promise<void> {
    await this.participants.update({ conversationId, userId }, { mutedUntil: until });
  }

  /** P50: bring back somebody who left — an event chat attendee who RSVPed again. */
  async rejoin(conversationId: string, userId: string): Promise<void> {
    await this.participantRepo().update({ conversationId, userId }, { leftAt: null });
  }

  async setLeft(conversationId: string, userId: string, manager?: EntityManager): Promise<void> {
    await this.participantRepo(manager).update({ conversationId, userId }, { leftAt: new Date() });
  }

  /**
   * Add people to a thread, idempotently.
   *
   * `manager` is optional because the two callers differ: adding to a group is
   * inside the transaction that checked the ceiling, and re-syncing a business
   * team is a standalone write with nothing to be atomic with.
   */
  async addParticipants(
    conversationId: string,
    people: readonly NewParticipant[],
    manager?: EntityManager,
  ): Promise<void> {
    if (people.length === 0) return;
    await this.participantRepo(manager)
      .createQueryBuilder()
      .insert()
      .values(people.map((person) => ({ conversationId, ...person })))
      .orIgnore()
      .execute();
  }

  /** How many people are still in the thread — checked against the group ceiling. */
  countActiveParticipants(conversationId: string, manager?: EntityManager): Promise<number> {
    return this.participantRepo(manager)
      .createQueryBuilder('participant')
      .where('participant.conversation_id = :conversationId', { conversationId })
      .andWhere('participant.left_at IS NULL')
      .getCount();
  }

  /*
   * ------------------------------------------------------------------ lists
   */

  /**
   * The conversations a person is in, by id.
   *
   * The *ordering* comes from Cassandra's `conversation_timeline`; this is the
   * hydration step that turns those ids into rows the API can render, and the
   * authorization step that drops any the person has since left. Two stores,
   * one list, and the split is PDD §5.1's.
   */
  async hydrate(ids: readonly string[]): Promise<Map<string, ConversationRow>> {
    if (ids.length === 0) return new Map();
    const rows = await this.conversations.find({ where: { id: In([...ids]) } });
    return new Map(rows.map((row) => [row.id, row]));
  }

  async participantStates(
    ids: readonly string[],
    userId: string,
  ): Promise<Map<string, ConversationParticipantRow>> {
    if (ids.length === 0) return new Map();
    const rows = await this.participants.find({
      where: { conversationId: In([...ids]), userId },
    });
    return new Map(rows.map((row) => [row.conversationId, row]));
  }

  /**
   * Everyone in each of several conversations, in one query.
   *
   * The batched form of `participantsOf`, and the reason the inbox can name
   * anybody: a page of conversations is a page of `IN (…)`, not one query per
   * row. Ordered by `joined_at` so a thread's participants read the same way
   * here as they do from the single-conversation view.
   */
  async participantsOfEach(
    ids: readonly string[],
  ): Promise<Map<string, ConversationParticipantRow[]>> {
    if (ids.length === 0) return new Map();

    const rows = await this.participants.find({
      where: { conversationId: In([...ids]) },
      order: { joinedAt: 'ASC' },
    });

    const byConversation = new Map<string, ConversationParticipantRow[]>();
    for (const row of rows) {
      const existing = byConversation.get(row.conversationId);
      if (existing === undefined) byConversation.set(row.conversationId, [row]);
      else existing.push(row);
    }
    return byConversation;
  }

  /**
   * Every conversation this person is still in, newest activity first.
   *
   * The PostgreSQL fallback for the inbox, used when the Cassandra timeline is
   * unavailable and by the erasure path, which needs the whole set rather than
   * a page. It is a join and an ordered scan — correct, and the reason the
   * timeline table exists.
   */
  async conversationIdsFor(
    userId: string,
    options: { includeLeft?: boolean } = {},
  ): Promise<string[]> {
    const query = this.participants
      .createQueryBuilder('participant')
      .select('participant.conversation_id', 'conversation_id')
      .where('participant.user_id = :userId', { userId });
    if (options.includeLeft !== true) query.andWhere('participant.left_at IS NULL');

    const rows: { conversation_id: string }[] = await query.getRawMany();
    return rows.map((row) => row.conversation_id);
  }

  /**
   * Feature map §24's business inbox: threads for one business, by status, with
   * a text search.
   *
   * The search is a `tsquery` over the thread's title and AI summary and **not**
   * over the messages, which are in Cassandra — copying every message body into
   * PostgreSQL to make them searchable is the arrangement PDD §5.1 exists to
   * avoid, and message search belongs in the OpenSearch index P21 built.
   * `websearch_to_tsquery` rather than `plainto_tsquery` because a business
   * typing `"broken boiler" -quote` should get what that means.
   */
  async inbox(
    filter: InboxFilter,
    limit: number,
    offset: number,
  ): Promise<{ items: ConversationRow[]; total: number }> {
    const query = this.conversations
      .createQueryBuilder('conversation')
      .where(`conversation.kind = 'user_business'`)
      .andWhere('conversation.business_id = :businessId', { businessId: filter.businessId });

    if (filter.status !== undefined) {
      query.andWhere('conversation.status = :status', { status: filter.status });
    }
    if (filter.subjectType === NO_THREAD_SUBJECT) {
      query.andWhere('conversation.subject_type IS NULL');
    } else if (filter.subjectType !== undefined) {
      query.andWhere('conversation.subject_type = :subjectType', {
        subjectType: filter.subjectType,
      });
    }
    if (filter.query !== undefined && filter.query.trim().length > 0) {
      query.andWhere(
        `to_tsvector('simple', coalesce(conversation.title, '') || ' ' || coalesce(conversation.ai_summary, ''))
           @@ websearch_to_tsquery('simple', :search)`,
        { search: filter.query },
      );
    }

    const [items, total] = await query
      .orderBy('conversation.last_message_at', 'DESC', 'NULLS LAST')
      .addOrderBy('conversation.created_at', 'DESC')
      .limit(limit)
      .offset(offset)
      .getManyAndCount();

    return { items, total };
  }

  /**
   * Conversations whose last message is older than a cut-off — the retention
   * sweep's page.
   *
   * Ordered oldest-first and taken in batches, so a sweep that is interrupted
   * resumes at the same end rather than starting over somewhere in the middle.
   */
  staleBefore(cutoff: Date, limit: number): Promise<ConversationRow[]> {
    return this.conversations
      .createQueryBuilder('conversation')
      .where('conversation.last_message_at IS NOT NULL')
      .andWhere('conversation.last_message_at < :cutoff', { cutoff })
      .orderBy('conversation.last_message_at', 'ASC')
      .limit(limit)
      .getMany();
  }

  /** After retention has emptied a thread. Cascades to the participant rows. */
  async delete(conversationId: string): Promise<void> {
    await this.conversations.delete({ id: conversationId });
  }

  /**
   * `AUTH-6`: drop this account's participation.
   *
   * The *conversation* is not deleted, and that is the deliberate half. A
   * two-person thread is two people's correspondence, and erasing one account
   * must not delete the other person's copy of what they were told — the same
   * position `CollectionDataRightsContributor` takes towards a collaborative
   * list. What goes is this person's row, their read state and, through
   * `MessageStore`, the messages they sent.
   */
  async eraseParticipationFor(userId: string, manager: EntityManager): Promise<number> {
    const result = await manager.getRepository(ConversationParticipantRow).delete({ userId });
    return result.affected ?? 0;
  }

  /** Conversations this account opened and that nobody else is in any more. */
  async orphanedFor(userId: string, manager: EntityManager): Promise<string[]> {
    const rows: { id: string }[] = await manager.query(
      `SELECT c.id
         FROM conversations c
        WHERE c.created_by = $1
          AND NOT EXISTS (
            SELECT 1 FROM conversation_participants p
             WHERE p.conversation_id = c.id AND p.user_id <> $1
          )`,
      [userId],
    );
    return rows.map((row) => row.id);
  }

  async deleteMany(ids: readonly string[], manager: EntityManager): Promise<number> {
    if (ids.length === 0) return 0;
    const result = await manager.getRepository(ConversationRow).delete({ id: In([...ids]) });
    return result.affected ?? 0;
  }
}
