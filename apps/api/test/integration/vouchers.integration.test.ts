/**
 * The voucher stores against PostgreSQL (TASK-338 · `PAY-4`).
 *
 * The service's unit tests use stores that keep rows in memory; this is where
 * the real statements run, and where the table's CHECKs are shown to be the
 * last word on a voucher's amounts — a redemption beyond its worth, or a
 * refund beyond what was paid and not redeemed, is refused by the database
 * whatever the code above it believed.
 *
 * The three tables refer to nothing outside themselves, so the schema is
 * their migration alone.
 */

import { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { Vouchers1789019910000 } from '../../src/migrations/1789019910000-Vouchers.js';
import { VoucherOfferStore } from '../../src/modules/commerce/vouchers/voucher-offer.store.js';
import { VoucherStore } from '../../src/modules/commerce/vouchers/voucher.store.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 10,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const BUSINESS = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const BUYER = '33333333-3333-4333-8333-333333333333';
const STAFF = '44444444-4444-4444-8444-444444444444';
const ADMIN = '55555555-5555-4555-8555-555555555555';
const TX = '77777777-7777-4777-8777-777777777777';

const DEAL = {
  kind: 'deal' as const,
  title: '$50 for $30',
  finePrint: 'One per table.',
  paidMinor: 3000,
  faceMinor: 5000,
  currency: 'USD',
  promoEndsAt: '2027-03-31T23:59:59.000Z',
  quantityCap: 2,
};

let dataSource: DataSource;
let offers: VoucherOfferStore;
let vouchers: VoucherStore;

/** An approved offer and one active voucher bought from it. */
async function activeVoucher(): Promise<{ offerId: string; voucherId: string }> {
  const offer = await offers.insert(BUSINESS, DEAL, STAFF);
  await offers.transaction((manager) =>
    offers.setStatus(manager, offer.id, 'approved', { note: null, reviewerId: ADMIN }),
  );
  const voucherId = await vouchers.transaction(async (manager) => {
    const locked = await offers.findForUpdate(manager, offer.id);
    if (locked === null) throw new Error('offer vanished');
    await vouchers.countSale(manager, offer.id, 1);
    return vouchers.insertPending(manager, locked, {
      buyerUserId: BUYER,
      feeMinor: 300,
      feeScheduleId: null,
      region: 'US',
    });
  });
  await vouchers.attachTransaction(voucherId, TX);
  await vouchers.transaction((manager) => vouchers.setStatus(manager, voucherId, 'active'));
  return { offerId: offer.id, voucherId };
}

const split = (
  fromPaidMinor: number,
  fromPromoMinor: number,
  feeMinor: number,
  exhausts = false,
) => ({
  fromPaidMinor,
  fromPromoMinor,
  feeMinor,
  payoutMinor: fromPaidMinor - feeMinor,
  exhausts,
});

beforeAll(async () => {
  dataSource = new DataSource(dataSourceOptionsFrom(env));
  await dataSource.initialize();
  await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  const runner = dataSource.createQueryRunner();
  try {
    await new Vouchers1789019910000().up(runner);
  } finally {
    await runner.release();
  }
  offers = new VoucherOfferStore(dataSource);
  vouchers = new VoucherStore(dataSource);
});

beforeEach(async () => {
  await dataSource.query('TRUNCATE voucher_redemptions, vouchers, voucher_offers');
});

afterAll(async () => {
  await dataSource.destroy();
});

describe('an offer', () => {
  it('is written as a draft, read back as written, and keeps its review', async () => {
    const offer = await offers.insert(BUSINESS, DEAL, STAFF);
    expect(offer).toMatchObject({
      status: 'draft',
      paidMinor: '3000',
      faceMinor: '5000',
      currency: 'USD',
      quantityCap: 2,
      soldCount: 0,
    });
    await offers.transaction(async (manager) => {
      await offers.rewrite(manager, offer.id, {
        ...DEAL,
        title: 'Lunch for two',
        quantityCap: null,
      });
      await offers.setStatus(manager, offer.id, 'in_review');
    });
    expect((await offers.listByStatus('in_review', 10)).map((row) => row.title)).toEqual([
      'Lunch for two',
    ]);
    await offers.transaction((manager) =>
      offers.setStatus(manager, offer.id, 'rejected', { note: 'Says no days.', reviewerId: ADMIN }),
    );
    // A later move that carries no review leaves the reviewer's words in place.
    await offers.transaction((manager) => offers.setStatus(manager, offer.id, 'draft'));
    expect(await offers.find(offer.id)).toMatchObject({
      status: 'draft',
      reviewNote: 'Says no days.',
    });
    expect(await offers.listForBusiness(OTHER)).toEqual([]);
  });

  it('refuses a status outside the catalogue, and a worth below the price', async () => {
    const offer = await offers.insert(BUSINESS, DEAL, STAFF);
    await expect(
      dataSource.query(`UPDATE voucher_offers SET status = 'live' WHERE id = $1`, [offer.id]),
    ).rejects.toThrow(/voucher_offers_status_check/u);
    await expect(offers.insert(BUSINESS, { ...DEAL, faceMinor: 2000 }, STAFF)).rejects.toThrow(
      /voucher_offers_amounts_check/u,
    );
  });
});

describe('a voucher', () => {
  it('carries the offer’s terms, counts the sale, and is listed for its buyer', async () => {
    const { offerId, voucherId } = await activeVoucher();
    expect(await vouchers.find(voucherId)).toMatchObject({
      offerId,
      businessId: BUSINESS,
      buyerUserId: BUYER,
      title: '$50 for $30',
      paidMinor: '3000',
      faceMinor: '5000',
      feeMinor: '300',
      status: 'active',
      transactionId: TX,
      region: 'US',
    });
    expect((await offers.find(offerId))?.soldCount).toBe(1);
    expect((await vouchers.onSale(BUSINESS)).map((row) => row.id)).toEqual([offerId]);
    expect((await vouchers.listForBuyer(BUYER)).map((row) => row.id)).toEqual([voucherId]);
    // Giving a place back never takes the count below zero.
    await vouchers.transaction(async (manager) => {
      await vouchers.countSale(manager, offerId, -1);
      await vouchers.countSale(manager, offerId, -1);
    });
    expect((await offers.find(offerId))?.soldCount).toBe(0);
  });

  it('is found by its code only at its own business, and only by the newest code', async () => {
    const { voucherId } = await activeVoucher();
    await vouchers.transaction((manager) => vouchers.setCodeHash(manager, voucherId, 'hash-one'));
    expect((await vouchers.findByCode(null, BUSINESS, 'hash-one'))?.id).toBe(voucherId);
    expect(await vouchers.findByCode(null, OTHER, 'hash-one')).toBeNull();
    await vouchers.transaction((manager) => vouchers.setCodeHash(manager, voucherId, 'hash-two'));
    expect(await vouchers.findByCode(null, BUSINESS, 'hash-one')).toBeNull();
    const locked = await vouchers.transaction((manager) =>
      vouchers.findByCode(manager, BUSINESS, 'hash-two'),
    );
    expect(locked?.id).toBe(voucherId);
  });

  it('keeps its balance across partial redemptions, and loses its code when spent', async () => {
    const { voucherId } = await activeVoucher();
    await vouchers.transaction((manager) => vouchers.setCodeHash(manager, voucherId, 'hash'));
    const row = async () => {
      const found = await vouchers.find(voucherId);
      if (found === null) throw new Error('voucher vanished');
      return found;
    };

    const first = await vouchers.transaction(async (manager) =>
      vouchers.applyRedemption(manager, await row(), split(1000, 0, 100), STAFF),
    );
    expect(await row()).toMatchObject({
      redeemedMinor: '1000',
      feeTakenMinor: '100',
      status: 'active',
    });
    // A transfer that has not gone out is listed for a retry, and leaves once it has.
    expect((await vouchers.unpaidRedemptions(voucherId)).map((entry) => entry.id)).toEqual([first]);
    await vouchers.markPayout(first, TX, true);
    expect(await vouchers.unpaidRedemptions(voucherId)).toEqual([]);

    const second = await vouchers.transaction(async (manager) =>
      vouchers.applyRedemption(manager, await row(), split(2000, 2000, 200, true), STAFF),
    );
    expect(await row()).toMatchObject({
      redeemedMinor: '5000',
      feeTakenMinor: '300',
      status: 'redeemed',
    });
    expect(await vouchers.findByCode(null, BUSINESS, 'hash')).toBeNull();
    // Nothing of the buyer's money in a promotional-only redemption: nothing to transfer.
    await dataSource.query(
      `UPDATE vouchers SET redeemed_minor = 3000, status = 'active' WHERE id = $1`,
      [voucherId],
    );
    await vouchers.transaction(async (manager) =>
      vouchers.applyRedemption(manager, await row(), split(0, 500, 0), STAFF),
    );
    // Only the second redemption still waits for its transfer.
    expect((await vouchers.unpaidRedemptions(voucherId)).map((entry) => entry.id)).toEqual([
      second,
    ]);
  });

  it('cannot be redeemed beyond its worth, charged more fee than was fixed, or split wrongly', async () => {
    const { voucherId } = await activeVoucher();
    const found = await vouchers.find(voucherId);
    if (found === null) throw new Error('voucher vanished');
    await expect(
      vouchers.transaction((manager) =>
        vouchers.applyRedemption(manager, found, split(3000, 2001, 300), STAFF),
      ),
    ).rejects.toThrow(/vouchers_redeemed_check/u);
    await expect(
      vouchers.transaction((manager) =>
        vouchers.applyRedemption(manager, found, split(1000, 0, 301), STAFF),
      ),
    ).rejects.toThrow(/vouchers_fee_taken_check/u);
    await expect(
      dataSource.query(
        `INSERT INTO voucher_redemptions
           (voucher_id, amount_minor, from_paid_minor, from_promo_minor, fee_minor, payout_minor)
         VALUES ($1, 1000, 600, 300, 0, 600)`,
        [voucherId],
      ),
    ).rejects.toThrow(/voucher_redemptions_split_check/u);
    // Each refusal rolled its transaction back: nothing was redeemed.
    expect(await vouchers.find(voucherId)).toMatchObject({
      redeemedMinor: '0',
      feeTakenMinor: '0',
    });
  });

  it('refunds only what was paid and not redeemed', async () => {
    const { voucherId } = await activeVoucher();
    const found = await vouchers.find(voucherId);
    if (found === null) throw new Error('voucher vanished');
    await vouchers.transaction((manager) =>
      vouchers.applyRedemption(manager, found, split(1000, 0, 100), STAFF),
    );
    await expect(
      vouchers.transaction((manager) => vouchers.applyRefund(manager, voucherId, 2001)),
    ).rejects.toThrow(/vouchers_refunded_check/u);

    await vouchers.transaction((manager) => vouchers.applyRefund(manager, voucherId, 2000));
    await vouchers.setRefundTransaction(voucherId, TX);
    expect(await vouchers.find(voucherId)).toMatchObject({
      status: 'refunded',
      refundedMinor: '2000',
      refundTransactionId: TX,
    });
  });

  it('outlives its buyer’s erasure without their name or a working code', async () => {
    const { voucherId } = await activeVoucher();
    await vouchers.transaction((manager) => vouchers.setCodeHash(manager, voucherId, 'hash'));
    expect(await vouchers.detachBuyer(BUYER)).toBe(1);
    expect(await vouchers.detachBuyer(BUYER)).toBe(0);
    expect(await vouchers.find(voucherId)).toMatchObject({ buyerUserId: null, status: 'active' });
    expect(await vouchers.findByCode(null, BUSINESS, 'hash')).toBeNull();
    expect(await vouchers.listForBuyer(BUYER)).toEqual([]);
  });
});
