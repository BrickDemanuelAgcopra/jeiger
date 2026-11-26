/**
 * `tournament.entry.payment.updated` — how `modules/tournament` hears that a
 * player's share of a paid entry settled, failed or was cancelled (TASK-244c ·
 * `TRN-5`).
 *
 * `VenueBookingPaymentAnnouncer`'s arrangement, for its reason: PDD §4 files
 * tournaments in their own module, so `commerce` announces rather than calls.
 * The payload is the transaction id and the status. Best-effort: the
 * tournament sweep re-reads every open share through `LEDGER.findById`.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { Transaction, TransactionStatus } from '@jeiger/contracts';

import { EventBusPublisher } from '../../../infra/event-bus/event-bus.publisher.js';
import { TOURNAMENT_ENTRY_TRANSACTION_TYPE } from './tournament-entry-billing.service.js';

@Injectable()
export class TournamentEntryPaymentAnnouncer {
  private readonly logger = new Logger(TournamentEntryPaymentAnnouncer.name);

  constructor(private readonly events: EventBusPublisher) {}

  async announce(row: Transaction, status: TransactionStatus): Promise<void> {
    if (row.type !== TOURNAMENT_ENTRY_TRANSACTION_TYPE) return;
    try {
      await this.events.publish({
        name: 'tournament.entry.payment.updated',
        actor: { type: 'system' },
        subject: { type: 'transaction', id: row.id },
        payload: { transactionId: row.id, status },
      });
    } catch (error) {
      this.logger.warn(
        `tournament.entry.payment.updated for ${row.id} was not published: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}
