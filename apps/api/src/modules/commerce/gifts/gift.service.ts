/**
 * A gift's life after the checkout (P76 · `HOME-5`, `PAY-3`; PDD §13 "Gifts";
 * ADR-084): paid → a code; a code → redeemed → the business paid; unredeemed →
 * breakage; cancelled or refunded; disputed → held and filed with Trust & Safety.
 *
 * ## Every decision is lock → re-read → ask the rule → write → commit → act
 *
 * The row is locked first (`FOR UPDATE`, by id, transaction or code hash),
 * its status re-read under the lock and put to `canTransitionGift`, and the
 * transition written with its `gift_transitions` row. **Money and messages
 * happen after the commit**: a Stripe call or a notification inside a row
 * lock is a connection held for a network round trip (P60), and a decision
 * that rolled back must have moved nothing.
 *
 * ## Expiry is settled on every touch
 *
 * Reveal, redeem and cancel each settle an overdue gift first, under the same
 * lock, so a code can never be redeemed after its expiry whether or not the
 * sweep has run — the sweep (`gift.jobs.ts`) is bookkeeping for gifts nobody
 * touches. When a touch finds the gift expired, the **settlement commits and
 * the refusal is raised outside the transaction** (P58's rule): a throw
 * inside it would roll the settlement back with it.
 *
 * ## Money after the decision, and what happens when it fails
 *
 * - **Payout** (redemption): a `payout` row is recorded `pending` and cited on
 *   the gift before Stripe is asked; the transfer carries the idempotency key
 *   `gift-payout:<id>`, so a retry — the console's, or a second call — reuses
 *   the row and cannot pay twice. A refused transfer leaves the gift
 *   `redeemed` (the person has their product) with `payout_status = failed`.
 * - **Refund** (cancel, admin, breakage): through `RefundService`, keyed
 *   `gift-refund:<id>`. A refund that fails leaves the gift closed with no
 *   `refund_transaction_id`, which the console shows and can retry.
 */

import { createHash, randomBytes } from 'node:crypto';

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import {
  REDEEM_CODE_BYTES,
  breakageOutcome,
  canTransitionGift,
  formatRedeemCode,
  giftIsExpired,
  giftPayoutFor,
  giftRefundAmount,
  normalizeRedeemCode,
  redeemCodeFromBytes,
  type BreakageOutcome,
  type GiftStatus,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import {
  TRUST_DETECTIONS,
  type TrustDetectionsPort,
} from '../../trust/detections/trust-detections.port.js';
import { ConnectService } from '../connect/connect.service.js';
import { minorUnits } from '../entities/transaction.entity.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { PayeeRecoveryService } from '../recoveries/payee-recovery.service.js';
import { RefundService } from '../refunds/refund.service.js';
import { STRIPE_GATEWAY, type StripeGatewayPort } from '../stripe/stripe.gateway.js';
import { GiftAnnouncer, type GiftChange } from './gift-announcer.js';
import type { GiftRow } from './gift.entity.js';
import { GiftStore, type GiftActor } from './gift.store.js';

const DAY_MS = 86_400_000;

/** Every refusal this module answers, each with the status a client acts on. */
export type GiftRefusal =
  | 'not_found'
  | 'not_priced'
  | 'out_of_stock'
  /** TASK-294: a product sold in variants needs one named. */
  | 'variant_required'
  /** TASK-294: the named variant is not this product's, archived, or not available. */
  | 'variant_unavailable'
  | 'business_not_payable'
  | 'recipient_not_found'
  | 'self_gift'
  | 'limit_reached'
  | 'fee_currency_mismatch'
  | 'unknown_method'
  | 'already_redeemed'
  | 'on_hold'
  | 'expired'
  | 'not_redeemable'
  | 'cancel_not_allowed'
  | 'not_cancellable'
  | 'not_refundable';

export class GiftRejectedError extends Error {
  constructor(
    readonly reason: GiftRefusal,
    message: string,
  ) {
    super(message);
    this.name = 'GiftRejectedError';
  }
}

/** SHA-256 of a canonical code — the only form of it the database holds. */
export function hashRedeemCode(canonical: string): string {
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/** A fresh code from the CSPRNG, canonical (no hyphens). */
export function mintRedeemCode(): string {
  return redeemCodeFromBytes(randomBytes(REDEEM_CODE_BYTES));
}

/** Integer view of the money columns. */
export function termsOf(gift: GiftRow): { price: number; giftFee: number; commission: number } {
  return {
    price: minorUnits(gift.priceAmount) ?? 0,
    giftFee: minorUnits(gift.giftFeeAmount) ?? 0,
    commission: minorUnits(gift.commissionAmount) ?? 0,
  };
}

/** What a settlement decided and still has to carry out after the commit. */
interface Settled {
  readonly gift: GiftRow;
  readonly outcome: BreakageOutcome;
}

type Decision<T> =
  | { readonly ok: T; readonly settled?: Settled | undefined }
  | { readonly refusal: GiftRejectedError; readonly settled?: Settled | undefined };

const SYSTEM: GiftActor = { type: 'system', id: null };
const PROVIDER: GiftActor = { type: 'provider', id: null };

@Injectable()
export class GiftService {
  private readonly logger = new Logger(GiftService.name);

  constructor(
    private readonly store: GiftStore,
    private readonly config: ConfigStore,
    private readonly ledger: LedgerService,
    private readonly refunds: RefundService,
    private readonly connect: ConnectService,
    private readonly announcer: GiftAnnouncer,
    private readonly audit: AuditService,
    @Inject(STRIPE_GATEWAY) private readonly stripe: StripeGatewayPort,
    @Optional() @Inject(TRUST_DETECTIONS) private readonly trust?: TrustDetectionsPort,
    // TASK-340. Optional and last, so a hand-built service offsets nothing.
    @Optional() private readonly recoveries?: PayeeRecoveryService,
  ) {}

  /*
   * ------------------------------------------------------------ payment outcome
   */

  /**
   * The payment arrived: mint a code, activate the gift, tell the recipient.
   * Idempotent — only a `pending` gift is activated, so a redelivered webhook
   * or a checkout that already activated synchronously does nothing.
   */
  async activate(transactionId: string, now = new Date()): Promise<boolean> {
    const code = mintRedeemCode();
    const activated = await this.store.transaction(async (manager) => {
      const gift = await this.store.findByTransactionForUpdate(manager, transactionId);
      if (gift === null || gift.status !== 'pending') return null;
      const days = await this.config.get('gift.expiry_days', contextOf(gift));
      const expiresAt = new Date(now.getTime() + days * DAY_MS);
      await this.store.transition(manager, gift, 'active', PROVIDER, 'payment_succeeded', {
        redeemCodeHash: hashRedeemCode(code),
        codeIssuedAt: now,
        expiresAt,
        activatedAt: now,
      });
      return { gift: { ...gift, status: 'active' as const, expiresAt }, days };
    });
    if (activated === null) return false;
    await this.announcer.received(activated.gift, formatRedeemCode(code), activated.days);
    return true;
  }

  /** The payment failed or was cancelled: nothing was taken, so the gift simply ends. */
  async paymentFailed(transactionId: string, now = new Date()): Promise<boolean> {
    return this.store.transaction(async (manager) => {
      const gift = await this.store.findByTransactionForUpdate(manager, transactionId);
      if (gift === null || gift.status !== 'pending') return false;
      await this.store.transition(manager, gift, 'cancelled', PROVIDER, 'payment_failed', {
        closedAt: now,
      });
      return true;
    });
  }

  /**
   * A gift whose checkout failed before it had a charge to follow — the
   * ledger refused the row — ends here rather than waiting for a webhook that
   * will never come.
   */
  async abandon(giftId: string, now = new Date()): Promise<void> {
    await this.store.transaction(async (manager) => {
      const gift = await this.store.findForUpdate(manager, giftId);
      if (gift?.status !== 'pending') return;
      await this.store.transition(manager, gift, 'cancelled', SYSTEM, 'checkout_failed', {
        closedAt: now,
      });
    });
  }

  /*
   * ------------------------------------------------------------------ recipient
   */

  /**
   * Issue the recipient a fresh code, shown once. The previous code — the one
   * in the email or text — stops working: the database holds one hash.
   */
  async revealCode(
    giftId: string,
    userId: string,
    now = new Date(),
  ): Promise<{ readonly code: string; readonly expiresAt: Date }> {
    const code = mintRedeemCode();
    const decision = await this.store.transaction(
      async (manager): Promise<Decision<{ expiresAt: Date }>> => {
        const gift = await this.store.findForUpdate(manager, giftId);
        if (gift === null || gift.recipientUserId !== userId || !wasSent(gift.status)) {
          return { refusal: notFound() };
        }
        const settled = await this.settleIfExpired(manager, gift, now, SYSTEM);
        if (settled !== null) return { refusal: expired(), settled };
        const refusal = redeemableRefusal(gift.status);
        if (refusal !== null) return { refusal };
        await this.store.patch(manager, gift.id, {
          redeemCodeHash: hashRedeemCode(code),
          codeIssuedAt: now,
        });
        return { ok: { expiresAt: gift.expiresAt ?? now } };
      },
    );
    const { expiresAt } = await this.conclude(decision);
    this.logger.log(`gift ${giftId}: a new code was issued to its recipient`);
    return { code: formatRedeemCode(code), expiresAt };
  }

  /*
   * ------------------------------------------------------------------- business
   */

  /**
   * Redeem a code at a business. A code that is not this business's gift is
   * the same 404 as a code that does not exist — a business cannot probe
   * another's gifts.
   */
  async redeem(args: {
    readonly businessId: string;
    readonly code: string;
    readonly actorId: string;
    readonly now?: Date;
  }): Promise<GiftRow> {
    const now = args.now ?? new Date();
    const canonical = normalizeRedeemCode(args.code);
    if (canonical === null) throw notFound();

    const decision = await this.store.transaction(async (manager): Promise<Decision<GiftRow>> => {
      const gift = await this.store.findByCodeHashForUpdate(manager, hashRedeemCode(canonical));
      if (gift === null || gift.businessId !== args.businessId) return { refusal: notFound() };
      const settled = await this.settleIfExpired(manager, gift, now, SYSTEM);
      if (settled !== null) return { refusal: expired(), settled };
      const refusal = redeemableRefusal(gift.status);
      if (refusal !== null) return { refusal };
      await this.store.transition(
        manager,
        gift,
        'redeemed',
        { type: 'business', id: args.actorId },
        'redeemed',
        { redeemedAt: now, redeemedBy: args.actorId, payoutStatus: 'pending', closedAt: now },
      );
      return { ok: { ...gift, status: 'redeemed', redeemedAt: now, redeemedBy: args.actorId } };
    });
    const gift = await this.conclude(decision);

    await this.payout(gift.id);
    await this.announcer.redeemed(gift, args.actorId);
    return (await this.store.findById(gift.id)) ?? gift;
  }

  /**
   * Pay the business for a redeemed gift: price less commission, by Connect
   * transfer. Safe to call again — see the header. Never throws; the outcome
   * is the gift's `payout_status`.
   */
  async payout(giftId: string): Promise<void> {
    const gift = await this.store.findById(giftId);
    if (gift === null || gift.status !== 'redeemed' || gift.payoutStatus === 'paid') return;
    const terms = termsOf(gift);
    const amount = giftPayoutFor(terms);

    try {
      let transactionId = gift.payoutTransactionId;
      if (transactionId === null) {
        // Gross price, JEIGER's commission as the fee, net = what is transferred:
        // the shape "payout … minus commission" (PDD §13) takes in the ledger,
        // and what attributes the commission to `commission_gift` (MON-5).
        const row = await this.ledger.record({
          type: 'payout',
          payerId: null,
          payeeId: gift.businessId,
          giftId: gift.id,
          amount: terms.price,
          feeAmount: Math.min(terms.commission, terms.price),
          taxAmount: 0,
          currency: gift.currency,
          stream: 'commission_gift',
          surface: 'dashboard',
          region: gift.region,
          provider: 'stripe',
          status: 'pending',
          feeScheduleId: gift.commissionFeeScheduleId,
          metadata: { transfer_amount: String(amount), product_id: gift.productId },
        });
        transactionId = row.id;
        await this.store.transaction((manager) =>
          this.store.patch(manager, gift.id, { payoutTransactionId: row.id }),
        );
      }

      if (amount === 0) {
        // The commission took the whole price: nothing to transfer.
        await this.ledger.advance(transactionId, 'succeeded');
        await this.setPayout(gift.id, 'paid');
        return;
      }

      const account = await this.connect.accountFor('business', gift.businessId);
      if (account === null || !account.payoutsEnabled || !this.stripe.isConfigured()) {
        this.logger.warn(`gift ${gift.id}: the business cannot be paid out now; payout failed`);
        await this.setPayout(gift.id, 'failed');
        return;
      }

      // TASK-340 · what this business still owes for an earlier lost charge is held back
      // from what it is sent now. Decided once per payout, so a retry sends the same.
      const held =
        (await this.recoveries?.deductFor(gift.businessId, gift.currency, amount, transactionId)) ??
        0;
      if (held >= amount) {
        await this.ledger.advance(transactionId, 'succeeded');
        await this.setPayout(gift.id, 'paid');
        return;
      }

      const transfer = await this.stripe.createTransfer({
        destination: account.stripeAccountId,
        amount: amount - held,
        currency: gift.currency,
        transferGroup: `gift:${gift.id}`,
        idempotencyKey: `gift-payout:${gift.id}`,
        metadata: { jeiger_gift_id: gift.id, jeiger_transaction_id: transactionId },
      });
      await this.ledger.advance(transactionId, 'succeeded', transfer.id);
      await this.setPayout(gift.id, 'paid');
    } catch (error) {
      this.logger.error(
        `gift ${gift.id}: the payout failed and can be retried: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      await this.setPayout(gift.id, 'failed').catch(() => undefined);
    }
  }

  /** The console's "retry payout". Audited: it moves money on an administrator's word. */
  async retryPayout(giftId: string, adminId: string): Promise<GiftRow> {
    const gift = await this.store.findById(giftId);
    if (gift === null) throw notFound();
    if (gift.status !== 'redeemed' || gift.payoutStatus === 'paid') {
      throw new GiftRejectedError('not_refundable', 'That gift has no payout to retry.');
    }
    await this.payout(giftId);
    const after = (await this.store.findById(giftId)) ?? gift;
    await this.audit.record({
      actorId: adminId,
      action: 'gift.payout_retry',
      entityType: 'gift',
      entityId: giftId,
      before: { payoutStatus: gift.payoutStatus },
      after: { payoutStatus: after.payoutStatus, payoutTransactionId: after.payoutTransactionId },
    });
    return after;
  }

  /*
   * ------------------------------------------------------------ sender / admin
   */

  /** `HOME-5` "refund policy": the sender cancels an unredeemed gift. */
  async cancelBySender(giftId: string, senderId: string, now = new Date()): Promise<GiftRow> {
    const existing = await this.store.findById(giftId);
    if (existing === null || existing.senderId !== senderId) throw notFound();
    const rules = await this.config.get('gift.refund_rules', contextOf(existing));
    if (!rules.senderMayCancel) {
      throw new GiftRejectedError('cancel_not_allowed', 'Gifts cannot be cancelled here.');
    }

    const decision = await this.store.transaction(async (manager): Promise<Decision<GiftRow>> => {
      const gift = await this.store.findForUpdate(manager, giftId);
      if (gift === null || gift.senderId !== senderId) return { refusal: notFound() };
      const settled = await this.settleIfExpired(manager, gift, now, SYSTEM);
      if (settled !== null) return { refusal: expired(), settled };
      if (gift.status !== 'active') {
        return {
          refusal: new GiftRejectedError(
            'not_cancellable',
            `A gift that is ${gift.status} cannot be cancelled.`,
          ),
        };
      }
      await this.store.transition(
        manager,
        gift,
        'refunded',
        { type: 'user', id: senderId },
        'sender_cancelled',
        { closedAt: now },
      );
      return { ok: { ...gift, status: 'refunded' } };
    });
    const gift = await this.conclude(decision);

    await this.refundMoney(gift, giftRefundAmount(termsOf(gift), rules.refundGiftFee), null);
    await this.announcer.changed(gift, 'cancelled', { type: 'user', id: senderId });
    return (await this.store.findById(gift.id)) ?? gift;
  }

  /**
   * The finance console's refund: an active gift is closed and refunded in
   * full; a closed gift whose refund never went through is retried.
   */
  async refundByAdmin(giftId: string, adminId: string, now = new Date()): Promise<GiftRow> {
    const decision = await this.store.transaction(
      async (manager): Promise<Decision<{ gift: GiftRow; closedNow: boolean }>> => {
        const gift = await this.store.findForUpdate(manager, giftId);
        if (gift === null) return { refusal: notFound() };
        const settled = await this.settleIfExpired(manager, gift, now, SYSTEM);
        if (settled !== null) return { ok: { gift: settled.gift, closedNow: false }, settled };
        if (gift.status === 'active') {
          await this.store.transition(
            manager,
            gift,
            'refunded',
            { type: 'admin', id: adminId },
            'admin_refund',
            { closedAt: now },
          );
          // In the decision's own transaction (CLAUDE.md: every admin mutation).
          await this.audit.record(
            {
              actorId: adminId,
              action: 'gift.refund',
              entityType: 'gift',
              entityId: gift.id,
              before: { status: gift.status },
              after: { status: 'refunded' },
            },
            manager,
          );
          return { ok: { gift: { ...gift, status: 'refunded' }, closedNow: true } };
        }
        if (awaitsRefund(gift)) return { ok: { gift, closedNow: false } };
        return {
          refusal: new GiftRejectedError(
            'not_refundable',
            `A gift that is ${gift.status} cannot be refunded here.`,
          ),
        };
      },
    );
    const { gift: decided, closedNow } = await this.conclude(decision);
    // Re-read: a settlement carried out above may already have issued the refund.
    const gift = (await this.store.findById(decided.id)) ?? decided;

    if (closedNow || awaitsRefund(gift)) {
      await this.refundMoney(gift, giftRefundAmount(termsOf(gift), true), adminId);
    }
    if (closedNow) await this.announcer.changed(gift, 'refunded', { type: 'admin', id: adminId });
    return (await this.store.findById(gift.id)) ?? gift;
  }

  /*
   * -------------------------------------------------------------------- expiry
   */

  /** The sweep: settle up to `limit` overdue gifts. Returns how many it settled. */
  async settleDue(now: Date, limit: number): Promise<number> {
    const ids = await this.store.dueForExpiry(now, limit);
    let settledCount = 0;
    for (const id of ids) {
      // oxlint-disable-next-line no-await-in-loop -- one gift at a time, each under its own lock.
      const settled = await this.store.transaction(async (manager) => {
        const gift = await this.store.findForUpdate(manager, id);
        return gift === null ? null : this.settleIfExpired(manager, gift, now, SYSTEM);
      });
      if (settled !== null) {
        settledCount += 1;
        // oxlint-disable-next-line no-await-in-loop
        await this.carryOut(settled);
      }
    }
    return settledCount;
  }

  /*
   * ------------------------------------------------------------------ disputes
   */

  /**
   * A card dispute opened on a gift's charge: an unredeemed gift is held, so
   * nobody can redeem goods the platform may not be paid for, and the gift is
   * filed with Trust & Safety whatever its status.
   */
  async disputeOpened(transactionId: string, disputeId: string): Promise<void> {
    const held = await this.store.transaction(async (manager) => {
      const gift = await this.store.findByTransactionForUpdate(manager, transactionId);
      if (gift === null) return null;
      if (canTransitionGift(gift.status, 'disputed')) {
        await this.store.transition(manager, gift, 'disputed', PROVIDER, 'dispute_opened');
      }
      return gift;
    });
    if (held === null) return;
    if (held.status === 'active') await this.announcer.changed(held, 'disputed', SYSTEM_ACTOR);
    await this.fileDispute(held, disputeId);
  }

  /** The dispute closed: won reinstates a held gift, lost ends it. */
  async disputeClosed(transactionId: string, won: boolean): Promise<void> {
    const to: GiftStatus = won ? 'active' : 'charged_back';
    const moved = await this.store.transaction(async (manager) => {
      const gift = await this.store.findByTransactionForUpdate(manager, transactionId);
      if (gift?.status !== 'disputed') return null;
      await this.store.transition(
        manager,
        gift,
        to,
        PROVIDER,
        won ? 'dispute_won' : 'dispute_lost',
        won ? {} : { closedAt: new Date() },
      );
      return gift;
    });
    if (moved !== null) {
      await this.announcer.changed(moved, won ? 'reinstated' : 'charged_back', SYSTEM_ACTOR);
    }
  }

  /*
   * ----------------------------------------------------------------- internals
   */

  /**
   * Expire an overdue active gift under the caller's lock and say what breakage
   * decided; `null` when the gift is not an overdue active gift.
   */
  private async settleIfExpired(
    manager: EntityManager,
    gift: GiftRow,
    now: Date,
    actor: GiftActor,
  ): Promise<Settled | null> {
    if (gift.status !== 'active' || !giftIsExpired(gift.expiresAt, now)) return null;
    const context = contextOf(gift);
    const [policy, rules] = await Promise.all([
      this.config.get('gift.breakage_policy', context),
      this.config.get('gift.refund_rules', context),
    ]);
    const outcome = breakageOutcome(policy, termsOf(gift), rules.refundGiftFee);
    await this.store.transition(manager, gift, 'expired', actor, `breakage_${outcome.kind}`, {
      closedAt: now,
      breakageAmount: outcome.kind === 'retain' ? outcome.amount : 0,
    });
    return { gift: { ...gift, status: 'expired' }, outcome };
  }

  /** What a settlement leaves to do once its transaction has committed. */
  private async carryOut(settled: Settled): Promise<void> {
    if (settled.outcome.kind === 'refund') {
      await this.refundMoney(settled.gift, settled.outcome.amount, null);
    }
    await this.announcer.changed(settled.gift, 'expired', SYSTEM_ACTOR);
  }

  /** Commit is done: carry out any settlement, then answer or refuse. */
  private async conclude<T>(decision: Decision<T>): Promise<T> {
    if (decision.settled !== undefined) await this.carryOut(decision.settled);
    if ('refusal' in decision) throw decision.refusal;
    return decision.ok;
  }

  private async refundMoney(gift: GiftRow, amount: number, actorId: string | null): Promise<void> {
    if (gift.transactionId === null || amount <= 0) return;
    try {
      const refund = await this.refunds.refund({
        transactionId: gift.transactionId,
        actorId,
        amount,
        reason: 'requested_by_customer',
        surface: actorId === null ? 'system' : 'admin',
        idempotencyKey: `gift-refund:${gift.id}`,
        enforceWindow: false,
      });
      await this.store.transaction((manager) =>
        this.store.patch(manager, gift.id, { refundTransactionId: refund.id }),
      );
    } catch (error) {
      this.logger.error(
        `gift ${gift.id}: the refund was not issued and can be retried from the console: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  private async setPayout(giftId: string, status: 'paid' | 'failed'): Promise<void> {
    await this.store.transaction((manager) =>
      this.store.patch(manager, giftId, { payoutStatus: status }),
    );
  }

  private async fileDispute(gift: GiftRow, disputeId: string): Promise<void> {
    if (this.trust === undefined) {
      this.logger.warn(`TRUST_DETECTIONS is not available; dispute on gift ${gift.id} not filed`);
      return;
    }
    try {
      const reason = await this.config.get('gift.dispute_report_reason');
      await this.trust.open({
        entityType: 'gift',
        entityId: gift.id,
        reason,
        detector: 'commerce.gift_dispute',
        note: `A card dispute (${disputeId}) was opened on the payment for this gift while it was ${gift.status}.`,
        evidence: [{ kind: 'text', refId: null, value: `stripe dispute ${disputeId}` }],
      });
    } catch (error) {
      this.logger.error(
        `could not file the dispute on gift ${gift.id} with Trust & Safety: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}

const SYSTEM_ACTOR: { readonly type: 'system'; readonly id: null } = { type: 'system', id: null };

/** The region a gift's rules resolve for: where it was bought. */
function contextOf(gift: Pick<GiftRow, 'region'>): { region?: string } {
  return gift.region === null ? {} : { region: gift.region };
}

/** A gift the recipient was ever told about. */
function wasSent(status: GiftStatus): boolean {
  return status !== 'pending' && status !== 'cancelled';
}

/** Why an unexpired gift cannot be redeemed (or have a code issued), or `null`. */
function redeemableRefusal(status: GiftStatus): GiftRejectedError | null {
  if (status === 'active') return null;
  if (status === 'redeemed') {
    return new GiftRejectedError('already_redeemed', 'That gift has already been redeemed.');
  }
  if (status === 'disputed') {
    return new GiftRejectedError('on_hold', 'That gift is on hold while a payment is reviewed.');
  }
  if (status === 'expired') return expired();
  return new GiftRejectedError('not_redeemable', 'That gift can no longer be redeemed.');
}

/** A closed gift whose policy owed the sender a refund that was never issued. */
function awaitsRefund(gift: GiftRow): boolean {
  if (gift.refundTransactionId !== null || gift.transactionId === null) return false;
  if (gift.status === 'refunded') return true;
  return gift.status === 'expired' && (minorUnits(gift.breakageAmount) ?? 0) === 0;
}

function notFound(): GiftRejectedError {
  return new GiftRejectedError('not_found', 'No such gift.');
}

function expired(): GiftRejectedError {
  return new GiftRejectedError('expired', 'That gift has expired.');
}

export type { GiftChange };
