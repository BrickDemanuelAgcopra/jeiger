/**
 * What the ads module hears (P79):
 *
 * - `ad.payment.updated` — commerce settled an invoice charge (`ad_spend`) or a
 *   promotion (`boost`). Both handlers are idempotent on the row they move, so
 *   a redelivery or a synchronous answer followed by the webhook moves once.
 *   They **rethrow**: a payment outcome that is dropped is money that arrived
 *   for a campaign that never runs (the P61 rule for an effect lost for good).
 * - `conversation.updated` (`created`, a user↔business thread) — a **lead**,
 *   credited to the viewer's last valid click on that business inside the
 *   attribution window.
 * - `rsvp.updated` (`going`) — a **conversion** on a promoted event.
 * - `reservation.updated` (`arrived`, `seated`) and `waitlist.updated`
 *   (`seated`) — P101d's **Store Visit**: a signed-in clicker checking in at
 *   the location an organization's unit was drawn as credits that unit
 *   (`OfflineConversionService.storeVisit`; ADR-144). Nothing else about the
 *   visit is read or kept.
 *
 * Attribution is best-effort and logs rather than rethrows: a report one lead
 * short is not worth redelivering the envelope for. It is counted once per
 * person, campaign and day (`SET NX`), so a redelivery cannot double it.
 */

import { Injectable, Logger, Optional } from '@nestjs/common';
import type { DomainEventEnvelope, TransactionStatus } from '@jeiger/contracts';

import { OnDomainEvent } from '../../infra/event-bus/on-domain-event.decorator.js';
import { ConfigStore } from '../config/config-store.service.js';
import { adKeys } from './ads.constants.js';
import { OfflineConversionService } from './attribution/offline-conversion.service.js';
import { AdInvoiceService } from './billing/ad-invoice.service.js';
import { PromotionService } from './promotions/promotion.service.js';
import { AdCountersService } from './serving/ad-counters.service.js';
import type { AttributionMemo } from './serving/click.service.js';

/**
 * P101d · which changes are a party physically at the listing (q985): a
 * reservation marked arrived (the kiosk or the host) or seated, a waitlist
 * party seated. A walk-in with no account names nobody, and is skipped.
 */
const STORE_VISIT_CHANGES = {
  reservation: new Set(['arrived', 'seated']),
  waitlist: new Set(['seated']),
} as const;

interface PaymentPayload {
  readonly transactionId?: unknown;
  readonly type?: unknown;
  readonly status?: unknown;
  readonly reference?: unknown;
}

@Injectable()
export class AdsEventListener {
  private readonly logger = new Logger(AdsEventListener.name);

  constructor(
    private readonly invoices: AdInvoiceService,
    private readonly promotions: PromotionService,
    private readonly counters: AdCountersService,
    private readonly config: ConfigStore,
    // P101d · optional so a hand-built listener (and a test) credits no store visit.
    @Optional() private readonly offline?: OfflineConversionService,
  ) {}

  @OnDomainEvent('ad.payment.updated')
  async onPayment(envelope: DomainEventEnvelope): Promise<void> {
    const payload = (envelope.payload ?? {}) as PaymentPayload;
    if (
      typeof payload.transactionId !== 'string' ||
      typeof payload.reference !== 'string' ||
      typeof payload.status !== 'string'
    ) {
      this.logger.error(`ad.payment.updated ${envelope.id} is malformed; ignored`);
      return;
    }
    const status = payload.status as TransactionStatus;
    if (payload.type === 'ad_spend') {
      await this.invoices.settled(payload.reference, status, payload.transactionId);
    } else if (payload.type === 'boost') {
      await this.promotions.paymentSettled(payload.transactionId, status);
    }
  }

  @OnDomainEvent('conversation.updated')
  async onConversation(envelope: DomainEventEnvelope): Promise<void> {
    const payload = (envelope.payload ?? {}) as {
      change?: unknown;
      kind?: unknown;
      businessId?: unknown;
    };
    const userId = envelope.actor.type === 'user' ? envelope.actor.id : undefined;
    if (
      payload.change !== 'created' ||
      payload.kind !== 'user_business' ||
      typeof payload.businessId !== 'string' ||
      userId === undefined
    ) {
      return;
    }
    await this.attribute('lead', userId, adKeys.attributionBusiness(userId, payload.businessId));
  }

  @OnDomainEvent('rsvp.updated')
  async onRsvp(envelope: DomainEventEnvelope): Promise<void> {
    const payload = (envelope.payload ?? {}) as {
      eventId?: unknown;
      userId?: unknown;
      status?: unknown;
    };
    if (
      payload.status !== 'going' ||
      typeof payload.eventId !== 'string' ||
      typeof payload.userId !== 'string'
    ) {
      return;
    }
    await this.attribute(
      'conversion',
      payload.userId,
      adKeys.attributionSubject(payload.userId, 'event', payload.eventId),
    );
  }

  /** P101d · a reservation's party arrived or was seated: a check-in at the listing. */
  @OnDomainEvent('reservation.updated')
  async onReservation(envelope: DomainEventEnvelope): Promise<void> {
    await this.checkIn(envelope, STORE_VISIT_CHANGES.reservation);
  }

  /** P101d · a waitlist party was seated: a check-in at the listing. */
  @OnDomainEvent('waitlist.updated')
  async onWaitlist(envelope: DomainEventEnvelope): Promise<void> {
    await this.checkIn(envelope, STORE_VISIT_CHANGES.waitlist);
  }

  private async checkIn(
    envelope: DomainEventEnvelope,
    changes: ReadonlySet<string>,
  ): Promise<void> {
    const payload = (envelope.payload ?? {}) as {
      change?: unknown;
      businessId?: unknown;
      userId?: unknown;
    };
    if (
      this.offline === undefined ||
      typeof payload.change !== 'string' ||
      !changes.has(payload.change) ||
      typeof payload.businessId !== 'string' ||
      typeof payload.userId !== 'string'
    ) {
      return;
    }
    await this.offline.storeVisit({
      userId: payload.userId,
      businessId: payload.businessId,
      at: new Date(envelope.occurredAt),
    });
  }

  private async attribute(
    kind: 'lead' | 'conversion',
    userId: string,
    memoKey: string,
  ): Promise<void> {
    try {
      const redis = this.counters.client;
      const raw = await redis.get(memoKey);
      if (raw === null) return;
      const memo = JSON.parse(raw) as AttributionMemo;
      const hours = await this.config.get('ads.attribution_window_hours');
      const first = await redis.set(
        adKeys.attributed(kind, userId, memo.campaignId, memo.day),
        '1',
        'EX',
        hours * 3600,
        'NX',
      );
      if (first !== 'OK') return;
      await this.counters.attributed(
        kind,
        { id: memo.campaignId, day: memo.day, month: memo.month },
        memo.placement,
      );
    } catch (error) {
      this.logger.warn(
        `could not attribute a ${kind}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
