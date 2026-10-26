/**
 * `EMAIL_SUPPRESSIONS` — what another module may ask about an email address's
 * deliverability (TASK-174 · `NOT-3`; PRD §12 q1279).
 *
 * The Meetup guest list shows DeliveryError for an address that bounced and
 * Unsubscribed for one that complained or unsubscribed. Those facts live in
 * this module's `suppression_entries`, keyed by the address's hash; the rsvp
 * module asks here instead of reading the table.
 */

import { Injectable } from '@nestjs/common';
import type { SuppressionReason } from '@jeiger/contracts';

import { SuppressionService } from './suppression.service.js';

export interface EmailSuppressionsPort {
  /** Each address with a live suppression, and why; the others are absent. */
  reasonsFor(addresses: readonly string[]): Promise<ReadonlyMap<string, SuppressionReason>>;
}

export const EMAIL_SUPPRESSIONS = Symbol.for('jeiger:notification:email-suppressions');

@Injectable()
export class EmailSuppressions implements EmailSuppressionsPort {
  constructor(private readonly suppression: SuppressionService) {}

  reasonsFor(addresses: readonly string[]): Promise<ReadonlyMap<string, SuppressionReason>> {
    return this.suppression.reasonsFor('email', addresses);
  }
}
