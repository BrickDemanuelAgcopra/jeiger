/**
 * After a lead row commits: put it in the business's inbox, tell whoever works
 * it, announce it (P80). Shared by the consumer's send and a business's Nearby
 * Jobs claim, so both deliver a lead the same way.
 *
 * Idempotent: the thread is keyed on the lead (`conversations_subject_key`) and
 * the notification on the lead id, so a lead whose thread could not be opened
 * the first time is simply routed again when it is next read.
 */

import { Injectable, Logger } from '@nestjs/common';

import { QueueService } from '../../../infra/queue/queue.service.js';
import type { ServiceLeadRow, ServiceProjectRow } from '../entities/services.entities.js';
import { ServicesAnnouncer, type ServiceActor } from '../services.announcer.js';
import { ServicesStore } from '../services.store.js';
import {
  LEAD_SUMMARY_JOB,
  SERVICES_QUEUE,
  leadSummaryKey,
  type LeadSummaryJob,
} from './lead-summary.jobs.js';

@Injectable()
export class LeadRouter {
  private readonly logger = new Logger(LeadRouter.name);

  constructor(
    private readonly store: ServicesStore,
    private readonly announcer: ServicesAnnouncer,
    private readonly queues: QueueService,
  ) {}

  async route(
    lead: ServiceLeadRow,
    project: ServiceProjectRow,
    businessName: string,
    options: { readonly notify: boolean; readonly actor: ServiceActor },
  ): Promise<void> {
    await this.ensureThread(lead, project);
    if (options.notify) await this.announcer.newLead(lead, project, businessName);
    await this.announcer.leadChanged(lead, 'delivered', options.actor);
  }

  /** Open the lead's thread if it has none yet. Mutates `lead.conversationId`. */
  async ensureThread(lead: ServiceLeadRow, project: ServiceProjectRow): Promise<void> {
    if (lead.conversationId !== null) return;
    const thread = await this.announcer.openThread(lead, project);
    if (thread === null) return;
    await this.store.updateLead(lead.id, { conversationId: thread.conversationId });
    lead.conversationId = thread.conversationId;

    /*
     * P84b · `INB-1`: the thread now exists, so there is somewhere to put the
     * AI summary. Enqueued rather than written here — the consumer who sent
     * this project is waiting on the response, and they must not wait on a
     * vendor to learn their request went through.
     *
     * Keyed on the lead, so the second delivery attempt of a lead whose thread
     * already existed enqueues nothing new; and never thrown, because a lead
     * with no summary is a lead, while a lead that failed to route is not.
     */
    if (!thread.created) return;
    try {
      await this.queues.add<LeadSummaryJob>(
        SERVICES_QUEUE,
        LEAD_SUMMARY_JOB,
        { leadId: lead.id },
        { idempotencyKey: leadSummaryKey(lead.id) },
      );
    } catch (error) {
      this.logger.warn(
        `Could not enqueue a lead summary for ${lead.id}: ` +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }
}
