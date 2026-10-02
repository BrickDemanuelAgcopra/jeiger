/**
 * The three money consoles below their guards (`MON-1`, `MON-5`, `PAY-1`;
 * feature map §28, §39).
 *
 * The router sweep proves each route carries `@AdminOnly()` — or, for payouts, a
 * scoped `permission.billing.manage` — and a permission whose `mutating` flag
 * matches the verb. Between that and the services sits the layer these consoles
 * are *made of*, and it had no unit coverage at all:
 *
 * 1. **Three refusal mappers, twenty reasons between them.** Each one decides
 *    whether a console shows a retry, a field error or an outage. The two that
 *    are not the obvious mapping are worth stating: `not_configured` and
 *    `countries_unset` are **503**s, because they describe this *deployment*
 *    rather than this request, and `not_refundable` is a **409**, because the
 *    transaction exists and its state is the problem.
 * 2. **Every money column is narrowed and every date is an ISO string.** A
 *    `bigint` that reached a JSON body as a string would render as `"1000"` in a
 *    revenue table, and a `null` arrival date must not become `0`.
 * 3. **A webhook row is projected without its payload.** The payload is a
 *    verified third-party document that can carry a customer's address; the
 *    console shows the delivery, not the contents.
 * 4. **Onboarding always mints a fresh link.** Stripe's account links expire in
 *    hours, so asking again for an account that exists has to be resumable — and
 *    the URLs point at the *dashboard*, not the API, because that is where Stripe
 *    sends the owner back to.
 */

import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import type { Principal } from '../../../src/modules/identity/identity.types.js';
import {
  AdminFinanceController,
  mapRefundError,
} from '../../../src/modules/commerce/finance/admin-finance.controller.js';
import {
  BusinessPayoutsController,
  MePayoutsController,
  mapConnectError,
} from '../../../src/modules/commerce/connect/connect.controller.js';
import { ConnectRejectedError } from '../../../src/modules/commerce/connect/connect.service.js';
import { RefundRejectedError } from '../../../src/modules/commerce/refunds/refund.service.js';
import { AdminFeesController } from '../../../src/modules/monetization/fees/admin-fees.controller.js';
import { FeeRejectedError } from '../../../src/modules/monetization/fees/fee.service.js';
import { FeeCurrencyMismatchError } from '../../../src/modules/monetization/fees/fee.port.js';

const ACTOR = { id: 'a0000000-0000-4000-8000-00000000000a' } as unknown as Principal;
const WINDOW = { from: '2026-03-01T00:00:00.000Z', to: '2026-04-01T00:00:00.000Z' } as never;

/*
 * ---------------------------------------------------------------------------
 * The finance console
 * ---------------------------------------------------------------------------
 */

const controllerWith = (parts: {
  finance?: Record<string, unknown>;
  invoices?: Record<string, unknown>;
  connect?: Record<string, unknown>;
  refunds?: Record<string, unknown>;
  storage?: Record<string, unknown>;
  lifetime?: Record<string, unknown>;
  checkouts?: Record<string, unknown>;
  analytics?: Record<string, unknown>;
}): AdminFinanceController =>
  new AdminFinanceController(
    {
      revenue: async () => [],
      recurringRevenue: async () => [],
      failures: async () => ({ failed: 0, failedAmount: 0, retriesScheduled: 0 }),
      taxAndCredits: async () => ({ tax: 0, credits: 0 }),
      reconcile: async () => ({ violations: 0 }),
      webhookLog: async () => [],
      fraudAlerts: async () => [],
      ...parts.finance,
    } as never,
    { list: async () => [], ...parts.invoices } as never,
    { listPayouts: async () => [], list: async () => [], ...parts.connect } as never,
    { refund: async () => ({ id: 'tx_refund' }), ...parts.refunds } as never,
    { signedGetUrl: async () => 'https://signed.test/x.pdf', ...parts.storage } as never,
    // TASK-092b · the lifetime reconciler every refund is followed by.
    { reconcile: async () => undefined, ...parts.lifetime } as never,
    // TASK-092g · the ad-free conversion report.
    { conversions: async () => undefined, ...parts.checkouts } as never,
    // TASK-092h · ARPU/ARPPU, cohorts, the forecast.
    { unitEconomics: async () => undefined, ...parts.analytics } as never,
    {
      fulfil: async () => false,
      reconcile: async () => 0,
      revokeAll: async () => 0,
      packForStoreProduct: async () => null,
    } as never,
  );

const payout = (over: Record<string, unknown>): Record<string, unknown> => ({
  id: 'po_1',
  payoutAccountId: 'pa_1',
  amount: '25000',
  currency: 'GBP',
  status: 'paid',
  arrivalDate: new Date('2026-03-05T00:00:00.000Z'),
  failureCode: null,
  createdAt: new Date('2026-03-04T00:00:00.000Z'),
  ...over,
});

const invoiceRow = (over: Record<string, unknown>): Record<string, unknown> => ({
  id: 'in_1',
  stripeInvoiceId: 'in_stripe',
  userId: 'u1',
  subscriptionId: null,
  transactionId: null,
  number: 'JEI-1',
  status: 'paid',
  amountDue: '800',
  amountPaid: '800',
  taxAmount: '0',
  creditAmount: '0',
  currency: 'GBP',
  periodStart: new Date('2026-03-01T00:00:00.000Z'),
  periodEnd: new Date('2026-04-01T00:00:00.000Z'),
  pdfObjectKey: 'invoices/in_1.pdf',
  hostedUrl: null,
  createdAt: new Date('2026-03-01T00:00:00.000Z'),
  ...over,
});

describe('the finance console', () => {
  it('turns the window strings into Dates for every read that takes one', async () => {
    const windows: unknown[] = [];
    const record = async (window: unknown) => {
      windows.push(window);
      return { failed: 0, failedAmount: 0, retriesScheduled: 0, tax: 0, credits: 0 };
    };
    const controller = controllerWith({
      finance: {
        revenue: async (_dimension: unknown, window: unknown) => {
          windows.push(window);
          return [];
        },
        failures: record,
        taxAndCredits: record,
        reconcile: record,
      },
    });

    await controller.revenue({ ...(WINDOW as object), dimension: 'stream' } as never);
    await controller.failures(WINDOW);
    await controller.tax(WINDOW);
    await controller.reconcile(WINDOW);

    for (const window of windows) {
      expect((window as { from: Date }).from).toBeInstanceOf(Date);
      expect((window as { to: Date }).to).toBeInstanceOf(Date);
    }
  });

  it('passes the dimension straight through to the read model', async () => {
    const dimensions: unknown[] = [];
    const controller = controllerWith({
      finance: {
        revenue: async (dimension: unknown) => {
          dimensions.push(dimension);
          return [];
        },
      },
    });

    for (const dimension of ['stream', 'region', 'plan', 'surface', 'type'] as const) {
      /* oxlint-disable-next-line no-await-in-loop -- sequential on purpose:
       the assertion below is on the order of the recorded calls. */
      await controller.revenue({ ...(WINDOW as object), dimension } as never);
    }

    expect(dimensions).toEqual(['stream', 'region', 'plan', 'surface', 'type']);
  });

  it('wraps the MRR list without reshaping it', async () => {
    const controller = controllerWith({
      finance: {
        recurringRevenue: async () => [{ currency: 'GBP', mrr: 800, arr: 9_600, subscriptions: 1 }],
      },
    });

    expect((await controller.mrr()).items).toEqual([
      { currency: 'GBP', mrr: 800, arr: 9_600, subscriptions: 1 },
    ]);
  });

  it('defaults the webhook log limit and passes a status filter', async () => {
    const asked: unknown[][] = [];
    const controller = controllerWith({
      finance: {
        webhookLog: async (...args: unknown[]) => {
          asked.push(args);
          return [];
        },
      },
    });

    await controller.webhooks({} as never);
    await controller.webhooks({ status: 'failed', limit: 25 } as never);

    expect(asked[0]).toEqual([undefined, 200]);
    expect(asked[1]).toEqual(['failed', 25]);
  });

  it('projects a webhook row without its payload, dates as ISO strings', async () => {
    // The payload is a verified third-party document that can carry a customer's
    // address. The console shows the delivery, not the contents.
    const row = {
      id: 'wh_1',
      provider: 'stripe',
      eventId: 'evt_1',
      type: 'invoice.paid',
      status: 'processed',
      attempts: 1,
      error: null,
      receivedAt: new Date('2026-03-02T00:00:00.000Z'),
      processedAt: new Date('2026-03-02T00:00:01.000Z'),
      payload: { customer: { email: 'ada@example.test' } },
    };
    const controller = controllerWith({
      finance: { webhookLog: async () => [row], fraudAlerts: async () => [row] },
    });

    for (const items of [
      (await controller.webhooks({} as never)).items,
      (await controller.fraudAlerts()).items,
    ]) {
      expect(items[0]).toEqual({
        id: 'wh_1',
        provider: 'stripe',
        eventId: 'evt_1',
        type: 'invoice.paid',
        status: 'processed',
        attempts: 1,
        error: null,
        receivedAt: '2026-03-02T00:00:00.000Z',
        processedAt: '2026-03-02T00:00:01.000Z',
      });
      expect(JSON.stringify(items[0])).not.toContain('ada@example.test');
    }
  });

  it('projects a webhook that has not been processed with a null timestamp', async () => {
    const controller = controllerWith({
      finance: {
        webhookLog: async () => [
          {
            id: 'wh_2',
            provider: 'stripe',
            eventId: 'evt_2',
            type: 'invoice.payment_failed',
            status: 'failed',
            attempts: 5,
            error: 'gateway down',
            receivedAt: new Date('2026-03-03T00:00:00.000Z'),
            processedAt: null,
          },
        ],
      },
    });

    expect((await controller.webhooks({} as never)).items[0]).toMatchObject({
      processedAt: null,
      error: 'gateway down',
    });
  });

  it('narrows a payout’s amount and renders its arrival date or null', async () => {
    const controller = controllerWith({
      connect: {
        listPayouts: async () => [
          payout({}),
          payout({ id: 'po_2', amount: null, arrivalDate: null, failureCode: 'account_closed' }),
        ],
      },
    });

    const items = (await controller.payouts()).items;

    expect(items[0]).toEqual({
      id: 'po_1',
      payoutAccountId: 'pa_1',
      amount: 25_000,
      currency: 'GBP',
      status: 'paid',
      arrivalDate: '2026-03-05T00:00:00.000Z',
      failureCode: null,
      createdAt: '2026-03-04T00:00:00.000Z',
    });
    // An unpaid payout has no arrival date, and zero is not "unknown".
    expect(items[1]).toMatchObject({ amount: 0, arrivalDate: null, failureCode: 'account_closed' });
  });

  it('filters the payout list by account when asked', async () => {
    const asked: unknown[] = [];
    const controller = controllerWith({
      connect: {
        listPayouts: async (accountId: unknown) => {
          asked.push(accountId);
          return [];
        },
      },
    });

    await controller.payouts('pa_1');
    await controller.payouts();

    expect(asked).toEqual(['pa_1', undefined]);
  });

  it('signs a URL for an archived invoice PDF and answers null for one with none', async () => {
    // The document is Stripe's, archived into the private bucket. JEIGER renders
    // none of its own: a second document for one transaction is a record that
    // can disagree with the first.
    const asked: unknown[][] = [];

    const controller = controllerWith({
      invoices: {
        list: async () => [invoiceRow({}), invoiceRow({ id: 'in_2', pdfObjectKey: null })],
      },
      storage: {
        signedGetUrl: async (...args: unknown[]) => {
          asked.push(args);
          return 'https://signed.test/in_1.pdf';
        },
      },
    });

    const items = (await controller.invoiceList()).items as unknown as {
      pdfUrl: string | null;
    }[];

    expect(items[0]?.pdfUrl).toBe('https://signed.test/in_1.pdf');
    expect(items[1]?.pdfUrl).toBeNull();
    expect(asked).toHaveLength(1);
    expect(asked[0]?.[0]).toBe('private');
    expect(asked[0]?.[1]).toBe('invoices/in_1.pdf');
  });

  it('refunds as the administrator, with the window deliberately off', async () => {
    // `enforceWindow: false`: a statutory or goodwill refund is precisely the
    // case `billing.refund_window_days` gets in the way of.
    const asked: unknown[] = [];
    const controller = controllerWith({
      refunds: {
        refund: async (args: unknown) => {
          asked.push(args);
          return { id: 'tx_refund' };
        },
      },
    });

    await controller.refund(ACTOR, { id: 'tx_1' } as never, {} as never);
    await controller.refund(
      ACTOR,
      { id: 'tx_1' } as never,
      {
        amount: 400,
        reason: 'duplicate',
      } as never,
    );

    expect(asked[0]).toEqual({
      transactionId: 'tx_1',
      actorId: ACTOR.id,
      surface: 'admin',
      enforceWindow: false,
    });
    expect(asked[1]).toMatchObject({ amount: 400, reason: 'duplicate' });
  });

  it('treats a null amount as "refund what is left"', async () => {
    const asked: unknown[] = [];
    const controller = controllerWith({
      refunds: {
        refund: async (args: unknown) => {
          asked.push(args);
          return { id: 'tx_refund' };
        },
      },
    });

    await controller.refund(ACTOR, { id: 'tx_1' } as never, { amount: null } as never);

    expect(asked[0]).not.toHaveProperty('amount');
  });

  it('translates a refusal rather than letting it become a 500', async () => {
    const controller = controllerWith({
      refunds: {
        refund: async () => {
          throw new RefundRejectedError('window_closed', 'Too late.');
        },
      },
    });

    await expect(
      controller.refund(ACTOR, { id: 'tx_1' } as never, {} as never),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('mapRefundError', () => {
  it('passes anything that is not a refund refusal through', () => {
    const boom = new TypeError('nope');
    expect(mapRefundError(boom)).toBe(boom);
  });

  it('maps a missing transaction to 404 and an unconfigured deployment to 503', () => {
    expect(mapRefundError(new RefundRejectedError('not_found', 'gone'))).toBeInstanceOf(
      NotFoundException,
    );
    expect(mapRefundError(new RefundRejectedError('not_configured', 'no keys'))).toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('maps an unrefundable transaction to 409, because it exists and its state is the problem', () => {
    expect(
      mapRefundError(new RefundRejectedError('not_refundable', 'already refunded')),
    ).toMatchObject({ status: 409, response: { reason: 'not_refundable' } });
  });

  it('maps the rest to a 400 carrying the reason', () => {
    for (const reason of ['window_closed', 'too_large'] as const) {
      expect(mapRefundError(new RefundRejectedError(reason, reason)), reason).toMatchObject({
        status: 400,
        response: { reason },
      });
    }
  });
});

/*
 * ---------------------------------------------------------------------------
 * The fee-schedule console
 * ---------------------------------------------------------------------------
 */

const feesControllerWith = (parts: {
  fees?: Record<string, unknown>;
  resolver?: Record<string, unknown>;
}): AdminFeesController =>
  new AdminFeesController(
    {
      list: async () => [],
      create: async () => ({ id: 'fee_1' }),
      deactivate: async () => undefined,
      ...parts.fees,
    } as never,
    {
      explain: async () => [],
      resolveFee: async () => ({
        feeAmount: 50,
        rawAmount: 50,
        clampedBy: null,
        currency: 'GBP',
      }),
      ...parts.resolver,
    } as never,
  );

describe('the fee console', () => {
  it('lists every row, filtered by stream or not', async () => {
    const asked: unknown[] = [];
    const controller = feesControllerWith({
      fees: {
        list: async (stream: unknown) => {
          asked.push(stream);
          return [{ id: 'fee_1' }];
        },
      },
    });

    await controller.list({ stream: 'gift_fee' } as never);
    await controller.list({} as never);

    expect(asked).toEqual(['gift_fee', undefined]);
  });

  it('builds the resolution query from only the dimensions it was given', async () => {
    const queries: unknown[] = [];
    const controller = feesControllerWith({
      resolver: {
        explain: async (query: unknown) => {
          queries.push(query);
          return [];
        },
      },
    });

    await controller.preview({ stream: 'gift_fee', amount: 1_000, currency: 'GBP' } as never);
    await controller.preview({
      stream: 'gift_fee',
      amount: 1_000,
      currency: 'GBP',
      region: 'PT',
      planId: 'plan_1',
      partnerId: 'partner_1',
      at: '2026-05-01T00:00:00.000Z',
    } as never);

    expect(queries[0]).toEqual({ stream: 'gift_fee' });
    expect(queries[1]).toEqual({
      stream: 'gift_fee',
      region: 'PT',
      planId: 'plan_1',
      partnerId: 'partner_1',
      at: new Date('2026-05-01T00:00:00.000Z'),
    });
  });

  it('answers the resolved fee beside the whole ladder, most specific first', async () => {
    const controller = feesControllerWith({
      resolver: {
        explain: async () => [{ id: 'fee_specific' }, { id: 'fee_global' }],
        resolveFee: async () => ({
          feeAmount: 100,
          rawAmount: 120,
          clampedBy: 'max',
          currency: 'GBP',
        }),
      },
    });

    expect(
      await controller.preview({ stream: 'gift_fee', amount: 2_000, currency: 'GBP' } as never),
    ).toEqual({
      feeAmount: 100,
      rawAmount: 120,
      clampedBy: 'max',
      currency: 'GBP',
      candidates: [{ id: 'fee_specific' }, { id: 'fee_global' }],
    });
  });

  it('maps a currency mismatch to a 400 with its reason, because fees are never converted', async () => {
    const controller = feesControllerWith({
      resolver: {
        resolveFee: async () => {
          throw new FeeCurrencyMismatchError('gift_fee', 'GBP', 'EUR');
        },
      },
    });

    await expect(
      controller.preview({ stream: 'gift_fee', amount: 1_000, currency: 'EUR' } as never),
    ).rejects.toMatchObject({ status: 400, response: { reason: 'currency_mismatch' } });
  });

  it('rethrows anything else from the resolver untouched', async () => {
    const boom = new TypeError('nope');
    const controller = feesControllerWith({
      resolver: {
        resolveFee: async () => {
          throw boom;
        },
      },
    });

    await expect(
      controller.preview({ stream: 'gift_fee', amount: 1_000, currency: 'GBP' } as never),
    ).rejects.toBe(boom);
  });

  it('names the actor on a write and on a deactivation', async () => {
    const calls: unknown[][] = [];
    const controller = feesControllerWith({
      fees: {
        create: async (...args: unknown[]) => {
          calls.push(args);
          return { id: 'fee_1' };
        },
        deactivate: async (...args: unknown[]) => {
          calls.push(args);
        },
      },
    });

    await controller.create(ACTOR, { stream: 'gift_fee' } as never);
    expect(await controller.deactivate(ACTOR, { id: 'fee_1' } as never)).toBeUndefined();

    expect(calls[0]).toEqual([{ stream: 'gift_fee' }, ACTOR.id]);
    expect(calls[1]).toEqual(['fee_1', ACTOR.id]);
  });

  it('maps an invalid row to a 400 carrying its field errors', async () => {
    const issues = [{ path: 'tiers', message: 'A tiered row needs a ladder.' }];
    const controller = feesControllerWith({
      fees: {
        create: async () => {
          throw new FeeRejectedError('invalid', 'That row is not valid.', issues);
        },
      },
    });

    await expect(controller.create(ACTOR, {} as never)).rejects.toMatchObject({
      status: 400,
      response: { reason: 'invalid', fieldErrors: issues },
    });
  });

  it('maps a missing row to 404 and rethrows anything else', async () => {
    const controller = feesControllerWith({
      fees: {
        deactivate: async () => {
          throw new FeeRejectedError('not_found', 'gone');
        },
      },
    });
    await expect(controller.deactivate(ACTOR, { id: 'fee_1' } as never)).rejects.toBeInstanceOf(
      NotFoundException,
    );

    const boom = new RangeError('nope');
    const other = feesControllerWith({
      fees: {
        deactivate: async () => {
          throw boom;
        },
      },
    });
    await expect(other.deactivate(ACTOR, { id: 'fee_1' } as never)).rejects.toBe(boom);
  });
});

/*
 * ---------------------------------------------------------------------------
 * Payout accounts — the same three routes for an account and for a business
 * ---------------------------------------------------------------------------
 */

describe('payout accounts', () => {
  const account = { id: 'pa_1', stripeAccountId: 'acct_1', currentlyDue: [] };

  const harness = (parts: {
    connect?: Record<string, unknown>;
    webBaseUrl?: string;
  }): {
    readonly mine: MePayoutsController;
    readonly business: BusinessPayoutsController;
    readonly calls: unknown[];
  } => {
    const calls: unknown[] = [];
    const connect = {
      accountFor: async (...args: unknown[]) => {
        calls.push(args);
        return account;
      },
      onboard: async (args: unknown) => {
        calls.push(args);
        return { accountId: 'acct_1', url: 'https://connect.stripe.com/setup/x' };
      },
      refresh: async (...args: unknown[]) => {
        calls.push(args);
        return account;
      },
      ...parts.connect,
    };
    const config = { get: async () => parts.webBaseUrl ?? 'https://jeiger.app' };

    return {
      mine: new MePayoutsController(connect as never, config as never),
      business: new BusinessPayoutsController(connect as never, config as never),
      calls,
    };
  };

  it('reads an account by owner type, which is the only difference between the two', async () => {
    const { mine, business, calls } = harness({});

    await mine.account(ACTOR);
    await business.account('b1');

    expect(calls[0]).toEqual(['user', ACTOR.id]);
    expect(calls[1]).toEqual(['business', 'b1']);
  });

  it('answers null when no account has been opened', async () => {
    const { mine } = harness({ connect: { accountFor: async () => null } });

    expect(await mine.account(ACTOR)).toBeNull();
  });

  it('points the onboarding redirects at the dashboard, not the API', async () => {
    const { mine, calls } = harness({ webBaseUrl: 'https://staging.jeiger.app' });

    await mine.onboard(ACTOR, { country: 'GB' } as never);

    expect(calls[0]).toEqual({
      ownerType: 'user',
      ownerId: ACTOR.id,
      country: 'GB',
      refreshUrl: 'https://staging.jeiger.app/dashboard/payouts?state=refresh',
      returnUrl: 'https://staging.jeiger.app/dashboard/payouts?state=done',
    });
  });

  it('passes a currency when one is given and omits it otherwise', async () => {
    const { business, calls } = harness({});

    await business.onboard('b1', { country: 'PT', currency: 'EUR' } as never);
    await business.onboard('b1', { country: 'PT' } as never);

    expect(calls[0]).toMatchObject({ ownerType: 'business', ownerId: 'b1', currency: 'EUR' });
    expect(calls[1]).not.toHaveProperty('currency');
  });

  it('refuses a refresh for an owner with no account, before asking Stripe', async () => {
    let refreshed = false;
    const { mine } = harness({
      connect: {
        accountFor: async () => null,
        refresh: async () => {
          refreshed = true;
          return account;
        },
      },
    });

    await expect(mine.refresh(ACTOR)).rejects.toBeInstanceOf(NotFoundException);
    expect(refreshed).toBe(false);
  });

  it('refreshes by the Stripe account id it read, not by the owner', async () => {
    const { business, calls } = harness({});

    await business.refresh('b1');

    expect(calls[0]).toEqual(['business', 'b1']);
    expect(calls[1]).toEqual(['acct_1']);
  });

  it('translates an onboarding refusal', async () => {
    const { mine } = harness({
      connect: {
        onboard: async () => {
          throw new ConnectRejectedError('already_exists', 'There is one already.');
        },
      },
    });

    await expect(mine.onboard(ACTOR, { country: 'GB' } as never)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });
});

describe('mapConnectError', () => {
  it('passes anything that is not a connect refusal through', () => {
    const boom = new TypeError('nope');
    expect(mapConnectError(boom)).toBe(boom);
  });

  it('maps both deployment-level refusals to 503 with their reason', () => {
    // `countries_unset` has no default because it is a licensing determination,
    // so "nobody has configured this yet" is an outage rather than a bad request.
    for (const reason of ['not_configured', 'countries_unset'] as const) {
      expect(mapConnectError(new ConnectRejectedError(reason, reason)), reason).toMatchObject({
        status: 503,
        response: { reason },
      });
    }
  });

  it('maps a duplicate to 409 and a missing account to 404', () => {
    expect(mapConnectError(new ConnectRejectedError('already_exists', 'dup'))).toBeInstanceOf(
      ConflictException,
    );
    expect(mapConnectError(new ConnectRejectedError('not_found', 'gone'))).toBeInstanceOf(
      NotFoundException,
    );
  });

  it('maps a disallowed country or currency to a 400 carrying the reason', () => {
    for (const reason of ['country_not_allowed', 'currency_not_allowed'] as const) {
      expect(mapConnectError(new ConnectRejectedError(reason, reason)), reason).toMatchObject({
        status: 400,
        response: { reason },
      });
    }
  });
});
