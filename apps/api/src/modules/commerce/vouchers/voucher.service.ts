/**
 * Buying, redeeming and refunding a merchant voucher (TASK-338 · `PAY-4`,
 * PRD §12 q1517).
 *
 * **Each decision commits before money moves.** Lock the row, re-read, judge
 * with the pure contracts function, write, commit — and only then start the
 * payment, the transfer or the refund, each keyed by what it pays for, so a
 * retry reuses what was recorded:
 *
 * - **Buy.** The sale is refused before anything is written unless vouchers
 *   are open, the offer is on sale, the business can be paid and a fee row
 *   prices it. The terms and the fee are copied onto the voucher. The cap is
 *   counted under the offer's lock and given back if the payment cannot start.
 * - **Activate.** A pending voucher becomes active when its payment is read as
 *   succeeded (`confirm`, or any later read of it); a failed one is cancelled
 *   and its place under the cap given back.
 * - **Redeem.** At the counter, by code, for an amount. The split into paid
 *   and promotional value, the fee and the payout are `splitVoucherRedemption`'s.
 *   The transfer goes out after the commit; a failed one is retried by the
 *   next redemption or by an administrator.
 * - **Refund.** Only unredeemed paid value. The voucher is closed first, then
 *   the money goes back; a refund that did not go through is retried with the
 *   same key.
 *
 * A code is a random value, stored only as its hash, shown to the buyer on
 * request and rotated each time it is shown (the gift rule).
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  formatRedeemCode,
  normalizeRedeemCode,
  splitVoucherRedemption,
  voucherBalance,
  voucherOfferOnSale,
  voucherRefundableMinor,
  type Voucher,
  type VoucherAtCounter,
  type VoucherOnSale,
  type VoucherPurchase,
  type VoucherRedemption,
  type VoucherRefusal,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { FEE_ENGINE, type FeeEnginePort } from '../../monetization/fees/fee.port.js';
import { hashRedeemCode, mintRedeemCode } from '../gifts/gift.service.js';
import { VoucherBillingError, VoucherBillingService } from './voucher-billing.service.js';
import { VoucherOfferService, toOffer } from './voucher-offer.service.js';
import { VoucherOfferStore, type VoucherOfferRow } from './voucher-offer.store.js';
import { VoucherStore, type VoucherRow } from './voucher.store.js';

export class VoucherRefusedError extends Error {
  constructor(
    readonly reason: VoucherRefusal,
    message: string,
  ) {
    super(message);
    this.name = 'VoucherRefusedError';
  }
}

const MESSAGES: Readonly<Record<VoucherRefusal, string>> = {
  not_found: 'There is no such voucher.',
  not_open: 'Vouchers are not available yet.',
  not_on_sale: 'That offer is not on sale.',
  sold_out: 'That offer has sold out.',
  not_payable: 'This business cannot be paid yet, so its vouchers are not on sale.',
  not_priced: 'Vouchers are not priced here yet.',
  payments_unavailable: 'Payment could not be started. Nothing was charged.',
  payment_failed: 'The payment did not go through. Nothing was charged.',
  payment_pending: 'The payment has not finished yet.',
  not_active: 'That voucher cannot be redeemed.',
  nothing_left: 'That voucher has nothing left on it.',
  over_balance: 'That is more than the voucher has left.',
  nothing_to_refund: 'There is nothing on that voucher to refund.',
  refund_failed: 'The refund could not be made. It can be tried again.',
};

const refused = (reason: VoucherRefusal): VoucherRefusedError =>
  new VoucherRefusedError(reason, MESSAGES[reason]);

@Injectable()
export class VoucherService {
  private readonly logger = new Logger(VoucherService.name);

  constructor(
    private readonly store: VoucherStore,
    private readonly offers: VoucherOfferStore,
    private readonly offerService: VoucherOfferService,
    private readonly billing: VoucherBillingService,
    private readonly audit: AuditService,
    @Inject(FEE_ENGINE) private readonly fees: FeeEnginePort,
  ) {}

  /* ------------------------------------------------------------- on sale */

  /** What a visitor may buy from this business now. Empty while vouchers are closed. */
  async onSale(businessId: string, now = new Date()): Promise<VoucherOnSale[]> {
    if ((await this.offerService.rules()) === null) return [];
    const rows = await this.store.onSale(businessId);
    return rows.flatMap((row) => {
      const offer = toOffer(row);
      if (!voucherOfferOnSale(offer, now)) return [];
      return [
        {
          offerId: offer.id,
          businessId: offer.businessId,
          kind: offer.kind,
          title: offer.title,
          finePrint: offer.finePrint,
          paidMinor: offer.paidMinor,
          faceMinor: offer.faceMinor,
          currency: offer.currency,
          promoEndsAt: offer.promoEndsAt,
          remaining: offer.quantityCap === null ? null : offer.quantityCap - offer.soldCount,
        },
      ];
    });
  }

  /* ----------------------------------------------------------------- buy */

  async buy(
    offerId: string,
    buyerUserId: string,
    context: { readonly region: string | null; readonly idempotencyKey: string | undefined },
    now = new Date(),
  ): Promise<VoucherPurchase> {
    if ((await this.offerService.rules()) === null) throw refused('not_open');
    const seen = await this.offers.find(offerId);
    if (seen === null || !voucherOfferOnSale(toOffer(seen), now)) throw this.notOnSale(seen);
    // Before the lock, and before anything is written: money for a payee who cannot be paid has no owner.
    if (!(await this.billing.payable(seen.businessId))) throw refused('not_payable');
    const price = await this.price(Number(seen.paidMinor), seen.currency, context.region);

    const voucherId = await this.store.transaction(async (manager) => {
      const offer = await this.offers.findForUpdate(manager, offerId);
      if (offer === null || !voucherOfferOnSale(toOffer(offer), now)) throw this.notOnSale(offer);
      await this.store.countSale(manager, offerId, 1);
      return this.store.insertPending(manager, offer, {
        buyerUserId,
        feeMinor: price.feeMinor,
        feeScheduleId: price.feeScheduleId,
        region: context.region,
      });
    });

    try {
      const checkout = await this.billing.checkout({
        voucherId,
        payerUserId: buyerUserId,
        businessId: seen.businessId,
        amount: Number(seen.paidMinor),
        currency: seen.currency,
        region: context.region,
        feeAmount: price.feeMinor,
        feeScheduleId: price.feeScheduleId,
        idempotencyKey: context.idempotencyKey,
      });
      await this.store.attachTransaction(voucherId, checkout.transactionId);
      if (checkout.status === 'succeeded') await this.activate(voucherId);
      if (checkout.status === 'cancelled') {
        await this.cancel(voucherId);
        throw refused('payment_failed');
      }
      return { voucherId, status: checkout.status, clientSecret: checkout.clientSecret };
    } catch (error) {
      if (error instanceof VoucherRefusedError) throw error;
      // Nothing was charged: the voucher is cancelled and its place under the cap given back.
      await this.cancel(voucherId);
      if (error instanceof VoucherBillingError) throw refused('payments_unavailable');
      throw error;
    }
  }

  /** The buyer's "I have paid": read the payment, and make the voucher what it says. */
  async confirm(voucherId: string, buyerUserId: string, now = new Date()): Promise<Voucher> {
    const row = await this.ownedBy(voucherId, buyerUserId);
    return toVoucher(await this.settled(row), now);
  }

  async mine(buyerUserId: string, now = new Date()): Promise<Voucher[]> {
    const rows = await this.store.listForBuyer(buyerUserId);
    // A voucher still pending is asked about once more here, so a closed tab does not strand it.
    const settled = await Promise.all(
      rows.map((row) =>
        row.status === 'pending' ? this.settled(row).catch(() => row) : Promise.resolve(row),
      ),
    );
    return settled.filter((row) => row.status !== 'cancelled').map((row) => toVoucher(row, now));
  }

  /** Show the buyer a code for the counter. Each call makes a new one; the old one stops working. */
  async revealCode(voucherId: string, buyerUserId: string, now = new Date()): Promise<string> {
    await this.ownedBy(voucherId, buyerUserId);
    const code = mintRedeemCode();
    await this.store.transaction(async (manager) => {
      const row = await this.store.findForUpdate(manager, voucherId);
      if (row === null || row.buyerUserId !== buyerUserId) throw refused('not_found');
      if (row.status !== 'active') throw refused('not_active');
      if (voucherBalance(valueOf(row), now).redeemableMinor === 0) throw refused('nothing_left');
      await this.store.setCodeHash(manager, voucherId, hashRedeemCode(code));
    });
    return formatRedeemCode(code);
  }

  /* --------------------------------------------------------- the counter */

  /** What a code is worth here, before anything is redeemed. */
  async check(businessId: string, code: string, now = new Date()): Promise<VoucherAtCounter> {
    const canonical = normalizeRedeemCode(code);
    const row =
      canonical === null
        ? null
        : await this.store.findByCode(null, businessId, hashRedeemCode(canonical));
    if (row === null) throw refused('not_found');
    return atCounter(row, now);
  }

  async redeem(
    businessId: string,
    code: string,
    amountMinor: number,
    staffId: string,
    now = new Date(),
  ): Promise<VoucherRedemption> {
    const canonical = normalizeRedeemCode(code);
    if (canonical === null) throw refused('not_found');
    const hash = hashRedeemCode(canonical);

    const done = await this.store.transaction(async (manager) => {
      // A code for another business finds nothing: the same answer as no such code.
      const row = await this.store.findByCode(manager, businessId, hash);
      if (row === null) return 'not_found' as const;
      const split = splitVoucherRedemption(
        {
          ...valueOf(row),
          status: row.status,
          feeMinor: Number(row.feeMinor),
          feeTakenMinor: Number(row.feeTakenMinor),
        },
        amountMinor,
        now,
      );
      if (typeof split === 'string') return split;
      const redemptionId = await this.store.applyRedemption(manager, row, split, staffId);
      return { row, split, redemptionId };
    });
    // Refusals are raised after the transaction, so nothing is rolled back by them.
    if (typeof done === 'string') throw refused(done);

    const { row, split, redemptionId } = done;
    let paidOut = split.fromPaidMinor === 0;
    if (!paidOut) {
      const payout = await this.billing.payOut({
        redemptionId,
        voucherId: row.id,
        businessId,
        amount: split.fromPaidMinor,
        feeAmount: split.feeMinor,
        currency: row.currency,
        region: row.region,
        feeScheduleId: row.feeScheduleId,
        payoutTransactionId: null,
      });
      await this.store.markPayout(redemptionId, payout.payoutTransactionId, payout.paid);
      paidOut = payout.paid;
    }
    const after = (await this.store.find(row.id)) ?? row;
    return {
      redemptionId,
      amountMinor,
      fromPaidMinor: split.fromPaidMinor,
      fromPromoMinor: split.fromPromoMinor,
      payoutMinor: split.payoutMinor,
      paidOut,
      voucher: atCounter(after, now),
    };
  }

  /* ---------------------------------------------------------- the admin */

  /** Send the transfers of a voucher's redemptions that did not go out. Answers how many did now. */
  async retryPayouts(voucherId: string): Promise<number> {
    const row = await this.store.find(voucherId);
    if (row === null) throw refused('not_found');
    let paid = 0;
    for (const redemption of await this.store.unpaidRedemptions(voucherId)) {
      // Sequential: each is its own transfer, and a provider that is down fails the first.
      // eslint-disable-next-line no-await-in-loop
      const payout = await this.billing.payOut({
        redemptionId: redemption.id,
        voucherId,
        businessId: row.businessId,
        amount: Number(redemption.fromPaidMinor),
        feeAmount: Number(redemption.feeMinor),
        currency: row.currency,
        region: row.region,
        feeScheduleId: row.feeScheduleId,
        payoutTransactionId: redemption.payoutTransactionId,
      });
      // eslint-disable-next-line no-await-in-loop
      await this.store.markPayout(redemption.id, payout.payoutTransactionId, payout.paid);
      if (payout.paid) paid += 1;
    }
    return paid;
  }

  /**
   * Refund what is unredeemed of the paid value, as an administrator. The
   * voucher is closed and the decision audited first; the money goes back
   * after. Called again on a voucher already closed whose refund did not go
   * through, it retries that refund and decides nothing new.
   */
  async refund(voucherId: string, adminId: string, now = new Date()): Promise<Voucher> {
    const decided = await this.store.transaction(async (manager) => {
      const row = await this.store.findForUpdate(manager, voucherId);
      if (row === null) return 'not_found' as const;
      if (row.status === 'refunded' && row.refundTransactionId === null) {
        return { row, amount: Number(row.refundedMinor) };
      }
      const amount = voucherRefundableMinor({ ...valueOf(row), status: row.status });
      if (amount === 0) return 'nothing_to_refund' as const;
      await this.store.applyRefund(manager, voucherId, amount);
      await this.audit.record(
        {
          actorId: adminId,
          action: 'voucher.refund',
          entityType: 'voucher',
          entityId: voucherId,
          before: { status: row.status, refundedMinor: Number(row.refundedMinor) },
          after: { status: 'refunded', refundedMinor: Number(row.refundedMinor) + amount },
        },
        manager,
      );
      return { row, amount };
    });
    if (typeof decided === 'string') throw refused(decided);

    const { row, amount } = decided;
    if (row.transactionId === null) throw refused('refund_failed');
    try {
      const refundId = await this.billing.refund({
        voucherId,
        transactionId: row.transactionId,
        amount,
        actorId: adminId,
        region: row.region,
      });
      await this.store.setRefundTransaction(voucherId, refundId);
    } catch (error) {
      this.logger.error(
        `voucher ${voucherId}: closed, but its refund of ${String(amount)} did not go through: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      throw refused('refund_failed');
    }
    const after = await this.store.find(voucherId);
    if (after === null) throw refused('not_found');
    return toVoucher(after, now);
  }

  /* -------------------------------------------------------------- inside */

  private notOnSale(offer: VoucherOfferRow | null): VoucherRefusedError {
    if (offer === null) return refused('not_found');
    const view = toOffer(offer);
    const capped = view.quantityCap !== null && view.soldCount >= view.quantityCap;
    return refused(view.status === 'approved' && capped ? 'sold_out' : 'not_on_sale');
  }

  /** The fee on the paid amount, from a row that exists: an unpriced voucher is not sold. */
  private async price(
    amount: number,
    currency: string,
    region: string | null,
  ): Promise<{ feeMinor: number; feeScheduleId: string }> {
    try {
      const resolved = await this.fees.resolveFee(
        { stream: 'voucher_fee', ...(region === null ? {} : { region }) },
        amount,
        currency,
      );
      if (resolved.row === null || resolved.row === undefined) throw refused('not_priced');
      return { feeMinor: Math.min(resolved.feeAmount, amount), feeScheduleId: resolved.row.id };
    } catch (error) {
      if (error instanceof VoucherRefusedError) throw error;
      this.logger.warn(
        `a voucher could not be priced: ${error instanceof Error ? error.message : 'unknown'}`,
      );
      throw refused('not_priced');
    }
  }

  private async ownedBy(voucherId: string, buyerUserId: string): Promise<VoucherRow> {
    const row = await this.store.find(voucherId);
    // Somebody else's voucher is the same 404 as none.
    if (row === null || row.buyerUserId !== buyerUserId) throw refused('not_found');
    return row;
  }

  /** A pending voucher, made active or cancelled by what its payment says now. */
  private async settled(row: VoucherRow): Promise<VoucherRow> {
    if (row.status !== 'pending' || row.transactionId === null) return row;
    const payment = await this.billing.settle(row.transactionId);
    if (payment === 'succeeded') await this.activate(row.id);
    else if (payment === 'failed') await this.cancel(row.id);
    return (await this.store.find(row.id)) ?? row;
  }

  /** Pending → active, once. A voucher already moved is left as it is. */
  private async activate(voucherId: string): Promise<void> {
    await this.store.transaction(async (manager) => {
      const row = await this.store.findForUpdate(manager, voucherId);
      if (row?.status === 'pending') await this.store.setStatus(manager, voucherId, 'active');
    });
  }

  /** Pending → cancelled, once, giving its place under the offer's cap back. */
  private async cancel(voucherId: string): Promise<void> {
    await this.store.transaction(async (manager) => {
      const row = await this.store.findForUpdate(manager, voucherId);
      if (row?.status !== 'pending') return;
      await this.offers.findForUpdate(manager, row.offerId);
      await this.store.setStatus(manager, voucherId, 'cancelled');
      await this.store.countSale(manager, row.offerId, -1);
    });
  }
}

function valueOf(row: VoucherRow) {
  return {
    paidMinor: Number(row.paidMinor),
    faceMinor: Number(row.faceMinor),
    redeemedMinor: Number(row.redeemedMinor),
    refundedMinor: Number(row.refundedMinor),
    promoEndsAt: row.promoEndsAt === null ? null : new Date(row.promoEndsAt),
  };
}

export function toVoucher(row: VoucherRow, now: Date): Voucher {
  const value = valueOf(row);
  return {
    id: row.id,
    businessId: row.businessId,
    kind: row.kind,
    title: row.title,
    finePrint: row.finePrint,
    paidMinor: value.paidMinor,
    faceMinor: value.faceMinor,
    currency: row.currency,
    promoEndsAt: value.promoEndsAt === null ? null : value.promoEndsAt.toISOString(),
    status: row.status,
    redeemedMinor: value.redeemedMinor,
    refundedMinor: value.refundedMinor,
    balance: voucherBalance(value, now),
    createdAt: new Date(row.createdAt).toISOString(),
  };
}

function atCounter(row: VoucherRow, now: Date): VoucherAtCounter {
  const value = valueOf(row);
  return {
    voucherId: row.id,
    kind: row.kind,
    title: row.title,
    finePrint: row.finePrint,
    currency: row.currency,
    status: row.status,
    promoEndsAt: value.promoEndsAt === null ? null : value.promoEndsAt.toISOString(),
    balance: voucherBalance(value, now),
  };
}
