/**
 * `EVENT_CHATS`, answered from the conversation store. See the port for why
 * the membership decision is not made here.
 *
 * Opening follows `BusinessThreadsService`: look up, insert inside a
 * transaction, and on `conversations_subject_key` refusing a concurrent insert,
 * look up again. Deleting follows `MessageRetentionProcessor`: the Cassandra
 * partitions first, the PostgreSQL row last, so a failure part-way leaves a
 * chat that is still findable and is swept again.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import { messageBucketsBetween } from '../social.constants.js';
import { SocialEvents } from '../social.events.js';
import { ConversationService } from './conversation.service.js';
import { ConversationStore } from './conversation.store.js';
import { EVENT_CHAT_SUBJECT, type EventChatsPort } from './event-chats.port.js';
import { MessageStore } from './message.store.js';

const UNIQUE_VIOLATION = '23505';
const TITLE_MAX = 200;

@Injectable()
export class EventChatsService implements EventChatsPort {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: ConversationStore,
    private readonly conversations: ConversationService,
    private readonly messages: MessageStore,
    private readonly events: SocialEvents,
  ) {}

  async join(input: {
    readonly eventId: string;
    readonly title: string;
    readonly userId: string;
  }): Promise<{ readonly conversationId: string; readonly created: boolean }> {
    const existing = await this.store.findBySubject(EVENT_CHAT_SUBJECT, input.eventId);
    if (existing !== null) {
      await this.addMember(existing.id, input.userId);
      return { conversationId: existing.id, created: false };
    }

    try {
      const conversation = await this.dataSource.transaction(async (manager) =>
        this.store.create(
          {
            kind: 'event',
            businessId: null,
            subjectType: EVENT_CHAT_SUBJECT,
            subjectId: input.eventId,
            title: input.title.slice(0, TITLE_MAX),
            status: null,
            createdBy: input.userId,
          },
          [{ userId: input.userId, role: 'member' }],
          manager,
        ),
      );
      await this.events.conversationUpdated({
        conversationId: conversation.id,
        change: 'created',
        actorId: input.userId,
        kind: 'event',
        businessId: null,
        status: null,
      });
      return { conversationId: conversation.id, created: true };
    } catch (error) {
      if ((error as { code?: unknown }).code !== UNIQUE_VIOLATION) throw error;
      const raced = await this.store.findBySubject(EVENT_CHAT_SUBJECT, input.eventId);
      /* c8 ignore next -- the index refused the insert, so the row exists. */
      if (raced === null) throw error;
      await this.addMember(raced.id, input.userId);
      return { conversationId: raced.id, created: false };
    }
  }

  async remove(eventId: string, userId: string): Promise<void> {
    const chat = await this.store.findBySubject(EVENT_CHAT_SUBJECT, eventId);
    if (chat === null) return;
    const self = await this.store.participantOf(chat.id, userId);
    if (self === null || self.leftAt !== null) return;
    await this.conversations.leave(chat.id, userId);
  }

  async deleteFor(eventId: string): Promise<boolean> {
    const chat = await this.store.findBySubject(EVENT_CHAT_SUBJECT, eventId);
    if (chat === null) return false;
    const lastMessageAt = chat.lastMessageAt ?? chat.createdAt;
    for (const bucket of messageBucketsBetween(chat.createdAt, lastMessageAt)) {
      // oxlint-disable-next-line no-await-in-loop -- one partition at a time, as the retention sweep.
      await this.messages.dropBucket(chat.id, bucket);
    }
    await this.store.delete(chat.id);
    return true;
  }

  /** Add, or bring back somebody who left. */
  private async addMember(conversationId: string, userId: string): Promise<void> {
    const self = await this.store.participantOf(conversationId, userId);
    if (self !== null && self.leftAt === null) return;
    if (self === null) {
      await this.store.addParticipants(conversationId, [{ userId, role: 'member' }]);
    } else {
      await this.store.rejoin(conversationId, userId);
    }
    await this.events.conversationUpdated({
      conversationId,
      change: 'participant_added',
      actorId: userId,
      kind: 'event',
      businessId: null,
      status: null,
    });
  }
}
