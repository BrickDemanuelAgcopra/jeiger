/**
 * Share Date's change notice (P69 · `DATE-6`; feature map §15 "updatable
 * link").
 *
 * | event | when it tells the contacts |
 * |---|---|
 * | `event.updated` | `change` is `details` or `schedule` — what the page shows (`SHARE_DATE_NOTIFIED_CHANGES`) |
 * | `event.cancelled` | always |
 *
 * The page behind the link is already live; this only tells the people a
 * dater named that it is worth opening again. The payload carries ids and a
 * change kind, never content (`EventEvents`' rule), so everything else is read
 * through `EVENT_DATE_FACTS` by the service.
 *
 * **A notification listener logs and acknowledges** (the P61 rule): a lost
 * "your friend's date changed" message is not worth redelivering an envelope
 * that other consumers share, and the idempotency key — the envelope id plus
 * the contact — makes a redelivery that does happen send once.
 */

import { Injectable, Logger } from '@nestjs/common';
import {
  SHARE_DATE_NOTIFIED_CHANGES,
  shareDateChangeText,
  type DomainEventEnvelope,
} from '@jeiger/contracts';

import { OnDomainEvent } from '../../../infra/event-bus/on-domain-event.decorator.js';
import { DateShareService } from './date-share.service.js';

@Injectable()
export class ShareDateChangeListener {
  private readonly logger = new Logger(ShareDateChangeListener.name);

  constructor(private readonly shares: DateShareService) {}

  @OnDomainEvent('event.updated')
  async onUpdated(envelope: DomainEventEnvelope): Promise<void> {
    const change = (envelope.payload as { change?: unknown } | null)?.change;
    if (
      typeof change !== 'string' ||
      !(SHARE_DATE_NOTIFIED_CHANGES as readonly string[]).includes(change)
    ) {
      return;
    }
    await this.tell(envelope, shareDateChangeText({ cancelled: false, change }));
  }

  @OnDomainEvent('event.cancelled')
  async onCancelled(envelope: DomainEventEnvelope): Promise<void> {
    await this.tell(envelope, shareDateChangeText({ cancelled: true, change: null }));
  }

  private async tell(envelope: DomainEventEnvelope, changeText: string): Promise<void> {
    if (envelope.subject.type !== 'event') return;
    try {
      await this.shares.notifyChange(
        envelope.subject.id,
        changeText,
        `share-date-update:${envelope.id}`,
      );
    } catch (error) {
      this.logger.error(
        `could not tell Share Date contacts about ${envelope.name} ${envelope.id}: ` +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }
}
