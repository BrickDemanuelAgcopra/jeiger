/**
 * `MATCH_CHATS`, answered from the conversation store. See the port for why
 * the membership decision is not made here.
 *
 * Opening follows `EventChatsService`: look up, insert inside a transaction,
 * and on `conversations_subject_key` refusing a concurrent insert, look up
 * again. `hide` is `ConversationService.leave` for each person — the timeline
 * removal and the `participant_left` event it already does — and `reopen` is
 * the store's `rejoin` for each. Neither deletes anything: retention does.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { MATCH_CHAT_SUBJECT } from '@jeiger/contracts';

import { SocialEvents } from '../social.events.js';
import { ConversationService } from './conversation.service.js';
import { ConversationStore } from './conversation.store.js';
import type { MatchChatsPort } from './match-chats.port.js';
import { MessageService } from './message.service.js';

const UNIQUE_VIOLATION = '23505';

@Injectable()
export class MatchChatsService implements MatchChatsPort {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: ConversationStore,
    private readonly conversations: ConversationService,
    private readonly events: SocialEvents,
    private readonly messages: MessageService,
  ) {}

  async postVerificationRequest(
    matchId: string,
    requesterId: string,
  ): Promise<{ readonly messageId: string } | null> {
    const chat = await this.store.findBySubject(MATCH_CHAT_SUBJECT, matchId);
    if (chat === null) return null;
    const message = await this.messages.appendOnBehalf(
      chat.id,
      requesterId,
      'verification_request',
      { type: 'verification_request' },
    );
    return { messageId: message.id };
  }

  async open(input: {
    readonly matchId: string;
    readonly userIds: readonly [string, string];
  }): Promise<{ readonly conversationId: string; readonly created: boolean }> {
    const existing = await this.store.findBySubject(MATCH_CHAT_SUBJECT, input.matchId);
    if (existing !== null) {
      await this.reopenAll(existing.id, input.userIds);
      return { conversationId: existing.id, created: false };
    }

    const [first, second] = input.userIds;
    try {
      const conversation = await this.dataSource.transaction(async (manager) =>
        this.store.create(
          {
            kind: 'match',
            businessId: null,
            subjectType: MATCH_CHAT_SUBJECT,
            subjectId: input.matchId,
            title: null,
            status: null,
            createdBy: first,
          },
          [
            { userId: first, role: 'member' },
            { userId: second, role: 'member' },
          ],
          manager,
        ),
      );
      await this.events.conversationUpdated({
        conversationId: conversation.id,
        change: 'created',
        actorId: first,
        kind: 'match',
        businessId: null,
        status: null,
      });
      return { conversationId: conversation.id, created: true };
    } catch (error) {
      if ((error as { code?: unknown }).code !== UNIQUE_VIOLATION) throw error;
      const raced = await this.store.findBySubject(MATCH_CHAT_SUBJECT, input.matchId);
      /* c8 ignore next -- the index refused the insert, so the row exists. */
      if (raced === null) throw error;
      await this.reopenAll(raced.id, input.userIds);
      return { conversationId: raced.id, created: false };
    }
  }

  async reopen(matchId: string): Promise<void> {
    const chat = await this.store.findBySubject(MATCH_CHAT_SUBJECT, matchId);
    if (chat === null) return;
    const people = await this.store.participantsOf(chat.id);
    await this.reopenAll(
      chat.id,
      people.map((row) => row.userId),
    );
  }

  async hide(matchId: string): Promise<void> {
    const chat = await this.store.findBySubject(MATCH_CHAT_SUBJECT, matchId);
    if (chat === null) return;
    const people = await this.store.participantsOf(chat.id);
    for (const row of people) {
      if (row.leftAt !== null) continue;
      // oxlint-disable-next-line no-await-in-loop -- two people, in order.
      await this.conversations.leave(chat.id, row.userId);
    }
  }

  /** Bring back whoever left. Somebody still in stays as they are. */
  private async reopenAll(conversationId: string, userIds: readonly string[]): Promise<void> {
    for (const userId of userIds) {
      // oxlint-disable-next-line no-await-in-loop -- two people, in order.
      const self = await this.store.participantOf(conversationId, userId);
      if (self !== null && self.leftAt === null) continue;
      if (self === null) {
        // oxlint-disable-next-line no-await-in-loop
        await this.store.addParticipants(conversationId, [{ userId, role: 'member' }]);
      } else {
        // oxlint-disable-next-line no-await-in-loop
        await this.store.rejoin(conversationId, userId);
      }
      // oxlint-disable-next-line no-await-in-loop
      await this.events.conversationUpdated({
        conversationId,
        change: 'participant_added',
        actorId: userId,
        kind: 'match',
        businessId: null,
        status: null,
      });
    }
  }
}
