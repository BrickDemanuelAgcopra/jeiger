/**
 * `PlatformChargeService` (P79 ads, P91b API invoices): a sale whose whole
 * amount is JEIGER's, charged off-session on a saved card or on-session
 * through the browser.
 *
 * Over `FakeStripeGateway` and a recording ledger, so each test states the
 * rule the file gives: an off-session charge never throws for a decline and
 * cites the intent Stripe left behind, anything an absent payer would have to
 * finish is cancelled rather than left hanging, and an on-session checkout
 * with no intent fails its row because no webhook ever will.
 */

import { describe, expect, it, vi } from 'vitest';

import {
  PlatformChargeRejectedError,
  PlatformChargeService,
  type PlatformChargeKind,
} from '../../../src/modules/commerce/ad-billing/platform-charge.service.js';
import { StripeCallError } from '../../../src/modules/commerce/stripe/stripe.gateway.js';
import { ALICE, BUSINESS, FakeStripeGateway } from './support/commerce-fakes.js';

const KIND: PlatformChargeKind = {
  type: 'ad_spend',
  stream: 'ad_cpc',
  ledgerReferenceKey: 'ad_reference',
  intentReferenceKey: 'jeiger_ad_reference',
  label: 'ad invoice',
};

function build(
  options: {
    frozen?: boolean;
    method?: string | null;
    provider?: string | null;
    recordFails?: boolean;
  } = {},
) {
  const stripe = new FakeStripeGateway();
  const billing = {
    assertNotFrozen: vi.fn(async () => {
      if (options.frozen === true) throw new Error('frozen');
    }),
    defaultMethodProviderId: vi.fn(async () =>
      options.method === undefined ? 'pm_saved' : options.method,
    ),
    ensureCustomer: vi.fn(async () => 'cus_1'),
    providerIdFor: vi.fn(async () => (options.provider === undefined ? 'pm_x' : options.provider)),
  };
  const recorded: Record<string, unknown>[] = [];
  const ledger = {
    record: vi.fn(async (entry: Record<string, unknown>) => {
      if (options.recordFails === true) throw new Error('db down');
      recorded.push(entry);
      return { id: 'txn-1' };
    }),
    attachProviderRef: vi.fn(async () => null),
    advance: vi.fn(async () => null),
  };
  const service = new PlatformChargeService(billing as never, ledger as never, stripe);
  return { service, stripe, billing, ledger, recorded };
}

const request = (extra: Record<string, unknown> = {}) => ({
  payerUserId: ALICE,
  businessId: BUSINESS as string | null,
  amount: 2_500,
  currency: 'GBP' as const,
  region: 'GB' as string | null,
  reference: 'inv-1',
  idempotencyKey: 'ad-invoice:inv-1',
  ...extra,
});

describe('hasSavedMethod', () => {
  it('answers whether the payer has a default card', async () => {
    expect(await build().service.hasSavedMethod(ALICE)).toBe(true);
    expect(await build({ method: null }).service.hasSavedMethod(ALICE)).toBe(false);
  });
});

describe('chargeSaved', () => {
  it('fails without a provider, for a frozen account, and asks for a card when there is none', async () => {
    const unconfigured = build();
    unconfigured.stripe.configured = false;
    expect(await unconfigured.service.chargeSaved(KIND, request())).toEqual({
      status: 'failed',
      transactionId: null,
      code: 'not_configured',
    });
    expect(await build({ frozen: true }).service.chargeSaved(KIND, request())).toMatchObject({
      code: 'payments_frozen',
    });
    expect(await build({ method: null }).service.chargeSaved(KIND, request())).toEqual({
      status: 'no_method',
      transactionId: null,
    });
  });

  it('reports a row it could not record without charging anything', async () => {
    const { service, stripe } = build({ recordFails: true });

    expect(await service.chargeSaved(KIND, request())).toEqual({
      status: 'failed',
      transactionId: null,
      code: 'not_recorded',
    });
    expect(stripe.countOf('createPaymentIntent')).toBe(0);
  });

  it('records the attempt, charges off-session and settles a success at once', async () => {
    const { service, stripe, ledger, recorded, billing } = build();

    expect(await service.chargeSaved(KIND, request({ metadata: { campaign: 'c1' } }))).toEqual({
      status: 'succeeded',
      transactionId: 'txn-1',
    });
    expect(billing.ensureCustomer).toHaveBeenCalledWith(ALICE, 'GB');
    expect(recorded[0]).toMatchObject({
      type: 'ad_spend',
      amount: 2_500,
      feeAmount: 2_500,
      surface: 'system',
      region: 'GB',
      status: 'pending',
      metadata: {
        campaign: 'c1',
        ad_reference: 'inv-1',
        business_id: BUSINESS,
        confirm: 'off_session',
      },
    });
    expect(stripe.calls.find((call) => call.method === 'createPaymentIntent')?.args).toMatchObject({
      offSession: true,
      paymentMethodId: 'pm_saved',
      idempotencyKey: 'ad-invoice:inv-1',
      metadata: {
        jeiger_user_id: ALICE,
        jeiger_transaction_id: 'txn-1',
        jeiger_business_id: BUSINESS,
        jeiger_ad_reference: 'inv-1',
      },
    });
    expect(ledger.advance).toHaveBeenCalledWith('txn-1', 'succeeded');
  });

  it('leaves out the business and the region when there are none', async () => {
    const { service, stripe, recorded, billing } = build();

    await service.chargeSaved(KIND, request({ businessId: null, region: null }));

    expect(billing.ensureCustomer).toHaveBeenCalledWith(ALICE, undefined);
    expect(recorded[0]).not.toHaveProperty('region');
    expect(recorded[0]?.['metadata']).not.toHaveProperty('business_id');
    expect(
      stripe.calls.find((call) => call.method === 'createPaymentIntent')?.args,
    ).not.toHaveProperty('metadata.jeiger_business_id');
  });

  it('keeps a bank debit pending for its webhook', async () => {
    const { service, stripe, ledger } = build();
    stripe.createPaymentIntent = async () => ({
      id: 'pi_debit',
      status: 'processing',
      clientSecret: null,
      amount: 2_500,
    });

    expect(await service.chargeSaved(KIND, request())).toEqual({
      status: 'pending',
      transactionId: 'txn-1',
    });
    expect(ledger.attachProviderRef).toHaveBeenCalledWith('txn-1', 'pi_debit');
    expect(ledger.advance).not.toHaveBeenCalled();
  });

  it('cancels an intent that needs the absent payer, even when the cancel fails', async () => {
    const { service, stripe, ledger } = build();
    stripe.createPaymentIntent = async () => ({
      id: 'pi_3ds',
      status: 'requires_action',
      clientSecret: 's',
      amount: 2_500,
    });
    stripe.cancelPaymentIntent = async () => {
      throw new Error('already gone');
    };

    expect(await service.chargeSaved(KIND, request())).toEqual({
      status: 'failed',
      transactionId: 'txn-1',
      code: 'authentication_required',
    });
    expect(ledger.advance).toHaveBeenCalledWith('txn-1', 'cancelled');
  });

  it('cites the intent a declined card left behind and names Stripe’s code', async () => {
    const { service, stripe, ledger } = build();
    stripe.declineNextWith('authentication_required');

    const outcome = await service.chargeSaved(KIND, request());

    expect(outcome).toMatchObject({
      status: 'failed',
      transactionId: 'txn-1',
      code: 'authentication_required',
    });
    expect(ledger.attachProviderRef).toHaveBeenCalledWith('txn-1', expect.stringMatching(/^pi_/u));
    expect(ledger.advance).toHaveBeenCalledWith('txn-1', 'failed');
  });

  it('falls back from Stripe’s code to the decline code, then to the kind', async () => {
    const declined = build();
    declined.stripe.createPaymentIntent = async () => {
      throw new StripeCallError(
        'paymentIntents.create',
        'no',
        'card_declined',
        'insufficient_funds',
      );
    };
    expect((await declined.service.chargeSaved(KIND, request())).code).toBe('insufficient_funds');
    expect(declined.ledger.attachProviderRef).not.toHaveBeenCalled();

    const limited = build();
    limited.stripe.createPaymentIntent = async () => {
      throw new StripeCallError('paymentIntents.create', 'slow down', 'rate_limited');
    };
    expect((await limited.service.chargeSaved(KIND, request())).code).toBe('rate_limited');
  });

  it('answers provider_error for a failure that is not Stripe’s, and survives a failed citation', async () => {
    const { service, stripe, ledger } = build();
    stripe.createPaymentIntent = async () => {
      throw new Error('socket hang up');
    };
    expect((await service.chargeSaved(KIND, request())).code).toBe('provider_error');

    const cited = build();
    cited.stripe.declineNext();
    cited.ledger.attachProviderRef.mockRejectedValueOnce(new Error('already cites'));
    expect((await cited.service.chargeSaved(KIND, request())).status).toBe('failed');
    expect(ledger.advance).toHaveBeenCalledWith('txn-1', 'failed');
  });
});

describe('checkout', () => {
  it('refuses without a provider and for a frozen account', async () => {
    const unconfigured = build();
    unconfigured.stripe.configured = false;
    await expect(unconfigured.service.checkout(KIND, request())).rejects.toMatchObject({
      reason: 'not_configured',
    });
    await expect(build({ frozen: true }).service.checkout(KIND, request())).rejects.toMatchObject({
      reason: 'payments_frozen',
    });
  });

  it('refuses a payment method that is not the payer’s', async () => {
    const { service, ledger } = build({ provider: null });

    await expect(
      service.checkout(KIND, request({ paymentMethodId: 'someone-elses' })),
    ).rejects.toBeInstanceOf(PlatformChargeRejectedError);
    expect(ledger.record).not.toHaveBeenCalled();
  });

  it('opens an intent the browser confirms, keyed on the row when no key was sent', async () => {
    const { service, stripe, recorded } = build();

    const result = await service.checkout(
      KIND,
      request({ idempotencyKey: undefined, region: null }),
    );

    expect(result).toEqual({
      transactionId: 'txn-1',
      status: 'pending',
      clientSecret: expect.stringMatching(/_secret_test$/u),
    });
    expect(recorded[0]).toMatchObject({
      surface: 'dashboard',
      metadata: expect.objectContaining({ confirm: 'on_session' }),
    });
    const sent = stripe.calls.find((call) => call.method === 'createPaymentIntent')?.args;
    expect(sent).toMatchObject({ idempotencyKey: 'ad_spend:txn-1' });
    expect(sent).not.toHaveProperty('paymentMethodId');
  });

  it.each([
    ['succeeded', 'succeeded', 'succeeded'],
    ['requires_action', 'requires_action', 'requires_action'],
    ['canceled', 'cancelled', 'cancelled'],
  ])('maps an intent that is %s to %s', async (intentStatus, status, advanced) => {
    const { service, stripe, ledger } = build();
    stripe.createPaymentIntent = async () => ({
      id: 'pi_9',
      status: intentStatus,
      clientSecret: 'secret',
      amount: 1,
    });

    const result = await service.checkout(KIND, request({ paymentMethodId: 'method-1' }));

    expect(result.status).toBe(status);
    expect(ledger.advance).toHaveBeenCalledWith('txn-1', advanced);
  });

  it('fails the row and rethrows when no intent could be created', async () => {
    const { service, stripe, ledger } = build();
    stripe.createPaymentIntent = async () => {
      throw new Error('provider down');
    };

    await expect(service.checkout(KIND, request())).rejects.toThrow('provider down');
    expect(ledger.advance).toHaveBeenCalledWith('txn-1', 'failed');
  });
});
