/**
 * `COST_SHARE_SETTLEMENT` — what a settlement needs to know about a confirmed
 * cost share (`CS-8`, `PAY-3`; PDD §13 "Settlement"; P77, ADR-085).
 *
 * The `EVENT_BOOKINGS` shape, one module along: `modules/commerce` owns the
 * money and may not read `event_cost_shares`, `event_participants` or
 * `event_state_transitions`, so the module that decided the shares answers
 * what they are. Read-only and narrow — **the agreed terms, never a way to
 * change them**: a settlement charges what was agreed, and nothing it decides
 * writes back to the negotiation.
 *
 * `termsFor` answers only a `Confirmed` event, because PDD §13 settles "on
 * `event.confirmed`" and a share that is still being negotiated is not a debt.
 * Its parties' percentages sum to 100 (the apportionment engine's rule, and
 * `allocateMinor`'s precondition); the organizer is a party like any other.
 */

import type { CostShareEventType, CostShareScheme } from '@jeiger/contracts';

export interface SettlementParty {
  /** `organizer`, or the `event_participants` row. */
  readonly party: 'organizer' | 'participant';
  readonly participantId: string | null;
  /** `null` for a participant invited by address or number who has no account. */
  readonly userId: string | null;
  /** The name on the apportionment table — never a contact. */
  readonly name: string;
  readonly pct: number;
}

export interface SettlementTerms {
  readonly eventId: string;
  readonly type: CostShareEventType;
  readonly title: string | null;
  readonly currency: string;
  /** The override when the organizer set one, else the computed estimate (PDD §8.3). */
  readonly finalCostMinor: number;
  readonly scheme: CostShareScheme;
  readonly organizerUserId: string | null;
  readonly venueBusinessId: string | null;
  readonly startsAt: Date | null;
  readonly durationMin: number | null;
  /** When the event reached `Confirmed` (the transition log). */
  readonly confirmedAt: Date;
  /** A game decided the shares (`rps_resolved` into a `CUSTOM` split) — RPS-5's loser pays. */
  readonly decidedByRps: boolean;
  readonly parties: readonly SettlementParty[];
}

/** Where one non-account payer is told to pay. Opened for one send; never stored. */
export interface SettlementContact {
  readonly participantId: string;
  readonly email: string | null;
  readonly phone: string | null;
}

export interface CostShareSettlementPort {
  /** The agreed terms of a `Confirmed` cost-share event, or `undefined`. */
  termsFor(eventId: string): Promise<SettlementTerms | undefined>;
  /** Contacts of these participants on this event. Unknown ids are absent. */
  contactsFor(eventId: string, participantIds: readonly string[]): Promise<SettlementContact[]>;
  /** Whether this account may see the event's money: its organizer (or an editor). */
  organizes(userId: string, eventId: string): Promise<boolean>;
}

export const COST_SHARE_SETTLEMENT = Symbol.for('jeiger:costshare:settlement');
