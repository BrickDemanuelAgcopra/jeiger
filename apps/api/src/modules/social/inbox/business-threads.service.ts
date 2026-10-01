/**
 * `BUSINESS_THREADS`, answered from the inbox's own store and services. See the
 * port for why these operations and no others leave the module.
 *
 * ## Opening is idempotent, and the index is what makes it so
 *
 * A lookup first, then an insert inside a transaction, then — if a concurrent
 * delivery won the race and `conversations_subject_key` refused the insert — the
 * lookup again. The first line is written only by the call that created the
 * thread, so a redelivery never posts the request twice.
 *
 * ## No rate limit, no anti-spam, no block check
 *
 * All three exist to stop a *person* flooding a business. A thread opened here
 * is the platform routing a request an organizer already made through a gated
 * route (`venue.book`), and filing a venue request as spam — or refusing it
 * because a limiter was busy — would lose the booking.
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { BUSINESS_CONVERSATION_KIND } from '@jeiger/contracts';
import { DataSource } from 'typeorm';

import { ConversationStore } from '../messaging/conversation.store.js';
import { MessageService } from '../messaging/message.service.js';
import { SocialEvents } from '../social.events.js';
import { BusinessInboxService } from './business-inbox.service.js';
import type {
  BusinessThreadsPort,
  OpenSystemThreadInput,
  OpenedThread,
} from './business-threads.port.js';

const UNIQUE_VIOLATION = '23505';
const TITLE_MAX = 200;

@Injectable()
export class BusinessThreadsService implements BusinessThreadsPort {
  private readonly logger = new Logger(BusinessThreadsService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: ConversationStore,
    private readonly inbox: BusinessInboxService,
    private readonly messages: MessageService,
    private readonly events: SocialEvents,
  ) {}

  async openSystemThread(input: OpenSystemThreadInput): Promise<OpenedThread> {
    const existing = await this.store.findBySubject(input.subjectType, input.subjectId);
    if (existing !== null) return { conversationId: existing.id, created: false };

    const participants = await this.inbox.participantsFor(input.businessId, input.customerId);

    let conversationId: string;
    try {
      const conversation = await this.dataSource.transaction(async (manager) =>
        this.store.create(
          {
            kind: BUSINESS_CONVERSATION_KIND,
            businessId: input.businessId,
            subjectType: input.subjectType,
            subjectId: input.subjectId,
            title: input.title.slice(0, TITLE_MAX),
            status: 'new',
            createdBy: input.customerId,
          },
          participants,
          manager,
        ),
      );
      conversationId = conversation.id;
    } catch (error) {
      if ((error as { code?: unknown }).code !== UNIQUE_VIOLATION) throw error;
      const raced = await this.store.findBySubject(input.subjectType, input.subjectId);
      /* c8 ignore next -- the index refused the insert, so the row exists. */
      if (raced === null) throw error;
      return { conversationId: raced.id, created: false };
    }

    await this.events.conversationUpdated({
      conversationId,
      change: 'created',
      actorId: input.customerId,
      kind: BUSINESS_CONVERSATION_KIND,
      businessId: input.businessId,
      status: 'new',
      subjectType: input.subjectType,
    });

    await this.postSystemLine(conversationId, input.body);
    return { conversationId, created: true };
  }

  async businessTeam(businessId: string): Promise<readonly string[]> {
    return this.inbox.teamOf(businessId);
  }

  /** `INB-1`'s AI lead summary (P84b). See the port for who decides what. */
  async setAiSummary(conversationId: string, summary: string | null): Promise<void> {
    await this.inbox.setAiSummary(conversationId, summary);
  }

  /**
   * Best-effort: the booking is the record and the thread is where it is
   * shown, so a Cassandra hiccup costs a missing line rather than a refused
   * decision. Logged, never thrown.
   */
  async postSystemLine(conversationId: string, body: string): Promise<void> {
    try {
      await this.messages.appendSystem(conversationId, body);
    } catch (error) {
      this.logger.warn(
        `Could not write a system line into ${conversationId}: ` +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }
}
