/**
 * After a lead row commits: put it in the business's inbox, tell whoever works
 * it, announce it (P80). Shared by the consumer's send and a business's Nearby
 * Jobs claim, so both deliver a lead the same way.
 *
 * Idempotent: the thread is keyed on the lead (`conversations_subject_key`) and
 * the notification on the lead id, so a lead whose thread could not be opened
 * the first time is simply routed again when it is next read.
 */

import { Injectable } from '@nestjs/common';

import type { ServiceLeadRow, ServiceProjectRow } from '../entities/services.entities.js';
import { ServicesAnnouncer, type ServiceActor } from '../services.announcer.js';
import { ServicesStore } from '../services.store.js';

@Injectable()
export class LeadRouter {
  constructor(
    private readonly store: ServicesStore,
    private readonly announcer: ServicesAnnouncer,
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
  }
}
