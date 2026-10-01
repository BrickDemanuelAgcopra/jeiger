/**
 * The three ways a lead reaches a listing, heard on the bus and handed to
 * `LeadRoutingService.route` (P101b · `ADS-3`; ADR-142 §1):
 *
 * | event | when it is a lead |
 * |---|---|
 * | `service_lead.updated` | `change: 'delivered'` — a Request-a-Quote lead reached the listing (`SVC-1`) |
 * | `receptionist.message_taken` | always — the receptionist took a message or qualified a lead (`AIP-1`) |
 * | `conversation.updated` | `change: 'created'`, a `user_business` thread, `subjectType: null` — a customer opened a conversation (`INB-1`); a thread the platform opened about a lead or a booking is that subject's, never a second lead, and an envelope from before P101b (no `subjectType` at all) is not guessed at |
 *
 * A database failure is rethrown so the bus redelivers; the route row's
 * `UNIQUE (source, source_id)` makes that harmless.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { DomainEventEnvelope, LeadRoutingSource } from '@jeiger/contracts';

import { OnDomainEvent } from '../../../../infra/event-bus/on-domain-event.decorator.js';
import { LeadRoutingService, type RouteOutcome } from './lead-routing.service.js';

type Payload = Record<string, unknown>;

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/** The lead an envelope carries, or `null` when it carries none. */
export function leadOfEnvelope(
  envelope: DomainEventEnvelope,
): { source: LeadRoutingSource; sourceId: string; businessId: string } | null {
  const payload = (envelope.payload ?? {}) as Payload;
  const businessId = text(payload['businessId']);
  if (businessId === null) return null;
  switch (envelope.name) {
    case 'service_lead.updated': {
      const leadId = text(payload['leadId']);
      return payload['change'] === 'delivered' && leadId !== null
        ? { source: 'service_lead', sourceId: leadId, businessId }
        : null;
    }
    case 'receptionist.message_taken': {
      const callId = text(payload['callId']);
      return callId === null
        ? null
        : { source: 'receptionist_message', sourceId: callId, businessId };
    }
    case 'conversation.updated': {
      const conversationId = text(payload['conversationId']);
      return payload['change'] === 'created' &&
        payload['kind'] === 'user_business' &&
        payload['subjectType'] === null &&
        conversationId !== null
        ? { source: 'inbox_thread', sourceId: conversationId, businessId }
        : null;
    }
    default:
      return null;
  }
}

@Injectable()
export class LeadRoutingListener {
  private readonly logger = new Logger(LeadRoutingListener.name);

  constructor(private readonly routing: LeadRoutingService) {}

  @OnDomainEvent('service_lead.updated')
  async onServiceLead(envelope: DomainEventEnvelope): Promise<void> {
    await this.handle(envelope);
  }

  @OnDomainEvent('receptionist.message_taken')
  async onReceptionistMessage(envelope: DomainEventEnvelope): Promise<void> {
    await this.handle(envelope);
  }

  @OnDomainEvent('conversation.updated')
  async onConversation(envelope: DomainEventEnvelope): Promise<void> {
    await this.handle(envelope);
  }

  async handle(envelope: DomainEventEnvelope): Promise<RouteOutcome | 'ignored'> {
    const lead = leadOfEnvelope(envelope);
    if (lead === null) return 'ignored';
    try {
      return await this.routing.route(lead.source, lead.sourceId, lead.businessId);
    } catch (error) {
      this.logger.error(
        `could not route ${lead.source} ${lead.sourceId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      throw error;
    }
  }
}
