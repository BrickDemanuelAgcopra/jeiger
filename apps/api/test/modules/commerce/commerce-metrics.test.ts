/**
 * PDD §17's Commerce counter, and the "webhook failures" alert behind it.
 *
 * The property worth testing is the **bound on `event_type`**. Stripe's event
 * vocabulary is open — `HANDLED_STRIPE_EVENT_PREFIXES` is prefix-based for
 * exactly that reason, so that a new `invoice.*` type is not silently ignored —
 * and a Prometheus label taken straight from it would let a payment provider
 * decide how many time series this platform stores. `webhookEventLabel` is what
 * closes it, so the test enumerates what the label can be rather than checking a
 * handful of translations.
 *
 * The other half is that the dispatcher counts **every** outcome. It has four
 * exits and the counter lives in a wrapper around them, which this exercises
 * through the real service with a faked log.
 */

import { HANDLED_STRIPE_EVENT_PREFIXES } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import {
  CommerceMetrics,
  OTHER_EVENT_LABEL,
  PLOTTED_STRIPE_EVENT_TYPES,
  webhookEventLabel,
} from '../../../src/modules/commerce/webhooks/commerce-metrics.js';
import { WebhookDispatcherService } from '../../../src/modules/commerce/webhooks/webhook-dispatcher.service.js';
import { METRICS } from '../../../src/telemetry/metrics.constants.js';
import { FakeMeter } from '../../support/fake-meter.js';

describe('webhookEventLabel', () => {
  it('keeps the name of a type a dashboard plots', () => {
    expect(webhookEventLabel('payment_intent.succeeded')).toBe('payment_intent.succeeded');
    expect(webhookEventLabel('payment_intent.payment_failed')).toBe(
      'payment_intent.payment_failed',
    );
  });

  it('collapses an unplotted type to its family', () => {
    expect(webhookEventLabel('invoice.finalized')).toBe('invoice.*');
    expect(webhookEventLabel('customer.subscription.trial_will_end')).toBe(
      'customer.subscription.*',
    );
  });

  it('keeps a whole-type prefix readable', () => {
    // `account.updated` is listed as a complete type rather than a prefix, so
    // there is no trailing dot to turn into a star.
    expect(webhookEventLabel('account.updated')).toBe('account.updated');
  });

  it('files a type no prefix handles under `other`', () => {
    expect(webhookEventLabel('checkout.session.completed')).toBe(OTHER_EVENT_LABEL);
    expect(webhookEventLabel('')).toBe(OTHER_EVENT_LABEL);
  });

  it('can only ever produce a value from a closed set', () => {
    const permitted = new Set<string>([
      ...PLOTTED_STRIPE_EVENT_TYPES,
      ...HANDLED_STRIPE_EVENT_PREFIXES.map((prefix) =>
        prefix.endsWith('.') ? `${prefix}*` : prefix,
      ),
      OTHER_EVENT_LABEL,
    ]);

    const probes = [
      'invoice.paid',
      'invoice.some_type_stripe_adds_in_2027',
      'customer.subscription.created',
      'payment_intent.requires_action',
      'charge.dispute.closed',
      'payout.failed',
      'radar.early_fraud_warning.created',
      'review.opened',
      'account.updated',
      'something.entirely.unexpected',
    ];

    for (const type of probes) {
      expect(permitted).toContain(webhookEventLabel(type));
    }
    // Bounded by the two lists above, and both are short on purpose.
    expect(permitted.size).toBeLessThan(20);
  });
});

/** A `WebhookLogStore` whose claim outcome the test controls. */
function fakeLog(won = true): unknown {
  return {
    claim: async () => ({ won, id: 'webhook-row-1' }),
    settle: async () => undefined,
  };
}

const throwingHandler = {
  handle: async () => {
    throw new Error('the subscription writer is unreachable');
  },
};
const noopHandler = {
  handle: async () => undefined,
  handleAccountUpdated: async () => undefined,
  handlePayout: async () => undefined,
};

function dispatcher(options: { won?: boolean; failing?: boolean } = {}): {
  service: WebhookDispatcherService;
  meter: FakeMeter;
} {
  const meter = new FakeMeter();
  const handler = options.failing === true ? throwingHandler : noopHandler;
  const service = new WebhookDispatcherService(
    fakeLog(options.won ?? true) as never,
    handler as never,
    handler as never,
    handler as never,
    handler as never,
    noopHandler as never,
    new CommerceMetrics(meter as never),
  );
  return { service, meter };
}

const event = (type: string) => ({ id: 'evt_1', type, payload: {} });

describe('WebhookDispatcherService metrics', () => {
  it('counts a processed delivery', async () => {
    const { service, meter } = dispatcher();

    await service.dispatch(event('payment_intent.succeeded'));

    expect(meter.added).toEqual([
      {
        name: METRICS.commerceWebhooks.name,
        value: 1,
        attributes: {
          provider: 'stripe',
          event_type: 'payment_intent.succeeded',
          outcome: 'processed',
        },
      },
    ]);
  });

  it('counts a handler failure — the alert this exists for', async () => {
    const { service, meter } = dispatcher({ failing: true });

    const outcome = await service.dispatch(event('invoice.paid'));

    expect(outcome.status).toBe('failed');
    expect(meter.added[0]?.attributes).toMatchObject({
      event_type: 'invoice.paid',
      outcome: 'failed',
    });
  });

  it('counts a replay as a duplicate rather than not at all', async () => {
    const { service, meter } = dispatcher({ won: false });

    await service.dispatch(event('invoice.paid'));

    expect(meter.added[0]?.attributes).toMatchObject({ outcome: 'duplicate' });
  });

  it('counts an unhandled type as ignored, under `other`', async () => {
    // This is the series that makes "the endpoint is subscribed to fifty events
    // it does not use" visible, which is what the dispatcher records `ignored`
    // for in the first place.
    const { service, meter } = dispatcher();

    await service.dispatch(event('checkout.session.completed'));

    expect(meter.added[0]?.attributes).toMatchObject({
      event_type: OTHER_EVENT_LABEL,
      outcome: 'ignored',
    });
  });

  it('counts exactly once per delivery', async () => {
    const { service, meter } = dispatcher();

    await service.dispatch(event('invoice.paid'));
    await service.dispatch(event('payout.paid'));

    expect(meter.added).toHaveLength(2);
  });
});
