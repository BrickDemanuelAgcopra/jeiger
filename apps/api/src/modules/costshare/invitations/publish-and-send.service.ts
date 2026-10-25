/**
 * Publish a draft and send its invitations as **one** act (TASK-170 ·
 * `EVT-12`, PRD §12 q1263).
 *
 * Until now the web called `POST /events/:id/publish` and then
 * `POST …/participants/send`. The first spends `events.per_month` (q224); the
 * second can still be refused — the terms no longer add up, too few people, an
 * invitee the match rule refuses — and the organizer was left with a published
 * event that invited nobody and a month's allowance gone.
 *
 * Here the route's `@Requires('events.per_month')` spends the unit before the
 * handler runs (it must, or two concurrent sends both see one left), and this
 * service makes sure a refusal is a **thrown** error, so `EntitlementInterceptor`
 * hands the unit back exactly as it does for any gated request that failed:
 *
 * 1. the send's own capability, `event.create.<eventType>` — the key
 *    `POST …/participants/send` gates on — asked service-side as a peek;
 * 2. the event published **held** (`EVENT_SEND_PUBLICATION`): the row and its
 *    audit, no `event.published`, so nothing downstream hears of it yet;
 * 3. the unchanged `NegotiationService.send`;
 * 4. refused → the held publish reverted (compare-and-set, audited) and the
 *    send's own error rethrown; sent → the held publish announced.
 *
 * A crash between 2 and 4 leaves a published event whose cost share is still
 * Draft — the state the old two-call path left on every refusal — and the
 * organizer's next Send takes `POST …/participants/send`, which spends nothing.
 */

import { Inject, Injectable } from '@nestjs/common';
import {
  featureKeyForEventType,
  type CostShareSend,
  type CostShareView,
  type FeatureKey,
} from '@jeiger/contracts';

import { EntitlementResolver } from '../../entitlement/can/entitlement-resolver.service.js';
import {
  EVENT_SEND_PUBLICATION,
  type EventSendPublicationPort,
} from '../../event/negotiation/event-send-publication.port.js';
import { CostShareRejectedError } from '../costshare-errors.js';
import { NegotiationService, type NegotiationActor } from '../negotiation/negotiation.service.js';

@Injectable()
export class PublishAndSendService {
  constructor(
    private readonly negotiation: NegotiationService,
    private readonly resolver: EntitlementResolver,
    @Inject(EVENT_SEND_PUBLICATION) private readonly publication: EventSendPublicationPort,
  ) {}

  async publishAndSend(
    actor: NegotiationActor,
    eventId: string,
    input: CostShareSend,
  ): Promise<CostShareView> {
    const featureKey: FeatureKey = featureKeyForEventType(input.eventType);
    const decision = await this.resolver.can(actor.entitlement, featureKey, { consume: false });
    if (!decision.allowed) {
      throw new CostShareRejectedError('capability', 'You do not have access to this capability.', {
        featureKey,
        reason: decision.reason,
        ...(decision.upgradePath === undefined ? {} : { upgradePath: decision.upgradePath }),
        ...(decision.resetsAt === undefined ? {} : { resetsAt: decision.resetsAt }),
      });
    }

    const held = await this.publication.publishForSend(actor, eventId);
    let view: CostShareView;
    try {
      view = await this.negotiation.send(actor, eventId, input);
    } catch (error) {
      await this.publication.revert(actor.userId, held);
      throw error;
    }
    await this.publication.announce(actor.userId, held);
    return view;
  }
}
