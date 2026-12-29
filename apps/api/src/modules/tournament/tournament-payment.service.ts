/* oxlint-disable no-await-in-loop -- the sweep moves one share at a time on
   purpose: each takes its division's lock or calls Stripe, and a parallel batch
   would hold every connection at once. */
/**
 * Paid tournament entry — TASK-244c (`TRN-5`; PDD §8.14 "Money", PRD §12 q1354,
 * q1357, q1359, ADR-182).
 *
 * ## Shares
 *
 * `entry_fee_minor` is **per player**. When a paid entry starts waiting for
 * payment (a singles registration with a free place, a doubles partner's
 * acceptance, a taken waitlist offer) it becomes `pending_payment`, holding its
 * place until `payment_due_at`, and **each member gets a share** with its terms
 * frozen: the share, the `tournament_entry_fee` resolved from `fee_schedule`
 * then (capped at the share), who carries it (`fee_payer`) and what is charged.
 * Each member pays their own; the entry is **confirmed only when every share is
 * paid** (the PRD's "every member's share").
 *
 * TASK-244h (PRD §12 q1362): the **captain may pay any unpaid share of their
 * own entry** (checkout names the partner's `paymentId`), and the share records
 * whose card paid it (`paid_by_user_id`, from the charge's payer); a partner
 * pays only their own. Once **any** share is paid, the entry's hold runs
 * `tournament.partner_payment_hours` from then (`payment_due_at` only ever
 * moves out), never past the tournament's start; registration close and the
 * draw lock are status moves with no instant, and the draw lock withdraws and
 * refunds an entry still unpaid whenever it comes.
 *
 * ## Rails (`tournament.payment_rails`, region-scoped)
 *
 * - **card** — the paid-ticket rails: `TOURNAMENT_ENTRY_BILLING` records the
 *   ledger row before Stripe and the outcome comes back as
 *   `tournament.entry.payment.updated`; `settle` re-reads the row through
 *   `LEDGER` (the listener, the sweep and a synchronous success all call it).
 *   Refused unless the organizer has a payouts-enabled Connect account
 *   (`payee_unpayable`), gifts' rule. The hold is `tournament.entry_hold_minutes`.
 * - **offline** — cash, GCash, a transfer: a director or the organizer marks a
 *   share paid with a reference note, recorded in the append-only
 *   `tournament_audit` (never a fake gateway status). The hold is
 *   `tournament.offline_payment_hours`, so it never lapses faster than a person
 *   can verify. Its money never passes JEIGER: a refund owed is marked made the
 *   same way, and the fee is recorded on the share for the organizer's bill.
 *
 * ## Money that arrives late
 *
 * A share paid while its entry still holds the place is honoured even past the
 * deadline (the place was never released, so nothing is overfilled). Money for a
 * share whose hold already lapsed, whose entry is gone or whose tournament was
 * cancelled is **refunded in full**, never kept and never admitted: the
 * admission machine has no way back from `withdrawn`, and the place may already
 * be someone else's. Money for a share already paid by another charge is
 * refunded too.
 *
 * ## Refunds and payout
 *
 * A refund is decided under the division lock (`refund_pending`, its amount on
 * the share) and made after the commit through `RefundService`
 * (`tournament-entry-refund:<tx>:<amount>`); a failed one stays
 * `refund_pending` and the sweep retries it. The organizer is paid after
 * `ends_at`, one Connect transfer per paid card share
 * (`tournament-entry-payout:<share>`), `charged − refunded − fee kept`, and only
 * while the charge still stands (a disputed charge waits).
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  ADMISSION_TRANSITIONS,
  TOURNAMENT_PAYMENT_TRANSITIONS,
  canTransition,
  type CurrencyCode,
  type TournamentCheckoutView,
  type TournamentEntryView,
  type TournamentFeeRail,
  type TransactionStatus,
} from '@jeiger/contracts';

import {
  PAYOUT_ACCOUNTS,
  type PayoutAccountsPort,
} from '../commerce/connect/payout-accounts.port.js';
import { LEDGER, type LedgerPort } from '../commerce/ledger/ledger.port.js';
import {
  PAYEE_RECOVERIES,
  type PayeeRecoveriesPort,
} from '../commerce/recoveries/payee-recoveries.port.js';
import { STRIPE_GATEWAY, type StripeGatewayPort } from '../commerce/stripe/stripe.gateway.js';
import {
  TOURNAMENT_ENTRY_BILLING,
  TOURNAMENT_ENTRY_PAYMENT_LEDGER_KEY,
  TournamentEntryBillingRejectedError,
  type TournamentEntryBillingPort,
} from '../commerce/tournament-billing/tournament-entry-billing.port.js';
import { ConfigStore } from '../config/config-store.service.js';
import { FEE_ENGINE, type FeeEnginePort } from '../monetization/fees/fee.port.js';
import { TournamentRejectedError } from './tournament.errors.js';
import {
  TournamentStore,
  divisionLockKey,
  type Db,
  type DivisionRow,
  type EntryRow,
  type PaymentRow,
  type TournamentRow,
} from './tournament.store.js';
import {
  TournamentAdmissionService,
  offersPlaces,
  type ShareDecision,
} from './tournament-admission.service.js';
import { TournamentGate, type TournamentActor } from './tournament-gate.service.js';
import { TournamentNotifier, type TournamentNotice } from './tournament-notifier.service.js';
import {
  cappedFee,
  shareAmount,
  sharePayout,
  withdrawalRefundPercent,
} from './tournament-money.js';
import { entryView } from './tournament-views.js';

/** The ledger statuses that mean the money arrived (the P102b "credit for any" rule). */
const MONEY_ARRIVED: ReadonlySet<TransactionStatus> = new Set([
  'succeeded',
  'partially_refunded',
  'disputed',
]);

/** The ledger statuses under which a charge may be paid out (a disputed one waits). */
const PAYABLE_CHARGE: ReadonlySet<TransactionStatus> = new Set([
  'succeeded',
  'partially_refunded',
  'refunded',
]);

/** How long the sweep keeps asking Stripe about a card share whose webhook was lost. */
const RECONCILE_WINDOW_MS = 24 * 3_600_000;

type SettleOutcome =
  | { readonly kind: 'none' }
  | {
      readonly kind: 'applied';
      readonly refunds: readonly string[];
      readonly notices: readonly TournamentNotice[];
    }
  | { readonly kind: 'stray'; readonly amount: number };

@Injectable()
export class TournamentPaymentService {
  private readonly logger = new Logger(TournamentPaymentService.name);

  constructor(
    private readonly store: TournamentStore,
    private readonly admission: TournamentAdmissionService,
    private readonly gate: TournamentGate,
    private readonly config: ConfigStore,
    @Inject(FEE_ENGINE) private readonly fees: FeeEnginePort,
    @Inject(PAYOUT_ACCOUNTS) private readonly payouts: PayoutAccountsPort,
    @Inject(TOURNAMENT_ENTRY_BILLING) private readonly billing: TournamentEntryBillingPort,
    @Inject(LEDGER) private readonly ledger: LedgerPort,
    @Inject(STRIPE_GATEWAY) private readonly stripe: StripeGatewayPort,
    private readonly notifier: TournamentNotifier,
    // TASK-340. Optional and last, so a hand-built service holds nothing back and needs no stub.
    @Optional() @Inject(PAYEE_RECOVERIES) private readonly recoveries?: PayeeRecoveriesPort,
  ) {}

  /* ------------------------------------------------------------- opening */

  /** The rails the tournament's region offers for entry fees (`tournament.payment_rails`). */
  async railsFor(tournament: Pick<TournamentRow, 'region'>): Promise<readonly TournamentFeeRail[]> {
    return this.config.get('tournament.payment_rails', { region: tournament.region });
  }

  /**
   * The rail a registration pays on: the one asked for, or card when the region
   * offers it, else the region's first. Card is refused while the organizer
   * cannot be paid out (money held for a payee who may never exist).
   */
  async railFor(
    tournament: Pick<TournamentRow, 'region' | 'organizerUserId'>,
    requested: TournamentFeeRail | undefined,
  ): Promise<TournamentFeeRail> {
    const rails = await this.railsFor(tournament);
    const rail = requested ?? (rails.includes('card') ? 'card' : rails[0]);
    if (rail === undefined || !rails.includes(rail)) {
      throw new TournamentRejectedError(
        'rail_unavailable',
        'That way of paying is not offered for this tournament.',
        { rails: [...rails] },
      );
    }
    if (rail === 'card') await this.assertPayable(tournament.organizerUserId);
    return rail;
  }

  /** When a hold opened now lapses, by rail. */
  async holdUntil(
    rail: TournamentFeeRail,
    tournament: Pick<TournamentRow, 'region'>,
    now: Date,
  ): Promise<Date> {
    if (rail === 'card') {
      const minutes = await this.config.get('tournament.entry_hold_minutes');
      return new Date(now.getTime() + minutes * 60_000);
    }
    const hours = await this.config.get('tournament.offline_payment_hours', {
      region: tournament.region,
    });
    return new Date(now.getTime() + hours * 3_600_000);
  }

  /**
   * Open one share per payer, terms frozen now: the share is the division's
   * per-player fee, the platform fee is resolved from `fee_schedule`
   * (`tournament_entry_fee`, the tournament's region) and capped at the share,
   * and an offline share's fee is the organizer's (q1359: billed to them).
   */
  async openShares(
    db: Db,
    tournament: TournamentRow,
    division: DivisionRow,
    entry: Pick<EntryRow, 'id'>,
    payerUserIds: readonly string[],
    rail: TournamentFeeRail,
    now: Date,
  ): Promise<PaymentRow[]> {
    const fee = await this.feeOf(tournament, division.entryFeeMinor, now);
    const feePayer = rail === 'offline' ? 'organizer' : tournament.feePayer;
    const terms = { shareMinor: division.entryFeeMinor, feeMinor: fee.amount, feePayer };
    const opened: PaymentRow[] = [];
    for (const payerUserId of payerUserIds) {
      opened.push(
        await this.store.insertPayment(db, {
          entryId: entry.id,
          tournamentId: tournament.id,
          payerUserId,
          rail,
          shareMinor: terms.shareMinor,
          feeMinor: terms.feeMinor,
          feePayer,
          feeScheduleId: fee.scheduleId,
          amountMinor: shareAmount(terms),
          currency: tournament.currency,
        }),
      );
    }
    return opened;
  }

  /* -------------------------------------------------------------- the card */

  /**
   * Start (or start again) the card step for a pending share: the caller's own,
   * or — when the caller is the entry's captain — the share `paymentId` names
   * (q1362). A partner naming the captain's share is told it does not exist.
   */
  async checkout(
    entrant: Pick<TournamentActor, 'userId' | 'flags'>,
    tournamentId: string,
    entryId: string,
    now = new Date(),
    paymentId?: string,
  ): Promise<TournamentCheckoutView> {
    const prepared = await this.store.transaction(async (db) => {
      const tournament = await this.store.tournamentById(db, tournamentId, { forShare: true });
      if (tournament === null || tournament.status === 'draft') throw notFound();
      if (!(await this.gate.sportIsOn(tournament.sport, entrant.flags))) throw notFound();
      const entry = await this.store.entryInTournament(db, tournamentId, entryId);
      if (entry === null) throw notFound();
      const division = await this.store.divisionById(db, tournamentId, entry.divisionId);
      if (division === null) throw notFound();
      await this.store.advisoryLock(db, divisionLockKey(division.id));
      const settled = await this.admission.settle(
        db,
        division,
        now,
        offersPlaces(tournament.status),
      );
      const current = await this.store.entryById(db, entryId);
      const shares = await this.store.paymentsOf(db, [entryId]);
      const share =
        paymentId === undefined
          ? shares.find((row) => row.payerUserId === entrant.userId)
          : shares.find((row) => row.id === paymentId);
      if (current === null || share === undefined) throw notFound();
      if (share.payerUserId !== entrant.userId && current.captainUserId !== entrant.userId) {
        // Only the captain pays a share that is not their own.
        throw notFound();
      }
      const offers = offerNotices(tournament.id, settled.offered);
      if (current.admission !== 'pending_payment' || share.status !== 'pending') {
        return { refused: holdRefusal(current, share), refunds: settled.refunds, offers };
      }
      if (share.rail !== 'card') {
        throw new TournamentRejectedError(
          'rail_unavailable',
          'This entry is paid offline; the organizer marks it paid.',
        );
      }
      return { tournament, share, refunds: settled.refunds, offers };
    });
    await this.executeRefunds(prepared.refunds);
    await this.notifier.send(prepared.offers);
    if ('refused' in prepared) throw prepared.refused;
    const { tournament, share } = prepared;
    await this.assertPayable(tournament.organizerUserId);

    let result;
    try {
      result = await this.billing.checkout({
        payerUserId: entrant.userId,
        payeeUserId: tournament.organizerUserId,
        amount: share.amountMinor,
        feeAmount: Math.min(share.feeMinor, share.amountMinor),
        feeScheduleId: share.feeScheduleId,
        currency: share.currency as CurrencyCode,
        region: tournament.region,
        reference: share.id,
        tournamentId: tournament.id,
        // A new attempt is a new intent; a retried request is the route's Idempotency-Key.
        idempotencyKey: `tournament-entry-payment:${share.id}:${String(share.attempts)}`,
      });
    } catch (error) {
      if (error instanceof TournamentEntryBillingRejectedError) {
        throw error.reason === 'payments_frozen'
          ? new TournamentRejectedError('payments_frozen', error.message)
          : new TournamentRejectedError('payments_unavailable', error.message);
      }
      throw error;
    }
    await this.store.transaction(async (db) =>
      this.store.startPaymentAttempt(db, share.id, result.transactionId),
    );
    if (result.status === 'succeeded') await this.settle(result.transactionId, now);
    return {
      entry: await this.viewOf(tournamentId, entryId),
      paymentId: share.id,
      clientSecret: result.status === 'succeeded' ? null : result.clientSecret,
    };
  }

  /**
   * Re-read a charge and apply it, once. A success pays its share — and
   * confirms the entry when every share is paid — while the entry still holds
   * its place; money for a share that can no longer be admitted is refunded in
   * full, and money for a share another charge already paid is refunded too.
   * Idempotent: the listener, the sweep and a synchronous success all call it.
   */
  async settle(transactionId: string, now = new Date()): Promise<void> {
    const charge = await this.ledger.findById(transactionId);
    if (charge === null || charge.type !== 'tournament_entry') return;
    if (!MONEY_ARRIVED.has(charge.status)) return;
    const shareId = await this.store.paymentIdOfCharge(this.store.pool, transactionId);
    if (shareId === null) return;

    const outcome = await this.store.transaction(async (db): Promise<SettleOutcome> => {
      const first = await this.store.paymentById(db, shareId);
      if (first === null) return { kind: 'none' };
      const tournament = await this.store.tournamentById(db, first.tournamentId, {
        forShare: true,
      });
      const entryAtFirst = await this.store.entryById(db, first.entryId);
      if (tournament === null || entryAtFirst === null) return { kind: 'none' };
      await this.store.advisoryLock(db, divisionLockKey(entryAtFirst.divisionId));
      const share = await this.store.paymentById(db, shareId, { forUpdate: true });
      const entry = await this.store.entryById(db, first.entryId);
      if (share === null || entry === null) return { kind: 'none' };

      if (share.status !== 'pending' && share.status !== 'failed') {
        // Applied already (a redelivery), or the share was paid by another charge.
        return share.transactionId === transactionId
          ? { kind: 'none' }
          : { kind: 'stray', amount: charge.amount };
      }
      const standing =
        share.status === 'pending' &&
        share.closedAt === null &&
        entry.admission === 'pending_payment' &&
        // Before the draw: a place taken after it would be a place nobody drew.
        offersPlaces(tournament.status);
      if (share.status === 'failed') {
        // The machine's way back: a failed share is retried — this charge is that retry.
        await this.store.movePayment(db, share.id, ['failed'], 'pending');
      }
      const paid = await this.store.movePayment(db, share.id, ['pending'], 'paid', {
        transactionId,
        paidAt: now,
        ...(charge.payerId == null ? {} : { paidBy: charge.payerId }),
      });
      if (paid === null) return { kind: 'none' };

      if (!standing) {
        await this.admission.closeShare(db, paid, { kind: 'full' }, now);
        await this.admission.followShares(db, entry.id);
        this.logger.warn(
          `tournament share ${share.id}: money arrived after its place was released; refunding`,
        );
        return {
          kind: 'applied',
          refunds: share.rail === 'card' ? [share.id] : [],
          notices: [],
        };
      }
      const confirmed = await this.confirmWhenPaid(db, entry, tournament, now);
      const division = await this.store.divisionById(db, tournament.id, entry.divisionId);
      const settled =
        division === null
          ? { refunds: [], offered: [] }
          : await this.admission.settle(db, division, now, offersPlaces(tournament.status));
      return {
        kind: 'applied',
        refunds: settled.refunds,
        notices: [
          ...(confirmed
            ? [{ kind: 'entry_confirmed' as const, tournamentId: tournament.id, entryId: entry.id }]
            : []),
          ...offerNotices(tournament.id, settled.offered),
        ],
      };
    });

    if (outcome.kind === 'applied') {
      await this.executeRefunds(outcome.refunds);
      await this.notifier.send(outcome.notices);
    }
    if (outcome.kind === 'stray') {
      try {
        await this.billing.refund(transactionId, outcome.amount, null);
        this.logger.warn(`tournament charge ${transactionId} paid a share already paid; refunded`);
      } catch (error) {
        this.logger.error(
          `tournament charge ${transactionId} paid a share already paid and could not be ` +
            `refunded: ${messageOf(error)}`,
        );
      }
    }
  }

  /* ------------------------------------------------------------ offline */

  /**
   * A director or the organizer marks an offline share paid, naming the
   * reference (receipt number, GCash reference, "cash at the desk"). Audited;
   * the share must still be pending and the entry still holding its place.
   */
  async markPaid(
    actor: TournamentActor,
    tournamentId: string,
    entryId: string,
    paymentId: string,
    reference: string,
    now = new Date(),
  ): Promise<TournamentEntryView> {
    const refunds = await this.store.transaction(async (db) => {
      const { tournament, division, entry } = await this.verifierScope(
        db,
        actor,
        tournamentId,
        entryId,
      );
      await this.store.advisoryLock(db, divisionLockKey(division.id));
      const settled = await this.admission.settle(
        db,
        division,
        now,
        offersPlaces(tournament.status),
      );
      const share = await this.store.paymentById(db, paymentId, { forUpdate: true });
      const current = await this.store.entryById(db, entry.id);
      if (share === null || share.entryId !== entry.id || current === null) throw notFound();
      if (share.rail !== 'offline') {
        throw new TournamentRejectedError(
          'rail_unavailable',
          'A card payment is settled by the processor, never marked by hand.',
        );
      }
      const offers = offerNotices(tournamentId, settled.offered);
      if (current.admission !== 'pending_payment' || share.status !== 'pending') {
        // Committed refusal: the settle pass above may have released the place.
        return { refused: holdRefusal(current, share), refunds: settled.refunds, notices: offers };
      }
      assertPayment(share.status, 'paid');
      await this.store.movePayment(db, share.id, ['pending'], 'paid', {
        paidAt: now,
        reference,
        verifiedBy: actor.userId,
      });
      await this.store.insertAudit(db, {
        tournamentId,
        actorUserId: actor.userId,
        action: 'payment_marked_paid',
        entryId: entry.id,
        reason: reference,
        detail: {
          paymentId: share.id,
          payerUserId: share.payerUserId,
          amountMinor: share.amountMinor,
          currency: share.currency,
        },
      });
      const confirmed = await this.confirmWhenPaid(db, current, tournament, now);
      return {
        refunds: settled.refunds,
        notices: [
          ...(confirmed
            ? [{ kind: 'entry_confirmed' as const, tournamentId, entryId: entry.id }]
            : []),
          ...offers,
        ],
      };
    });
    await this.executeRefunds(refunds.refunds);
    await this.notifier.send(refunds.notices);
    if ('refused' in refunds) throw refunds.refused;
    return this.viewOf(tournamentId, entryId);
  }

  /** The organizer gave an offline share's refund back by hand: recorded, audited. */
  async markRefunded(
    actor: TournamentActor,
    tournamentId: string,
    entryId: string,
    paymentId: string,
    reference: string,
  ): Promise<TournamentEntryView> {
    await this.store.transaction(async (db) => {
      const { entry } = await this.verifierScope(db, actor, tournamentId, entryId);
      const share = await this.store.paymentById(db, paymentId, { forUpdate: true });
      if (share === null || share.entryId !== entry.id) throw notFound();
      if (share.rail !== 'offline') {
        throw new TournamentRejectedError(
          'rail_unavailable',
          'A card refund is made through the processor, never marked by hand.',
        );
      }
      if (share.status !== 'refund_pending') {
        throw new TournamentRejectedError('transition', 'No refund is owed on this payment.', {
          status: share.status,
        });
      }
      assertPayment(share.status, 'refunded');
      await this.store.movePayment(db, share.id, ['refund_pending'], 'refunded', { reference });
      await this.store.insertAudit(db, {
        tournamentId,
        actorUserId: actor.userId,
        action: 'payment_refund_marked',
        entryId: entry.id,
        reason: reference,
        detail: {
          paymentId: share.id,
          payerUserId: share.payerUserId,
          refundMinor: share.refundMinor,
          currency: share.currency,
        },
      });
      await this.admission.followShares(db, entry.id);
    });
    return this.viewOf(tournamentId, entryId);
  }

  /* ------------------------------------------------------------ refunds */

  /**
   * How a withdrawal decides its shares: a confirmed entry gets
   * `tournament.refund_schedule`'s percentage by days before the start, the fee
   * by `tournament.platform_fee_refundable`; an entry that never held its place
   * for good (still waiting for payment or a partner) gets everything back.
   */
  async withdrawalDecision(
    tournament: Pick<TournamentRow, 'startsAt'>,
    wasConfirmed: boolean,
    now: Date,
  ): Promise<ShareDecision> {
    if (!wasConfirmed) return { kind: 'full' };
    const [schedule, feeRefundable] = await Promise.all([
      this.config.get('tournament.refund_schedule'),
      this.config.get('tournament.platform_fee_refundable'),
    ]);
    return {
      kind: 'percent',
      percent: withdrawalRefundPercent(schedule, tournament.startsAt, now),
      feeRefundable,
    };
  }

  /** An organizer's cancellation refunds every paid share in full; the fee by config. */
  async cancellationDecision(): Promise<ShareDecision> {
    return {
      kind: 'percent',
      percent: 100,
      feeRefundable: await this.config.get('tournament.platform_fee_refundable'),
    };
  }

  /** Make each decided card refund; a failure stays `refund_pending` for the sweep. */
  async executeRefunds(shareIds: readonly string[]): Promise<void> {
    for (const shareId of shareIds) await this.executeRefund(shareId);
  }

  async executeRefund(shareId: string): Promise<boolean> {
    const share = await this.store.paymentById(this.store.pool, shareId);
    if (
      share === null ||
      share.status !== 'refund_pending' ||
      share.rail !== 'card' ||
      share.transactionId === null
    ) {
      return false;
    }
    let refundTransactionId: string;
    try {
      const outcome = await this.billing.refund(share.transactionId, share.refundMinor, null);
      refundTransactionId = outcome.refundTransactionId;
    } catch (error) {
      this.logger.error(`tournament share ${share.id} refund failed: ${messageOf(error)}`);
      return false;
    }
    await this.store.transaction(async (db) => {
      const moved = await this.store.movePayment(db, share.id, ['refund_pending'], 'refunded', {
        refundTransactionId,
      });
      // Moved already: another caller made the same idempotent refund first.
      if (moved !== null) await this.admission.followShares(db, share.entryId);
    });
    return true;
  }

  /* -------------------------------------------------------------- sweep */

  /**
   * Bookkeeping, never the correctness path: ask Stripe about card shares whose
   * webhook may be lost, release lapsed holds, decide shares an erasure or a
   * crash left undecided, retry failed refunds, and pay organizers whose
   * tournaments have ended. Returns how many rows it moved.
   */
  async sweep(now: Date, limit: number): Promise<number> {
    let moved = 0;
    const db = this.store.pool;
    for (const share of await this.store.openCardPayments(
      db,
      new Date(now.getTime() - RECONCILE_WINDOW_MS),
      limit,
    )) {
      const transactionId = share.transactionId ?? '';
      try {
        await this.billing.reconcile(transactionId);
      } catch (error) {
        this.logger.warn(`tournament share ${share.id}: Stripe not asked (${messageOf(error)})`);
      }
      await this.settle(transactionId, now);
      moved += 1;
    }

    for (const held of await this.store.divisionsWithLapsedHolds(db, now, limit)) {
      const refunds = await this.store.transaction(async (tx) => {
        const tournament = await this.store.tournamentById(tx, held.tournamentId, {
          forShare: true,
        });
        const division = await this.store.divisionById(tx, held.tournamentId, held.divisionId);
        if (tournament === null || division === null) return { refunds: [], notices: [] };
        await this.store.advisoryLock(tx, divisionLockKey(division.id));
        const settled = await this.admission.settle(
          tx,
          division,
          now,
          offersPlaces(tournament.status),
        );
        return {
          refunds: settled.refunds,
          notices: offerNotices(tournament.id, settled.offered),
        };
      });
      await this.executeRefunds(refunds.refunds);
      await this.notifier.send(refunds.notices);
      moved += 1;
    }

    for (const share of await this.store.undecidedPayments(db, limit)) {
      if (await this.decideOrphan(share, now)) moved += 1;
    }

    for (const share of await this.store.refundsDue(db, limit)) {
      if (await this.executeRefund(share.id)) moved += 1;
    }

    for (const share of await this.store.payablePayments(db, now, limit)) {
      if (await this.payout(share, now)) moved += 1;
    }
    return moved;
  }

  /* ------------------------------------------------------------ helpers */

  /**
   * Confirm a `pending_payment` entry once every share is paid; the aggregate
   * follows. Half paid, the hold is extended for the rest (q1362).
   */
  private async confirmWhenPaid(
    db: Db,
    entry: EntryRow,
    tournament: Pick<TournamentRow, 'startsAt'>,
    now: Date,
  ): Promise<boolean> {
    const shares = await this.store.paymentsOf(db, [entry.id]);
    const allPaid = shares.length > 0 && shares.every((share) => share.status === 'paid');
    let confirmed = false;
    if (allPaid && canTransition(ADMISSION_TRANSITIONS, 'pending_payment', 'confirmed')) {
      confirmed =
        (await this.store.moveAdmission(db, entry.id, ['pending_payment'], 'confirmed')) !== null;
    } else if (shares.some((share) => share.status === 'paid')) {
      const hours = await this.config.get('tournament.partner_payment_hours');
      await this.store.extendPaymentDue(
        db,
        entry.id,
        partnerPaymentDue(now, hours, tournament.startsAt),
      );
    }
    await this.admission.followShares(db, entry.id);
    return confirmed;
  }

  /**
   * A share whose entry stopped standing (or whose tournament was cancelled)
   * without anybody deciding it: an erasure withdrew it, or a crash came between
   * a move and its decision. A cancelled tournament's shares go back by the
   * cancellation rule; anything else in full, because the player did not choose
   * to leave by the schedule.
   */
  private async decideOrphan(share: PaymentRow, now: Date): Promise<boolean> {
    const refunds = await this.store.transaction(async (db) => {
      const entry = await this.store.entryById(db, share.entryId);
      const tournament = await this.store.tournamentById(db, share.tournamentId, {
        forShare: true,
      });
      if (entry === null || tournament === null) return [];
      await this.store.advisoryLock(db, divisionLockKey(entry.divisionId));
      const decision =
        tournament.status === 'cancelled'
          ? await this.cancellationDecision()
          : ({ kind: 'full' } as const);
      return this.admission.closeEntry(db, entry.id, decision, now);
    });
    await this.executeRefunds(refunds);
    return true;
  }

  /** One transfer per paid card share, after the tournament ends. */
  private async payout(share: PaymentRow, now: Date): Promise<boolean> {
    const tournament = await this.store.tournamentById(this.store.pool, share.tournamentId);
    if (tournament === null || share.transactionId === null) return false;
    const net = sharePayout(share);
    if (net <= 0) {
      await this.store.transaction(async (db) => this.store.markPaidOut(db, share.id, now));
      return true;
    }
    // A disputed charge waits: paying out money that may be taken back is how a
    // platform ends up chasing an organizer.
    const charge = await this.ledger.findById(share.transactionId);
    if (charge === null || !PAYABLE_CHARGE.has(charge.status)) return false;
    const organizerId = tournament.organizerUserId;
    const account =
      organizerId === null ? null : await this.payouts.payableAccount('user', organizerId);
    if (account === null || organizerId === null) return false;

    let payoutId = share.payoutTransactionId;
    try {
      if (payoutId === null) {
        // The ledger row before the provider. The fee was recorded on the sale;
        // the transfer is the organizer's money alone, as a ticket payout is.
        const recorded = await this.ledger.record({
          type: 'payout',
          payerId: null,
          payeeId: organizerId,
          amount: net,
          feeAmount: 0,
          taxAmount: 0,
          currency: share.currency as CurrencyCode,
          surface: 'system',
          provider: 'stripe',
          status: 'pending',
          metadata: {
            kind: 'tournament_entry_payout',
            tournament_id: tournament.id,
            [TOURNAMENT_ENTRY_PAYMENT_LEDGER_KEY]: share.id,
          },
        });
        payoutId = recorded.id;
        const cited = payoutId;
        await this.store.transaction(async (db) => this.store.citePayout(db, share.id, cited));
      }
      // TASK-340 · what this organizer still owes for an earlier lost charge is held back
      // from what they are sent now. Decided once per payout, so a retry sends the same.
      const held = Math.min(
        net,
        (await this.recoveries?.deductFor(organizerId, share.currency, net, payoutId)) ?? 0,
      );
      if (held > 0 && held >= net) {
        // The debt took all of it: nothing to transfer.
        await this.ledger.advance(payoutId, 'succeeded');
      } else {
        const transfer = await this.stripe.createTransfer({
          destination: account.stripeAccountId,
          amount: net - held,
          currency: share.currency as CurrencyCode,
          transferGroup: `tournament:${tournament.id}`,
          idempotencyKey: `tournament-entry-payout:${share.id}`,
          metadata: {
            jeiger_tournament_entry_payment_id: share.id,
            jeiger_transaction_id: payoutId,
          },
        });
        await this.ledger.advance(payoutId, 'succeeded', transfer.id);
      }
    } catch (error) {
      this.logger.error(`tournament payout for share ${share.id} failed: ${messageOf(error)}`);
      return false;
    }
    await this.store.transaction(async (db) => this.store.markPaidOut(db, share.id, now));
    // TASK-340 · this payout paid one charge, all of it: said once, so a dispute lost on
    // that charge later can be taken back from this transfer. Never throws.
    await this.recoveries?.recordPaid(payoutId, [
      { chargeTransactionId: share.transactionId, paidMinor: net },
    ]);
    return true;
  }

  /** Who may mark offline money: the organizer (the completion grant applies) or a director. */
  private async verifierScope(
    db: Db,
    actor: TournamentActor,
    tournamentId: string,
    entryId: string,
  ): Promise<{ tournament: TournamentRow; division: DivisionRow; entry: EntryRow }> {
    const tournament = await this.store.tournamentById(db, tournamentId, { forShare: true });
    if (tournament === null || tournament.status === 'draft') throw notFound();
    if (tournament.organizerUserId === actor.userId) {
      await this.gate.assertMayRun(actor, tournament);
    } else {
      const staff = await this.store.staffOf(db, tournamentId);
      const director = staff.some((row) => row.userId === actor.userId && row.role === 'director');
      if (!director || !(await this.gate.sportIsOn(tournament.sport, actor.flags))) {
        throw notFound();
      }
    }
    const entry = await this.store.entryInTournament(db, tournamentId, entryId);
    if (entry === null) throw notFound();
    const division = await this.store.divisionById(db, tournamentId, entry.divisionId);
    if (division === null) throw notFound();
    return { tournament, division, entry };
  }

  private async assertPayable(organizerUserId: string | null): Promise<void> {
    const account =
      organizerUserId === null ? null : await this.payouts.payableAccount('user', organizerUserId);
    if (account === null) {
      throw new TournamentRejectedError(
        'payee_unpayable',
        'The organizer cannot take card payments yet.',
      );
    }
  }

  /**
   * The `tournament_entry_fee` a share of `shareMinor` would carry now, capped
   * at the share — what `openShares` freezes, and what publishing asks of a
   * priced division the offline rail can pay (TASK-244h).
   */
  async feeFor(
    tournament: Pick<TournamentRow, 'region' | 'currency'>,
    shareMinor: number,
    at: Date,
  ): Promise<number> {
    return (await this.feeOf(tournament, shareMinor, at)).amount;
  }

  private async feeOf(
    tournament: Pick<TournamentRow, 'region' | 'currency'>,
    shareMinor: number,
    at: Date,
  ): Promise<{ readonly amount: number; readonly scheduleId: string | null }> {
    try {
      const resolved = await this.fees.resolveFee(
        { stream: 'tournament_entry_fee', region: tournament.region, at },
        shareMinor,
        tournament.currency,
      );
      return {
        amount: cappedFee(resolved.feeAmount, shareMinor),
        scheduleId: resolved.row?.id ?? null,
      };
    } catch {
      // A fee priced in another currency is recorded as none, never guessed.
      return { amount: 0, scheduleId: null };
    }
  }

  private async viewOf(tournamentId: string, entryId: string): Promise<TournamentEntryView> {
    const db = this.store.pool;
    const entry = await this.store.entryInTournament(db, tournamentId, entryId);
    if (entry === null) throw notFound();
    const [members, payments] = await Promise.all([
      this.store.membersOf(db, [entryId]),
      this.store.paymentsOf(db, [entryId]),
    ]);
    return entryView(entry, members, tournamentId, payments);
  }
}

/**
 * TASK-244h (q1362): when a half-paid entry's hold now lapses — `hours` from
 * the payment, never past the tournament's start (the latest instant a draw can
 * still be locked before play), and never before `now`.
 */
export function partnerPaymentDue(now: Date, hours: number, startsAt: Date): Date {
  const extended = now.getTime() + hours * 3_600_000;
  return new Date(Math.max(now.getTime(), Math.min(extended, startsAt.getTime())));
}

/** Why a share can no longer be paid: the hold lapsed, or it moved on. */
function holdRefusal(entry: EntryRow, share: PaymentRow): TournamentRejectedError {
  return entry.admission === 'withdrawn' && share.status === 'failed'
    ? new TournamentRejectedError('hold_expired', 'The place was released before payment.')
    : new TournamentRejectedError('transition', 'Nothing is owed on this entry now.', {
        admission: entry.admission,
        payment: share.status,
      });
}

function assertPayment(from: PaymentRow['status'], to: PaymentRow['status']): void {
  if (!canTransition(TOURNAMENT_PAYMENT_TRANSITIONS, from, to)) {
    throw new TournamentRejectedError('transition', 'This payment cannot move that way.', {
      payment: from,
    });
  }
}

function notFound(): TournamentRejectedError {
  return new TournamentRejectedError('not_found', 'No such tournament, entry or payment.');
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** TASK-244i: a settle pass's waitlist offers, announced after the commit (q1368). */
function offerNotices(tournamentId: string, offered: readonly string[]): TournamentNotice[] {
  return offered.map((entryId) => ({ kind: 'waitlist_offer', tournamentId, entryId }));
}
