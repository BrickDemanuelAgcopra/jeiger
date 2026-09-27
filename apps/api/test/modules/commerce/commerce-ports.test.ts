/**
 * The small doors commerce opens to other modules (P40 Connect, P79 ads,
 * P86b tickets, P91b API invoices).
 *
 * `AdBillingService` is `PlatformChargeService` with the advertising kinds and
 * its own refusal type; the three announcers publish only for the row types
 * they speak for and never let a bus failure fail the webhook that called
 * them; `PAYOUT_ACCOUNTS` answers only a payouts-enabled account; and
 * `ConnectService`'s remaining paths — resuming an onboarding, a refresh with
 * no provider, a payout for an account nobody holds.
 */

import { describe, expect, it, vi } from 'vitest';
import type { Transaction } from '@jeiger/contracts';

import { AdBillingRejectedError } from '../../../src/modules/commerce/ad-billing/ad-billing.port.js';
import {
  AD_PAYMENT_STREAMS,
  AdBillingService,
} from '../../../src/modules/commerce/ad-billing/ad-billing.service.js';
import { AdPaymentAnnouncer } from '../../../src/modules/commerce/ad-billing/ad-payment.announcer.js';
import { ApiPaymentAnnouncer } from '../../../src/modules/commerce/api-billing/api-payment.announcer.js';
import { ConnectService } from '../../../src/modules/commerce/connect/connect.service.js';
import { PayoutAccountsProvider } from '../../../src/modules/commerce/connect/payout-accounts.provider.js';
import type { PayoutAccountRow } from '../../../src/modules/commerce/entities/commerce-ops.entity.js';
import { TicketPaymentAnnouncer } from '../../../src/modules/commerce/tickets/ticket-payment.announcer.js';
import { ALICE, BUSINESS, FakeStripeGateway } from './support/commerce-fakes.js';

const row = (type: string): Transaction => ({ id: `txn-${type}`, type }) as Transaction;

function bus(fail: unknown = null) {
  const published: { name: string; payload: unknown }[] = [];
  return {
    published,
    publisher: {
      publish: vi.fn(async (event: { name: string; payload: unknown }) => {
        if (fail !== null) throw fail;
        published.push({ name: event.name, payload: event.payload });
      }),
    },
  };
}

/*
 * ---------------------------------------------------------------- announcers
 */

describe('AdPaymentAnnouncer', () => {
  it('publishes for an advertising row with a reference, and for nothing else', async () => {
    const { published, publisher } = bus();
    const announcer = new AdPaymentAnnouncer(publisher as never);

    await announcer.announce(row('boost'), 'succeeded', 'campaign-1');
    await announcer.announce(row('boost'), 'succeeded', null);
    await announcer.announce(row('gift'), 'succeeded', 'x');

    expect(published).toEqual([
      {
        name: 'ad.payment.updated',
        payload: {
          transactionId: 'txn-boost',
          type: 'boost',
          status: 'succeeded',
          reference: 'campaign-1',
        },
      },
    ]);
  });

  it('logs a bus failure rather than failing the webhook', async () => {
    for (const failure of [new Error('bus down'), 'bus string']) {
      const announcer = new AdPaymentAnnouncer(bus(failure).publisher as never);
      // oxlint-disable-next-line no-await-in-loop -- independent announcers
      await expect(announcer.announce(row('ad_spend'), 'failed', 'inv')).resolves.toBeUndefined();
    }
  });
});

describe('TicketPaymentAnnouncer', () => {
  it('publishes only for a ticket row, and swallows a bus failure', async () => {
    const { published, publisher } = bus();
    const announcer = new TicketPaymentAnnouncer(publisher as never);

    await announcer.announce(row('ticket'), 'disputed');
    await announcer.announce(row('gift'), 'disputed');
    expect(published).toEqual([
      {
        name: 'ticket.payment.updated',
        payload: { transactionId: 'txn-ticket', status: 'disputed' },
      },
    ]);

    for (const failure of [new Error('bus down'), 7]) {
      const failing = new TicketPaymentAnnouncer(bus(failure).publisher as never);
      // oxlint-disable-next-line no-await-in-loop -- independent announcers
      await expect(failing.announce(row('ticket'), 'failed')).resolves.toBeUndefined();
    }
  });
});

describe('ApiPaymentAnnouncer', () => {
  it('publishes only for an API invoice with a reference, and swallows a bus failure', async () => {
    const { published, publisher } = bus();
    const announcer = new ApiPaymentAnnouncer(publisher as never);

    await announcer.announce(row('api_overage'), 'succeeded', 'api-inv-1');
    await announcer.announce(row('api_overage'), 'succeeded', null);
    await announcer.announce(row('boost'), 'succeeded', 'x');
    expect(published).toEqual([
      {
        name: 'api.payment.updated',
        payload: { transactionId: 'txn-api_overage', status: 'succeeded', reference: 'api-inv-1' },
      },
    ]);

    for (const failure of [new Error('bus down'), 'bus string']) {
      const failing = new ApiPaymentAnnouncer(bus(failure).publisher as never);
      // oxlint-disable-next-line no-await-in-loop -- independent announcers
      await expect(failing.announce(row('api_overage'), 'failed', 'r')).resolves.toBeUndefined();
    }
  });
});

/*
 * ---------------------------------------------------------------- AD_BILLING
 */

function adBilling(options: { frozen?: boolean } = {}) {
  const stripe = new FakeStripeGateway();
  const billing = {
    assertNotFrozen: vi.fn(async () => {
      if (options.frozen === true) throw new Error('frozen');
    }),
    defaultMethodProviderId: vi.fn(async () => 'pm_saved'),
    ensureCustomer: vi.fn(async () => 'cus_1'),
    providerIdFor: vi.fn(async () => 'pm_x'),
  };
  const recorded: Record<string, unknown>[] = [];
  const ledger = {
    record: vi.fn(async (entry: Record<string, unknown>) => {
      recorded.push(entry);
      return { id: 'txn-1' };
    }),
    attachProviderRef: vi.fn(async () => null),
    advance: vi.fn(async () => null),
  };
  const refunds = { refund: vi.fn(async (_args: unknown) => undefined) };
  const service = new AdBillingService(billing as never, ledger as never, refunds as never, stripe);
  return { service, stripe, recorded, refunds };
}

const charge = {
  payerUserId: ALICE,
  businessId: BUSINESS,
  amount: 1_000,
  currency: 'GBP' as const,
  region: 'GB',
  reference: 'inv-1',
  idempotencyKey: 'ad-invoice:inv-1',
};

describe('AdBillingService', () => {
  it('charges an invoice of spend on the auction stream', async () => {
    const { service, recorded } = adBilling();

    expect(await service.hasSavedMethod(ALICE)).toBe(true);
    expect((await service.chargeSaved(charge)).status).toBe('succeeded');
    expect(recorded[0]).toMatchObject({ type: 'ad_spend', stream: AD_PAYMENT_STREAMS.ad_spend });
  });

  it('checks out a promotion on the boost stream', async () => {
    const { service, recorded } = adBilling();

    await service.checkout({ ...charge, type: 'boost' } as never);

    expect(recorded[0]).toMatchObject({ type: 'boost', stream: 'boost' });
  });

  it('turns the platform’s refusal into its own, and lets anything else through', async () => {
    await expect(
      adBilling({ frozen: true }).service.checkout({ ...charge, type: 'ad_spend' } as never),
    ).rejects.toBeInstanceOf(AdBillingRejectedError);

    const broken = adBilling();
    broken.stripe.createPaymentIntent = async () => {
      throw new Error('provider down');
    };
    await expect(broken.service.checkout({ ...charge, type: 'ad_spend' } as never)).rejects.toThrow(
      'provider down',
    );
  });

  it('refunds by the console or the system, keyed on the transaction', async () => {
    const { service, refunds } = adBilling();

    await service.refund('txn-9', 'admin-1');
    await service.refund('txn-9', null);

    expect(refunds.refund.mock.calls.map((call) => call[0])).toEqual([
      expect.objectContaining({
        surface: 'admin',
        actorId: 'admin-1',
        idempotencyKey: 'ad-refund:txn-9',
      }),
      expect.objectContaining({ surface: 'system', actorId: null, enforceWindow: false }),
    ]);
  });
});

/*
 * ---------------------------------------------------------------- Connect
 */

const AT = new Date('2026-09-01T00:00:00.000Z');

function accountRow(overrides: Partial<PayoutAccountRow> = {}): PayoutAccountRow {
  return {
    id: 'acct-row-1',
    ownerType: 'business',
    ownerId: BUSINESS,
    stripeAccountId: 'acct_1',
    country: 'GB',
    defaultCurrency: 'GBP',
    status: 'active',
    chargesEnabled: true,
    payoutsEnabled: true,
    detailsSubmitted: true,
    currentlyDue: [],
    disabledAt: null,
    createdAt: AT,
    updatedAt: AT,
    ...overrides,
  } as PayoutAccountRow;
}

function connect(accounts: PayoutAccountRow[] = [], config: Record<string, unknown> = {}) {
  const payouts: unknown[] = [];
  const patches: Record<string, unknown>[] = [];
  let vanish = false;
  const store = {
    findLive: async (ownerType: string, ownerId: string) =>
      accounts.find((item) => item.ownerType === ownerType && item.ownerId === ownerId) ?? null,
    findByStripeId: async (id: string) =>
      accounts.find((item) => item.stripeAccountId === id) ?? null,
    findById: async (id: string) =>
      vanish ? null : (accounts.find((item) => item.id === id) ?? null),
    create: async (input: Record<string, unknown>) => {
      const created = accountRow({ ...(input as Partial<PayoutAccountRow>), id: 'acct-row-new' });
      accounts.push(created);
      return created;
    },
    patch: async (_id: string, patch: Record<string, unknown>) => {
      patches.push(patch);
    },
    upsertPayout: async (input: unknown) => {
      payouts.push(input);
    },
    list: async () => accounts,
  };
  const stripe = new FakeStripeGateway();
  const service = new ConnectService(
    store as never,
    {
      get: async (key: string) => {
        if (key in config) {
          const value = config[key];
          if (value instanceof Error) throw value;
          return value;
        }
        return key === 'billing.connect_countries' ? ['GB'] : ['GBP'];
      },
    } as never,
    stripe,
  );
  return {
    service,
    stripe,
    payouts,
    patches,
    vanish: () => {
      vanish = true;
    },
  };
}

const onboarding = {
  ownerType: 'business' as const,
  ownerId: BUSINESS,
  country: 'GB',
  refreshUrl: 'https://x/r',
  returnUrl: 'https://x/d',
};

describe('ConnectService', () => {
  it('answers an owner’s live account, or null', async () => {
    const { service } = connect([accountRow()]);

    expect((await service.accountFor('business', BUSINESS))?.stripeAccountId).toBe('acct_1');
    expect(await service.accountFor('user', ALICE)).toBeNull();
    expect(await service.listAccounts()).toHaveLength(1);
  });

  it('resumes an abandoned onboarding with a fresh link instead of a second account', async () => {
    const { service, stripe } = connect([accountRow({ payoutsEnabled: false })]);

    const { onboardingUrl, account } = await service.onboard(onboarding);

    expect(account.id).toBe('acct-row-1');
    expect(onboardingUrl).toContain('acct_1');
    expect(stripe.countOf('createConnectAccount')).toBe(0);
  });

  it('records the asked country when Stripe answers none, with no currency sent', async () => {
    const { service, stripe } = connect();
    stripe.createConnectAccount = async () => ({
      id: 'acct_new',
      country: '',
      defaultCurrency: null,
      chargesEnabled: false,
      payoutsEnabled: false,
      detailsSubmitted: false,
      currentlyDue: [],
    });

    const { account } = await service.onboard(onboarding);

    expect(account).toMatchObject({ country: 'GB', stripeAccountId: 'acct_new' });
  });

  it('lets a failure that is not an unset key through the country check', async () => {
    const { service } = connect([], { 'billing.connect_countries': new Error('db down') });

    await expect(service.onboard(onboarding)).rejects.toThrow('db down');
  });

  it('refreshes from Stripe, answers the stored row without a provider, and null for an unknown account', async () => {
    const live = connect([accountRow()]);
    live.stripe.accounts.set('acct_1', {
      id: 'acct_1',
      country: 'GB',
      defaultCurrency: 'GBP',
      chargesEnabled: true,
      payoutsEnabled: false,
      detailsSubmitted: true,
      currentlyDue: ['external_account'],
    });
    expect((await live.service.refresh('acct_1'))?.id).toBe('acct-row-1');
    expect(live.patches[0]).toMatchObject({
      payoutsEnabled: false,
      currentlyDue: ['external_account'],
    });
    expect(await live.service.refresh('acct_unknown')).toBeNull();

    const offline = connect([accountRow()]);
    offline.stripe.configured = false;
    expect((await offline.service.refresh('acct_1'))?.stripeAccountId).toBe('acct_1');
    expect(offline.patches).toHaveLength(0);
  });

  it('answers null when the row vanished after the refresh wrote it', async () => {
    const { service, stripe, vanish } = connect([accountRow()]);
    stripe.accounts.set('acct_1', {
      id: 'acct_1',
      country: 'GB',
      defaultCurrency: null,
      chargesEnabled: false,
      payoutsEnabled: false,
      detailsSubmitted: false,
      currentlyDue: [],
    });
    vanish();

    expect(await service.refresh('acct_1')).toBeNull();
  });

  it('records a payout for a known account and drops one for an account nobody holds', async () => {
    const { service, payouts } = connect([accountRow()]);
    const payout = {
      stripePayoutId: 'po_1',
      amount: 100,
      currency: 'GBP' as const,
      status: 'paid' as const,
      arrivalDate: null,
      failureCode: null,
    };

    await service.recordPayout({ ...payout, stripeAccountId: 'acct_1' });
    await service.recordPayout({ ...payout, stripeAccountId: 'acct_other' });

    expect(payouts).toEqual([
      { payoutAccountId: 'acct-row-1', stripeAccountId: 'acct_1', ...payout },
    ]);
  });
});

describe('PAYOUT_ACCOUNTS', () => {
  it('answers only a payouts-enabled account, and only the facts a payer needs', async () => {
    const enabled = new PayoutAccountsProvider(connect([accountRow()]).service);
    const disabled = new PayoutAccountsProvider(
      connect([accountRow({ payoutsEnabled: false })]).service,
    );

    expect(await enabled.payableAccount('business', BUSINESS)).toEqual({
      ownerType: 'business',
      ownerId: BUSINESS,
      stripeAccountId: 'acct_1',
      country: 'GB',
      defaultCurrency: 'GBP',
    });
    expect(await disabled.payableAccount('business', BUSINESS)).toBeNull();
    expect(await enabled.payableAccount('user', ALICE)).toBeNull();
  });
});
