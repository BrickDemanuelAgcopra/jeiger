/**
 * The money of a merchant voucher (TASK-338 · `PAY-4`): the buyer's payment,
 * the merchant's payout per redemption, and the refund of unredeemed paid
 * value. `ReservationFeeBillingService`'s shape, with an on-session checkout.
 *
 * - **Checkout** creates a PaymentIntent the buyer confirms in the browser.
 *   The row names no payee: the platform holds the money until value is
 *   redeemed, and the fee on the row is the platform's whole share.
 * - **Settle** reads the intent when somebody asks about a pending voucher, so
 *   no webhook wiring is needed for it to become active.
 * - **Pay out** transfers one redemption's paid part less its fee, keyed by the
 *   redemption, so a retry reuses the transfer.
 * - **Refund** goes through `RefundService` (Stripe first), keyed by the
 *   voucher and the amount.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';

import {
  PlatformChargeRejectedError,
  PlatformChargeService,
  type PlatformChargeKind,
  type PlatformCheckoutResult,
} from '../ad-billing/platform-charge.service.js';
import { BillingService } from '../billing/billing.service.js';
import { PAYOUT_ACCOUNTS, type PayoutAccountsPort } from '../connect/payout-accounts.port.js';
import { LedgerReversalTooLargeError } from '../ledger/ledger.port.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { PayeeRecoveryService } from '../recoveries/payee-recovery.service.js';
import { RefundRejectedError, RefundService } from '../refunds/refund.service.js';
import { STRIPE_GATEWAY, type StripeGatewayPort } from '../stripe/stripe.gateway.js';

export const VOUCHER_TRANSACTION_TYPE = 'voucher';
export const VOUCHER_STREAM = 'voucher_fee';

const VOUCHER: PlatformChargeKind = {
  type: VOUCHER_TRANSACTION_TYPE,
  stream: VOUCHER_STREAM,
  ledgerReferenceKey: 'voucher_id',
  intentReferenceKey: 'jeiger_voucher_id',
  label: 'voucher',
};

export class VoucherBillingError extends Error {
  constructor(
    readonly reason: 'payments_unavailable' | 'refund_failed',
    message: string,
  ) {
    super(message);
    this.name = 'VoucherBillingError';
  }
}

export interface VoucherPayoutRequest {
  readonly redemptionId: string;
  readonly voucherId: string;
  readonly businessId: string;
  /** The paid value redeemed. */
  readonly amount: number;
  readonly feeAmount: number;
  readonly currency: string;
  readonly region: string | null;
  readonly feeScheduleId: string | null;
  readonly payoutTransactionId: string | null;
}

@Injectable()
export class VoucherBillingService {
  private readonly logger = new Logger(VoucherBillingService.name);
  private readonly charges: PlatformChargeService;

  constructor(
    billing: BillingService,
    private readonly ledger: LedgerService,
    private readonly refunds: RefundService,
    @Inject(STRIPE_GATEWAY) private readonly stripe: StripeGatewayPort,
    @Inject(PAYOUT_ACCOUNTS) private readonly accounts: PayoutAccountsPort,
    // TASK-340. Optional and last, so a hand-built service offsets nothing.
    @Optional() private readonly recoveries?: PayeeRecoveryService,
  ) {
    this.charges = new PlatformChargeService(billing, ledger, stripe);
  }

  /** Whether the business can be paid at all. A voucher is not sold for one that cannot. */
  async payable(businessId: string): Promise<boolean> {
    return (await this.accounts.payableAccount('business', businessId)) !== null;
  }

  async checkout(request: {
    readonly voucherId: string;
    readonly payerUserId: string;
    readonly businessId: string;
    readonly amount: number;
    readonly currency: string;
    readonly region: string | null;
    readonly feeAmount: number;
    readonly feeScheduleId: string | null;
    readonly idempotencyKey: string | undefined;
  }): Promise<PlatformCheckoutResult> {
    try {
      return await this.charges.checkout(VOUCHER, {
        payerUserId: request.payerUserId,
        businessId: request.businessId,
        amount: request.amount,
        currency: request.currency,
        region: request.region,
        reference: request.voucherId,
        ...(request.idempotencyKey === undefined ? {} : { idempotencyKey: request.idempotencyKey }),
        // The merchant is paid by `payOut` as value is redeemed, so the charge names no payee.
        payee: {
          userId: null,
          feeAmount: request.feeAmount,
          feeScheduleId: request.feeScheduleId,
        },
        surface: 'checkout',
      });
    } catch (error) {
      if (error instanceof PlatformChargeRejectedError) {
        throw new VoucherBillingError('payments_unavailable', error.message);
      }
      // A provider fault: nothing was charged, and the caller cancels the voucher.
      this.logger.warn(
        `voucher ${request.voucherId}: checkout could not be started: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      throw new VoucherBillingError('payments_unavailable', 'Payment could not be started.');
    }
  }

  /** Where a voucher's payment stands now, asking the provider when the ledger does not know yet. */
  async settle(transactionId: string): Promise<'succeeded' | 'pending' | 'failed'> {
    const row = await this.ledger.findById(transactionId);
    if (row === null || row.type !== VOUCHER_TRANSACTION_TYPE) return 'failed';
    if (row.status === 'succeeded') return 'succeeded';
    if (row.status !== 'pending' && row.status !== 'requires_action') return 'failed';
    if (row.providerRef === null || !this.stripe.isConfigured()) return 'pending';
    const intent = await this.stripe.retrievePaymentIntent(row.providerRef);
    if (intent.status === 'succeeded') {
      await this.ledger.advance(row.id, 'succeeded');
      return 'succeeded';
    }
    if (intent.status === 'canceled') {
      await this.ledger.advance(row.id, 'failed');
      return 'failed';
    }
    // `requires_payment_method` stays pending: the buyer may still enter a card on this intent.
    return 'pending';
  }

  /** Pay the business for one redemption. Never throws; `paid: false` is retried. */
  async payOut(
    request: VoucherPayoutRequest,
  ): Promise<{ readonly payoutTransactionId: string | null; readonly paid: boolean }> {
    let transactionId = request.payoutTransactionId;
    try {
      const fee = Math.min(request.feeAmount, request.amount);
      const net = request.amount - fee;
      if (transactionId === null) {
        const row = await this.ledger.record({
          type: 'payout',
          payerId: null,
          payeeId: request.businessId,
          amount: request.amount,
          feeAmount: fee,
          taxAmount: 0,
          currency: request.currency,
          stream: VOUCHER_STREAM,
          surface: 'dashboard',
          region: request.region,
          provider: 'stripe',
          status: 'pending',
          ...(request.feeScheduleId === null ? {} : { feeScheduleId: request.feeScheduleId }),
          metadata: {
            kind: 'voucher_payout',
            voucher_id: request.voucherId,
            voucher_redemption_id: request.redemptionId,
            transfer_amount: String(net),
          },
        });
        transactionId = row.id;
      }
      if (net === 0) {
        await this.ledger.advance(transactionId, 'succeeded');
        return { payoutTransactionId: transactionId, paid: true };
      }
      const account = await this.accounts.payableAccount('business', request.businessId);
      if (account === null || !this.stripe.isConfigured()) {
        this.logger.warn(
          `voucher redemption ${request.redemptionId}: the business cannot be paid out now; it can be retried`,
        );
        return { payoutTransactionId: transactionId, paid: false };
      }
      // TASK-340 · a debt from an earlier lost charge is held back, once per payout.
      const held =
        (await this.recoveries?.deductFor(
          request.businessId,
          request.currency,
          net,
          transactionId,
        )) ?? 0;
      if (held >= net) {
        await this.ledger.advance(transactionId, 'succeeded');
        return { payoutTransactionId: transactionId, paid: true };
      }
      const transfer = await this.stripe.createTransfer({
        destination: account.stripeAccountId,
        amount: net - held,
        currency: request.currency,
        transferGroup: `voucher:${request.voucherId}`,
        idempotencyKey: `voucher-payout:${request.redemptionId}`,
        metadata: {
          jeiger_voucher_id: request.voucherId,
          jeiger_transaction_id: transactionId,
        },
      });
      await this.ledger.advance(transactionId, 'succeeded', transfer.id);
      return { payoutTransactionId: transactionId, paid: true };
    } catch (error) {
      this.logger.error(
        `voucher redemption ${request.redemptionId}: the payout failed and can be retried: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return { payoutTransactionId: transactionId, paid: false };
    }
  }

  /** Give back unredeemed paid value. Keyed by voucher and amount, so a retry is the same refund. */
  async refund(request: {
    readonly voucherId: string;
    readonly transactionId: string;
    readonly amount: number;
    readonly actorId: string | null;
    readonly region: string | null;
  }): Promise<string> {
    try {
      const reversal = await this.refunds.refund({
        transactionId: request.transactionId,
        actorId: request.actorId,
        amount: request.amount,
        reason: 'requested_by_customer',
        surface: 'checkout',
        idempotencyKey: `voucher-refund:${request.voucherId}:${String(request.amount)}`,
        enforceWindow: false,
        ...(request.region === null ? {} : { region: request.region }),
        metadata: { jeiger_voucher_id: request.voucherId },
      });
      return reversal.id;
    } catch (error) {
      if (error instanceof RefundRejectedError || error instanceof LedgerReversalTooLargeError) {
        throw new VoucherBillingError('refund_failed', error.message);
      }
      throw error;
    }
  }
}
