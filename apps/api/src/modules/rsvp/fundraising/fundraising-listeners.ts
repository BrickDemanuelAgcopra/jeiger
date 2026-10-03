/**
 * The two domain events fundraising reacts to (P103b; ADR-151 §3, §4).
 *
 * - **`donation.payment.updated`** (commerce) — a payment settled, failed, or
 *   was disputed. The listener goes straight to `settle`, which **re-reads the
 *   ledger** rather than trusting the payload, and **rethrows**, because money
 *   has arrived and a gift is owed its count (the P61 rule). A redelivery is
 *   safe: `settle` is idempotent on the donation's status under its lock.
 * - **`event.cancelled`** (event) — the campaign is cancelled and the money
 *   handed back unless it has been paid out (q1039). Rethrows too: a cancelled
 *   event whose campaign still took gifts is worse than a redelivery.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { OnDomainEvent } from '../../../infra/event-bus/on-domain-event.decorator.js';
import { DonationSettlementService } from './donation-settlement.service.js';
import { FundraisingCampaignService } from './fundraising-campaign.service.js';
import { FundraisingStore } from './fundraising.store.js';

@Injectable()
export class DonationPaymentListener {
  private readonly logger = new Logger(DonationPaymentListener.name);

  constructor(
    private readonly store: FundraisingStore,
    private readonly settlement: DonationSettlementService,
  ) {}

  @OnDomainEvent('donation.payment.updated')
  async onPayment(envelope: DomainEventEnvelope): Promise<void> {
    const payload = envelope.payload as { transactionId?: unknown } | null;
    const transactionId =
      envelope.subject.type === 'transaction' ? envelope.subject.id : payload?.transactionId;
    if (typeof transactionId !== 'string') {
      // A malformed envelope will not become well-formed by being redelivered.
      this.logger.error(`${envelope.name} ${envelope.id} names no transaction; ignored`);
      return;
    }
    const donation = await this.store.findDonationByTransaction(transactionId);
    if (donation === null) {
      // The announcement beat the write citing it: the checkout acts on its own
      // synchronous outcome, and the settle job and the sweep read the rest.
      this.logger.warn(`${envelope.name}: no donation cites transaction ${transactionId}`);
      return;
    }
    await this.settlement.settle(donation.id);
  }
}

@Injectable()
export class FundraisingEventListener {
  private readonly logger = new Logger(FundraisingEventListener.name);

  constructor(private readonly campaigns: FundraisingCampaignService) {}

  @OnDomainEvent('event.cancelled')
  async onCancelled(envelope: DomainEventEnvelope): Promise<void> {
    const eventId =
      envelope.subject.type === 'event'
        ? envelope.subject.id
        : (envelope.payload as { eventId?: unknown } | null)?.eventId;
    if (typeof eventId !== 'string') {
      this.logger.error(`${envelope.name} ${envelope.id} names no event; ignored`);
      return;
    }
    const refunded = await this.campaigns.cancelForEvent(eventId);
    if (refunded > 0)
      this.logger.log(`event ${eventId} cancelled: refunded ${refunded} donation(s)`);
  }
}
