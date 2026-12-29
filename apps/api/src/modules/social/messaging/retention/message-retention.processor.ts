/* oxlint-disable no-await-in-loop -- the sweep deletes one conversation's
   partitions at a time on purpose. A `Promise.all` over a batch would open a
   hundred concurrent Cassandra deletes from a job whose whole point is to be
   unhurried, and would turn one bad row into a rejected aggregate that says
   nothing about the ninety-nine that succeeded. */
/**
 * The `messaging-retention` queue — feature map §19 and §24's "retention".
 *
 * ## It does nothing until somebody decides
 *
 * `messaging.retention_days` has **no catalogued default**, because no design
 * document states a retention period for messages. `MessagingRulesService`
 * turns that into `null`, and `null` here means *keep everything*: the sweep
 * logs once and returns. Guessing a number would mean this job silently
 * deleting people's correspondence on a date this repository invented, which is
 * the failure mode `CONFIG_KEYS_WITHOUT_DEFAULT` exists to prevent. PRD §12
 * records the question.
 *
 * ## What it deletes, and by what
 *
 * A conversation whose **last message** is older than the cut-off. Not
 * message-by-message: Cassandra deletes cheaply only by partition, and a sweep
 * that wrote a tombstone per row would turn a retention run into a compaction
 * problem. So the unit is `(conversation_id, bucket)` — every month of a
 * conversation that has gone quiet — followed by the PostgreSQL row, whose
 * cascade takes the participants with it.
 *
 * The consequence, stated plainly: retention is **per conversation**, so an
 * active thread keeps its whole history and a dormant one loses all of it. That
 * is a reading of "retention" rather than a transcription — the documents give
 * none — and it is the reading a partition-delete store can implement without
 * rewriting itself nightly. It is recorded in `README.md` and in PRD §12 beside
 * the period itself.
 *
 * ## Bounded, and it re-enqueues itself
 *
 * `messaging.retention_batch_size` conversations per run. A full batch means
 * there is more to do, so the run asks for another rather than waiting for
 * tomorrow — the `ErasureProcessor` shape, and for its reason: a backlog should
 * not take a week of nights to clear.
 *
 * Throwing is correct here. It is what makes BullMQ retry, and after the last
 * attempt it is what puts the job in the dead-letter queue where somebody can
 * see it — a retention sweep that failed silently is a compliance question
 * nobody can answer.
 */

import { Processor } from '@nestjs/bullmq';
import { Injectable, Optional } from '@nestjs/common';
import { UnrecoverableError, type Job } from 'bullmq';

import { JeigerWorkerHost } from '../../../../infra/queue/base.processor.js';
import { QueueService } from '../../../../infra/queue/queue.service.js';
import type { QueueName } from '../../../../infra/queue/queue.constants.js';
import { messageBucketsBetween } from '../../social.constants.js';
import { ConversationStore } from '../conversation.store.js';
import { MessageStore } from '../message.store.js';
import { INBOX_AUTOMATION_SWEEP_JOB } from '../../inbox/automation/inbox-automation.scheduler.js';
import { InboxAutomationService } from '../../inbox/automation/inbox-automation.service.js';
import { MessagingRulesService } from '../messaging-rules.service.js';
import { MESSAGE_RETENTION_SWEEP_JOB, type MessageRetentionSweepJob } from './retention.jobs.js';

/** What one run reports, for the log line and for the tests. */
export interface RetentionSweepResult {
  readonly deleted: number;
  readonly more: boolean;
  /** `false` when no retention period is configured. */
  readonly enabled: boolean;
}

@Injectable()
@Processor('messaging-retention')
export class MessageRetentionProcessor extends JeigerWorkerHost<
  MessageRetentionSweepJob,
  RetentionSweepResult
> {
  protected readonly queue: QueueName = 'messaging-retention';

  constructor(
    queues: QueueService,
    private readonly conversations: ConversationStore,
    private readonly messages: MessageStore,
    private readonly rules: MessagingRulesService,
    /**
     * TASK-332 · the inbox automation sweep rides this queue under its own job
     * name. Absent in a hand-built test, which enqueues no such job.
     */
    @Optional() private readonly automation?: InboxAutomationService,
  ) {
    super(queues);
  }

  protected async handle(job: Job<MessageRetentionSweepJob>): Promise<RetentionSweepResult> {
    if (job.name === INBOX_AUTOMATION_SWEEP_JOB) {
      // Idempotent: a follow-up leaves `pending` before its line is written,
      // so a redelivered run finds nothing left to send.
      if (this.automation === undefined) {
        throw new UnrecoverableError(
          `${INBOX_AUTOMATION_SWEEP_JOB} reached a worker with no automation service.`,
        );
      }
      await this.automation.sweep(new Date());
      return { deleted: 0, more: false, enabled: true };
    }

    /*
     * Global scope, deliberately. The key is `region`-scoped in the catalogue so
     * a market with a stricter law can set a shorter period, but a *sweep* has
     * no region: it walks every conversation, and resolving the period per row
     * would need each conversation to carry a jurisdiction, which no document
     * says it does. The global value is therefore the floor an operator sets,
     * and honouring a per-region override is work the compliance surface will
     * have to do properly. Recorded in PRD §12.
     */
    const days = await this.rules.retentionDays();
    if (days === null) {
      return { deleted: 0, more: false, enabled: false };
    }

    const batchSize = await this.rules.retentionBatchSize();
    const cutoff = new Date(Date.now() - days * 86_400_000);
    const stale = await this.conversations.staleBefore(cutoff, batchSize);

    let deleted = 0;
    for (const conversation of stale) {
      const lastMessageAt = conversation.lastMessageAt ?? conversation.createdAt;
      // Every month the conversation could hold a message in. The walk is
      // bounded by the conversation's own lifetime, not by a constant.
      for (const bucket of messageBucketsBetween(conversation.createdAt, lastMessageAt)) {
        await this.messages.dropBucket(conversation.id, bucket);
      }
      // The relational row last, so a failure part-way through leaves a
      // conversation that is still findable and will be swept again — the
      // ordering `ErasureService` uses, for its reason.
      await this.conversations.delete(conversation.id);
      deleted += 1;
    }

    const more = stale.length === batchSize;
    if (more) {
      await this.queues.add<MessageRetentionSweepJob>(
        'messaging-retention',
        MESSAGE_RETENTION_SWEEP_JOB,
        {},
      );
    }

    this.logger.log(
      `message retention: ${deleted} conversation(s) older than ${days} day(s) removed` +
        (more ? '; another pass enqueued' : ''),
    );
    return { deleted, more, enabled: true };
  }
}
