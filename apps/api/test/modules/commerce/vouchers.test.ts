/**
 * Buying, redeeming and refunding a merchant voucher (TASK-338 · `PAY-4`).
 *
 * TASK-338's acceptance, on the service with stores that keep rows in memory
 * and a billing fake that records what it was asked for:
 *
 * - a partly redeemed voucher keeps its balance; the paid part never expires
 *   and the promotional part does;
 * - the merchant is paid the redeemed amount less the platform fee, and a
 *   refund returns only what is unredeemed.
 *
 * The statements themselves run against PostgreSQL in
 * `vouchers.integration.test.ts`.
 */

import { normalizeRedeemCode } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import { hashRedeemCode } from '../../../src/modules/commerce/gifts/gift.service.js';
import { VoucherBillingError } from '../../../src/modules/commerce/vouchers/voucher-billing.service.js';
import type { VoucherOfferRow } from '../../../src/modules/commerce/vouchers/voucher-offer.store.js';
import { VoucherService } from '../../../src/modules/commerce/vouchers/voucher.service.js';
import type { VoucherRow } from '../../../src/modules/commerce/vouchers/voucher.store.js';

const BUSINESS = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const BUYER = '33333333-3333-4333-8333-333333333333';
const STAFF = '44444444-4444-4444-8444-444444444444';
const ADMIN = '55555555-5555-4555-8555-555555555555';
const OFFER = '66666666-6666-4666-8666-666666666666';
const NOW = new Date('2026-12-29T12:00:00Z');
const DAY_MS = 86_400_000;
const later = (days: number): Date => new Date(NOW.getTime() + days * DAY_MS);

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

interface Options {
  rules?: boolean;
  payable?: boolean;
  /** Fee in percent of the paid amount; `null` is "no fee row". */
  feePercent?: number | null;
  offer?: Partial<VoucherOfferRow>;
  payment?: 'succeeded' | 'pending' | 'failed';
  checkout?: 'ok' | 'unavailable';
  transfers?: boolean;
  refunds?: boolean;
}

function harness(options: Options = {}) {
  const offer: Mutable<VoucherOfferRow> = {
    id: OFFER,
    businessId: BUSINESS,
    kind: 'deal',
    title: '$50 for $30',
    finePrint: 'One per table.',
    paidMinor: '3000',
    faceMinor: '5000',
    currency: 'USD',
    promoEndsAt: later(90),
    quantityCap: 2,
    soldCount: 0,
    status: 'approved',
    reviewNote: null,
    updatedAt: NOW,
    ...options.offer,
  };
  const vouchers = new Map<string, Mutable<VoucherRow> & { codeHash: string | null }>();
  const redemptions: {
    id: string;
    voucherId: string;
    fromPaidMinor: string;
    feeMinor: string;
    payoutMinor: number;
    payoutTransactionId: string | null;
    paidOut: boolean;
  }[] = [];
  const state = { payment: options.payment ?? 'succeeded', transfers: options.transfers ?? true };
  const payouts: { redemptionId: string; amount: number; feeAmount: number }[] = [];
  const refunds: { voucherId: string; amount: number }[] = [];
  const audits: Record<string, unknown>[] = [];

  const store = {
    transaction: async <T>(work: (manager: unknown) => Promise<T>) => work({}),
    onSale: async () => (offer.status === 'approved' ? [offer] : []),
    countSale: async (_m: unknown, _id: string, delta: number) => {
      offer.soldCount = Math.max(0, offer.soldCount + delta);
    },
    insertPending: async (
      _m: unknown,
      from: VoucherOfferRow,
      input: {
        buyerUserId: string;
        feeMinor: number;
        feeScheduleId: string | null;
        region: string | null;
      },
    ) => {
      const id = `voucher-${String(vouchers.size + 1)}`;
      vouchers.set(id, {
        id,
        offerId: from.id,
        businessId: from.businessId,
        buyerUserId: input.buyerUserId,
        kind: from.kind,
        title: from.title,
        finePrint: from.finePrint,
        paidMinor: from.paidMinor,
        faceMinor: from.faceMinor,
        currency: from.currency,
        promoEndsAt: from.promoEndsAt,
        feeMinor: String(input.feeMinor),
        feeScheduleId: input.feeScheduleId,
        redeemedMinor: '0',
        feeTakenMinor: '0',
        refundedMinor: '0',
        status: 'pending',
        transactionId: null,
        refundTransactionId: null,
        region: input.region,
        createdAt: NOW,
        codeHash: null,
      });
      return id;
    },
    attachTransaction: async (id: string, transactionId: string) => {
      const row = vouchers.get(id);
      if (row !== undefined) row.transactionId = transactionId;
    },
    find: async (id: string) => vouchers.get(id) ?? null,
    findForUpdate: async (_m: unknown, id: string) => vouchers.get(id) ?? null,
    findByCode: async (_m: unknown, businessId: string, hash: string) =>
      [...vouchers.values()].find(
        (row) => row.codeHash === hash && row.businessId === businessId,
      ) ?? null,
    listForBuyer: async (buyer: string) =>
      [...vouchers.values()].filter(
        (row) => row.buyerUserId === buyer && row.status !== 'cancelled',
      ),
    setStatus: async (_m: unknown, id: string, status: VoucherRow['status']) => {
      const row = vouchers.get(id);
      if (row !== undefined) row.status = status;
    },
    setCodeHash: async (_m: unknown, id: string, hash: string) => {
      const row = vouchers.get(id);
      if (row !== undefined) row.codeHash = hash;
    },
    applyRedemption: async (
      _m: unknown,
      voucher: VoucherRow,
      split: {
        fromPaidMinor: number;
        fromPromoMinor: number;
        feeMinor: number;
        payoutMinor: number;
        exhausts: boolean;
      },
    ) => {
      const row = vouchers.get(voucher.id);
      if (row !== undefined) {
        row.redeemedMinor = String(
          Number(row.redeemedMinor) + split.fromPaidMinor + split.fromPromoMinor,
        );
        row.feeTakenMinor = String(Number(row.feeTakenMinor) + split.feeMinor);
        if (split.exhausts) {
          row.status = 'redeemed';
          row.codeHash = null;
        }
      }
      const id = `redemption-${String(redemptions.length + 1)}`;
      redemptions.push({
        id,
        voucherId: voucher.id,
        fromPaidMinor: String(split.fromPaidMinor),
        feeMinor: String(split.feeMinor),
        payoutMinor: split.payoutMinor,
        payoutTransactionId: null,
        paidOut: split.fromPaidMinor === 0,
      });
      return id;
    },
    markPayout: async (id: string, transactionId: string | null, paid: boolean) => {
      const row = redemptions.find((entry) => entry.id === id);
      if (row !== undefined) {
        row.payoutTransactionId = transactionId ?? row.payoutTransactionId;
        row.paidOut = paid;
      }
    },
    unpaidRedemptions: async (voucherId: string) =>
      redemptions.filter((entry) => entry.voucherId === voucherId && !entry.paidOut),
    applyRefund: async (_m: unknown, id: string, amount: number) => {
      const row = vouchers.get(id);
      if (row !== undefined) {
        row.refundedMinor = String(Number(row.refundedMinor) + amount);
        row.status = 'refunded';
        row.codeHash = null;
      }
    },
    setRefundTransaction: async (id: string, refundId: string) => {
      const row = vouchers.get(id);
      if (row !== undefined) row.refundTransactionId = refundId;
    },
  };
  const offers = {
    find: async (id: string) => (id === OFFER ? offer : null),
    findForUpdate: async (_m: unknown, id: string) => (id === OFFER ? offer : null),
  };
  const billing = {
    payable: async () => options.payable ?? true,
    checkout: async (request: { voucherId: string }) => {
      if (options.checkout === 'unavailable') {
        throw new VoucherBillingError('payments_unavailable', 'no provider');
      }
      return {
        transactionId: `tx-${request.voucherId}`,
        status: 'pending' as const,
        clientSecret: 'secret',
      };
    },
    settle: async () => state.payment,
    payOut: async (request: { redemptionId: string; amount: number; feeAmount: number }) => {
      if (!state.transfers)
        return { payoutTransactionId: `payout-${request.redemptionId}`, paid: false };
      payouts.push({
        redemptionId: request.redemptionId,
        amount: request.amount,
        feeAmount: request.feeAmount,
      });
      return { payoutTransactionId: `payout-${request.redemptionId}`, paid: true };
    },
    refund: async (request: { voucherId: string; amount: number }) => {
      if (options.refunds === false && refunds.length === 0 && state.payment !== 'failed') {
        state.payment = 'failed';
        throw new VoucherBillingError('refund_failed', 'provider down');
      }
      refunds.push({ voucherId: request.voucherId, amount: request.amount });
      return `refund-${request.voucherId}`;
    },
  };
  const service = new VoucherService(
    store as never,
    offers as never,
    { rules: async () => (options.rules === false ? null : {}) } as never,
    billing as never,
    { record: async (entry: Record<string, unknown>) => void audits.push(entry) } as never,
    {
      resolveFee: async (_query: unknown, amount: number) =>
        options.feePercent === null
          ? { feeAmount: 0, row: null }
          : {
              feeAmount: Math.floor((amount * (options.feePercent ?? 10)) / 100),
              row: { id: 'fee-row' },
            },
    } as never,
  );

  /** Buy, pay, and hold a code for the counter. */
  const bought = async () => {
    const purchase = await service.buy(OFFER, BUYER, { region: 'US', idempotencyKey: 'k' }, NOW);
    await service.confirm(purchase.voucherId, BUYER, NOW);
    const code = await service.revealCode(purchase.voucherId, BUYER, NOW);
    return { voucherId: purchase.voucherId, code };
  };
  return { service, offer, vouchers, redemptions, payouts, refunds, audits, state, bought };
}

describe('buying a voucher', () => {
  it('copies the terms and the fee onto the voucher, and counts the sale', async () => {
    const h = harness();
    const purchase = await h.service.buy(OFFER, BUYER, { region: 'US', idempotencyKey: 'k' }, NOW);
    expect(purchase).toMatchObject({ status: 'pending', clientSecret: 'secret' });
    expect(h.vouchers.get(purchase.voucherId)).toMatchObject({
      status: 'pending',
      paidMinor: '3000',
      faceMinor: '5000',
      feeMinor: '300',
      feeScheduleId: 'fee-row',
      transactionId: `tx-${purchase.voucherId}`,
    });
    expect(h.offer.soldCount).toBe(1);
    // A later edit of the offer does not move the bargain already struck.
    h.offer.faceMinor = '9999';
    expect(h.vouchers.get(purchase.voucherId)?.faceMinor).toBe('5000');
  });

  it('becomes active only once its payment is read as succeeded', async () => {
    const h = harness({ payment: 'pending' });
    const { voucherId } = await h.service.buy(
      OFFER,
      BUYER,
      { region: null, idempotencyKey: 'k' },
      NOW,
    );
    expect((await h.service.confirm(voucherId, BUYER, NOW)).status).toBe('pending');
    await expect(h.service.revealCode(voucherId, BUYER, NOW)).rejects.toMatchObject({
      reason: 'not_active',
    });
    h.state.payment = 'succeeded';
    // Listing them asks again, so a closed tab does not strand a paid voucher.
    expect((await h.service.mine(BUYER, NOW))[0]?.status).toBe('active');
  });

  it('is cancelled, and its place under the cap given back, when the payment fails or cannot start', async () => {
    const failed = harness({ payment: 'failed' });
    const { voucherId } = await failed.service.buy(
      OFFER,
      BUYER,
      { region: null, idempotencyKey: 'k' },
      NOW,
    );
    expect((await failed.service.confirm(voucherId, BUYER, NOW)).status).toBe('cancelled');
    expect(failed.offer.soldCount).toBe(0);
    expect(await failed.service.mine(BUYER, NOW)).toEqual([]);

    const down = harness({ checkout: 'unavailable' });
    await expect(
      down.service.buy(OFFER, BUYER, { region: null, idempotencyKey: 'k' }, NOW),
    ).rejects.toMatchObject({ reason: 'payments_unavailable' });
    expect(down.offer.soldCount).toBe(0);
    expect([...down.vouchers.values()].map((row) => row.status)).toEqual(['cancelled']);
  });

  it('is refused before anything is written: closed, not on sale, sold out, unpayable, unpriced', async () => {
    const cases: [Options, string][] = [
      [{ rules: false }, 'not_open'],
      [{ offer: { status: 'paused' } }, 'not_on_sale'],
      [{ offer: { soldCount: 2 } }, 'sold_out'],
      [{ offer: { promoEndsAt: later(-1) } }, 'not_on_sale'],
      [{ payable: false }, 'not_payable'],
      [{ feePercent: null }, 'not_priced'],
    ];
    const results = await Promise.all(
      cases.map(async ([options, reason]) => {
        const h = harness(options);
        const error = await h.service
          .buy(OFFER, BUYER, { region: null, idempotencyKey: 'k' }, NOW)
          .catch((caught: unknown) => caught);
        return [(error as { reason?: string }).reason, reason, h.vouchers.size];
      }),
    );
    for (const [got, wanted, written] of results) {
      expect(got).toBe(wanted);
      expect(written).toBe(0);
    }
  });

  it('shows what is on sale to a visitor, and nothing while vouchers are closed', async () => {
    expect(await harness().service.onSale(BUSINESS, NOW)).toEqual([
      expect.objectContaining({ offerId: OFFER, paidMinor: 3000, faceMinor: 5000, remaining: 2 }),
    ]);
    expect(await harness({ rules: false }).service.onSale(BUSINESS, NOW)).toEqual([]);
    expect(await harness({ offer: { soldCount: 2 } }).service.onSale(BUSINESS, NOW)).toEqual([]);
  });
});

describe('a code', () => {
  it('is new each time it is shown, and the one before stops working', async () => {
    const h = harness();
    const { voucherId, code } = await h.bought();
    const second = await h.service.revealCode(voucherId, BUYER, NOW);
    expect(second).not.toBe(code);
    await expect(h.service.check(BUSINESS, code, NOW)).rejects.toMatchObject({
      reason: 'not_found',
    });
    expect((await h.service.check(BUSINESS, second, NOW)).balance.redeemableMinor).toBe(5000);
    // Only its hash is kept.
    const stored = h.vouchers.get(voucherId)?.codeHash;
    expect(stored).toBe(hashRedeemCode(normalizeRedeemCode(second) ?? ''));
    expect(stored).not.toContain(normalizeRedeemCode(second) ?? 'x');
  });

  it('opens nothing at another business, and is shown to nobody but the buyer', async () => {
    const h = harness();
    const { voucherId, code } = await h.bought();
    await expect(h.service.check(OTHER, code, NOW)).rejects.toMatchObject({ reason: 'not_found' });
    await expect(h.service.redeem(OTHER, code, 100, STAFF, NOW)).rejects.toMatchObject({
      reason: 'not_found',
    });
    await expect(h.service.revealCode(voucherId, STAFF, NOW)).rejects.toMatchObject({
      reason: 'not_found',
    });
    await expect(h.service.check(BUSINESS, 'not a code', NOW)).rejects.toMatchObject({
      reason: 'not_found',
    });
  });
});

describe('redeeming at the counter', () => {
  it('keeps the balance of a partly redeemed voucher, and pays the paid part less the fee', async () => {
    const h = harness();
    const { code } = await h.bought();

    const first = await h.service.redeem(BUSINESS, code, 1000, STAFF, NOW);
    expect(first).toMatchObject({
      fromPaidMinor: 1000,
      fromPromoMinor: 0,
      payoutMinor: 900,
      paidOut: true,
    });
    expect(first.voucher.balance).toMatchObject({ paidLeftMinor: 2000, promoLeftMinor: 2000 });

    // 2 500 more: the last 2 000 of paid value, and 500 of the merchant's own discount.
    const second = await h.service.redeem(BUSINESS, code, 2500, STAFF, NOW);
    expect(second).toMatchObject({ fromPaidMinor: 2000, fromPromoMinor: 500, payoutMinor: 1800 });
    expect(second.voucher).toMatchObject({ status: 'active', balance: { redeemableMinor: 1500 } });

    // The transfers: paid value redeemed, with the fee taken in proportion — 3 000 less 300 in all.
    expect(h.payouts.map((payout) => [payout.amount, payout.feeAmount])).toEqual([
      [1000, 100],
      [2000, 200],
    ]);

    const last = await h.service.redeem(BUSINESS, code, 1500, STAFF, NOW);
    expect(last).toMatchObject({ fromPaidMinor: 0, payoutMinor: 0, paidOut: true });
    expect(last.voucher.status).toBe('redeemed');
    // Promotional value is the merchant's discount: no transfer for it.
    expect(h.payouts).toHaveLength(2);
    await expect(h.service.check(BUSINESS, code, NOW)).rejects.toMatchObject({
      reason: 'not_found',
    });
  });

  it('lets the paid part be spent after the promotional part has ended, and no more', async () => {
    const h = harness();
    const { code } = await h.bought();
    await h.service.redeem(BUSINESS, code, 1000, STAFF, NOW);

    const after = later(120);
    expect((await h.service.check(BUSINESS, code, after)).balance).toEqual({
      paidLeftMinor: 2000,
      promoLeftMinor: 0,
      redeemableMinor: 2000,
      promoExpired: true,
    });
    await expect(h.service.redeem(BUSINESS, code, 2001, STAFF, after)).rejects.toMatchObject({
      reason: 'over_balance',
    });
    const all = await h.service.redeem(BUSINESS, code, 2000, STAFF, after);
    expect(all.voucher.status).toBe('redeemed');
  });

  it('refuses more than is left and changes nothing', async () => {
    const h = harness();
    const { voucherId, code } = await h.bought();
    await expect(h.service.redeem(BUSINESS, code, 5001, STAFF, NOW)).rejects.toMatchObject({
      reason: 'over_balance',
    });
    expect(h.vouchers.get(voucherId)?.redeemedMinor).toBe('0');
    expect(h.redemptions).toEqual([]);
  });

  it('records a redemption whose transfer did not go out, and sends it on a retry', async () => {
    const h = harness({ transfers: false });
    const { voucherId, code } = await h.bought();
    const redeemed = await h.service.redeem(BUSINESS, code, 1000, STAFF, NOW);
    // The customer has their value whatever happened to the transfer.
    expect(redeemed).toMatchObject({
      paidOut: false,
      voucher: { balance: { redeemableMinor: 4000 } },
    });

    h.state.transfers = true;
    expect(await h.service.retryPayouts(voucherId)).toBe(1);
    expect(h.payouts).toEqual([{ redemptionId: 'redemption-1', amount: 1000, feeAmount: 100 }]);
    expect(await h.service.retryPayouts(voucherId)).toBe(0);
  });
});

describe('a refund', () => {
  it('returns only the paid value not redeemed, closes the voucher, and is audited', async () => {
    const h = harness();
    const { voucherId, code } = await h.bought();
    await h.service.redeem(BUSINESS, code, 1000, STAFF, NOW);

    const refunded = await h.service.refund(voucherId, ADMIN, NOW);
    expect(refunded).toMatchObject({
      status: 'refunded',
      refundedMinor: 2000,
      balance: { redeemableMinor: 0 },
    });
    expect(h.refunds).toEqual([{ voucherId, amount: 2000 }]);
    expect(h.audits).toEqual([
      expect.objectContaining({ action: 'voucher.refund', entityId: voucherId, actorId: ADMIN }),
    ]);
    // The code opens nothing afterwards, and there is nothing to refund twice.
    await expect(h.service.check(BUSINESS, code, NOW)).rejects.toMatchObject({
      reason: 'not_found',
    });
  });

  it('has nothing to return once the paid value is spent, even with promotional value left', async () => {
    const h = harness();
    const { voucherId, code } = await h.bought();
    await h.service.redeem(BUSINESS, code, 3200, STAFF, NOW);
    await expect(h.service.refund(voucherId, ADMIN, NOW)).rejects.toMatchObject({
      reason: 'nothing_to_refund',
    });
    expect(h.refunds).toEqual([]);
  });

  it('that did not go through is retried as the same refund, and decided once', async () => {
    const h = harness({ refunds: false });
    const { voucherId } = await h.bought();
    await expect(h.service.refund(voucherId, ADMIN, NOW)).rejects.toMatchObject({
      reason: 'refund_failed',
    });
    expect(h.vouchers.get(voucherId)).toMatchObject({
      status: 'refunded',
      refundTransactionId: null,
    });

    const again = await h.service.refund(voucherId, ADMIN, NOW);
    expect(again.refundedMinor).toBe(3000);
    expect(h.refunds).toEqual([{ voucherId, amount: 3000 }]);
    expect(h.audits).toHaveLength(1);
    await expect(h.service.refund(voucherId, ADMIN, NOW)).rejects.toMatchObject({
      reason: 'nothing_to_refund',
    });
  });
});
