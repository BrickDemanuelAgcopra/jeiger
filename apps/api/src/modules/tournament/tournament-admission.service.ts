/**
 * Applies `settleDivision` (`tournament-admission.ts`) to a division's rows, under
 * the caller's transaction and the division's advisory lock (`TRN-4`; TASK-244b).
 *
 * Every write that can take or free a place calls `settle` first, so a lapsed
 * partner invitation, waitlist offer or payment hold is settled by being touched
 * and the capacity sum the caller then reads is the true one.
 *
 * TASK-244c: an entry that stops standing has its money **decided** here, in the
 * same transaction (`closeEntry`): an entry still waiting for payment fails it,
 * an unpaid share fails, and a paid share of an entry that never held its place
 * for good is refunded in full — `refund_pending`, made after the commit by
 * `TournamentPaymentService` (or the sweep, which retries a failed refund).
 */

import { Injectable } from '@nestjs/common';
import {
  TOURNAMENT_PAYMENT_TRANSITIONS,
  canTransition,
  type TournamentPaymentState,
  type TournamentStatus,
} from '@jeiger/contracts';

import { ConfigStore } from '../config/config-store.service.js';
import { TournamentStore, type Db, type DivisionRow, type PaymentRow } from './tournament.store.js';
import { settleDivision } from './tournament-admission.js';
import { fullRefund, shareRefund } from './tournament-money.js';

/** Before the draw locks, a freed place is offered to the waitlist; after, it is not. */
export function offersPlaces(status: TournamentStatus): boolean {
  return status === 'registration_open' || status === 'registration_closed';
}

/** What a settle pass did that the caller must act on after its commit. */
export interface SettleOutcome {
  /** Entries offered a place. */
  readonly offered: readonly string[];
  /** Shares now `refund_pending` on the card rail: refund them after the commit. */
  readonly refunds: readonly string[];
}

/** How an entry's shares are decided when it stops standing. */
export type ShareDecision =
  /** Everything back, fee included: the place was never the player's (a lapse, an erasure). */
  | { readonly kind: 'full' }
  /** `percent` back by the refund schedule or a cancellation, the fee by `feeRefundable`. */
  | { readonly kind: 'percent'; readonly percent: number; readonly feeRefundable: boolean };

@Injectable()
export class TournamentAdmissionService {
  constructor(
    private readonly store: TournamentStore,
    private readonly config: ConfigStore,
  ) {}

  /**
   * Lapse what is past its deadline and, when `promote`, offer freed places.
   * The caller holds `divisionLockKey(division.id)`.
   */
  async settle(
    db: Db,
    division: Pick<DivisionRow, 'id' | 'capacity'>,
    now: Date,
    promote: boolean,
  ): Promise<SettleOutcome> {
    const entries = await this.store.entriesOfDivision(db, division.id);
    const members = await this.store.membersOf(
      db,
      entries.map((entry) => entry.id),
    );
    const decision = settleDivision({
      entries,
      members,
      capacity: division.capacity,
      now,
      promote,
    });
    const refunds: string[] = [];
    for (const lapsed of decision.lapsedInvites) {
      // oxlint-disable-next-line no-await-in-loop -- a handful per touch, in order
      await this.store.answerMember(db, lapsed.memberId, 'declined', now);
      // oxlint-disable-next-line no-await-in-loop -- in order
      const moved = await this.store.moveAdmission(
        db,
        lapsed.entryId,
        ['pending_partner', 'waitlisted'],
        'withdrawn',
      );
      if (moved === null) continue;
      // oxlint-disable-next-line no-await-in-loop -- in order
      refunds.push(...(await this.closeEntry(db, moved.id, { kind: 'full' }, now)));
    }
    for (const entryId of decision.lapsedOffers) {
      // oxlint-disable-next-line no-await-in-loop -- in order
      const moved = await this.store.moveAdmission(db, entryId, ['offered'], 'withdrawn');
      if (moved === null) continue;
      // oxlint-disable-next-line no-await-in-loop -- in order
      refunds.push(...(await this.closeEntry(db, entryId, { kind: 'full' }, now)));
    }
    for (const entryId of decision.lapsedPayments) {
      // oxlint-disable-next-line no-await-in-loop -- in order
      const moved = await this.store.moveAdmission(db, entryId, ['pending_payment'], 'withdrawn');
      if (moved === null) continue;
      // oxlint-disable-next-line no-await-in-loop -- in order
      refunds.push(...(await this.closeEntry(db, entryId, { kind: 'full' }, now)));
    }
    if (decision.offers.length === 0) return { offered: [], refunds };
    const minutes = await this.config.get('tournament.waitlist_offer_minutes');
    const offerExpiresAt = new Date(now.getTime() + minutes * 60_000);
    const offered: string[] = [];
    for (const entryId of decision.offers) {
      // oxlint-disable-next-line no-await-in-loop -- in order
      const moved = await this.store.moveAdmission(db, entryId, ['waitlisted'], 'offered', {
        offerExpiresAt,
      });
      if (moved !== null) offered.push(entryId);
    }
    return { offered, refunds };
  }

  /**
   * Decide the money of an entry that no longer stands (or of a cancelled
   * tournament's entry), once: every undecided share is closed — unpaid ones
   * fail, paid ones are refunded by `decision` — and the entry's aggregate
   * follows. Answers the card shares now `refund_pending`. A free entry has no
   * shares and its `not_required` is left alone.
   */
  async closeEntry(db: Db, entryId: string, decision: ShareDecision, now: Date): Promise<string[]> {
    const shares = (await this.store.paymentsOf(db, [entryId])).filter(
      (share) => share.closedAt === null,
    );
    const refunds: string[] = [];
    for (const share of shares) {
      // oxlint-disable-next-line no-await-in-loop -- one or two shares an entry
      const outcome = await this.closeShare(db, share, decision, now);
      if (outcome === 'refund_pending' && share.rail === 'card') refunds.push(share.id);
    }
    await this.followShares(db, entryId);
    return refunds;
  }

  /** One share's decision. Answers the status it was left in. */
  async closeShare(
    db: Db,
    share: PaymentRow,
    decision: ShareDecision,
    now: Date,
  ): Promise<TournamentPaymentState> {
    if (share.status === 'pending') {
      await this.store.movePayment(db, share.id, ['pending'], 'failed', { closedAt: now });
      return 'failed';
    }
    if (share.status !== 'paid') {
      await this.store.closePayment(db, share.id, now);
      return share.status;
    }
    const terms = {
      shareMinor: share.shareMinor,
      feeMinor: share.feeMinor,
      feePayer: share.feePayer,
    };
    const refund =
      decision.kind === 'full'
        ? fullRefund(terms)
        : shareRefund(terms, decision.percent, decision.feeRefundable);
    if (refund.refundMinor <= 0) {
      // Nothing back by the schedule: the share stays paid and the organizer keeps it.
      await this.store.closePayment(db, share.id, now);
      return 'paid';
    }
    await this.store.movePayment(db, share.id, ['paid'], 'refund_pending', {
      closedAt: now,
      refundMinor: refund.refundMinor,
      feeRefundedMinor: refund.feeRefundedMinor,
    });
    return 'refund_pending';
  }

  /**
   * Move an entry's aggregate `payment` after its shares changed, only where
   * `TOURNAMENT_PAYMENT_TRANSITIONS` allows: a standing entry whose every share
   * is paid is `paid`; one that stopped standing while `pending` failed; a
   * `paid` one with a refund under way is `refund_pending`, and `refunded` once
   * every refund is made (or back to `paid` when none was).
   */
  async followShares(db: Db, entryId: string): Promise<void> {
    const entry = await this.store.entryById(db, entryId);
    if (entry === null || entry.payment === 'not_required') return;
    const shares = await this.store.paymentsOf(db, [entryId]);
    const standing = entry.admission !== 'withdrawn' && entry.admission !== 'disqualified';
    const refunding = shares.some((share) => share.status === 'refund_pending');
    const allPaid = shares.length > 0 && shares.every((share) => share.status === 'paid');
    let next: TournamentPaymentState = entry.payment;
    const allClosed = shares.length > 0 && shares.every((share) => share.closedAt !== null);
    if (entry.payment === 'pending') {
      if (!standing || (allClosed && !allPaid)) next = 'failed';
      else if (allPaid) next = 'paid';
    } else if (entry.payment === 'paid' && refunding) {
      next = 'refund_pending';
    } else if (entry.payment === 'refund_pending' && !refunding) {
      next = shares.some((share) => share.status === 'refunded') ? 'refunded' : 'paid';
    }
    if (next === entry.payment) return;
    if (!canTransition(TOURNAMENT_PAYMENT_TRANSITIONS, entry.payment, next)) return;
    await this.store.moveEntryPayment(db, entryId, [entry.payment], next);
  }
}
