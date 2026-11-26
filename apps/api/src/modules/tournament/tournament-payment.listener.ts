/**
 * `tournament.entry.payment.updated` (commerce) — a share's charge moved
 * (TASK-244c, `TRN-5`). `settle` re-reads the ledger row rather than trusting
 * the payload, and the error is **rethrown**, because money has arrived and
 * somebody is owed a place or a refund. The tournament sweep re-reads every
 * open share, so a lost envelope costs minutes.
 */

import { Injectable } from '@nestjs/common';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { OnDomainEvent } from '../../infra/event-bus/on-domain-event.decorator.js';
import { TournamentPaymentService } from './tournament-payment.service.js';

@Injectable()
export class TournamentPaymentListener {
  constructor(private readonly payments: TournamentPaymentService) {}

  @OnDomainEvent('tournament.entry.payment.updated')
  async onPayment(envelope: DomainEventEnvelope): Promise<void> {
    const payload = (envelope.payload ?? {}) as { transactionId?: unknown };
    if (typeof payload.transactionId !== 'string') return;
    await this.payments.settle(payload.transactionId);
  }
}
