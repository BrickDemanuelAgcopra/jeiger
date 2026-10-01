/**
 * P91b · invoicing the public API — `ApiInvoiceService`, `ApiBillingAccountService`
 * and the gateway's `past_due` refusal (ADR-119 §2–§4).
 */

import { HttpException } from '@nestjs/common';
import type { TransactionStatus } from '@jeiger/contracts';
import { beforeEach, describe, expect, it } from 'vitest';

import type {
  ApiBillingPort,
  ApiChargeOutcome,
  ApiChargeRequest,
  ApiCheckoutRequest,
} from '../../../../src/modules/commerce/api-billing/api-billing.port.js';
import { ApiBillingAccountService } from '../../../../src/modules/monetization/public-api/billing/api-billing-account.service.js';
import type { ApiBillingAnnouncer } from '../../../../src/modules/monetization/public-api/billing/api-billing.announcer.js';
import { formatMinor } from '../../../../src/modules/monetization/public-api/billing/api-billing.announcer.js';
import type { ApiBillingStore } from '../../../../src/modules/monetization/public-api/billing/api-billing.store.js';
import {
  ApiInvoiceService,
  STALE_ATTEMPT_MS,
} from '../../../../src/modules/monetization/public-api/billing/api-invoice.service.js';
import { ApiPaymentListener } from '../../../../src/modules/monetization/public-api/billing/api-payment.listener.js';
import { ApiCallerResolver } from '../../../../src/modules/monetization/public-api/gateway/api-caller.resolver.js';
import {
  PublicApiRejectedError,
  toHttpException,
} from '../../../../src/modules/monetization/public-api/public-api.errors.js';
import type { PublicApiStore } from '../../../../src/modules/monetization/public-api/public-api.store.js';
import type { ApiInvoiceRow } from '../../../../src/modules/monetization/public-api/public-api.types.js';
import { FakeBillingStore, monthRow } from './support/billing-fakes.js';
import {
  APPLICATION,
  BUSINESS,
  DEFAULT_CONFIG,
  OTHER_BUSINESS,
  applicationRow,
  fakeConfig,
  planRow,
} from './support/public-api-fakes.js';
import { businessOwner } from '../../../../src/modules/monetization/public-api/public-api.owner.js';

const PAYER = '0e0e0e0e-0000-4000-8000-000000000001';

const status = (reason: PublicApiRejectedError['reason']): number =>
  toHttpException(new PublicApiRejectedError(reason, 'x')).getStatus();

class FakeBilling implements ApiBillingPort {
  readonly charges: ApiChargeRequest[] = [];
  readonly checkouts: ApiCheckoutRequest[] = [];
  readonly refunds: string[] = [];
  readonly statuses = new Map<string, TransactionStatus>();
  next: ApiChargeOutcome = { status: 'succeeded', transactionId: 'tx-1' };
  private count = 0;

  async hasSavedMethod(userId: string): Promise<boolean> {
    return userId === PAYER;
  }

  async chargeSaved(request: ApiChargeRequest): Promise<ApiChargeOutcome> {
    this.charges.push(request);
    return this.next;
  }

  async checkout(request: ApiCheckoutRequest) {
    this.checkouts.push(request);
    this.count += 1;
    return {
      transactionId: `manual-${String(this.count)}`,
      status: 'pending' as const,
      clientSecret: 'pi_secret',
    };
  }

  async refund(transactionId: string): Promise<void> {
    this.refunds.push(transactionId);
  }

  async statusOf(transactionId: string): Promise<TransactionStatus | null> {
    return this.statuses.get(transactionId) ?? null;
  }
}

class FakeAnnouncer {
  readonly failed: { invoice: ApiInvoiceRow; name: string }[] = [];
  async paymentFailed(invoice: ApiInvoiceRow, name: string): Promise<void> {
    this.failed.push({ invoice, name });
  }
}

const providers = {
  describe: async (ids: readonly string[]) =>
    new Map(ids.map((id) => [id, { businessId: id, name: 'Acme', country: 'US' }])),
};

let store: FakeBillingStore;
let billing: FakeBilling;
let announcer: FakeAnnouncer;
let invoices: ApiInvoiceService;
let plan = planRow({ priceMinor: 2_500 });

function apiStore(): PublicApiStore {
  return {
    findApplication: async (id: string) => (id === APPLICATION ? applicationRow() : null),
    findPlan: async () => plan,
  } as unknown as PublicApiStore;
}

beforeEach(() => {
  store = new FakeBillingStore();
  billing = new FakeBilling();
  announcer = new FakeAnnouncer();
  plan = planRow({ priceMinor: 2_500 });
  invoices = new ApiInvoiceService(
    store as unknown as ApiBillingStore,
    apiStore(),
    announcer as unknown as ApiBillingAnnouncer,
    billing,
    providers as never,
  );
  store.accounts.set(`business:${BUSINESS}`, {
    businessId: BUSINESS,
    networkId: null,
    billingUserId: PAYER,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
});

describe('ApiInvoiceService.run', () => {
  it('raises one invoice per closed month with its terms fixed, and charges the billing member once', async () => {
    store.closed.push(monthRow());
    expect(await invoices.run()).toEqual({ raised: 1, charged: 1, failed: 0, reconciled: 0 });

    const [invoice] = store.invoices.values();
    expect(invoice).toMatchObject({
      status: 'paid',
      planPriceMinor: 2_500,
      overageAmountMinor: 4,
      amountMinor: 2_504,
      billingUserId: PAYER,
      attempts: 1,
      transactionId: 'tx-1',
    });
    expect(billing.charges).toEqual([
      expect.objectContaining({
        payerUserId: PAYER,
        businessId: BUSINESS,
        amount: 2_504,
        currency: 'USD',
        region: 'US',
        reference: invoice?.id,
        idempotencyKey: `api-invoice:${invoice?.id ?? ''}:1`,
      }),
    ]);

    // A later tier edit cannot move a month already invoiced, and a rerun raises nothing.
    plan = planRow({ priceMinor: 99_999 });
    expect(await invoices.run()).toEqual({ raised: 0, charged: 0, failed: 0, reconciled: 0 });
    expect(billing.charges).toHaveLength(1);
  });

  it('records a month that cost nothing without charging it', async () => {
    plan = planRow({ priceMinor: 0 });
    store.closed.push(monthRow({ overageCalls: 0, overageAmountMinor: 0 }));
    await invoices.run();
    expect([...store.invoices.values()][0]?.status).toBe('nothing_due');
    expect(billing.charges).toEqual([]);
  });

  it('fails a declined invoice, makes the application past due, and tells the billing member', async () => {
    store.closed.push(monthRow());
    billing.next = { status: 'failed', transactionId: 'tx-9', code: 'card_declined' };
    expect(await invoices.run()).toMatchObject({ raised: 1, charged: 1, failed: 1 });
    const [invoice] = store.invoices.values();
    expect(invoice).toMatchObject({ status: 'failed', lastError: 'card_declined' });
    expect(store.billingStatus.get(APPLICATION)).toBe('past_due');
    expect(announcer.failed).toHaveLength(1);
    expect(announcer.failed[0]?.name).toBe('CRM sync');

    // Nothing re-charges a failed invoice on its own (q516's rule).
    await invoices.run();
    expect(billing.charges).toHaveLength(1);
  });

  it('fails an invoice nobody pays for as no_billing_member, without asking commerce', async () => {
    store.accounts.clear();
    store.closed.push(monthRow());
    await invoices.run();
    expect([...store.invoices.values()][0]).toMatchObject({
      status: 'failed',
      lastError: 'no_billing_member',
      billingUserId: null,
    });
    expect(billing.charges).toEqual([]);
    expect(store.billingStatus.get(APPLICATION)).toBe('past_due');
  });

  it('leaves a charge in flight pending, then settles it from the ledger when the webhook is lost', async () => {
    store.closed.push(monthRow());
    billing.next = { status: 'pending', transactionId: 'tx-debit' };
    await invoices.run();
    expect([...store.invoices.values()][0]?.status).toBe('pending');

    billing.statuses.set('tx-debit', 'succeeded');
    expect(await invoices.run()).toMatchObject({ charged: 0, reconciled: 1 });
    expect([...store.invoices.values()][0]?.status).toBe('paid');
    expect(billing.charges).toHaveLength(1);
  });

  it('charges an attempt nobody cited again only once it is stale', async () => {
    store.closed.push(monthRow());
    const raised = await invoices.raise(monthRow());
    // The process died between the claim and the provider's answer.
    await store.claimAttempt(raised?.id ?? '', 0);
    await invoices.run(new Date(raised?.updatedAt.getTime() ?? 0));
    expect(billing.charges).toHaveLength(0);
    await invoices.run(new Date((raised?.updatedAt.getTime() ?? 0) + STALE_ATTEMPT_MS));
    expect(billing.charges.map((charge) => charge.idempotencyKey)).toEqual([
      `api-invoice:${raised?.id ?? ''}:2`,
    ]);
  });

  it('never charges an attempt another run already claimed', async () => {
    const raised = await invoices.raise(monthRow());
    if (raised === null) throw new Error('not raised');
    await store.claimAttempt(raised.id, 0);
    expect(await invoices.charge(raised)).toBeNull();
    expect(billing.charges).toEqual([]);
  });

  it('refuses to bill a month metered in another currency than its tier now uses', async () => {
    plan = planRow({ priceMinor: 100, currency: 'EUR' });
    store.closed.push(monthRow());
    await expect(invoices.run()).rejects.toThrow('the API billing run failed for 1 invoice(s)');
    expect(store.invoices.size).toBe(0);
  });

  it('takes the application billing lock for every standing change', async () => {
    store.closed.push(monthRow());
    billing.next = { status: 'failed', transactionId: 'tx-9', code: 'card_declined' };
    await invoices.run();
    expect(store.locks.every((id) => id === APPLICATION)).toBe(true);
    expect(store.locks.length).toBeGreaterThanOrEqual(2);
  });
});

describe('ApiInvoiceService.settled and payByHand', () => {
  async function failedInvoice(): Promise<ApiInvoiceRow> {
    store.closed.push(monthRow());
    billing.next = { status: 'failed', transactionId: 'tx-declined', code: 'card_declined' };
    await invoices.run();
    const [invoice] = store.invoices.values();
    if (invoice === undefined) throw new Error('no invoice');
    return invoice;
  }

  it('pays a failed invoice by hand and lifts past_due only when nothing else is unpaid', async () => {
    const invoice = await failedInvoice();
    const other = await store.insertInvoice({
      applicationId: APPLICATION,
      month: '2026-07',
      owner: businessOwner(BUSINESS),
      apiPlanId: invoice.apiPlanId,
      planPriceMinor: 10,
      overageCalls: 0,
      overageAmountMinor: 0,
      amountMinor: 10,
      currency: 'USD',
      billingUserId: PAYER,
      status: 'pending',
    });
    await store.markFailed(other?.id ?? '', 'card_declined');

    const attempt = await invoices.payByHand(businessOwner(BUSINESS), invoice.id, PAYER, undefined);
    expect(billing.checkouts[0]).toMatchObject({
      amount: 2_504,
      reference: invoice.id,
      idempotencyKey: `api-invoice:${invoice.id}:2`,
    });
    await invoices.settled(invoice.id, 'succeeded', attempt.transactionId);
    expect(store.invoices.get(invoice.id)?.status).toBe('paid');
    expect(store.billingStatus.get(APPLICATION)).toBe('past_due');

    const second = await invoices.payByHand(
      businessOwner(BUSINESS),
      other?.id ?? '',
      PAYER,
      undefined,
    );
    await invoices.settled(other?.id ?? '', 'succeeded', second.transactionId);
    expect(store.billingStatus.get(APPLICATION)).toBe('current');
  });

  it('refuses to take money for somebody else’s invoice, or one that is not failed', async () => {
    const invoice = await failedInvoice();
    await expect(
      invoices.payByHand(businessOwner(OTHER_BUSINESS), invoice.id, PAYER, undefined),
    ).rejects.toMatchObject({ reason: 'not_found' });
    await store.markPaid(invoice.id, 'tx', new Date());
    await expect(
      invoices.payByHand(businessOwner(BUSINESS), invoice.id, PAYER, undefined),
    ).rejects.toMatchObject({
      reason: 'not_payable',
    });
  });

  it('ignores the late failure of an attempt the invoice no longer cites', async () => {
    const invoice = await failedInvoice();
    await invoices.payByHand(businessOwner(BUSINESS), invoice.id, PAYER, undefined);
    await invoices.settled(invoice.id, 'failed', 'tx-declined');
    expect(store.invoices.get(invoice.id)).toMatchObject({ status: 'failed' });
    expect(announcer.failed).toHaveLength(1);
  });

  it('refunds a second payment for an invoice already paid, and ignores a redelivered first', async () => {
    store.closed.push(monthRow());
    await invoices.run();
    const [invoice] = store.invoices.values();
    await invoices.settled(invoice?.id ?? '', 'succeeded', 'tx-1');
    expect(billing.refunds).toEqual([]);
    await invoices.settled(invoice?.id ?? '', 'succeeded', 'tx-other');
    expect(billing.refunds).toEqual(['tx-other']);
  });

  it('is what the api.payment.updated listener calls, and a malformed envelope is ignored', async () => {
    const invoice = await failedInvoice();
    const attempt = await invoices.payByHand(businessOwner(BUSINESS), invoice.id, PAYER, undefined);
    const listener = new ApiPaymentListener(invoices);
    await listener.onPayment({ id: 'e0', payload: { status: 'succeeded' } } as never);
    expect(store.invoices.get(invoice.id)?.status).toBe('failed');
    await listener.onPayment({
      id: 'e1',
      payload: { transactionId: attempt.transactionId, status: 'succeeded', reference: invoice.id },
    } as never);
    expect(store.invoices.get(invoice.id)?.status).toBe('paid');
  });
});

describe('ApiBillingAccountService', () => {
  function accounts(allowed: boolean) {
    return new ApiBillingAccountService(
      store as unknown as ApiBillingStore,
      { can: async () => allowed } as never,
      billing,
    );
  }

  it('makes a member who manages billing the payer, and reports the card and what is past due', async () => {
    store.accounts.clear();
    store.billingStatus.set(APPLICATION, 'past_due');
    expect(await accounts(true).setBillingMember(businessOwner(BUSINESS), PAYER)).toEqual({
      ownerType: 'business',
      businessId: BUSINESS,
      networkId: null,
      billingUserId: PAYER,
      hasPaymentMethod: true,
      pastDueApplicationIds: [APPLICATION],
    });
  });

  it('refuses a member who does not manage billing', async () => {
    await expect(
      accounts(false).setBillingMember(businessOwner(BUSINESS), PAYER),
    ).rejects.toMatchObject({
      reason: 'billing_member_not_allowed',
    });
  });
});

describe('the gateway and the refusals', () => {
  it('answers 402 past_due for an application with an unpaid invoice, after the suspension check', async () => {
    const application = applicationRow({ billingStatus: 'past_due' });
    const resolver = new ApiCallerResolver(
      {} as never,
      {} as never,
      { cached: async () => ({ allowed: true }) } as never,
      fakeConfig(DEFAULT_CONFIG),
    );
    (resolver as unknown as { authenticate: () => Promise<unknown> }).authenticate = async () => ({
      application,
      plan: planRow(),
      scopes: ['places:read'],
      credential: { kind: 'oauth', id: 'c' },
    });
    const refused = await resolver.resolve('x', undefined).catch((error: unknown) => error);
    expect((refused as PublicApiRejectedError).reason).toBe('past_due');
    const http = toHttpException(refused as PublicApiRejectedError);
    expect(http).toBeInstanceOf(HttpException);
    expect(http.getStatus()).toBe(402);

    (resolver as unknown as { authenticate: () => Promise<unknown> }).authenticate = async () => ({
      application: applicationRow({
        status: 'suspended',
        suspendedAt: new Date(),
        suspendedReason: 'abuse',
        billingStatus: 'past_due',
      }),
      plan: planRow(),
      scopes: ['places:read'],
      credential: { kind: 'oauth', id: 'c' },
    });
    // A suspension is the administrator's word and is said first.
    expect(await resolver.resolve('x', undefined).catch((error: unknown) => error)).toMatchObject({
      reason: 'suspended',
    });
  });

  it('maps each P91b refusal to the status a client can act on', () => {
    expect(status('past_due')).toBe(402);
    expect(status('billing_member_not_allowed')).toBe(403);
    expect(status('not_payable')).toBe(409);
  });

  it('writes money without a float', () => {
    expect(formatMinor(2_504, 'USD')).toBe('$25.04');
    expect(formatMinor(1_000, 'JPY')).toBe('¥1,000');
  });
});
