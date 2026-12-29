/**
 * Postpaid spend and what it is priced against (P79 · `ADS-1` "billing"):
 * `AdInvoiceService` (the daily run, a by-hand payment, the idempotent
 * settlement), `AdPricingService` (currency, budget bounds, the fee-schedule
 * floor) and `AdvertiserService` (the billing member and what makes a business
 * billable).
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AdInvoiceService } from '../../../src/modules/ads/billing/ad-invoice.service.js';
import { AdPricingService } from '../../../src/modules/ads/campaigns/ad-pricing.service.js';
import { AdvertiserService } from '../../../src/modules/ads/campaigns/advertiser.service.js';
import { AdsRejectedError } from '../../../src/modules/ads/ads.errors.js';
import type {
  AdInvoiceRow,
  AdvertiserRow,
} from '../../../src/modules/ads/entities/ads.entities.js';
import { FeeCurrencyMismatchError } from '../../../src/modules/monetization/fees/fee.port.js';
import { fakeConfig } from './support/ads-fakes.js';

const BUSINESS = '11111111-1111-4111-8111-111111111111';
const PAYER = '22222222-2222-4222-8222-222222222222';
const INVOICE = '33333333-3333-4333-8333-333333333333';

async function refusal(work: Promise<unknown>): Promise<AdsRejectedError> {
  try {
    await work;
  } catch (error) {
    if (error instanceof AdsRejectedError) return error;
    throw error;
  }
  throw new Error('expected a refusal');
}

function invoice(over: Partial<AdInvoiceRow> = {}): AdInvoiceRow {
  return {
    id: INVOICE,
    businessId: BUSINESS,
    creditMinor: '0',
    nextRetryAt: null,
    organizationId: null,
    contractId: null,
    dueAt: null,
    feesMinor: '0',
    emailMillis: '0',
    emailMinor: '0',
    syndicatedMinor: '0',
    syndicatedShareMinor: '0',
    billingUserId: PAYER,
    periodStart: '2026-05-01',
    periodEnd: '2026-05-01',
    amountMinor: '1234',
    spendMillis: '1234000',
    currency: 'GBP',
    status: 'pending',
    transactionId: null,
    attempts: 0,
    lastError: null,
    paidAt: null,
    createdAt: new Date('2026-05-02T00:00:00Z'),
    updatedAt: new Date('2026-05-02T00:00:00Z'),
    ...over,
  };
}

/* ------------------------------------------------------------------ invoices */

describe('AdInvoiceService', () => {
  let rows: Map<string, AdInvoiceRow>;
  let store: {
    advertisersWithUnbilled: ReturnType<typeof vi.fn>;
    transaction: ReturnType<typeof vi.fn>;
    lockAdvertiser: ReturnType<typeof vi.fn>;
    invoiceUnbilled: ReturnType<typeof vi.fn>;
    findInvoice: ReturnType<typeof vi.fn>;
    lockInvoice: ReturnType<typeof vi.fn>;
    patchInvoice: ReturnType<typeof vi.fn>;
    countInvoices: ReturnType<typeof vi.fn>;
    setAdvertiserStatus: ReturnType<typeof vi.fn>;
  };
  let announcer: { paymentFailed: ReturnType<typeof vi.fn> };
  let billing: { chargeSaved: ReturnType<typeof vi.fn>; checkout: ReturnType<typeof vi.fn> };
  let service: AdInvoiceService;

  beforeEach(() => {
    rows = new Map();
    store = {
      advertisersWithUnbilled: vi.fn(async () => [BUSINESS]),
      transaction: vi.fn(async (work: (manager: unknown) => Promise<unknown>) => work({})),
      lockAdvertiser: vi.fn(async () => ({ businessId: BUSINESS, billingUserId: PAYER })),
      invoiceUnbilled: vi.fn(async () => {
        const row = invoice();
        rows.set(row.id, row);
        return [{ ...row }];
      }),
      findInvoice: vi.fn(async (id: string) => {
        const row = rows.get(id);
        return row === undefined ? null : { ...row };
      }),
      lockInvoice: vi.fn(async (_m: unknown, id: string) => {
        const row = rows.get(id);
        return row === undefined ? null : { ...row };
      }),
      patchInvoice: vi.fn(async (_m: unknown, id: string, patch: Partial<AdInvoiceRow>) => {
        const row = rows.get(id);
        if (row !== undefined) Object.assign(row, patch);
      }),
      countInvoices: vi.fn(async () => 0),
      setAdvertiserStatus: vi.fn(async () => undefined),
    };
    announcer = { paymentFailed: vi.fn(async () => undefined) };
    billing = {
      chargeSaved: vi.fn(async () => ({ status: 'succeeded', transactionId: 'tx-1' })),
      checkout: vi.fn(async () => ({
        transactionId: 'tx-2',
        status: 'pending',
        clientSecret: 'cs',
      })),
    };
    service = new AdInvoiceService(
      store as never,
      announcer as never,
      billing as never,
      {} as never,
    );
  });

  describe('run', () => {
    it('does nothing when nobody has unbilled spend', async () => {
      store.advertisersWithUnbilled.mockResolvedValue([]);
      expect(await service.run(new Date())).toEqual({ advertisers: 0, invoices: 0, failed: 0 });
    });

    it('charges the billing member’s saved card and marks the invoice paid', async () => {
      expect(await service.run(new Date())).toEqual({ advertisers: 1, invoices: 1, failed: 0 });
      expect(billing.chargeSaved).toHaveBeenCalledWith(
        expect.objectContaining({
          payerUserId: PAYER,
          amount: 1234,
          idempotencyKey: `ad-invoice:${INVOICE}:1`,
        }),
      );
      expect(rows.get(INVOICE)).toMatchObject({ status: 'paid', transactionId: 'tx-1' });
      expect(store.setAdvertiserStatus).toHaveBeenCalledWith(expect.anything(), BUSINESS, 'active');
    });

    it('leaves a pending charge pending, and skips an invoice that is not pending', async () => {
      billing.chargeSaved.mockResolvedValue({ status: 'pending', transactionId: 'tx-1' });
      expect((await service.run(new Date())).failed).toBe(0);
      store.invoiceUnbilled.mockResolvedValue([invoice({ status: 'paid' })]);
      expect((await service.run(new Date())).invoices).toBe(0);
    });

    it('marks the advertiser past due when nobody pays, and tells them', async () => {
      store.lockAdvertiser.mockResolvedValue(null);
      store.invoiceUnbilled.mockImplementation(async () => {
        const row = invoice({ billingUserId: null });
        rows.set(row.id, row);
        return [{ ...row }];
      });
      expect(await service.run(new Date())).toEqual({ advertisers: 1, invoices: 1, failed: 1 });
      expect(billing.chargeSaved).not.toHaveBeenCalled();
      expect(rows.get(INVOICE)).toMatchObject({ status: 'failed', lastError: 'no_method' });
      expect(store.setAdvertiserStatus).toHaveBeenCalledWith(
        expect.anything(),
        BUSINESS,
        'past_due',
      );
      expect(announcer.paymentFailed).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'failed', attempts: 1 }),
      );
    });

    it('records the decline code, or “failed” without one', async () => {
      billing.chargeSaved.mockResolvedValueOnce({
        status: 'failed',
        transactionId: 'tx-1',
        code: 'card_declined',
      });
      await service.run(new Date());
      expect(rows.get(INVOICE)?.lastError).toBe('card_declined');
      billing.chargeSaved.mockResolvedValueOnce({ status: 'failed', transactionId: null });
      await service.run(new Date());
      expect(rows.get(INVOICE)?.lastError).toBe('failed');
    });

    it('says nothing when the invoice moved on before the failure was written', async () => {
      billing.chargeSaved.mockResolvedValue({ status: 'failed', transactionId: null });
      store.lockInvoice.mockResolvedValue(invoice({ status: 'paid' }));
      expect((await service.run(new Date())).failed).toBe(1);
      expect(announcer.paymentFailed).not.toHaveBeenCalled();
      store.lockInvoice.mockResolvedValue(null);
      await service.run(new Date());
      expect(announcer.paymentFailed).not.toHaveBeenCalled();
    });

    it('treats a success with no transaction as a failure', async () => {
      billing.chargeSaved.mockResolvedValue({ status: 'succeeded', transactionId: null });
      expect((await service.run(new Date())).failed).toBe(1);
    });
  });

  describe('payByHand', () => {
    it('refuses another business’s invoice and one that is not failed', async () => {
      rows.set(INVOICE, invoice({ status: 'failed', businessId: PAYER }));
      expect(
        (await refusal(service.payByHand(BUSINESS, INVOICE, PAYER, null, undefined))).reason,
      ).toBe('not_found');
      rows.set(INVOICE, invoice({ status: 'paid' }));
      expect(
        (await refusal(service.payByHand(BUSINESS, INVOICE, PAYER, null, undefined))).reason,
      ).toBe('not_payable');
    });

    it('opens a new attempt and records it', async () => {
      rows.set(INVOICE, invoice({ status: 'failed', attempts: 2 }));
      const result = await service.payByHand(BUSINESS, INVOICE, PAYER, 'GB', 'pm_1');
      expect(result.status).toBe('pending');
      expect(billing.checkout).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'ad_spend',
          region: 'GB',
          paymentMethodId: 'pm_1',
          idempotencyKey: `ad-invoice:${INVOICE}:3`,
        }),
      );
      expect(rows.get(INVOICE)).toMatchObject({ attempts: 3, transactionId: 'tx-2' });
    });

    it('settles at once when the card is taken on the spot', async () => {
      rows.set(INVOICE, invoice({ status: 'failed' }));
      billing.checkout.mockResolvedValue({
        transactionId: 'tx-3',
        status: 'succeeded',
        clientSecret: null,
      });
      await service.payByHand(BUSINESS, INVOICE, PAYER, null, undefined);
      expect(rows.get(INVOICE)?.status).toBe('paid');
    });
  });

  describe('settled', () => {
    it('ignores an unknown invoice, a paid one and a superseded attempt', async () => {
      await service.settled(INVOICE, 'succeeded', 'tx');
      rows.set(INVOICE, invoice({ status: 'paid' }));
      await service.settled(INVOICE, 'failed', 'tx');
      rows.set(INVOICE, invoice({ transactionId: 'tx-new' }));
      await service.settled(INVOICE, 'failed', 'tx-old');
      expect(store.patchInvoice).not.toHaveBeenCalled();
    });

    it('keeps the advertiser past due while another invoice is unpaid', async () => {
      rows.set(INVOICE, invoice({ status: 'failed', transactionId: 'tx' }));
      store.countInvoices.mockResolvedValue(1);
      await service.settled(INVOICE, 'succeeded', 'tx');
      expect(rows.get(INVOICE)?.status).toBe('paid');
      expect(store.setAdvertiserStatus).not.toHaveBeenCalled();
    });

    it('fails a pending invoice once on a failed or cancelled payment', async () => {
      rows.set(INVOICE, invoice());
      await service.settled(INVOICE, 'cancelled', 'tx');
      expect(rows.get(INVOICE)).toMatchObject({ status: 'failed', lastError: 'cancelled' });
      expect(announcer.paymentFailed).toHaveBeenCalledTimes(1);
      await service.settled(INVOICE, 'failed', 'tx');
      expect(announcer.paymentFailed).toHaveBeenCalledTimes(1);
    });

    it('changes nothing for a status that decides nothing', async () => {
      rows.set(INVOICE, invoice());
      await service.settled(INVOICE, 'pending', 'tx');
      expect(store.patchInvoice).not.toHaveBeenCalled();
    });
  });
});

/* ------------------------------------------------------------------- pricing */

describe('AdPricingService', () => {
  const LIMITS = { currency: 'GBP', minDailyMinor: 500, maxDailyMinor: 50_000 };
  let fees: { resolveFee: ReturnType<typeof vi.fn> };

  function pricing(config: Record<string, unknown> = {}) {
    fees = {
      resolveFee: vi.fn(async () => ({ row: { min: 20, max: 500 } })),
    };
    return new AdPricingService(fakeConfig(config) as never, fees as never);
  }

  it('names the currency from the budget limits, else the locale default', async () => {
    expect(await pricing({ 'ads.budget_limits': LIMITS }).currencyFor('GB')).toBe('GBP');
    const fallback = pricing({ 'locale.default_currency': 'EUR' });
    expect(await fallback.currencyFor(null)).toBe('EUR');
  });

  it('answers null for unset limits and rethrows any other failure', async () => {
    expect(await pricing().budgetLimitsOrNull(null)).toBeNull();
    const broken = new AdPricingService(
      { get: async () => Promise.reject(new Error('db down')) } as never,
      { resolveFee: vi.fn() } as never,
    );
    await expect(broken.budgetLimitsOrNull('GB')).rejects.toThrow('db down');
  });

  it('refuses an unpriced region, another currency and a budget out of bounds', async () => {
    expect((await refusal(pricing().assertBudget('GB', 'GBP', 1000))).reason).toBe('unconfigured');
    const priced = pricing({ 'ads.budget_limits': LIMITS });
    expect((await refusal(priced.assertBudget('GB', 'EUR', 1000))).reason).toBe(
      'currency_mismatch',
    );
    const low = await refusal(priced.assertBudget('GB', 'GBP', 100));
    expect(low.reason).toBe('budget_out_of_range');
    expect(low.details).toEqual({ minDailyMinor: 500, maxDailyMinor: 50_000 });
    expect((await refusal(priced.assertBudget(null, 'GBP', 60_000))).reason).toBe(
      'budget_out_of_range',
    );
    await priced.assertBudget('GB', 'GBP', 1000);
  });

  it('reads the bid bounds of each model’s stream', async () => {
    const service = pricing();
    expect(await service.boundsFor('cpc', 'GB', 'GBP', new Date())).toEqual({
      floorMinor: 20,
      ceilingMinor: 500,
    });
    expect(fees.resolveFee.mock.calls[0]?.[0]).toMatchObject({ stream: 'ad_cpc', region: 'GB' });
    fees.resolveFee.mockResolvedValue({ row: null });
    expect(await service.boundsFor('cpm', null, 'GBP', new Date())).toEqual({
      floorMinor: null,
      ceilingMinor: null,
    });
    expect(fees.resolveFee.mock.calls[1]?.[0]).toMatchObject({ stream: 'ad_cpm' });
    expect(fees.resolveFee.mock.calls[1]?.[0]).not.toHaveProperty('region');
  });

  it('answers null for a schedule in another currency and rethrows anything else', async () => {
    const service = pricing();
    fees.resolveFee.mockRejectedValueOnce(new FeeCurrencyMismatchError('ad_cpc', 'EUR', 'GBP'));
    expect(await service.boundsFor('cpc', 'GB', 'GBP', new Date())).toBeNull();
    fees.resolveFee.mockRejectedValueOnce(new Error('boom'));
    await expect(service.boundsFor('cpc', 'GB', 'GBP', new Date())).rejects.toThrow('boom');
  });

  it('refuses a bid below the floor or in an unpriced currency', async () => {
    const service = pricing();
    const below = await refusal(service.assertBid('cpc', 10, 'GB', 'GBP', new Date()));
    expect(below.reason).toBe('bid_below_floor');
    expect(below.details).toEqual({ floorMinor: 20, ceilingMinor: 500 });
    await service.assertBid('cpc', 30, 'GB', 'GBP', new Date());
    fees.resolveFee.mockRejectedValueOnce(new FeeCurrencyMismatchError('ad_cpc', 'EUR', 'GBP'));
    expect((await refusal(service.assertBid('cpc', 30, 'GB', 'GBP', new Date()))).reason).toBe(
      'currency_mismatch',
    );
    fees.resolveFee.mockResolvedValue({ row: null });
    await service.assertBid('cpc', 1, 'GB', 'GBP', new Date());
  });
});

/* --------------------------------------------------------------- advertisers */

describe('AdvertiserService', () => {
  let advertiser: AdvertiserRow | null;
  let store: {
    findAdvertiser: ReturnType<typeof vi.fn>;
    transaction: ReturnType<typeof vi.fn>;
    upsertAdvertiser: ReturnType<typeof vi.fn>;
    invoicesOf: ReturnType<typeof vi.fn>;
  };
  let rbac: { can: ReturnType<typeof vi.fn> };
  let billing: { hasSavedMethod: ReturnType<typeof vi.fn> };
  let service: AdvertiserService;

  beforeEach(() => {
    advertiser = {
      businessId: BUSINESS,
      billingUserId: PAYER,
      status: 'active',
      createdAt: new Date('2026-01-01T00:00:00Z'),
      updatedAt: new Date('2026-01-01T00:00:00Z'),
    };
    store = {
      findAdvertiser: vi.fn(async () => advertiser),
      transaction: vi.fn(async (work: (manager: unknown) => Promise<unknown>) => work({})),
      upsertAdvertiser: vi.fn(async () => advertiser),
      invoicesOf: vi.fn(async () => [invoice()]),
    };
    rbac = { can: vi.fn(async () => true) };
    billing = { hasSavedMethod: vi.fn(async () => true) };
    service = new AdvertiserService(store as never, rbac as never, billing as never);
  });

  it('shows a business that never advertised as a fresh advertiser with no card', async () => {
    advertiser = null;
    const view = await service.view(BUSINESS);
    expect(view.row).toMatchObject({ businessId: BUSINESS, billingUserId: null, status: 'active' });
    expect(view.hasPaymentMethod).toBe(false);
    expect(billing.hasSavedMethod).not.toHaveBeenCalled();
  });

  it('asks whether the billing member has a card', async () => {
    expect((await service.view(BUSINESS)).hasPaymentMethod).toBe(true);
  });

  it('makes only a member who manages billing the billing member', async () => {
    await service.setBillingMember(BUSINESS, PAYER);
    expect(store.upsertAdvertiser).toHaveBeenCalledWith(expect.anything(), BUSINESS, PAYER);
    rbac.can.mockResolvedValue(false);
    expect((await refusal(service.setBillingMember(BUSINESS, PAYER))).reason).toBe(
      'billing_member_not_allowed',
    );
  });

  it('is billable with a member who still manages billing and has a card', async () => {
    await service.assertBillable(BUSINESS);
  });

  it('refuses with a sentence for each missing precondition', async () => {
    const messages: string[] = [];
    advertiser = null;
    messages.push((await refusal(service.assertBillable(BUSINESS))).message);
    advertiser = {
      businessId: BUSINESS,
      billingUserId: PAYER,
      status: 'past_due',
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    messages.push((await refusal(service.assertBillable(BUSINESS))).message);
    advertiser = { ...advertiser, status: 'active' };
    rbac.can.mockResolvedValueOnce(false);
    messages.push((await refusal(service.assertBillable(BUSINESS))).message);
    billing.hasSavedMethod.mockResolvedValueOnce(false);
    messages.push((await refusal(service.assertBillable(BUSINESS))).message);
    expect(messages).toEqual([
      expect.stringContaining('Choose who pays'),
      expect.stringContaining('unpaid'),
      expect.stringContaining('no longer manages billing'),
      expect.stringContaining('no saved card'),
    ]);
  });

  it('lists invoices as wire shapes', async () => {
    const [first] = await service.invoices(BUSINESS);
    expect(first).toMatchObject({ id: INVOICE, amountMinor: 1234, status: 'pending' });
  });
});
