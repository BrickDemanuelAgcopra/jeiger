/* oxlint-disable no-await-in-loop -- one event at a time: a retention pass is
   meant to be unhurried, and one failing event must not reject a batch that says
   nothing about the others. The `MessageRetentionProcessor` argument. */
/**
 * The `event-content-retention` queue — feature map §19 "retention" for event
 * comments and §11 "chat retention" (`EVT-9`, `SOC-4`; P50 · TASK-050).
 *
 * ## It does nothing until somebody decides
 *
 * `event.comment_retention_days` and `event.chat_retention_days` have **no
 * catalogued default**, for the reason `messaging.retention_days` has none: no
 * document states a period, and a guessed number would start deleting people's
 * words on a date this repository invented. Unset is "keep", and each half of
 * the sweep checks its own key.
 *
 * ## What it deletes
 *
 * Everything on an event whose **end** (`starts_at + duration`) is at least
 * the period ago: every comment (replies cascade) and the chat (messages first,
 * then the conversation, then `event_chats`). Per event, not per comment — the
 * conversation is either still about something or it is not (q288).
 *
 * The period is read at **global** scope, as the message sweep reads its own:
 * a sweep has no region, and resolving one per event is the compliance
 * surface's work to do properly.
 *
 * ## Bounded, and it re-enqueues itself
 *
 * `CONTENT_RETENTION_BATCH` events per half per run; a full batch asks for
 * another pass. Throwing is correct — BullMQ retries, then dead-letters.
 */

import { Processor } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { UnrecoverableError, type Job } from 'bullmq';

import { JeigerWorkerHost } from '../../../infra/queue/base.processor.js';
import { QueueService } from '../../../infra/queue/queue.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { EventChats } from '../chat/event-chat.service.js';
import { EventCommentStore } from '../comments/event-comment.store.js';
import { CONTENT_RETENTION_BATCH } from '../event.constants.js';

export const EVENT_CONTENT_RETENTION_QUEUE = 'event-content-retention' as const;
export const EVENT_CONTENT_RETENTION_JOB = 'sweep';
export const EVENT_CONTENT_RETENTION_SCHEDULER_ID = 'event-content-retention:v1';

export interface ContentRetentionResult {
  readonly comments: { readonly enabled: boolean; readonly events: number; readonly rows: number };
  readonly chats: { readonly enabled: boolean; readonly events: number };
  readonly more: boolean;
}

@Injectable()
@Processor(EVENT_CONTENT_RETENTION_QUEUE)
export class EventContentRetentionProcessor extends JeigerWorkerHost<
  unknown,
  ContentRetentionResult
> {
  protected readonly queue = EVENT_CONTENT_RETENTION_QUEUE;

  constructor(
    queues: QueueService,
    private readonly store: EventCommentStore,
    private readonly chats: EventChats,
    private readonly config: ConfigStore,
  ) {
    super(queues);
  }

  protected async handle(job: Job<unknown>): Promise<ContentRetentionResult> {
    if (job.name !== EVENT_CONTENT_RETENTION_JOB) {
      throw new UnrecoverableError(
        `the event-content-retention queue has no handler for job "${job.name}"`,
      );
    }
    return this.sweep(new Date());
  }

  /** One pass. Public for the fake-clock tests. */
  async sweep(now: Date): Promise<ContentRetentionResult> {
    const [commentDays, chatDays] = await Promise.all([
      this.retentionDays('event.comment_retention_days'),
      this.retentionDays('event.chat_retention_days'),
    ]);

    let commentEvents: string[] = [];
    let commentRows = 0;
    if (commentDays !== null) {
      commentEvents = await this.store.endedWith(
        'event_comments',
        cutoff(now, commentDays),
        CONTENT_RETENTION_BATCH,
      );
      for (const eventId of commentEvents) {
        commentRows += await this.store.deleteAllFor(eventId);
      }
    }

    let chatEvents: string[] = [];
    if (chatDays !== null) {
      chatEvents = await this.store.endedWith(
        'event_chats',
        cutoff(now, chatDays),
        CONTENT_RETENTION_BATCH,
      );
      for (const eventId of chatEvents) {
        await this.chats.deleteFor(eventId);
      }
    }

    const more =
      commentEvents.length === CONTENT_RETENTION_BATCH ||
      chatEvents.length === CONTENT_RETENTION_BATCH;
    if (more) {
      await this.queues.add(EVENT_CONTENT_RETENTION_QUEUE, EVENT_CONTENT_RETENTION_JOB, {});
    }
    this.logger.log(
      `event content retention: ${commentRows} comment(s) on ${commentEvents.length} event(s), ` +
        `${chatEvents.length} chat(s)` +
        (more ? '; another pass enqueued' : ''),
    );
    return {
      comments: { enabled: commentDays !== null, events: commentEvents.length, rows: commentRows },
      chats: { enabled: chatDays !== null, events: chatEvents.length },
      more,
    };
  }

  /** The configured period, or `null` — the store refuses an undefaulted key it has no row for. */
  private async retentionDays(
    key: 'event.comment_retention_days' | 'event.chat_retention_days',
  ): Promise<number | null> {
    try {
      return await this.config.get(key);
    } catch {
      return null;
    }
  }
}

function cutoff(now: Date, days: number): Date {
  return new Date(now.getTime() - days * 86_400_000);
}
