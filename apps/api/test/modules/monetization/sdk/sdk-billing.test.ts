/**
 * SDK billing's edges without a database (TASK-107d; ADR-173): the gateway's
 * `past_due` is a 402, a billing refusal's status, the payment listener's
 * guard against a malformed envelope, and the commerce announcer naming only
 * its own ledger type. The arithmetic and the run are
 * `sdk-billing.integration.test.ts`'s.
 */

import { HttpException } from '@nestjs/common';
import type { DomainEventEnvelope, Transaction } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import { SdkPaymentAnnouncer } from '../../../../src/modules/commerce/sdk-billing/sdk-payment.announcer.js';
import { SdkPaymentListener } from '../../../../src/modules/monetization/sdk/billing/sdk-payment.listener.js';
import { gatewayHttpException, run } from '../../../../src/modules/monetization/sdk/sdk.http.js';
import {
  SdkGatewayError,
  SdkRejectedError,
} from '../../../../src/modules/monetization/sdk/sdk.types.js';

async function statusOf(work: () => Promise<unknown>): Promise<number> {
  try {
    await run(work);
  } catch (error) {
    if (error instanceof HttpException) return error.getStatus();
    throw error;
  }
  return 200;
}

const envelope = (payload: unknown): DomainEventEnvelope =>
  ({ id: 'e1', name: 'sdk.payment.updated', payload }) as unknown as DomainEventEnvelope;

const row = (type: string): Transaction => ({ id: 'tx', type }) as unknown as Transaction;

describe('SDK billing at the edges', () => {
  it('answers a past-due licence’s call 402, carrying the reason', () => {
    const exception = gatewayHttpException(new SdkGatewayError('past_due', 'unpaid'));
    expect(exception.getStatus()).toBe(402);
    expect(exception.getResponse()).toMatchObject({ reason: 'past_due' });
  });

  it('maps the billing refusals: payments unavailable is 503, the rest 409', async () => {
    expect(
      await statusOf(async () => {
        throw new SdkRejectedError('payments_unavailable', 'no Stripe');
      }),
    ).toBe(503);
    const reasons = [
      'not_payable',
      'already_declared',
      'month_not_billable',
      'no_payment_method',
      'not_billing_member',
      'payments_frozen',
      'unknown_method',
    ] as const;
    const statuses = await Promise.all(
      reasons.map((reason) =>
        statusOf(async () => {
          throw new SdkRejectedError(reason, reason);
        }),
      ),
    );
    expect(statuses).toEqual(reasons.map(() => 409));
  });

  it('settles a well-formed payment and ignores a malformed one', async () => {
    const settled: unknown[][] = [];
    const listener = new SdkPaymentListener({
      settled: async (...args: unknown[]) => void settled.push(args),
    } as never);
    await listener.onPayment(envelope({ transactionId: 't', status: 'succeeded', reference: 'b' }));
    await listener.onPayment(envelope({ transactionId: 't', status: 'succeeded' }));
    await listener.onPayment(envelope(null));
    expect(settled).toEqual([['b', 'succeeded', 't']]);
  });

  it('announces only an sdk_licence row with a reference, and never fails the webhook', async () => {
    const published: unknown[] = [];
    const announcer = new SdkPaymentAnnouncer({
      publish: async (event: unknown) => void published.push(event),
    } as never);
    await announcer.announce(row('data_licence'), 'succeeded', 'bill');
    await announcer.announce(row('sdk_licence'), 'succeeded', null);
    await announcer.announce(row('sdk_licence'), 'failed', 'bill');
    expect(published).toEqual([
      expect.objectContaining({
        name: 'sdk.payment.updated',
        payload: { transactionId: 'tx', status: 'failed', reference: 'bill' },
      }),
    ]);
    const broken = new SdkPaymentAnnouncer({
      publish: async () => {
        throw new Error('bus down');
      },
    } as never);
    await expect(broken.announce(row('sdk_licence'), 'succeeded', 'bill')).resolves.toBeUndefined();
  });
});
