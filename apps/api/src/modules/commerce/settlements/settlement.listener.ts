/**
 * The three event-lifecycle moments a settlement follows (P77 · `CS-8`; PDD
 * §13 "on `event.confirmed`, a settlement job…"; ADR-085):
 *
 * | Event | Does |
 * |---|---|
 * | `event.confirmed` | open the settlement and schedule its charge time |
 * | `event.cancelled` | cancel unpaid shares, refund paid ones (the deposit rule) |
 * | `event.updated` (`change: schedule`) | move a charge or payout time that follows the start |
 *
 * In both `api-core` and `api-worker`, sharing one consumer group (the
 * `VenueBookingTriggerListener` arrangement). **`event.confirmed` rethrows** a
 * failure, so the message is redelivered: a settlement that failed to open is
 * money nobody will ever be asked for (the P61 `RpsChallengeListener` rule).
 * The other two log and acknowledge — the sweep and the console cover them.
 * Every handler is idempotent: `open` finds an existing row, a closed
 * settlement is not cancelled twice, an unchanged time is not rescheduled.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { OnDomainEvent } from '../../../infra/event-bus/on-domain-event.decorator.js';
import { SettlementPayoutService } from './settlement-payout.service.js';
import { SettlementService } from './settlement.service.js';

@Injectable()
export class SettlementEventListener {
  private readonly logger = new Logger(SettlementEventListener.name);

  constructor(
    private readonly settlements: SettlementService,
    private readonly payouts: SettlementPayoutService,
  ) {}

  @OnDomainEvent('event.confirmed')
  async onConfirmed(envelope: DomainEventEnvelope): Promise<void> {
    const eventId = eventIdOf(envelope);
    if (eventId === null) {
      this.logger.error(`${envelope.name} ${envelope.id} names no event; ignored`);
      return;
    }
    await this.settlements.open(eventId);
  }

  @OnDomainEvent('event.cancelled')
  async onCancelled(envelope: DomainEventEnvelope): Promise<void> {
    const eventId = eventIdOf(envelope);
    if (eventId === null) return;
    try {
      await this.payouts.eventCancelled(eventId);
    } catch (error) {
      this.logger.error(`could not close the settlement of ${eventId}: ${messageOf(error)}`);
    }
  }

  @OnDomainEvent('event.updated')
  async onUpdated(envelope: DomainEventEnvelope): Promise<void> {
    const eventId = eventIdOf(envelope);
    const change = ((envelope.payload ?? {}) as { change?: unknown }).change;
    if (eventId === null || change !== 'schedule') return;
    try {
      await this.settlements.eventRescheduled(eventId);
    } catch (error) {
      this.logger.error(`could not reschedule the settlement of ${eventId}: ${messageOf(error)}`);
    }
  }
}

function eventIdOf(envelope: DomainEventEnvelope): string | null {
  if (envelope.subject.type === 'event') return envelope.subject.id;
  const eventId = ((envelope.payload ?? {}) as { eventId?: unknown }).eventId;
  return typeof eventId === 'string' ? eventId : null;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error';
}
