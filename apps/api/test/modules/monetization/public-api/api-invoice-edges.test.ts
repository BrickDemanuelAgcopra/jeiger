/**
 * `ApiInvoiceService` — the edges `billing.test.ts` does not walk.
 *
 * Each case is a way a billing run meets a row it did not expect: a month
 * that is not closed, a month whose application or tier has gone, a claim
 * another run won, a settlement for an invoice that no longer exists, a
 * failure for an attempt the invoice no longer cites, a provider that cannot
 * say where a business is. None of them may charge twice or fail silently —
 * a run that could not finish throws after doing everything else.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiInvoiceService } from '../../../../src/modules/monetization/public-api/billing/api-invoice.service.js';
import type { ApiInvoiceRow } from '../../../../src/modules/monetization/public-api/public-api.types.js';
import { PublicApiRejectedError } from '../../../../src/modules/monetization/public-api/public-api.errors.js';
import { monthRow } from './support/billing-fakes.js';
import { APPLICATION, BUSINESS, applicationRow, planRow } from './support/public-api-fakes.js';
import { argOf } from '../support/mock-args.js';
import { businessOwner } from '../../../../src/modules/monetization/public-api/public-api.owner.js';

const PAYER = '0e0e0e0e-0000-4000-8000-000000000001';
const NOW = new Date('2026-09-10T00:00:00.000Z');

function invoice(over: Partial<ApiInvoiceRow> = {}): ApiInvoiceRow {
  return {
    id: 'inv-1',
    applicationId: APPLICATION,
    month: '2026-08',
    businessId: BUSINESS,
    networkId: null,
    apiPlanId: 'plan',
    planPriceMinor: 2500,
    overageCalls: 0,
    overageAmountMinor: 0,
    amountMinor: 2500,
    currency: 'USD',
    billingUserId: PAYER,
    status: 'pending',
    attempts: 0,
    transactionId: null,
    lastError: null,
    paidAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  };
}

function build() {
  const manager = {};
  const store = {
    closedMonthsToInvoice: vi.fn(async () => [] as ReturnType<typeof monthRow>[]),
    pendingInvoices: vi.fn(async () => [] as ApiInvoiceRow[]),
    findAccount: vi.fn(async () => null as { billingUserId: string | null } | null),
    transaction: vi.fn(async (work: (m: object) => Promise<unknown>) => work(manager)),
    lockApplicationBilling: vi.fn(async () => undefined),
    insertInvoice: vi.fn(async () => invoice()),
    claimAttempt: vi.fn(
      async (_id: string, attempts: number) =>
        invoice({ attempts: attempts + 1 }) as ApiInvoiceRow | null,
    ),
    claimManualAttempt: vi.fn(
      async () => invoice({ status: 'failed', attempts: 2 }) as ApiInvoiceRow | null,
    ),
    citeTransaction: vi.fn(async () => undefined),
    findInvoice: vi.fn(async () => invoice() as ApiInvoiceRow | null),
    lockInvoice: vi.fn(async () => invoice() as ApiInvoiceRow | null),
    markPaid: vi.fn(async () => undefined),
    markFailed: vi.fn(async () => undefined),
    countFailed: vi.fn(async () => 0),
    setBillingStatus: vi.fn(async () => undefined),
  };
  const api = {
    findApplication: vi.fn(
      async () => applicationRow() as ReturnType<typeof applicationRow> | null,
    ),
    findPlan: vi.fn(async () => planRow({ priceMinor: 2500 }) as ReturnType<typeof planRow> | null),
  };
  const announcer = { paymentFailed: vi.fn(async () => undefined) };
  const billing = {
    chargeSaved: vi.fn(async () => ({
      status: 'succeeded' as string,
      transactionId: 'tx-1' as string | null,
      code: undefined as string | undefined,
    })),
    checkout: vi.fn(async () => ({
      transactionId: 'manual-1',
      status: 'pending' as string,
      clientSecret: 'secret',
    })),
    refund: vi.fn(async () => undefined),
    statusOf: vi.fn(async () => null as string | null),
  };
  const providers = {
    describe: vi.fn(
      async (ids: readonly string[]) => new Map(ids.map((id) => [id, { country: 'US' }])),
    ),
  };
  const service = new ApiInvoiceService(
    store as never,
    api as never,
    announcer as never,
    billing as never,
    providers as never,
  );
  return { service, store, api, announcer, billing, providers, manager };
}

let h: ReturnType<typeof build>;
beforeEach(() => {
  h = build();
});

describe('ApiInvoiceService.raise', () => {
  it('raises nothing for a month that is not closed', async () => {
    expect(await h.service.raise(monthRow({ status: 'open' }))).toBeNull();
    expect(h.api.findApplication).not.toHaveBeenCalled();
  });

  it('refuses a month whose application or tier is gone', async () => {
    h.api.findApplication.mockResolvedValueOnce(null);
    await expect(h.service.raise(monthRow({ status: 'closed' }))).rejects.toThrow(
      'missing application',
    );
    h.api.findPlan.mockResolvedValueOnce(null);
    await expect(h.service.raise(monthRow({ status: 'closed' }))).rejects.toThrow('missing tier');
  });

  it('raises with no payer when the business has no billing account', async () => {
    await h.service.raise(monthRow({ status: 'closed', currency: 'USD' }));
    expect(argOf(h.store.insertInvoice, 0)).toMatchObject({ billingUserId: null });
  });
});

describe('ApiInvoiceService.run', () => {
  it('finishes the rest and then throws when one invoice could not be raised or charged', async () => {
    h.store.closedMonthsToInvoice.mockResolvedValueOnce([
      monthRow({ status: 'closed', currency: 'USD' }),
      monthRow({ status: 'closed', currency: 'USD', applicationId: 'gone' }),
    ]);
    h.api.findApplication
      .mockResolvedValueOnce(applicationRow())
      .mockRejectedValueOnce('not an error');
    h.store.pendingInvoices.mockResolvedValueOnce([invoice(), invoice({ id: 'inv-2' })]);
    h.store.claimAttempt.mockRejectedValueOnce(new Error('db down'));
    await expect(h.service.run(NOW)).rejects.toThrow('failed for 2 invoice(s)');
    expect(h.billing.chargeSaved).toHaveBeenCalledOnce();
  });

  it('counts nothing when every month was already invoiced and the claim was lost', async () => {
    h.store.closedMonthsToInvoice.mockResolvedValueOnce([
      monthRow({ status: 'closed', currency: 'USD' }),
    ]);
    h.store.insertInvoice.mockResolvedValueOnce(null as never);
    h.store.pendingInvoices.mockResolvedValueOnce([invoice()]);
    h.store.claimAttempt.mockResolvedValueOnce(null);
    expect(await h.service.run(NOW)).toEqual({ raised: 0, charged: 0, failed: 0, reconciled: 0 });
  });

  it('counts a no_method outcome as failed, and leaves a recent unclaimed attempt alone', async () => {
    h.store.pendingInvoices.mockResolvedValueOnce([
      invoice(),
      // Attempted a moment ago and never cited: not stale yet, nothing to reconcile.
      invoice({ id: 'inv-2', attempts: 1, updatedAt: NOW }),
    ]);
    h.billing.chargeSaved.mockResolvedValueOnce({
      status: 'no_method',
      transactionId: null,
      code: undefined,
    });
    expect(await h.service.run(NOW)).toEqual({ raised: 0, charged: 1, failed: 1, reconciled: 0 });
    expect(h.store.markFailed).toHaveBeenCalledWith('inv-1', 'no_method', h.manager);
  });

  it('reconciles a charge in flight only when the ledger has an outcome', async () => {
    h.store.pendingInvoices.mockResolvedValueOnce([
      invoice({ attempts: 1, transactionId: 'tx-a' }),
      invoice({ id: 'inv-2', attempts: 1, transactionId: 'tx-b' }),
    ]);
    h.billing.statusOf.mockResolvedValueOnce('pending').mockResolvedValueOnce('cancelled');
    h.store.findInvoice.mockResolvedValue(invoice({ id: 'inv-2', transactionId: 'tx-b' }));
    h.store.lockInvoice.mockResolvedValue(invoice({ id: 'inv-2', transactionId: 'tx-b' }));
    expect(await h.service.run(NOW)).toMatchObject({ reconciled: 1 });
    expect(h.store.markFailed).toHaveBeenCalledWith('inv-2', 'cancelled', h.manager);
  });
});

describe('ApiInvoiceService.charge', () => {
  it('uses the decline code, or "failed" when the provider gave none', async () => {
    h.billing.chargeSaved.mockResolvedValueOnce({
      status: 'failed',
      transactionId: 'tx-d',
      code: 'card_declined',
    });
    await h.service.charge(invoice());
    expect(h.store.citeTransaction).toHaveBeenCalledWith('inv-1', 'tx-d');
    expect(h.store.markFailed).toHaveBeenLastCalledWith('inv-1', 'card_declined', h.manager);

    h.billing.chargeSaved.mockResolvedValueOnce({
      status: 'failed',
      transactionId: null,
      code: undefined,
    });
    await h.service.charge(invoice());
    expect(h.store.markFailed).toHaveBeenLastCalledWith('inv-1', 'failed', h.manager);
  });

  it('leaves a pending charge for the webhook or the reconciliation', async () => {
    h.billing.chargeSaved.mockResolvedValueOnce({
      status: 'pending',
      transactionId: 'tx-p',
      code: undefined,
    });
    expect((await h.service.charge(invoice()))?.status).toBe('pending');
    expect(h.store.markPaid).not.toHaveBeenCalled();
    expect(h.store.markFailed).not.toHaveBeenCalled();
  });

  it('charges with no region when the provider cannot describe the business', async () => {
    h.providers.describe.mockRejectedValueOnce(new Error('down'));
    await h.service.charge(invoice());
    expect(argOf(h.billing.chargeSaved, 0)).toMatchObject({
      region: null,
      idempotencyKey: 'api-invoice:inv-1:1',
    });
    h.providers.describe.mockResolvedValueOnce(new Map());
    await h.service.charge(invoice());
    expect(argOf(h.billing.chargeSaved, 1)).toMatchObject({ region: null });
  });
});

describe('ApiInvoiceService.payByHand', () => {
  it('refuses when another attempt claimed the invoice first', async () => {
    h.store.findInvoice.mockResolvedValueOnce(invoice({ status: 'failed' }));
    h.store.claimManualAttempt.mockResolvedValueOnce(null);
    const error = await h.service
      .payByHand(businessOwner(BUSINESS), 'inv-1', PAYER, undefined)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PublicApiRejectedError);
    expect((error as PublicApiRejectedError).reason).toBe('not_payable');
  });

  it('refuses a missing invoice as not found', async () => {
    h.store.findInvoice.mockResolvedValueOnce(null);
    await expect(
      h.service.payByHand(businessOwner(BUSINESS), 'inv-1', PAYER, 'pm_1'),
    ).rejects.toMatchObject({
      reason: 'not_found',
    });
  });

  it('settles at once when the checkout succeeded synchronously', async () => {
    h.store.findInvoice.mockResolvedValueOnce(invoice({ status: 'failed' }));
    h.billing.checkout.mockResolvedValueOnce({
      transactionId: 'manual-ok',
      status: 'succeeded',
      clientSecret: 'secret',
    });
    h.store.findInvoice.mockResolvedValueOnce(invoice({ status: 'failed' }));
    h.store.lockInvoice.mockResolvedValueOnce(invoice({ status: 'failed' }));
    await h.service.payByHand(businessOwner(BUSINESS), 'inv-1', PAYER, 'pm_1');
    expect(argOf(h.billing.checkout, 0)).toMatchObject({
      paymentMethodId: 'pm_1',
      idempotencyKey: 'api-invoice:inv-1:2',
    });
    expect(h.store.markPaid).toHaveBeenCalledWith(
      'inv-1',
      'manual-ok',
      expect.any(Date),
      h.manager,
    );
  });
});

describe('ApiInvoiceService.settled', () => {
  it('ignores a payment for an invoice that does not exist', async () => {
    h.store.findInvoice.mockResolvedValueOnce(null);
    await h.service.settled('inv-x', 'succeeded', 'tx');
    expect(h.store.transaction).not.toHaveBeenCalled();
  });

  it('does nothing when the invoice vanished under the lock', async () => {
    h.store.lockInvoice.mockResolvedValueOnce(null);
    await h.service.settled('inv-1', 'succeeded', 'tx');
    expect(h.store.markPaid).not.toHaveBeenCalled();
    expect(h.billing.refund).not.toHaveBeenCalled();
  });

  it('refunds money for an invoice that owed nothing', async () => {
    h.store.lockInvoice.mockResolvedValueOnce(invoice({ status: 'nothing_due' }));
    await h.service.settled('inv-1', 'succeeded', 'tx-z');
    expect(h.billing.refund).toHaveBeenCalledWith('tx-z');
  });

  it('keeps past_due while another invoice is still failed', async () => {
    h.store.countFailed.mockResolvedValueOnce(1);
    await h.service.settled('inv-1', 'succeeded', 'tx-1');
    expect(h.store.markPaid).toHaveBeenCalled();
    expect(h.store.setBillingStatus).not.toHaveBeenCalled();
  });

  it('changes nothing for a status that is neither success nor failure', async () => {
    await h.service.settled('inv-1', 'pending', 'tx-1');
    expect(h.store.transaction).not.toHaveBeenCalled();
  });

  it('does not fail an invoice that is no longer pending, or cites another attempt under the lock', async () => {
    h.store.lockInvoice.mockResolvedValueOnce(invoice({ status: 'paid' }));
    await h.service.settled('inv-1', 'failed', 'tx-1');
    expect(h.store.markFailed).not.toHaveBeenCalled();

    // Read before the lock it cited nothing; under the lock it cites another attempt.
    h.store.lockInvoice.mockResolvedValueOnce(invoice({ transactionId: 'tx-newer' }));
    await h.service.settled('inv-1', 'failed', 'tx-1');
    expect(h.store.markFailed).not.toHaveBeenCalled();
    expect(h.announcer.paymentFailed).not.toHaveBeenCalled();
  });

  it('names the application generically when it cannot be read', async () => {
    h.api.findApplication.mockRejectedValueOnce(new Error('down'));
    await h.service.settled('inv-1', 'failed', 'tx-1');
    expect(h.announcer.paymentFailed).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'failed', lastError: 'failed' }),
      'Your application',
    );
    h.api.findApplication.mockResolvedValueOnce(null);
    await h.service.settled('inv-1', 'cancelled', 'tx-1');
    expect(h.announcer.paymentFailed).toHaveBeenLastCalledWith(
      expect.objectContaining({ lastError: 'cancelled' }),
      'Your application',
    );
  });

  it('fails nothing when the invoice has gone by the time it is failed', async () => {
    h.store.findInvoice.mockResolvedValueOnce(invoice()).mockResolvedValueOnce(null);
    await h.service.settled('inv-1', 'failed', 'tx-1');
    expect(h.store.transaction).not.toHaveBeenCalled();
  });
});
