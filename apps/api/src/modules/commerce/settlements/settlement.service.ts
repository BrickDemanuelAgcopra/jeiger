/**
 * A cost-share settlement's collection side (P77 · `CS-8`, `PAY-3`; PDD §13
 * "Settlement"; ADR-009 q2; ADR-085): opened on `event.confirmed`, charged at
 * `event.charge_at`, by the payer's saved card or through a pay link, retried
 * and reminded, held on a dispute or an unpayable venue, released.
 *
 * The venue payout, cancellations and refunds are `SettlementPayoutService`.
 *
 * ## Every decision is lock → re-read → ask the table → write → commit → act
 *
 * The settlement row is locked first and its charges after it, always in that
 * order; statuses are re-read under the locks and put to
 * `canTransitionSettlement` / `canTransitionSettlementCharge`; the move and its
 * `settlement_transitions` row commit together. **Money and messages happen
 * after the commit** (P60): a Stripe call inside a row lock holds a connection
 * across a network round trip, and a decision that rolled back must have moved
 * nothing. Reads that need a connection of their own — the payer's saved card,
 * the venue's payout account — happen *before* the transaction.
 *
 * ## One PaymentIntent, one ledger row
 *
 * A saved-card attempt records a `settlement` row `pending` before Stripe is
 * asked (the `LEDGER` rule), confirms off-session, and a decline makes that row
 * `failed` — the next attempt is a new intent and a new row, so the evidence of
 * each attempt survives (`TRANSACTION_TRANSITIONS`). A pay-link intent is
 * confirmed by the payer's own browser and may be retried there with another
 * card, so its row stays `pending` through a failed confirmation and records
 * only the outcome Stripe settles on.
 *
 * ## Money that arrives for a charge nobody wants any more is returned
 *
 * An event cancelled while a tab was open, a share recorded unpaid a minute
 * before the payer paid: a `payment_intent.succeeded` for a charge that is no
 * longer open is refunded in full, keyed on the transaction, rather than kept.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import {
  canTransitionSettlement,
  canTransitionSettlementCharge,
  depositFor,
  isOpenSettlementCharge,
  settlementChargeAmounts,
  settlementChargeDueAt,
  settlementPayoutDueAt,
  type SettlementStatus,
  type Transaction,
} from '@jeiger/contracts';

import {
  VENUE_BOOKING_FACTS,
  type VenueBookingFactsPort,
} from '../../restaurant/venue-booking-facts.port.js';
import { BusinessService } from '../../business/listing/business.service.js';
import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import {
  COST_SHARE_SETTLEMENT,
  type CostShareSettlementPort,
  type SettlementParty,
} from '../../costshare/settlement/cost-share-settlement.port.js';
import {
  FEE_ENGINE,
  FeeCurrencyMismatchError,
  type FeeEnginePort,
} from '../../monetization/fees/fee.port.js';
import {
  TRUST_DETECTIONS,
  type TrustDetectionsPort,
} from '../../trust/detections/trust-detections.port.js';
import { BillingService } from '../billing/billing.service.js';
import { ConnectService } from '../connect/connect.service.js';
import { minorUnits } from '../entities/transaction.entity.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { LedgerStore } from '../ledger/ledger.store.js';
import { RefundService } from '../refunds/refund.service.js';
import {
  STRIPE_GATEWAY,
  StripeCallError,
  type StripeGatewayPort,
} from '../stripe/stripe.gateway.js';
import { CommerceMetrics } from '../webhooks/commerce-metrics.js';
import { SettlementAnnouncer } from './settlement-announcer.js';
import { mintPayToken } from './settlement-pay-token.js';
import { SettlementScheduler } from './settlement-scheduler.js';
import {
  settlementPayee,
  type SettlementChargeRow,
  type SettlementRow,
} from './settlement.entity.js';
import {
  SettlementStore,
  type ChargePatch,
  type NewSettlement,
  type NewSettlementCharge,
  type SettlementActor,
} from './settlement.store.js';

const HOUR_MS = 3_600_000;
const SYSTEM: SettlementActor = { type: 'system', id: null };
const PROVIDER: SettlementActor = { type: 'provider', id: null };

/** How a PaymentIntent was confirmed — carried in its metadata. */
export type SettlementConfirmMode = 'off_session' | 'client';

/** Every refusal the settlement routes answer, each with the status a client acts on. */
export type SettlementRefusal =
  | 'not_found'
  | 'already_paid'
  | 'closed'
  | 'not_payable_yet'
  | 'not_configured'
  | 'payments_frozen'
  | 'not_allowed'
  | 'disputed';

export class SettlementRejectedError extends Error {
  constructor(
    readonly reason: SettlementRefusal,
    message: string,
  ) {
    super(message);
    this.name = 'SettlementRejectedError';
  }
}

/** Integer view of a settlement's money. */
export function settlementMoney(row: SettlementRow): {
  total: number;
  deposit: number;
  retained: number;
} {
  return {
    total: minorUnits(row.totalAmount) ?? 0,
    deposit: minorUnits(row.depositAmount) ?? 0,
    retained: minorUnits(row.retainedAmount) ?? 0,
  };
}

/** Integer view of a charge's money. */
export function chargeMoney(row: SettlementChargeRow): {
  amount: number;
  fee: number;
  refunded: number;
} {
  return {
    amount: minorUnits(row.amount) ?? 0,
    fee: minorUnits(row.feeAmount) ?? 0,
    refunded: minorUnits(row.refundedAmount) ?? 0,
  };
}

/** The rule context a settlement's configuration resolves for: the venue's country. */
export function contextOf(settlement: Pick<SettlementRow, 'region'>): { region?: string } {
  return settlement.region === null ? {} : { region: settlement.region };
}

@Injectable()
export class SettlementService {
  private readonly logger = new Logger(SettlementService.name);

  constructor(
    private readonly store: SettlementStore,
    private readonly config: ConfigStore,
    private readonly ledger: LedgerService,
    private readonly ledgerRows: LedgerStore,
    private readonly refunds: RefundService,
    private readonly connect: ConnectService,
    private readonly billing: BillingService,
    private readonly businesses: BusinessService,
    private readonly announcer: SettlementAnnouncer,
    private readonly scheduler: SettlementScheduler,
    private readonly audit: AuditService,
    private readonly metrics: CommerceMetrics,
    @Inject(FEE_ENGINE) private readonly fees: FeeEnginePort,
    @Inject(STRIPE_GATEWAY) private readonly stripe: StripeGatewayPort,
    @Inject(COST_SHARE_SETTLEMENT) private readonly costShare: CostShareSettlementPort,
    @Optional() @Inject(TRUST_DETECTIONS) private readonly trust?: TrustDetectionsPort,
    /** TASK-222: `meetup_organizer_payee`. Absent (a hand-built service) reads as off. */
    @Optional() private readonly flags?: FlagsService,
    /** TASK-241d: whether the organizer prepaid the court. Absent reads as not. */
    @Optional() @Inject(VENUE_BOOKING_FACTS) private readonly venueBookings?: VenueBookingFactsPort,
  ) {}

  /*
   * ------------------------------------------------------------------- opening
   */

  /**
   * `event.confirmed` → a settlement with its terms fixed. Idempotent on the
   * event: a redelivery finds the row. `null` when the event is not a
   * confirmed cost share (a redelivery after a cancellation, a Draft).
   */
  async open(eventId: string, now = new Date()): Promise<SettlementRow | null> {
    const existing = await this.store.findByEvent(eventId);
    if (existing !== null) return existing;

    const terms = await this.costShare.termsFor(eventId);
    if (terms === undefined) {
      this.logger.warn(`event ${eventId} is not a confirmed cost share; nothing to settle`);
      return null;
    }

    const policy = await this.config.get('event.charge_at');
    const endsAt =
      terms.startsAt !== null && terms.durationMin !== null
        ? new Date(terms.startsAt.getTime() + terms.durationMin * 60_000)
        : null;
    const timing = { confirmedAt: terms.confirmedAt, startsAt: terms.startsAt, endsAt };
    const chargeDueAt = settlementChargeDueAt(policy, timing);
    const venue =
      terms.venueBusinessId === null
        ? null
        : await this.businesses.get(terms.venueBusinessId).catch(() => null);

    const base: Omit<
      NewSettlement,
      'status' | 'closeReason' | 'depositAmount' | 'venueBusinessId' | 'payeeUserId'
    > = {
      eventId,
      eventType: terms.type,
      organizerUserId: terms.organizerUserId,
      region: venue?.address?.country ?? null,
      currency: terms.currency as NewSettlement['currency'],
      totalAmount: Math.max(0, terms.finalCostMinor),
      stream: terms.decidedByRps ? 'commission_rps' : 'commission_costshare',
      decidedByRps: terms.decidedByRps,
      chargePolicy: policy,
      confirmedAt: terms.confirmedAt,
      eventStartsAt: terms.startsAt,
      eventEndsAt: endsAt,
      chargeDueAt,
      payoutDueAt: settlementPayoutDueAt(timing, chargeDueAt),
    };

    let settlement: NewSettlement;
    let charges: NewSettlementCharge[] = [];
    // TASK-241d (ADR-180 §5): the organizer prepaid the court, so the venue is
    // paid by that payment and the participants repay the organizer instead.
    const prepaid =
      venue !== null &&
      (await this.venueBookings?.bookingFor(eventId).catch(() => null))?.prepaid === true;
    const venuePayee = prepaid ? null : venue;
    const organizerPayee = venuePayee === null ? await this.organizerPayeeOf(terms) : null;
    if (venuePayee === null && organizerPayee !== null && base.totalAmount > 0) {
      // TASK-222 (q1341 B, q1342): the organizer is paid; they are not charged
      // their own share, so it is simply not collected.
      settlement = {
        ...base,
        venueBusinessId: null,
        payeeUserId: organizerPayee,
        depositAmount: 0,
        status: 'scheduled',
        closeReason: null,
      };
      charges = (await this.pricedCharges(terms.parties, base.totalAmount, settlement)).filter(
        (charge) => charge.party !== 'organizer' && charge.amount > 0,
      );
      if (charges.length === 0) {
        settlement = {
          ...settlement,
          payeeUserId: null,
          status: 'not_required',
          closeReason: 'no_cost',
        };
        charges = [];
      }
    } else if (venuePayee === null) {
      // Nobody to pay: the money would be held for a payee that does not exist (q462).
      settlement = {
        ...base,
        venueBusinessId: null,
        payeeUserId: null,
        depositAmount: 0,
        status: 'not_required',
        closeReason: 'no_venue',
      };
    } else if (base.totalAmount === 0) {
      settlement = {
        ...base,
        venueBusinessId: venuePayee.id,
        payeeUserId: null,
        depositAmount: 0,
        status: 'not_required',
        closeReason: 'no_cost',
      };
    } else {
      settlement = {
        ...base,
        venueBusinessId: venuePayee.id,
        payeeUserId: null,
        depositAmount: depositFor(base.totalAmount, venuePayee.venuePricing?.depositPct ?? null),
        status: 'scheduled',
        closeReason: null,
      };
      charges = await this.pricedCharges(terms.parties, base.totalAmount, settlement);
    }

    const { row, inserted } = await this.store.transaction((manager) =>
      this.store.insert(manager, settlement, charges, SYSTEM),
    );
    if (inserted) {
      this.logger.log(`settlement ${row.id} opened for event ${eventId} (${row.status})`);
      await this.announcer.changed(row, 'opened');
      if (row.status === 'scheduled') await this.scheduler.charge(row.id, row.chargeDueAt, now);
    }
    return row;
  }

  /**
   * TASK-222: the organizer a venueless Meetup pays, or `null` — a Date Event,
   * no organizer, or `meetup_organizer_payee` off for them. Whether their
   * account can be paid is asked at the charge, like a venue's (q462).
   */
  private async organizerPayeeOf(terms: {
    readonly type: string;
    readonly organizerUserId: string | null;
  }): Promise<string | null> {
    if (terms.type !== 'meetup' || terms.organizerUserId === null || this.flags === undefined) {
      return null;
    }
    const on = await this.flags
      .isOn('meetup_organizer_payee', { userId: terms.organizerUserId })
      .catch(() => false);
    return on ? terms.organizerUserId : null;
  }

  /** Each party's share, with the settlement commission resolved for the venue's country. */
  private async pricedCharges(
    parties: readonly SettlementParty[],
    total: number,
    settlement: Pick<NewSettlement, 'stream' | 'region' | 'currency'>,
  ): Promise<NewSettlementCharge[]> {
    const keyed = parties.map((party, index) => ({ key: String(index), pct: party.pct }));
    const amounts = settlementChargeAmounts(total, keyed);
    const priced: NewSettlementCharge[] = [];
    for (const share of amounts) {
      const party = parties[Number(share.key)];
      if (party === undefined) continue;
      let fee = 0;
      let feeScheduleId: string | null = null;
      try {
        // oxlint-disable-next-line no-await-in-loop -- a handful of parties, each resolved once.
        const resolved = await this.fees.resolveFee(
          {
            stream: settlement.stream,
            ...(settlement.region === null ? {} : { region: settlement.region }),
          },
          share.amount,
          settlement.currency,
        );
        fee = Math.min(resolved.feeAmount, share.amount);
        feeScheduleId = resolved.row?.id ?? null;
      } catch (error) {
        if (!(error instanceof FeeCurrencyMismatchError)) throw error;
        this.logger.error(
          `settlement commission not priced in ${settlement.currency}: ${error.message}`,
        );
      }
      priced.push({
        party: party.party,
        participantId: party.participantId,
        payerUserId: party.userId,
        sharePct: share.pct,
        amount: share.amount,
        feeAmount: fee,
        feeScheduleId,
      });
    }
    return priced;
  }

  /*
   * ------------------------------------------------------------------ charging
   */

  /**
   * The charge time arrived. `dueAt` is the instant the job was scheduled for
   * (`null` from the sweep): a job for an instant the settlement no longer has
   * does nothing.
   */
  async chargeDue(settlementId: string, dueAt: number | null, now = new Date()): Promise<void> {
    if (!this.stripe.isConfigured()) {
      this.logger.warn(`settlement ${settlementId}: Stripe is not configured; left scheduled`);
      return;
    }
    const pre = await this.store.findById(settlementId);
    if (pre?.status !== 'scheduled') return;
    if (dueAt !== null && pre.chargeDueAt.getTime() !== dueAt) return;
    if (pre.chargeDueAt.getTime() > now.getTime()) return;

    // Reads with their own connections, before any lock (P60).
    const payable = await this.payeePayable(pre);
    const charges = await this.store.chargesOf(pre.id);
    const methods = new Map(
      await Promise.all(
        charges.flatMap((charge) =>
          charge.payerUserId === null
            ? []
            : [
                this.billing
                  .defaultMethodProviderId(charge.payerUserId)
                  .then((method) => [charge.id, method !== null] as const),
              ],
        ),
      ),
    );
    const rules = await this.askRules(pre);
    const tokens = new Map<string, string>();

    const decided = await this.store.transaction(async (manager) => {
      const settlement = await this.store.lockSettlement(manager, settlementId);
      if (settlement?.status !== 'scheduled' || settlement.chargeDueAt.getTime() > now.getTime()) {
        return null;
      }
      if (!payable) {
        await this.hold(manager, settlement, 'venue_not_payable');
        return { settlement, held: true, processing: [] as string[], asked: [] as string[] };
      }
      const locked = await this.store.lockCharges(manager, settlement.id);
      await this.store.moveSettlement(manager, settlement, 'collecting', SYSTEM, 'charge_due');
      const processing: string[] = [];
      const asked: string[] = [];
      for (const charge of locked) {
        if (charge.status !== 'scheduled') continue;
        if (methods.get(charge.id) === true) {
          // oxlint-disable-next-line no-await-in-loop -- one transaction, one connection.
          await this.store.moveCharge(manager, charge, 'processing', SYSTEM, 'charge_due', {
            attempts: charge.attempts + 1,
          });
          processing.push(charge.id);
        } else {
          const minted = mintPayToken();
          tokens.set(charge.id, minted.token);
          // oxlint-disable-next-line no-await-in-loop
          await this.store.moveCharge(
            manager,
            charge,
            'action_required',
            SYSTEM,
            'no_saved_method',
            askPatch(charge, now, rules, minted.hash),
          );
          asked.push(charge.id);
        }
      }
      return { settlement, held: false, processing, asked };
    });
    if (decided === null) return;

    if (decided.held) {
      await this.announcer.changed(decided.settlement, 'held');
      this.metrics.recordSettlementPayout('held');
      return;
    }
    await this.announcer.changed(decided.settlement, 'collecting');
    const title = await this.titleOf(decided.settlement.eventId);
    for (const chargeId of decided.asked) {
      // oxlint-disable-next-line no-await-in-loop -- each notice after the commit, one at a time.
      const charge = await this.store.findCharge(chargeId);
      if (charge === null) continue;
      // oxlint-disable-next-line no-await-in-loop
      await this.announcer.paymentDue({
        settlement: decided.settlement,
        charge,
        eventTitle: title,
        token: tokens.get(chargeId) ?? null,
        declined: false,
        now,
      });
    }
    for (const chargeId of decided.processing) {
      // oxlint-disable-next-line no-await-in-loop -- one charge at a time; each owns its intent.
      await this.attemptSavedCard(chargeId, now);
    }
    await this.maybeComplete(settlementId, now);
  }

  /**
   * Charge a `processing` share to the payer's saved card, off-session.
   * Never throws: every outcome is a charge status.
   */
  async attemptSavedCard(chargeId: string, now = new Date()): Promise<void> {
    const charge = await this.store.findCharge(chargeId);
    if (charge?.status !== 'processing') return;
    const settlement = await this.store.findById(charge.settlementId);
    if (settlement === null) return;
    const payer = charge.payerUserId;
    const method = payer === null ? null : await this.billing.defaultMethodProviderId(payer);
    if (payer === null || method === null) {
      await this.toActionRequired(chargeId, 'no_saved_method', false, now);
      return;
    }

    const money = chargeMoney(charge);
    let transaction: Transaction;
    let customerId: string;
    try {
      customerId = await this.billing.ensureCustomer(payer, settlement.region ?? undefined);
      transaction = await this.ledger.record({
        type: 'settlement',
        payerId: payer,
        payeeId: settlementPayee(settlement)?.id ?? null,
        eventId: settlement.eventId,
        amount: money.amount,
        feeAmount: money.fee,
        taxAmount: 0,
        currency: settlement.currency,
        stream: settlement.stream,
        surface: 'system',
        region: settlement.region,
        provider: 'stripe',
        status: 'pending',
        ...(charge.feeScheduleId === null ? {} : { feeScheduleId: charge.feeScheduleId }),
        metadata: {
          settlement_id: settlement.id,
          settlement_charge_id: charge.id,
          confirm: 'off_session',
          attempt: String(charge.attempts),
        },
      });
    } catch (error) {
      this.logger.error(`charge ${chargeId}: could not record the attempt: ${messageOf(error)}`);
      await this.providerFailed(chargeId, now);
      return;
    }
    await this.store.transaction((manager) =>
      this.store.patchCharge(manager, charge.id, { transactionId: transaction.id }),
    );

    let intent;
    try {
      intent = await this.stripe.createPaymentIntent({
        customerId,
        amount: money.amount,
        currency: settlement.currency,
        paymentMethodId: method,
        offSession: true,
        idempotencyKey: `settlement-charge:${charge.id}:${charge.attempts}`,
        metadata: {
          jeiger_user_id: payer,
          jeiger_transaction_id: transaction.id,
          jeiger_settlement_charge_id: charge.id,
          jeiger_confirm: 'off_session',
        },
      });
    } catch (error) {
      if (error instanceof StripeCallError && error.kind === 'card_declined') {
        if (error.details.paymentIntentId !== undefined) {
          await this.ledger
            .attachProviderRef(transaction.id, error.details.paymentIntentId)
            .catch(() => null);
        }
        await this.ledger.advance(transaction.id, 'failed');
        await this.toActionRequired(
          chargeId,
          error.details.code ?? error.declineCode ?? 'card_declined',
          true,
          now,
        );
        return;
      }
      this.logger.error(`charge ${chargeId}: the provider did not answer: ${messageOf(error)}`);
      await this.ledger.advance(transaction.id, 'failed');
      await this.providerFailed(chargeId, now);
      return;
    }
    await this.ledger.attachProviderRef(transaction.id, intent.id);

    if (intent.status === 'succeeded') {
      await this.ledger.advance(transaction.id, 'succeeded');
      await this.paymentSucceeded(transaction.id, now);
    } else if (intent.status === 'processing') {
      // A bank debit settles later: `payment_intent.succeeded` finishes it.
    } else {
      // Anything else off-session is an attempt the payer must finish themselves.
      await this.stripe.cancelPaymentIntent(intent.id).catch(() => null);
      await this.ledger.advance(transaction.id, 'cancelled');
      await this.toActionRequired(chargeId, 'authentication_required', true, now);
    }
  }

  /**
   * A saved-card attempt did not take the money: the payer is asked to pay
   * through the link, and a retry of the card is scheduled if the rules allow.
   */
  async toActionRequired(
    chargeId: string,
    code: string,
    declined: boolean,
    now = new Date(),
  ): Promise<void> {
    const charge0 = await this.store.findCharge(chargeId);
    if (charge0?.status !== 'processing') return;
    const settlement0 = await this.store.findById(charge0.settlementId);
    if (settlement0 === null) return;
    const rules = await this.askRules(settlement0);
    const minted = mintPayToken();

    const moved = await this.store.transaction(async (manager) => {
      const settlement = await this.store.lockSettlement(manager, settlement0.id);
      const charge = (await this.store.lockCharges(manager, settlement0.id)).find(
        (row) => row.id === chargeId,
      );
      if (settlement === null || charge?.status !== 'processing') return null;
      const ask = askPatch(charge, now, rules, minted.hash);
      // Retry `n` of the saved card is `retry_schedule_hours[n-1]` after the first
      // ask, while attempts remain and the window is still open.
      const retryHours = rules.retryHours[charge.attempts - 1];
      const retryAt =
        charge.payerUserId !== null &&
        retryHours !== undefined &&
        charge.attempts < rules.maxAttempts
          ? new Date(ask.askedAt.getTime() + retryHours * HOUR_MS)
          : null;
      await this.store.moveCharge(
        manager,
        charge,
        'action_required',
        PROVIDER,
        declined ? 'declined' : code,
        {
          ...ask,
          lastFailureCode: code.slice(0, 100),
          nextRetryAt: retryAt !== null && retryAt < ask.payBy ? retryAt : null,
        },
      );
      return { settlement };
    });
    if (moved === null) return;
    const charge = await this.store.findCharge(chargeId);
    if (charge === null) return;
    await this.announcer.paymentDue({
      settlement: moved.settlement,
      charge,
      eventTitle: await this.titleOf(moved.settlement.eventId),
      token: minted.token,
      declined,
      now,
    });
  }

  /**
   * The provider could not be reached (not a decline): the attempt is tried
   * again at the next sweep, up to `settlement.max_attempts`, and then the
   * payer is asked to pay through the link.
   */
  private async providerFailed(chargeId: string, now: Date): Promise<void> {
    const charge = await this.store.findCharge(chargeId);
    if (charge?.status !== 'processing') return;
    const settlement = await this.store.findById(charge.settlementId);
    if (settlement === null) return;
    const max = await this.config.get('settlement.max_attempts', contextOf(settlement));
    if (charge.attempts >= max) {
      await this.toActionRequired(chargeId, 'provider_unavailable', false, now);
      return;
    }
    await this.store.transaction((manager) =>
      this.store.patchCharge(manager, chargeId, {
        nextRetryAt: now,
        lastFailureCode: 'provider_unavailable',
      }),
    );
  }

  /*
   * ------------------------------------------------------------ payment outcome
   */

  /**
   * The money for a charge arrived (`payment_intent.succeeded`, or a synchronous
   * success). Idempotent: only an open charge is paid; a replay finds it paid;
   * money for a charge no longer open is returned.
   */
  async paymentSucceeded(transactionId: string, now = new Date()): Promise<void> {
    const metadata = await this.ledgerRows.metadataOf(transactionId);
    const chargeId = metadata?.['settlement_charge_id'];
    if (chargeId === undefined) return;
    const charge0 = await this.store.findCharge(chargeId);
    if (charge0 === null) return;

    const decided = await this.store.transaction(async (manager) => {
      const settlement = await this.store.lockSettlement(manager, charge0.settlementId);
      const charge = (await this.store.lockCharges(manager, charge0.settlementId)).find(
        (row) => row.id === chargeId,
      );
      if (settlement === null || charge === undefined) return null;
      if (canTransitionSettlementCharge(charge.status, 'paid') && charge.status !== 'disputed') {
        await this.store.moveCharge(manager, charge, 'paid', PROVIDER, 'payment_succeeded', {
          transactionId,
          paidAt: now,
          nextRetryAt: null,
          nextReminderAt: null,
        });
        return {
          kind: 'paid' as const,
          settlement,
          charge,
          superseded: charge.transactionId !== transactionId ? charge.transactionId : null,
        };
      }
      // A replay: this very payment already paid this share.
      if (charge.transactionId === transactionId && charge.paidAt !== null) return null;
      return { kind: 'stray' as const, settlement, charge, superseded: null };
    });
    if (decided === null) return;

    if (decided.kind === 'stray') {
      this.logger.warn(
        `charge ${chargeId} is ${decided.charge.status}; returning ${transactionId}`,
      );
      await this.refunds
        .refund({
          transactionId,
          actorId: null,
          reason: 'duplicate',
          surface: 'system',
          idempotencyKey: `settlement-stray:${transactionId}`,
          enforceWindow: false,
        })
        .catch((error: unknown) =>
          this.logger.error(`could not return stray payment ${transactionId}: ${messageOf(error)}`),
        );
      return;
    }

    if (decided.superseded !== null) await this.cancelOpenIntent(decided.superseded);
    const paid = (await this.store.findCharge(chargeId)) ?? decided.charge;
    this.metrics.recordSettlementLag(
      'charged',
      (now.getTime() - decided.settlement.confirmedAt.getTime()) / 1_000,
    );
    await this.announcer.charged({
      settlement: decided.settlement,
      charge: paid,
      eventTitle: await this.titleOf(decided.settlement.eventId),
    });
    await this.maybeComplete(decided.settlement.id, now);
  }

  /**
   * `payment_intent.payment_failed`. An off-session attempt is over (its row
   * `failed`, the payer asked to pay); a pay-link intent stays open for the
   * payer to try another card, so only the failure code is kept.
   */
  async paymentFailed(transaction: Transaction, code: string, now = new Date()): Promise<void> {
    const metadata = await this.ledgerRows.metadataOf(transaction.id);
    const chargeId = metadata?.['settlement_charge_id'];
    if (chargeId === undefined) return;
    if (metadata?.['confirm'] === 'client') {
      await this.store.transaction((manager) =>
        this.store.patchCharge(manager, chargeId, { lastFailureCode: code.slice(0, 100) }),
      );
      return;
    }
    await this.ledger.advance(transaction.id, 'failed');
    const charge = await this.store.findCharge(chargeId);
    if (charge?.transactionId === transaction.id)
      await this.toActionRequired(chargeId, code, true, now);
  }

  /** `payment_intent.canceled`: the row is closed; an off-session attempt becomes a link. */
  async paymentCanceled(transaction: Transaction, now = new Date()): Promise<void> {
    await this.ledger.advance(transaction.id, 'cancelled');
    const metadata = await this.ledgerRows.metadataOf(transaction.id);
    const chargeId = metadata?.['settlement_charge_id'];
    if (chargeId === undefined || metadata?.['confirm'] === 'client') return;
    const charge = await this.store.findCharge(chargeId);
    if (charge?.transactionId === transaction.id) {
      await this.toActionRequired(chargeId, 'canceled', false, now);
    }
  }

  /**
   * Everything open has closed: the settlement is collected and the payout is
   * scheduled for `payout_due_at`.
   */
  async maybeComplete(settlementId: string, now = new Date()): Promise<void> {
    const completed = await this.store.transaction(async (manager) => {
      const settlement = await this.store.lockSettlement(manager, settlementId);
      if (settlement?.status !== 'collecting') return null;
      const charges = await this.store.lockCharges(manager, settlementId);
      if (charges.some((charge) => isOpenSettlementCharge(charge.status))) return null;
      await this.store.moveSettlement(manager, settlement, 'collected', SYSTEM, 'charges_settled');
      return settlement;
    });
    if (completed === null) return;
    await this.announcer.changed(completed, 'collected');
    await this.scheduler.payout(completed.id, completed.payoutDueAt, now);
  }

  /*
   * ------------------------------------------------- retries, reminders, windows
   */

  /** One open charge the sweep found with something due. */
  async sweepCharge(chargeId: string, now = new Date()): Promise<void> {
    const charge = await this.store.findCharge(chargeId);
    if (charge === null) return;
    const due = (at: Date | null): boolean => at !== null && at.getTime() <= now.getTime();

    if (charge.status === 'action_required' && due(charge.payBy)) {
      await this.recordUnpaid(chargeId, now);
    } else if (charge.status === 'processing' && due(charge.nextRetryAt)) {
      await this.retry(chargeId, 'processing', now);
    } else if (charge.status === 'action_required' && due(charge.nextRetryAt)) {
      await this.retry(chargeId, 'action_required', now);
    } else if (charge.status === 'action_required' && due(charge.nextReminderAt)) {
      await this.remind(chargeId, now);
    }
  }

  /** The payment window closed: the share is recorded unpaid, and its open intent cancelled. */
  private async recordUnpaid(chargeId: string, now: Date): Promise<void> {
    const charge0 = await this.store.findCharge(chargeId);
    if (charge0 === null) return;
    const moved = await this.store.transaction(async (manager) => {
      const settlement = await this.store.lockSettlement(manager, charge0.settlementId);
      const charge = (await this.store.lockCharges(manager, charge0.settlementId)).find(
        (row) => row.id === chargeId,
      );
      if (settlement === null || charge?.status !== 'action_required') return null;
      if (charge.payBy === null || charge.payBy.getTime() > now.getTime()) return null;
      // The token hash stays: a link opened after the window reads "closed", not "not found".
      await this.store.moveCharge(manager, charge, 'unpaid', SYSTEM, 'payment_window_closed', {
        nextRetryAt: null,
        nextReminderAt: null,
      });
      return { settlement, charge };
    });
    if (moved === null) return;
    if (moved.charge.transactionId !== null)
      await this.cancelOpenIntent(moved.charge.transactionId);
    await this.announcer.changed(moved.settlement, 'charge_unpaid', chargeId);
    await this.maybeComplete(moved.settlement.id, now);
  }

  /**
   * Try the saved card again. Skipped while the payer holds an open pay-link
   * intent — charging the card underneath a payer who is paying would be two
   * charges for one share.
   */
  private async retry(
    chargeId: string,
    from: 'processing' | 'action_required',
    now: Date,
  ): Promise<void> {
    const charge0 = await this.store.findCharge(chargeId);
    if (charge0 === null) return;
    const settlement0 = await this.store.findById(charge0.settlementId);
    if (settlement0 === null) return;
    const current =
      charge0.transactionId === null ? null : await this.ledger.findById(charge0.transactionId);
    const engaged =
      current !== null && (current.status === 'pending' || current.status === 'requires_action');
    const max = await this.config.get('settlement.max_attempts', contextOf(settlement0));

    const go = await this.store.transaction(async (manager) => {
      await this.store.lockSettlement(manager, settlement0.id);
      const charge = (await this.store.lockCharges(manager, settlement0.id)).find(
        (row) => row.id === chargeId,
      );
      if (charge?.status !== from || charge.nextRetryAt === null || charge.nextRetryAt > now)
        return false;
      if (from === 'action_required' && (engaged || charge.attempts >= max)) {
        await this.store.patchCharge(manager, charge.id, { nextRetryAt: null });
        return false;
      }
      const patch: ChargePatch = { attempts: charge.attempts + 1, nextRetryAt: null };
      if (from === 'processing') await this.store.patchCharge(manager, charge.id, patch);
      else await this.store.moveCharge(manager, charge, 'processing', SYSTEM, 'retry', patch);
      return true;
    });
    if (go) await this.attemptSavedCard(chargeId, now);
  }

  /** A reminder: a fresh link (the last one stops working) and the hours left. */
  private async remind(chargeId: string, now: Date): Promise<void> {
    const charge0 = await this.store.findCharge(chargeId);
    if (charge0 === null) return;
    const settlement0 = await this.store.findById(charge0.settlementId);
    if (settlement0 === null) return;
    const rules = await this.askRules(settlement0);
    const minted = mintPayToken();
    const moved = await this.store.transaction(async (manager) => {
      const settlement = await this.store.lockSettlement(manager, settlement0.id);
      const charge = (await this.store.lockCharges(manager, settlement0.id)).find(
        (row) => row.id === chargeId,
      );
      if (settlement === null || charge?.status !== 'action_required') return null;
      if (charge.nextReminderAt === null || charge.nextReminderAt > now || charge.askedAt === null)
        return null;
      const sent = charge.remindersSent + 1;
      await this.store.patchCharge(manager, charge.id, {
        remindersSent: sent,
        payTokenHash: minted.hash,
        nextReminderAt: nextReminder(charge.askedAt, charge.payBy, rules.reminderHours, sent),
      });
      return settlement;
    });
    if (moved === null) return;
    const charge = await this.store.findCharge(chargeId);
    if (charge === null) return;
    await this.announcer.paymentDue({
      settlement: moved,
      charge,
      eventTitle: await this.titleOf(moved.eventId),
      token: minted.token,
      declined: false,
      now,
    });
  }

  /*
   * ------------------------------------------------------------ holds, disputes
   */

  /** Put a settlement on hold under the caller's lock. */
  async hold(
    manager: EntityManager,
    settlement: SettlementRow,
    reason: 'dispute' | 'venue_not_payable' | 'venue_booking_not_accepted',
    actor: SettlementActor = SYSTEM,
  ): Promise<boolean> {
    if (settlement.status === 'on_hold' || !canTransitionSettlement(settlement.status, 'on_hold')) {
      return false;
    }
    await this.store.moveSettlement(manager, settlement, 'on_hold', actor, `held_${reason}`, {
      holdReason: reason,
      heldFrom: settlement.status,
    });
    return true;
  }

  /**
   * Release a hold back to where it came from, and re-drive what the hold
   * stopped. Refused while a dispute is open (ADR-009 q2: the dispute decides).
   */
  async releaseHold(
    settlementId: string,
    actor: SettlementActor,
    now = new Date(),
  ): Promise<SettlementRow> {
    const released = await this.store.transaction(async (manager) => {
      const settlement = await this.store.lockSettlement(manager, settlementId);
      if (settlement === null)
        throw new SettlementRejectedError('not_found', 'No such settlement.');
      if (settlement.status !== 'on_hold' || settlement.heldFrom === null) {
        throw new SettlementRejectedError('not_allowed', 'That settlement is not on hold.');
      }
      const charges = await this.store.lockCharges(manager, settlementId);
      if (charges.some((charge) => charge.status === 'disputed')) {
        throw new SettlementRejectedError(
          'disputed',
          'A card dispute is still open on this settlement.',
        );
      }
      const to: SettlementStatus = settlement.heldFrom;
      await this.store.moveSettlement(manager, settlement, to, actor, 'hold_released', {
        holdReason: null,
        heldFrom: null,
      });
      if (actor.type === 'admin' && actor.id !== null) {
        await this.audit.record(
          {
            actorId: actor.id,
            action: 'settlement.release_hold',
            entityType: 'settlement',
            entityId: settlementId,
            before: { status: 'on_hold', holdReason: settlement.holdReason },
            after: { status: to },
          },
          manager,
        );
      }
      return { ...settlement, status: to, holdReason: null, heldFrom: null };
    });
    await this.announcer.changed(released, 'released');
    await this.redrive(released, now);
    return (await this.store.findById(settlementId)) ?? released;
  }

  /** What a released settlement does next, from where it returned to. */
  private async redrive(settlement: SettlementRow, now: Date): Promise<void> {
    if (settlement.status === 'scheduled') await this.chargeDue(settlement.id, null, now);
    else if (settlement.status === 'collecting') await this.maybeComplete(settlement.id, now);
    else if (settlement.status === 'collected') {
      await this.scheduler.payout(settlement.id, settlement.payoutDueAt, now);
    }
  }

  /**
   * A card dispute opened on a settlement charge (ADR-009 q2): the charge is
   * `disputed`, the settlement held if its venue has not been paid yet, and a
   * Trust & Safety case filed on the event whatever else happened.
   */
  async disputeOpened(transactionId: string, disputeId: string): Promise<void> {
    const metadata = await this.ledgerRows.metadataOf(transactionId);
    const chargeId = metadata?.['settlement_charge_id'];
    if (chargeId === undefined) return;
    const charge0 = await this.store.findCharge(chargeId);
    if (charge0 === null) return;
    const decided = await this.store.transaction(async (manager) => {
      const settlement = await this.store.lockSettlement(manager, charge0.settlementId);
      const charge = (await this.store.lockCharges(manager, charge0.settlementId)).find(
        (row) => row.id === chargeId,
      );
      if (settlement === null || charge === undefined) return null;
      if (canTransitionSettlementCharge(charge.status, 'disputed')) {
        await this.store.moveCharge(manager, charge, 'disputed', PROVIDER, 'dispute_opened');
      }
      const held = await this.hold(manager, settlement, 'dispute', PROVIDER);
      return { settlement, held };
    });
    if (decided === null) return;
    if (decided.held) {
      await this.announcer.changed(decided.settlement, 'held');
      this.metrics.recordSettlementPayout('held');
    }
    await this.fileDispute(decided.settlement, chargeId, disputeId);
  }

  /** The dispute closed: won stands the charge again, lost ends it; the hold lifts when none is left. */
  async disputeClosed(transactionId: string, won: boolean, now = new Date()): Promise<void> {
    const metadata = await this.ledgerRows.metadataOf(transactionId);
    const chargeId = metadata?.['settlement_charge_id'];
    if (chargeId === undefined) return;
    const charge0 = await this.store.findCharge(chargeId);
    if (charge0 === null) return;
    const release = await this.store.transaction(async (manager) => {
      const settlement = await this.store.lockSettlement(manager, charge0.settlementId);
      const charges = await this.store.lockCharges(manager, charge0.settlementId);
      const charge = charges.find((row) => row.id === chargeId);
      if (settlement === null || charge?.status !== 'disputed') return false;
      await this.store.moveCharge(
        manager,
        charge,
        won ? 'paid' : 'charged_back',
        PROVIDER,
        won ? 'dispute_won' : 'dispute_lost',
      );
      const stillDisputed = charges.some((row) => row.id !== chargeId && row.status === 'disputed');
      return (
        settlement.status === 'on_hold' && settlement.holdReason === 'dispute' && !stillDisputed
      );
    });
    if (release) await this.releaseHold(charge0.settlementId, PROVIDER, now);
  }

  private async fileDispute(
    settlement: SettlementRow,
    chargeId: string,
    disputeId: string,
  ): Promise<void> {
    if (this.trust === undefined) {
      this.logger.warn(
        `TRUST_DETECTIONS is not available; dispute on settlement ${settlement.id} not filed`,
      );
      return;
    }
    try {
      const reason = await this.config.get('settlement.dispute_report_reason');
      await this.trust.open({
        entityType: 'event',
        entityId: settlement.eventId,
        reason,
        detector: settlement.decidedByRps
          ? 'commerce.rps_loser_dispute'
          : 'commerce.settlement_dispute',
        note:
          `A card dispute (${disputeId}) was opened on a cost-share payment for this event ` +
          `(settlement ${settlement.id}, charge ${chargeId}); the settlement was ${settlement.status}.`,
        evidence: [{ kind: 'text', refId: null, value: `stripe dispute ${disputeId}` }],
      });
    } catch (error) {
      this.logger.error(
        `could not file the dispute on settlement ${settlement.id}: ${messageOf(error)}`,
      );
    }
  }

  /*
   * ----------------------------------------------------------------- the event
   */

  /**
   * The event moved (`event.updated`, `change: schedule`): a charge time or a
   * payout time that depends on the start moves with it. The policy stays the
   * one the settlement opened under.
   */
  async eventRescheduled(eventId: string, now = new Date()): Promise<void> {
    const pre = await this.store.findByEvent(eventId);
    if (pre === null || !['scheduled', 'collecting', 'collected', 'on_hold'].includes(pre.status))
      return;
    const terms = await this.costShare.termsFor(eventId);
    if (terms === undefined) return;
    const endsAt =
      terms.startsAt !== null && terms.durationMin !== null
        ? new Date(terms.startsAt.getTime() + terms.durationMin * 60_000)
        : null;
    const timing = { confirmedAt: pre.confirmedAt, startsAt: terms.startsAt, endsAt };

    const moved = await this.store.transaction(async (manager) => {
      const settlement = await this.store.lockSettlement(manager, pre.id);
      if (settlement === null) return null;
      const chargeDueAt =
        settlement.status === 'scheduled'
          ? settlementChargeDueAt(settlement.chargePolicy, timing)
          : settlement.chargeDueAt;
      const payoutDueAt = settlementPayoutDueAt(timing, chargeDueAt);
      if (
        chargeDueAt.getTime() === settlement.chargeDueAt.getTime() &&
        payoutDueAt.getTime() === settlement.payoutDueAt.getTime()
      ) {
        return null;
      }
      await this.store.patchSettlement(manager, settlement.id, {
        chargeDueAt,
        payoutDueAt,
        eventStartsAt: terms.startsAt,
        eventEndsAt: endsAt,
      });
      return { ...settlement, chargeDueAt, payoutDueAt };
    });
    if (moved === null) return;
    this.logger.log(`settlement ${moved.id} rescheduled with its event`);
    if (moved.status === 'scheduled') await this.scheduler.charge(moved.id, moved.chargeDueAt, now);
    if (moved.status === 'collected') await this.scheduler.payout(moved.id, moved.payoutDueAt, now);
  }

  /*
   * --------------------------------------------------------------------- sweep
   */

  /**
   * The backstop for every job a restart or a Redis blink dropped. Returns how
   * many things it looked at; the processor re-enqueues while a batch is full.
   */
  async sweep(now: Date, limit: number): Promise<number> {
    let touched = 0;
    for (const settlement of await this.store.dueForCharge(now, limit)) {
      touched += 1;
      // oxlint-disable-next-line no-await-in-loop -- one settlement at a time, each under its own lock.
      await this.safely(`charge ${settlement.id}`, () => this.chargeDue(settlement.id, null, now));
    }
    for (const settlement of await this.store.heldForPayee(limit)) {
      // oxlint-disable-next-line no-await-in-loop
      if (!(await this.payeePayable(settlement))) continue;
      touched += 1;
      // oxlint-disable-next-line no-await-in-loop
      await this.safely(`release ${settlement.id}`, () =>
        this.releaseHold(settlement.id, SYSTEM, now),
      );
    }
    for (const charge of await this.store.chargesWithWorkDue(now, limit)) {
      touched += 1;
      // oxlint-disable-next-line no-await-in-loop
      await this.safely(`charge ${charge.id}`, () => this.sweepCharge(charge.id, now));
    }
    for (const id of await this.store.collectingWithoutOpenCharges(limit)) {
      touched += 1;
      // oxlint-disable-next-line no-await-in-loop
      await this.safely(`complete ${id}`, () => this.maybeComplete(id, now));
    }
    return touched;
  }

  /*
   * ----------------------------------------------------------------- internals
   */

  /** Whether the venue holds a payouts-enabled Connect account. */
  async venuePayable(businessId: string | null): Promise<boolean> {
    if (businessId === null) return false;
    const account = await this.connect.accountFor('business', businessId);
    return account !== null && account.payoutsEnabled;
  }

  /**
   * Whether the settlement's payee — its venue, or the organizer of a
   * venueless Meetup (TASK-222) — holds a payouts-enabled Connect account.
   */
  async payeePayable(
    settlement: Pick<SettlementRow, 'venueBusinessId' | 'payeeUserId'>,
  ): Promise<boolean> {
    const payee = settlementPayee(settlement);
    if (payee === null) return false;
    const account = await this.connect.accountFor(payee.ownerType, payee.id);
    return account !== null && account.payoutsEnabled;
  }

  /** The event's title for a message, or `null` — never a failure. */
  async titleOf(eventId: string): Promise<string | null> {
    try {
      return (await this.costShare.termsFor(eventId))?.title ?? null;
    } catch {
      return null;
    }
  }

  /** Cancel an open intent a charge no longer wants, best-effort. */
  async cancelOpenIntent(transactionId: string): Promise<void> {
    const row = await this.ledger.findById(transactionId);
    if (row === null || (row.status !== 'pending' && row.status !== 'requires_action')) return;
    if (row.providerRef !== null) {
      try {
        await this.stripe.cancelPaymentIntent(row.providerRef);
      } catch (error) {
        // Stripe refuses to cancel an intent that already succeeded; its webhook
        // will arrive and `paymentSucceeded` returns the money as stray.
        this.logger.warn(`could not cancel intent ${row.providerRef}: ${messageOf(error)}`);
        return;
      }
    }
    await this.ledger.advance(transactionId, 'cancelled');
  }

  private async askRules(settlement: SettlementRow): Promise<AskRules> {
    const context = contextOf(settlement);
    const [windowHours, reminderHours, retryHours, maxAttempts] = await Promise.all([
      this.config.get('settlement.payment_window_hours', context),
      this.config.get('settlement.payment_reminder_hours', context),
      this.config.get('settlement.retry_schedule_hours', context),
      this.config.get('settlement.max_attempts', context),
    ]);
    return { windowHours, reminderHours, retryHours, maxAttempts };
  }

  private async safely(what: string, work: () => Promise<unknown>): Promise<void> {
    try {
      await work();
    } catch (error) {
      this.logger.error(`settlement sweep: ${what} failed: ${messageOf(error)}`);
    }
  }
}

interface AskRules {
  readonly windowHours: number;
  readonly reminderHours: readonly number[];
  readonly retryHours: readonly number[];
  readonly maxAttempts: number;
}

/**
 * The columns a request to pay sets. The first ask fixes the window; a later
 * ask (a decline after a retry) keeps it, so a payer is never given longer by
 * failing again.
 */
function askPatch(
  charge: Pick<SettlementChargeRow, 'askedAt' | 'payBy' | 'remindersSent'>,
  now: Date,
  rules: AskRules,
  tokenHash: string,
): ChargePatch & { readonly askedAt: Date; readonly payBy: Date } {
  const askedAt = charge.askedAt ?? now;
  const payBy = charge.payBy ?? new Date(askedAt.getTime() + rules.windowHours * HOUR_MS);
  return {
    askedAt,
    payBy,
    payTokenHash: tokenHash,
    nextReminderAt: nextReminder(askedAt, payBy, rules.reminderHours, charge.remindersSent),
  };
}

/** The `sent`-th reminder's instant (0-based), or `null` when none is left before the window closes. */
export function nextReminder(
  askedAt: Date,
  payBy: Date | null,
  reminderHours: readonly number[],
  sent: number,
): Date | null {
  const hours = reminderHours[sent];
  if (hours === undefined) return null;
  const at = new Date(askedAt.getTime() + hours * HOUR_MS);
  return payBy !== null && at.getTime() >= payBy.getTime() ? null : at;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error';
}
