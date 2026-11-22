/**
 * The webhook entry point, the payment-intent handler, the invoice archiver and
 * the prompt registry console (`PAY-1`, `PLAN-3`, `AI-1`).
 *
 * Four small units that nothing unit-tested, grouped because they are the same
 * kind of thing: a boundary with a handful of refusals, each of which is the
 * difference between a correct system and a plausible-looking one.
 *
 * 1. **The webhook route refuses four ways, and two of them are 503s.** No
 *    endpoint secret and no raw body are *deployment* faults — the request may be
 *    perfectly valid — so they must not answer 400, which is the status Stripe
 *    reads as "do not retry". A missing signature and a failed verification are
 *    400s, deliberately: Stripe should not retry a forgery. Neither echoes the
 *    vendor's message, which names the tolerance window and the expected scheme.
 * 2. **Two writers must never touch one ledger row.** An intent raised *for an
 *    invoice* belongs to the invoice handler, so the payment-intent handler
 *    returns before reading anything.
 * 3. **The archiver is idempotent three ways** — a row that is gone, a row
 *    already archived, and archiving switched off by config — and none of them is
 *    an error, because the job is enqueued on `invoice.paid` and a redelivery is
 *    ordinary.
 * 4. **Writing a prompt version does not activate it.** A create that activated
 *    would make every typo a production change.
 */

import {
  BadRequestException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import type { Principal } from '../../../src/modules/identity/identity.types.js';
import { AdminPromptsController } from '../../../src/modules/ai/prompts/admin-prompts.controller.js';
import { PromptRejectedError } from '../../../src/modules/ai/prompts/prompt.service.js';
import {
  InvoicePdfProcessor,
  invoiceObjectKey,
} from '../../../src/modules/commerce/invoices/invoice-pdf.processor.js';
import { PaymentIntentWebhookHandler } from '../../../src/modules/commerce/webhooks/handlers/payment-intent.handler.js';
import { StripeWebhookController } from '../../../src/modules/commerce/webhooks/stripe-webhook.controller.js';

const ACTOR = { id: 'a0000000-0000-4000-8000-00000000000a' } as unknown as Principal;

/*
 * ---------------------------------------------------------------------------
 * The webhook entry point
 * ---------------------------------------------------------------------------
 */

const controllerWith = (parts: {
  secret?: string;
  dispatch?: (event: unknown) => Promise<{ status: string }>;
}): { controller: StripeWebhookController; dispatched: unknown[] } => {
  const dispatched: unknown[] = [];
  const controller = new StripeWebhookController(
    { get: () => parts.secret ?? 'whsec_realsecret' } as never,
    {
      dispatch: async (event: unknown) => {
        dispatched.push(event);
        return parts.dispatch === undefined ? { status: 'processed' } : await parts.dispatch(event);
      },
    } as never,
  );

  const logger = (
    controller as unknown as { logger: { warn: (m: string) => void; error: (m: string) => void } }
  ).logger;
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);

  return { controller, dispatched };
};

const request = (rawBody: Buffer | undefined): never => ({ rawBody }) as never;

describe('the Stripe webhook route', () => {
  it('answers 503 with no endpoint secret, because the request may be valid', async () => {
    // Not 400: Stripe reads 400 as "do not retry", and a deployment that is
    // merely unconfigured should not make Stripe drop the event.
    await Promise.all(
      ['', 'whsec_replace_me'].map(async (secret) => {
        const { controller } = controllerWith({ secret });

        await expect(
          controller.stripe(request(Buffer.from('{}')), 'sig'),
          secret,
        ).rejects.toBeInstanceOf(ServiceUnavailableException);
      }),
    );
  });

  it('answers 503 and logs loudly when the raw body is missing', async () => {
    // Only reachable if `rawBody: true` is lost from `bootstrap.ts`, and the
    // alternative is silently verifying nothing.
    const { controller } = controllerWith({});

    await expect(controller.stripe(request(undefined), 'sig')).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('answers 400 with no signature header', async () => {
    const { controller } = controllerWith({});

    await expect(controller.stripe(request(Buffer.from('{}')), undefined)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('answers 400 on a failed verification, without echoing the reason', async () => {
    // The vendor message names the tolerance window and the expected scheme,
    // which is a free hint to whoever is probing.
    const { controller } = controllerWith({});

    await expect(
      controller.stripe(request(Buffer.from('{"id":"evt_1"}')), 't=1,v1=forged'),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      controller.stripe(request(Buffer.from('{"id":"evt_1"}')), 't=1,v1=forged'),
    ).rejects.toThrow('Signature verification failed.');
  });

  it('dispatches a verified event and answers the dispatcher’s outcome', async () => {
    // A real signature, computed the way Stripe computes it, so this exercises
    // `constructEvent` rather than a stub of it.
    const { Stripe } = await import('stripe');
    const secret = 'whsec_testsecret';
    const payload = JSON.stringify({ id: 'evt_1', type: 'invoice.paid', data: { object: {} } });
    const header = Stripe.webhooks.generateTestHeaderString({ payload, secret });

    const { controller, dispatched } = controllerWith({
      secret,
      dispatch: async () => ({ status: 'duplicate' }),
    });

    expect(await controller.stripe(request(Buffer.from(payload)), header)).toEqual({
      received: true,
      status: 'duplicate',
    });
    expect(dispatched[0]).toMatchObject({ id: 'evt_1', type: 'invoice.paid' });
  });
});

/** An `account.updated` from a connected account, signed with `secret` the way Stripe signs. */
const signedAccountUpdate = async (secret: string) => {
  const { Stripe } = await import('stripe');
  const payload = JSON.stringify({
    id: 'evt_acct_1',
    type: 'account.updated',
    account: 'acct_1',
    data: { object: { id: 'acct_1', payouts_enabled: true } },
  });
  return { payload, header: Stripe.webhooks.generateTestHeaderString({ payload, secret }) };
};

/*
 * TASK-191: the Connected-accounts destination signs with its own secret and
 * is delivered to its own route, so each secret verifies one route only.
 */
describe('the Stripe Connect webhook route (TASK-191)', () => {
  const PLATFORM = 'whsec_platformsecret';
  const CONNECT = 'whsec_connectsecret';

  const keyed = (connect: string | undefined) => {
    const dispatched: unknown[] = [];
    const secrets: Record<string, string | undefined> = {
      STRIPE_WEBHOOK_SECRET: PLATFORM,
      STRIPE_CONNECT_WEBHOOK_SECRET: connect,
    };
    // Shaped like EnvService: `get` throws on an unset key as `getOrThrow`
    // does, which is what let TASK-191's `get` answer 500 in prod (TASK-194).
    const controller = new StripeWebhookController(
      {
        get: (key: string) => {
          const value = secrets[key];
          if (value === undefined) throw new TypeError(`Configuration key "${key}" does not exist`);
          return value;
        },
        optional: (key: string) => secrets[key],
      } as never,
      {
        dispatch: async (event: unknown) => {
          dispatched.push(event);
          return { status: 'processed' };
        },
      } as never,
    );
    const logger = (controller as unknown as { logger: { warn: (m: string) => void } }).logger;
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    return { controller, dispatched };
  };

  it('dispatches an event signed with the Connect secret', async () => {
    const { controller, dispatched } = keyed(CONNECT);
    const { payload, header } = await signedAccountUpdate(CONNECT);

    expect(await controller.stripeConnect(request(Buffer.from(payload)), header)).toEqual({
      received: true,
      status: 'processed',
    });
    expect(dispatched[0]).toMatchObject({ id: 'evt_acct_1', type: 'account.updated' });
  });

  it('refuses, with 400, an event signed with the other destination’s secret', async () => {
    const { controller, dispatched } = keyed(CONNECT);
    const platform = await signedAccountUpdate(PLATFORM);
    const connect = await signedAccountUpdate(CONNECT);

    await expect(
      controller.stripeConnect(request(Buffer.from(platform.payload)), platform.header),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      controller.stripe(request(Buffer.from(connect.payload)), connect.header),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(dispatched).toEqual([]);
  });

  it('answers 503 while the Connect secret is unset or the placeholder', async () => {
    const { payload, header } = await signedAccountUpdate(PLATFORM);
    await Promise.all(
      [undefined, '', 'whsec_replace_me'].map(async (secret) => {
        const { controller } = keyed(secret);

        await expect(
          controller.stripeConnect(request(Buffer.from(payload)), header),
          String(secret),
        ).rejects.toBeInstanceOf(ServiceUnavailableException);
      }),
    );
  });
});

/*
 * ---------------------------------------------------------------------------
 * The payment-intent handler
 * ---------------------------------------------------------------------------
 */

const harness = (
  existing: Record<string, unknown> | null,
): { handler: PaymentIntentWebhookHandler; advances: unknown[][] } => {
  const advances: unknown[][] = [];
  const handler = new PaymentIntentWebhookHandler(
    {
      findByProviderRef: async () => existing,
      advance: async (...args: unknown[]) => {
        advances.push(args);
      },
    } as never,
    // P68: the consumable fulfiller, never reached by a non-consumable row.
    { fulfil: async () => false } as never,
    // P76: the gift service, never reached by a non-gift row.
    {} as never,
    // P77: the settlement service, never reached by a non-settlement row.
    {} as never,
    // P79: the advertising announcer — it ignores every row that is not an ad payment.
    { announce: async () => undefined } as never,
    // P86b: the ticket announcer — it ignores every row that is not a ticket.
    { announce: async () => undefined } as never,
    // P91b: the API invoice announcer — it ignores every row that is not an API invoice.
    { announce: async () => undefined } as never,
    // TASK-092b: the lifetime fulfiller; it ignores every row that is not a lifetime sale.
    { fulfil: async () => null, isLifetimeSale: async () => false } as never,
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

  const logger = (
    handler as unknown as { logger: { debug: (m: string) => void; warn: (m: string) => void } }
  ).logger;
  vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

  return { handler, advances };
};

const event = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  data: { object: { id: 'pi_1', ...over } },
});

describe('the payment-intent webhook', () => {
  it('ignores an intent with no id', async () => {
    const { handler, advances } = harness({ id: 'tx_1' });

    await handler.handle('payment_intent.succeeded', { data: { object: {} } });

    expect(advances).toEqual([]);
  });

  it('leaves an invoice’s intent to the invoice handler', async () => {
    // Two writers on one ledger row is the thing this guard exists to prevent.
    const { handler, advances } = harness({ id: 'tx_1' });

    await handler.handle('payment_intent.succeeded', event({ invoice: 'in_1' }));

    expect(advances).toEqual([]);
  });

  it('does nothing for an intent this platform has no ledger row for', async () => {
    const { handler, advances } = harness(null);

    await handler.handle('payment_intent.succeeded', event());

    expect(advances).toEqual([]);
  });

  it.each([
    ['payment_intent.succeeded', 'succeeded'],
    ['payment_intent.payment_failed', 'failed'],
    ['payment_intent.canceled', 'cancelled'],
    ['payment_intent.requires_action', 'requires_action'],
  ])('advances the ledger to %s → %s', async (type, status) => {
    const { handler, advances } = harness({ id: 'tx_1' });

    await handler.handle(type, event());

    expect(advances).toEqual([['tx_1', status]]);
  });

  it('ignores an event type it does not handle', async () => {
    const { handler, advances } = harness({ id: 'tx_1' });

    await handler.handle('payment_intent.processing', event());

    expect(advances).toEqual([]);
  });

  it('logs the decline code when there is one and says so when there is not', async () => {
    const { handler } = harness({ id: 'tx_1' });
    const logger = (handler as unknown as { logger: { warn: (m: string) => void } }).logger;
    const warned: string[] = [];
    vi.spyOn(logger, 'warn').mockImplementation((message: unknown) => {
      warned.push(String(message));
    });

    await handler.handle(
      'payment_intent.payment_failed',
      event({ last_payment_error: { code: 'card_declined' } }),
    );
    await handler.handle('payment_intent.payment_failed', event());

    expect(warned[0]).toContain('card_declined');
    expect(warned[1]).toContain('no code');
  });
});

/*
 * ---------------------------------------------------------------------------
 * The invoice archiver
 * ---------------------------------------------------------------------------
 */

const row = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'in_1',
  stripeInvoiceId: 'in_stripe',
  pdfObjectKey: null,
  createdAt: new Date('2026-03-02T00:00:00.000Z'),
  ...over,
});

interface Harness {
  readonly run: (invoiceId?: string) => Promise<void>;
  readonly puts: unknown[][];
  readonly keys: unknown[][];
  readonly fetched: unknown[];
}

const archiveHarness = (parts: {
  invoice?: Record<string, unknown> | null;
  retentionDays?: number;
  configured?: boolean;
  pdfUrl?: string | null;
}): Harness => {
  const puts: unknown[][] = [];
  const keys: unknown[][] = [];
  const fetched: unknown[] = [];

  const processor = new InvoicePdfProcessor(
    { add: async () => undefined } as never,
    {
      findById: async () => (parts.invoice === undefined ? row() : parts.invoice),
      setPdfObjectKey: async (...args: unknown[]) => {
        keys.push(args);
      },
    } as never,
    {
      putObject: async (...args: unknown[]) => {
        puts.push(args);
      },
    } as never,
    { get: async () => parts.retentionDays ?? 365 } as never,
    {
      isConfigured: () => parts.configured ?? true,
      fetchInvoice: async () => ({
        // `'pdfUrl' in parts` rather than `??`: the test for a draft invoice
        // passes `null`, which `??` would collapse back to the default.
        pdfUrl: 'pdfUrl' in parts ? parts.pdfUrl : 'https://files.stripe.com/x.pdf',
      }),
      fetchInvoicePdf: async (url: unknown) => {
        fetched.push(url);
        return Buffer.from('%PDF-1.7');
      },
    } as never,
  );

  const logger = (
    processor as unknown as { logger: { debug: (m: string) => void; log: (m: string) => void } }
  ).logger;
  vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
  vi.spyOn(logger, 'log').mockImplementation(() => undefined);

  // `handle` is protected, which is the right shape for a worker host: the
  // base class owns the retry, retention and dead-letter policy.
  const run = (invoiceId = 'in_1'): Promise<void> =>
    (processor as unknown as { handle: (job: unknown) => Promise<void> }).handle({
      data: { invoiceId },
    });

  return { run, puts, keys, fetched };
};

describe('archiving an invoice PDF', () => {
  it('keys an archived PDF by year and by the JEIGER id', () => {
    // Stable if the platform ever bills through something else, and prefixed by
    // year so a retention sweep is a prefix delete rather than a scan.
    expect(invoiceObjectKey('in_1', new Date('2026-03-02T00:00:00.000Z'))).toBe(
      'invoices/2026/in_1.pdf',
    );
    expect(invoiceObjectKey('in_2', new Date('2027-12-31T23:59:59.000Z'))).toBe(
      'invoices/2027/in_2.pdf',
    );
  });

  it('archives the PDF and records the key', async () => {
    const { run, puts, keys, fetched } = archiveHarness({});

    await run();

    expect(fetched).toEqual(['https://files.stripe.com/x.pdf']);
    expect(puts[0]?.slice(0, 2)).toEqual(['private', 'invoices/2026/in_1.pdf']);
    expect(puts[0]?.[3]).toBe('application/pdf');
    expect(keys[0]).toEqual(['in_1', 'invoices/2026/in_1.pdf']);
  });

  it('does nothing for an invoice row that is gone', async () => {
    const { run, puts } = archiveHarness({ invoice: null });

    await run();

    expect(puts).toEqual([]);
  });

  it('does nothing for an invoice already archived, so a re-enqueue is a no-op', async () => {
    const { run, puts } = archiveHarness({
      invoice: row({ pdfObjectKey: 'invoices/2026/in_1.pdf' }),
    });

    await run();

    expect(puts).toEqual([]);
  });

  it('does nothing when archiving is switched off by config', async () => {
    const { run, puts } = archiveHarness({ retentionDays: 0 });

    await run();

    expect(puts).toEqual([]);
  });

  it('does nothing when the deployment has no Stripe credentials', async () => {
    const { run, puts } = archiveHarness({ configured: false });

    await run();

    expect(puts).toEqual([]);
  });

  it('does nothing, and does not retry, for an invoice with no hosted PDF', async () => {
    // A draft or voided invoice has none. The job is enqueued on `invoice.paid`,
    // so this means the invoice moved on before the worker reached it.
    const { run, puts } = archiveHarness({ pdfUrl: null });

    await run();

    expect(puts).toEqual([]);
  });
});

/*
 * ---------------------------------------------------------------------------
 * The prompt registry console
 * ---------------------------------------------------------------------------
 */

const prompt = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'pr_1',
  key: 'business.summary',
  version: 3,
  description: undefined,
  capability: 'chat',
  template: 'Summarise {{name}}.',
  model: undefined,
  params: { temperature: 0.2 },
  guardrails: { maxOutputTokens: 200 },
  featureKey: 'ai.assistant',
  planRequired: undefined,
  dailyLimit: undefined,
  tokenLimit: undefined,
  active: true,
  updatedBy: undefined,
  createdAt: '2026-03-01T00:00:00.000Z',
  ...over,
});

const promptsControllerWith = (
  service: Record<string, unknown>,
): { controller: AdminPromptsController; calls: unknown[][] } => {
  const calls: unknown[][] = [];
  const wrapped: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(service)) {
    wrapped[name] = async (...args: unknown[]) => {
      calls.push(args);
      if (typeof value === 'function') return (value as () => unknown)();
      return value;
    };
  }
  return { controller: new AdminPromptsController(wrapped as never), calls };
};

describe('the prompt registry console', () => {
  it('projects every absent optional as null rather than leaving it undefined', async () => {
    // `undefined` serialises the key away, and a console that could not tell
    // "no model configured" from "the field does not exist" would render neither.
    const { controller } = promptsControllerWith({
      active: [{ prompt: prompt(), variables: ['name'], estimatedTokens: 42 }],
    });

    expect((await controller.listActive())[0]).toEqual({
      id: 'pr_1',
      key: 'business.summary',
      version: 3,
      description: null,
      capability: 'chat',
      template: 'Summarise {{name}}.',
      model: null,
      params: { temperature: 0.2 },
      guardrails: { maxOutputTokens: 200 },
      featureKey: 'ai.assistant',
      planRequired: null,
      dailyLimit: null,
      tokenLimit: null,
      active: true,
      updatedBy: null,
      createdAt: '2026-03-01T00:00:00.000Z',
      variables: ['name'],
      estimatedTokens: 42,
    });
  });

  it('answers an empty list on a fresh deployment, because `ai_prompts` ships empty', async () => {
    const { controller } = promptsControllerWith({ active: [] });

    expect(await controller.listActive()).toEqual([]);
  });

  it('lists the keys straight from the service', async () => {
    const { controller } = promptsControllerWith({ keys: ['a.b', 'c.d'] });

    expect(await controller.keys()).toEqual(['a.b', 'c.d']);
  });

  it('404s a key with no versions at all', async () => {
    const { controller } = promptsControllerWith({ history: [] });

    await expect(controller.history({ key: 'nope' } as never)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('answers a key’s versions newest first', async () => {
    const { controller } = promptsControllerWith({
      history: [
        { prompt: prompt({ version: 3 }), variables: [], estimatedTokens: 1 },
        {
          prompt: prompt({ id: 'pr_0', version: 2, active: false }),
          variables: [],
          estimatedTokens: 1,
        },
      ],
    });

    expect(
      (await controller.history({ key: 'business.summary' } as never)).map((p) => p.version),
    ).toEqual([3, 2]);
  });

  it('writes a version without activating it', async () => {
    // A create that activated would make every typo a production change.
    const { controller, calls } = promptsControllerWith({
      createVersion: prompt({ active: false, version: 4 }),
    });

    const created = await controller.createVersion(
      { key: 'business.summary' } as never,
      { template: 'New {{name}}.', capability: 'chat' } as never,
      ACTOR,
    );

    expect(created.active).toBe(false);
    expect(calls[0]).toEqual([
      'business.summary',
      { template: 'New {{name}}.', capability: 'chat' },
      ACTOR.id,
    ]);
  });

  it('activates by version id and names the actor', async () => {
    const { controller, calls } = promptsControllerWith({ activate: prompt() });

    await controller.activate({ id: 'pr_1' } as never, ACTOR);

    expect(calls[0]).toEqual(['pr_1', ACTOR.id]);
  });

  it('deactivates a key and answers nothing', async () => {
    const { controller, calls } = promptsControllerWith({ deactivate: undefined });

    expect(
      await controller.deactivate({ key: 'business.summary' } as never, ACTOR),
    ).toBeUndefined();
    expect(calls[0]).toEqual(['business.summary', ACTOR.id]);
  });

  it('copies the preview’s redaction counts rather than sharing the object', async () => {
    const redactions = { email: 1 };
    const { controller } = promptsControllerWith({
      preview: { rendered: 'Summarise Caffè Luna.', estimatedTokens: 7, redactions },
    });

    const preview = await controller.preview(
      { key: 'business.summary' } as never,
      {
        variables: { name: 'Caffè Luna' },
      } as never,
    );

    expect(preview).toEqual({
      rendered: 'Summarise Caffè Luna.',
      estimatedTokens: 7,
      redactions: { email: 1 },
    });
    expect(preview.redactions).not.toBe(redactions);
  });

  it('maps a missing prompt to 404 and every other refusal to a 400 with its reason', async () => {
    const { controller: missing } = promptsControllerWith({
      activate: () => {
        throw new PromptRejectedError('not_found', 'No such version.');
      },
    });
    await expect(missing.activate({ id: 'pr_1' } as never, ACTOR)).rejects.toBeInstanceOf(
      NotFoundException,
    );

    await Promise.all(
      (['invalid', 'bad_key', 'missing_variable'] as const).map(async (reason) => {
        const { controller } = promptsControllerWith({
          activate: () => {
            throw new PromptRejectedError(reason, reason);
          },
        });

        await expect(
          controller.activate({ id: 'pr_1' } as never, ACTOR),
          reason,
        ).rejects.toMatchObject({ status: 400, response: { reason } });
      }),
    );
  });

  it('carries the issues when a refusal has them and omits them otherwise', async () => {
    const issues = [{ path: 'template', message: 'Unknown variable {{nope}}.' }];
    const { controller: withIssues } = promptsControllerWith({
      createVersion: () => {
        throw new PromptRejectedError('invalid', 'Not valid.', issues);
      },
    });
    await expect(
      withIssues.createVersion({ key: 'k' } as never, {} as never, ACTOR),
    ).rejects.toMatchObject({ response: { issues } });

    const { controller: plain } = promptsControllerWith({
      createVersion: () => {
        throw new PromptRejectedError('invalid', 'Not valid.');
      },
    });
    const refused = (await plain
      .createVersion({ key: 'k' } as never, {} as never, ACTOR)
      .catch((error: unknown) => error)) as { response: Record<string, unknown> };
    expect(refused.response).not.toHaveProperty('issues');
  });

  it('rethrows anything that is not a prompt refusal', async () => {
    const boom = new TypeError('nope');
    const { controller } = promptsControllerWith({
      deactivate: () => {
        throw boom;
      },
    });

    await expect(controller.deactivate({ key: 'k' } as never, ACTOR)).rejects.toBe(boom);
  });
});
