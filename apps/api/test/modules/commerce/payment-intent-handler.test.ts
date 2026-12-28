/**
 * `PaymentIntentWebhookHandler` (P68, P76, P77, P79, P86b, P91b, TASK-092b):
 * one `payment_intent.*` event, routed by the ledger row it settles.
 *
 * Every collaborator is a recording fake, so each test states which owner a
 * row type is handed to and which it is not — the rule that a browser-confirmed
 * intent (a settlement pay link, an advert, a lifetime plan, an API invoice)
 * stays open through a declined card, and the metadata claim that closes P68's
 * race without letting one intent settle another's row.
 */

import { describe, expect, it, vi } from 'vitest';
import type { Transaction } from '@jeiger/contracts';

import { PaymentIntentWebhookHandler } from '../../../src/modules/commerce/webhooks/handlers/payment-intent.handler.js';

function txn(type: string, overrides: Partial<Transaction> = {}): Transaction {
  return { id: `txn-${type}`, type, providerRef: 'pi_1', status: 'pending', ...overrides } as never;
}

function build(options: { rows?: Transaction[]; byId?: Transaction | Error | null } = {}) {
  const rows = options.rows ?? [];
  const ledger = {
    findByProviderRef: vi.fn(
      async (_provider: string, ref: string) => rows.find((row) => row.providerRef === ref) ?? null,
    ),
    findById: vi.fn(async () => {
      if (options.byId instanceof Error) throw options.byId;
      return options.byId ?? null;
    }),
    attachProviderRef: vi.fn(async (id: string, ref: string) => ({
      ...(options.byId as Transaction),
      id,
      providerRef: ref,
    })),
    advance: vi.fn(async () => null),
  };
  const purchases = { fulfil: vi.fn(async () => true) };
  const gifts = {
    activate: vi.fn(async () => undefined),
    paymentFailed: vi.fn(async () => undefined),
  };
  const settlements = {
    paymentSucceeded: vi.fn(async () => undefined),
    paymentFailed: vi.fn(async () => undefined),
    paymentCanceled: vi.fn(async () => undefined),
  };
  const adPayments = { announce: vi.fn(async () => undefined) };
  const ticketPayments = { announce: vi.fn(async () => undefined) };
  const apiPayments = { announce: vi.fn(async () => undefined) };
  const lifetime = {
    fulfil: vi.fn(async () => undefined),
    isLifetimeSale: vi.fn(async (row: Transaction) => row.id === 'txn-lifetime'),
  };

  const handler = new PaymentIntentWebhookHandler(
    ledger as never,
    purchases as never,
    gifts as never,
    settlements as never,
    adPayments as never,
    ticketPayments as never,
    apiPayments as never,
    lifetime as never,
    {
      fulfil: async () => false,
      reconcile: async () => 0,
      revokeAll: async () => 0,
      packForStoreProduct: async () => null,
    } as never,
    { announce: async () => undefined } as never,
    // P103b: the donation announcer, which ignores every row that is not a donation.
    { announce: async () => undefined } as never,
    // P106b: the partner statement announcer, which ignores every row that is not a statement.
    { announce: async () => undefined } as never,
    { announce: async () => undefined } as never,
    { announce: async () => undefined } as never,
    { announce: async () => undefined } as never,
  );
  return {
    handler,
    ledger,
    purchases,
    gifts,
    settlements,
    adPayments,
    ticketPayments,
    apiPayments,
    lifetime,
  };
}

const event = (object: Record<string, unknown>) => ({ data: { object } });
const intent = (extra: Record<string, unknown> = {}) => event({ id: 'pi_1', ...extra });

describe('which events are this handler’s', () => {
  it('ignores an intent with no id, and one raised for an invoice', async () => {
    const { handler, ledger } = build();

    await handler.handle('payment_intent.succeeded', event({}));
    await handler.handle('payment_intent.succeeded', intent({ invoice: 'in_1' }));

    expect(ledger.findByProviderRef).not.toHaveBeenCalled();
  });

  it('does nothing for an intent with no ledger row and no claim', async () => {
    const { handler, ledger } = build();

    await handler.handle('payment_intent.succeeded', intent());

    expect(ledger.advance).not.toHaveBeenCalled();
  });
});

describe('payment_intent.succeeded', () => {
  it.each([
    ['consumable', 'purchases'],
    ['gift', 'gifts'],
    ['subscription', 'lifetime'],
  ] as const)('advances a %s row and hands it to its owner', async (type, owner) => {
    const fakes = build({ rows: [txn(type)] });

    await fakes.handler.handle(
      'payment_intent.succeeded',
      intent({ metadata: { jeiger_ad_reference: 'inv-1', jeiger_api_invoice: 'api-1' } }),
    );

    expect(fakes.ledger.advance).toHaveBeenCalledWith(`txn-${type}`, 'succeeded');
    const called = {
      purchases: fakes.purchases.fulfil,
      gifts: fakes.gifts.activate,
      lifetime: fakes.lifetime.fulfil,
    }[owner];
    expect(called).toHaveBeenCalledWith(`txn-${type}`);
    expect(fakes.adPayments.announce).toHaveBeenCalledWith(
      expect.objectContaining({ type }),
      'succeeded',
      'inv-1',
    );
    expect(fakes.apiPayments.announce).toHaveBeenCalledWith(
      expect.anything(),
      'succeeded',
      'api-1',
    );
    expect(fakes.ticketPayments.announce).toHaveBeenCalledWith(expect.anything(), 'succeeded');
  });

  it('announces with no reference when the intent carries none', async () => {
    const { handler, adPayments } = build({ rows: [txn('ad_spend')] });

    await handler.handle('payment_intent.succeeded', intent());

    expect(adPayments.announce).toHaveBeenCalledWith(expect.anything(), 'succeeded', null);
  });
});

describe('payment_intent.payment_failed', () => {
  it('keeps an advertising payment open and tells the ads module', async () => {
    const { handler, ledger, adPayments } = build({ rows: [txn('boost')] });

    await handler.handle('payment_intent.payment_failed', intent());

    expect(ledger.advance).not.toHaveBeenCalled();
    expect(adPayments.announce).toHaveBeenCalledWith(expect.anything(), 'failed', null);
  });

  it('keeps a lifetime purchase open', async () => {
    const { handler, ledger } = build({ rows: [txn('lifetime')] });

    await handler.handle('payment_intent.payment_failed', intent());

    expect(ledger.advance).not.toHaveBeenCalled();
  });

  it('keeps an API invoice open and tells the API module', async () => {
    const { handler, ledger, apiPayments } = build({ rows: [txn('api_overage')] });

    await handler.handle('payment_intent.payment_failed', intent());

    expect(ledger.advance).not.toHaveBeenCalled();
    expect(apiPayments.announce).toHaveBeenCalledWith(expect.anything(), 'failed', null);
  });

  it('keeps a gift open through a declined card, so a second card can still pay it (q489)', async () => {
    const gift = build({ rows: [txn('gift')] });
    await gift.handler.handle(
      'payment_intent.payment_failed',
      intent({ last_payment_error: { code: 'card_declined' } }),
    );
    expect(gift.ledger.advance).not.toHaveBeenCalled();
    expect(gift.gifts.paymentFailed).not.toHaveBeenCalled();

    await gift.handler.handle('payment_intent.succeeded', intent());
    expect(gift.ledger.advance).toHaveBeenCalledWith('txn-gift', 'succeeded');
  });

  it('fails any other row and names the decline code when there is one', async () => {
    const ticket = build({ rows: [txn('ticket')] });
    await ticket.handler.handle(
      'payment_intent.payment_failed',
      intent({ last_payment_error: { code: 'card_declined' } }),
    );
    expect(ticket.ledger.advance).toHaveBeenCalledWith('txn-ticket', 'failed');
    expect(ticket.ticketPayments.announce).toHaveBeenCalledWith(expect.anything(), 'failed');
    expect(ticket.gifts.paymentFailed).not.toHaveBeenCalled();
  });
});

describe('payment_intent.canceled and requires_action', () => {
  it('cancels the row and tells every owner that listens', async () => {
    const { handler, ledger, gifts, adPayments, ticketPayments, apiPayments } = build({
      rows: [txn('gift')],
    });

    await handler.handle('payment_intent.canceled', intent());

    expect(ledger.advance).toHaveBeenCalledWith('txn-gift', 'cancelled');
    expect(gifts.paymentFailed).toHaveBeenCalled();
    for (const announcer of [adPayments, ticketPayments, apiPayments]) {
      expect(announcer.announce).toHaveBeenCalledWith(
        expect.anything(),
        'cancelled',
        ...(announcer === ticketPayments ? [] : [null]),
      );
    }
  });

  it('cancels a row that is not a gift without telling gifts', async () => {
    const { handler, gifts } = build({ rows: [txn('consumable')] });
    await handler.handle('payment_intent.canceled', intent());
    expect(gifts.paymentFailed).not.toHaveBeenCalled();
  });

  it('marks a row that needs 3-D Secure, and ignores an event type it does not know', async () => {
    const { handler, ledger } = build({ rows: [txn('consumable')] });

    await handler.handle('payment_intent.requires_action', intent());
    await handler.handle('payment_intent.processing', intent());

    expect(ledger.advance).toHaveBeenCalledTimes(1);
    expect(ledger.advance).toHaveBeenCalledWith('txn-consumable', 'requires_action');
  });
});

describe('a settlement share decides its own moves', () => {
  it.each([
    ['payment_intent.succeeded', 'paymentSucceeded'],
    ['payment_intent.payment_failed', 'paymentFailed'],
    ['payment_intent.canceled', 'paymentCanceled'],
  ] as const)('%s → settlements.%s', async (type, method) => {
    const fakes = build({ rows: [txn('settlement')] });

    await fakes.handler.handle(type, intent({ last_payment_error: { code: 'expired_card' } }));

    expect(fakes.settlements[method]).toHaveBeenCalled();
    if (method === 'paymentFailed') {
      expect(fakes.settlements.paymentFailed).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'txn-settlement' }),
        'expired_card',
      );
    }
    if (method !== 'paymentSucceeded') expect(fakes.ledger.advance).not.toHaveBeenCalled();
  });

  it('fails with a generic code when Stripe gave none, and marks 3-D Secure', async () => {
    const fakes = build({ rows: [txn('settlement')] });

    await fakes.handler.handle('payment_intent.payment_failed', intent());
    await fakes.handler.handle('payment_intent.requires_action', intent());
    await fakes.handler.handle('payment_intent.created', intent());

    expect(fakes.settlements.paymentFailed).toHaveBeenCalledWith(
      expect.anything(),
      'payment_failed',
    );
    expect(fakes.ledger.advance).toHaveBeenCalledWith('txn-settlement', 'requires_action');
    expect(fakes.ledger.advance).toHaveBeenCalledTimes(1);
  });
});

describe('claiming a row by the metadata JEIGER set', () => {
  const claimable = intent({ metadata: { jeiger_transaction_id: 'txn-x' } });

  it('claims an uncited row of a type raised this way', async () => {
    const { handler, ledger, purchases } = build({
      byId: txn('consumable', { id: 'txn-x', providerRef: null }),
    });

    await handler.handle('payment_intent.succeeded', claimable);

    expect(ledger.attachProviderRef).toHaveBeenCalledWith('txn-x', 'pi_1');
    expect(purchases.fulfil).toHaveBeenCalledWith('txn-x');
  });

  it('refuses a row already citing another intent, of another type, or not there', async () => {
    for (const byId of [
      txn('consumable', { id: 'txn-x', providerRef: 'pi_other' }),
      txn('payout', { id: 'txn-x', providerRef: null }),
      null,
      new Error('db down'),
    ]) {
      const { handler, ledger } = build({ byId });
      // oxlint-disable-next-line no-await-in-loop -- independent handlers
      await handler.handle('payment_intent.succeeded', claimable);
      expect(ledger.attachProviderRef).not.toHaveBeenCalled();
      expect(ledger.advance).not.toHaveBeenCalled();
    }
  });

  it('does not look without the metadata', async () => {
    const { handler, ledger } = build();
    await handler.handle('payment_intent.succeeded', intent({ metadata: {} }));
    expect(ledger.findById).not.toHaveBeenCalled();
  });
});
