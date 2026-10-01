/**
 * `ApiBillingStore` — mappers and the "nothing happened" answers.
 *
 * Every conditional write here answers `null` (or an empty list) when it did
 * nothing, and the billing run and the detector depend on that answer to
 * decide whether to charge or file: a second run raises no invoice, a lost
 * claim charges nothing, a rescan files no case. The SQL itself runs against
 * PostgreSQL in the integration suite.
 */

import { describe, expect, it } from 'vitest';

import { ApiBillingStore } from '../../../../src/modules/monetization/public-api/billing/api-billing.store.js';
import { sqlHarness, type SqlHandler } from '../support/sql-harness.js';
import { ACTOR, APPLICATION, BUSINESS, PLAN } from './support/public-api-fakes.js';
import { businessOwner } from '../../../../src/modules/monetization/public-api/public-api.owner.js';

const AT = '2026-09-01T10:00:00.000Z';

function build(handler?: SqlHandler) {
  const h = sqlHarness(handler);
  return { ...h, store: new ApiBillingStore(h.dataSource) };
}

const RAW_ACCOUNT = {
  business_id: BUSINESS,
  billing_user_id: null,
  created_at: AT,
  updated_at: new Date(AT),
};

const RAW_INVOICE = {
  id: 'inv-1',
  application_id: APPLICATION,
  month: '2026-08',
  business_id: BUSINESS,
  api_plan_id: PLAN,
  plan_price_minor: '2500',
  overage_calls: '10',
  overage_amount_minor: '50',
  amount_minor: '2550',
  currency: 'USD',
  billing_user_id: ACTOR,
  status: 'paid',
  attempts: '2',
  transaction_id: 'tx-1',
  last_error: null,
  paid_at: AT,
  created_at: AT,
  updated_at: AT,
};

const RAW_DETECTION = {
  id: 'det-1',
  application_id: APPLICATION,
  business_id: BUSINESS,
  day: new Date('2026-09-01T00:00:00.000Z'),
  kind: 'burst',
  observed: '90',
  threshold: '50',
  case_id: null,
  created_at: AT,
};

describe('ApiBillingStore — accounts', () => {
  it('finds an account, null when there is none', async () => {
    const found = build(() => [RAW_ACCOUNT]);
    expect(await found.store.findAccount(businessOwner(BUSINESS))).toMatchObject({
      businessId: BUSINESS,
      billingUserId: null,
    });
    expect(await build(() => []).store.findAccount(businessOwner(BUSINESS))).toBeNull();
  });

  it('upserts an account and throws when the upsert answers nothing', async () => {
    const h = build(() => [{ ...RAW_ACCOUNT, billing_user_id: ACTOR }]);
    expect((await h.store.upsertAccount(businessOwner(BUSINESS), ACTOR)).billingUserId).toBe(ACTOR);
    expect(h.calls[0]?.params).toEqual([BUSINESS, ACTOR]);
    await expect(
      build(() => []).store.upsertAccount(businessOwner(BUSINESS), ACTOR),
    ).rejects.toThrow('returned nothing');
  });

  it('lists past-due applications of a business', async () => {
    const h = build(() => [{ id: 'a' }, { id: 'b' }]);
    expect(await h.store.pastDueApplicationsOf(businessOwner(BUSINESS))).toEqual(['a', 'b']);
  });
});

describe('ApiBillingStore — invoices', () => {
  it('lists closed months to invoice, always as closed', async () => {
    const h = build(() => [
      {
        application_id: APPLICATION,
        month: '2026-08',
        api_plan_id: PLAN,
        included_calls: '1000',
        calls: '1200',
        overage_calls: '200',
        overage_amount_minor: '100',
        currency: 'USD',
        fee_schedule_id: 'fee-1',
        status: 'whatever',
        computed_at: AT,
        closed_at: null,
      },
    ]);
    const [month] = await h.store.closedMonthsToInvoice(10);
    expect(month).toMatchObject({
      calls: 1200,
      overageCalls: 200,
      feeScheduleId: 'fee-1',
      status: 'closed',
      closedAt: null,
    });
    expect(h.calls[0]?.params).toEqual([10]);
  });

  it('locks an application’s billing under its own scope', async () => {
    const h = build();
    await h.store.lockApplicationBilling(APPLICATION, h.manager);
    expect(h.calls[0]?.params).toEqual([`api-billing:${APPLICATION}`]);
  });

  it('inserts an invoice — null when one already existed', async () => {
    const invoice = {
      applicationId: APPLICATION,
      month: '2026-08',
      owner: businessOwner(BUSINESS),
      apiPlanId: PLAN,
      planPriceMinor: 2500,
      overageCalls: 10,
      overageAmountMinor: 50,
      amountMinor: 2550,
      currency: 'USD' as const,
      billingUserId: ACTOR,
      status: 'pending' as const,
    };
    const h = build(() => [RAW_INVOICE]);
    const row = await h.store.insertInvoice(invoice, h.manager);
    expect(row).toMatchObject({
      planPriceMinor: 2500,
      amountMinor: 2550,
      attempts: 2,
      transactionId: 'tx-1',
      lastError: null,
    });
    expect(row?.paidAt?.toISOString()).toBe(AT);
    expect(h.calls[0]?.params).toHaveLength(12);
    const none = build(() => []);
    expect(await none.store.insertInvoice(invoice, none.manager)).toBeNull();
  });

  it('finds and locks an invoice, null when absent', async () => {
    const h = build(() => [{ ...RAW_INVOICE, paid_at: null, billing_user_id: null }]);
    expect((await h.store.findInvoice('inv-1'))?.paidAt).toBeNull();
    expect((await h.store.findInvoice('inv-1', h.manager))?.billingUserId).toBeNull();
    expect((await h.store.lockInvoice('inv-1', h.manager))?.id).toBe('inv-1');
    const none = build(() => []);
    expect(await none.store.findInvoice('x')).toBeNull();
    expect(await none.store.lockInvoice('x', none.manager)).toBeNull();
  });

  it('claims an attempt once: the loser of a race gets null', async () => {
    const won = build(() => [RAW_INVOICE]);
    expect((await won.store.claimAttempt('inv-1', 1))?.id).toBe('inv-1');
    expect(won.calls[0]?.params).toEqual(['inv-1', 1]);
    expect((await won.store.claimManualAttempt('inv-1', 1))?.id).toBe('inv-1');
    const lost = build(() => []);
    expect(await lost.store.claimAttempt('inv-1', 1)).toBeNull();
    expect(await lost.store.claimManualAttempt('inv-1', 1)).toBeNull();
  });

  it('cites, pays and fails an invoice with the values given', async () => {
    const h = build();
    const at = new Date(AT);
    await h.store.citeTransaction('inv-1', null);
    await h.store.markPaid('inv-1', 'tx-1', at, h.manager);
    await h.store.markFailed('inv-1', 'card_declined', h.manager);
    expect(h.calls.map((call) => call.params)).toEqual([
      ['inv-1', null],
      ['inv-1', 'tx-1', at],
      ['inv-1', 'card_declined'],
    ]);
  });

  it('counts failed invoices — zero when no row comes back', async () => {
    const h = build(() => [{ n: '3' }]);
    expect(await h.store.countFailed(APPLICATION, h.manager)).toBe(3);
    const none = build(() => []);
    expect(await none.store.countFailed(APPLICATION, none.manager)).toBe(0);
  });

  it('sets a billing status', async () => {
    const h = build();
    await h.store.setBillingStatus(APPLICATION, 'past_due', h.manager);
    expect(h.calls[0]?.params).toEqual([APPLICATION, 'past_due']);
  });

  it('lists pending and business invoices', async () => {
    const h = build(() => [RAW_INVOICE]);
    expect(await h.store.pendingInvoices(5)).toHaveLength(1);
    expect(await h.store.invoicesOf(businessOwner(BUSINESS), 5)).toHaveLength(1);
    expect(h.calls[1]?.params).toEqual([BUSINESS, null, 5]);
  });

  it('pages admin invoices with and without filters', async () => {
    const h = build((sql) => (sql.includes('count(*)') ? [{ n: '4' }] : [RAW_INVOICE]));
    const page = await h.store.adminInvoices({ limit: 2, offset: 0 });
    expect(page.total).toBe(4);
    expect(h.calls.find((call) => call.sql.includes('LIMIT'))?.params).toEqual([
      null,
      null,
      null,
      2,
      0,
    ]);
    const empty = build(() => []);
    expect(
      await empty.store.adminInvoices({
        status: 'failed',
        businessId: BUSINESS,
        limit: 2,
        offset: 0,
      }),
    ).toEqual({ items: [], total: 0 });
    expect(empty.calls[0]?.params.slice(0, 2)).toEqual(['failed', BUSINESS]);
  });
});

describe('ApiBillingStore — signals and detections', () => {
  it('writes no signals for an empty flush, and columns otherwise', async () => {
    const h = build();
    await h.store.upsertSignals([]);
    expect(h.calls).toHaveLength(0);
    await h.store.upsertSignals([
      { applicationId: APPLICATION, day: '2026-09-01', signal: 'paged', count: 3 },
    ]);
    expect(h.calls[0]?.params).toEqual([[APPLICATION], ['2026-09-01'], ['paged'], [3]]);
  });

  it('reads a day’s signals with their business', async () => {
    const h = build(() => [
      { application_id: APPLICATION, business_id: BUSINESS, signal: 'paged', count: '7' },
    ]);
    expect(await h.store.signalsOn('2026-09-01')).toEqual([
      {
        applicationId: APPLICATION,
        businessId: BUSINESS,
        networkId: null,
        signal: 'paged',
        count: 7,
      },
    ]);
  });

  it('records a detection once — null on a rescan', async () => {
    const input = {
      applicationId: APPLICATION,
      owner: businessOwner(BUSINESS),
      day: '2026-09-01',
      kind: 'burst' as const,
      observed: 90,
      threshold: 50,
    };
    const h = build(() => [RAW_DETECTION]);
    expect(await h.store.recordDetection(input)).toMatchObject({
      day: '2026-09-01',
      observed: 90,
      threshold: 50,
      caseId: null,
    });
    expect(await build(() => []).store.recordDetection(input)).toBeNull();
  });

  it('cites a case on a detection', async () => {
    const h = build();
    await h.store.citeCase('det-1', 'case-1');
    expect(h.calls[0]?.params).toEqual(['det-1', 'case-1']);
  });

  it('pages detections with and without an application', async () => {
    const h = build((sql) =>
      sql.includes('count(*)')
        ? [{ n: '1' }]
        : [{ ...RAW_DETECTION, day: '2026-09-02', case_id: 'c' }],
    );
    const page = await h.store.detections({ limit: 1, offset: 0 });
    expect(page).toMatchObject({ total: 1, items: [{ day: '2026-09-02', caseId: 'c' }] });
    const empty = build(() => []);
    expect(
      await empty.store.detections({ applicationId: APPLICATION, limit: 1, offset: 0 }),
    ).toEqual({ items: [], total: 0 });
  });
});

describe('ApiBillingStore — alerts', () => {
  it('reads the alerts sent as numbers', async () => {
    const h = build(() => [{ percent: '80' }, { percent: 100 }]);
    expect(await h.store.alertsSent(APPLICATION, '2026-09')).toEqual([80, 100]);
  });

  it('records nothing for no percentages, and answers only what landed', async () => {
    const h = build(() => [{ percent: 80 }]);
    expect(await h.store.recordAlerts(APPLICATION, '2026-09', [])).toEqual([]);
    expect(h.calls).toHaveLength(0);
    expect(await h.store.recordAlerts(APPLICATION, '2026-09', [80, 100])).toEqual([80]);
    expect(h.calls[0]?.params).toEqual([APPLICATION, '2026-09', [80, 100]]);
  });
});

describe('ApiBillingStore — data rights', () => {
  it('reads the rows naming the payer', async () => {
    const h = build((sql) =>
      sql.includes('api_billing_accounts') ? [RAW_ACCOUNT] : [RAW_INVOICE],
    );
    const rows = await h.store.billingRowsOf(ACTOR);
    expect(rows.accounts).toHaveLength(1);
    expect(rows.invoices[0]?.id).toBe('inv-1');
  });

  it('detaches the payer, summing both counts', async () => {
    const h = build((sql) => (sql.includes('api_billing_accounts') ? [{ n: '1' }] : []));
    expect(await h.store.detachPayer(ACTOR)).toBe(1);
    expect(h.calls).toHaveLength(2);
  });

  it('runs a transaction on the data source', async () => {
    const h = build(() => [RAW_INVOICE]);
    expect((await h.store.transaction((m) => h.store.lockInvoice('inv-1', m)))?.id).toBe('inv-1');
  });
});
