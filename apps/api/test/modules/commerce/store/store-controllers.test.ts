/**
 * The store's HTTP edges (P78 · ADR-086): the two webhook doors — verify,
 * claim, dispatch, settle, count — the phone's `/me/store` routes and their
 * error mapping, the admin parity list, `store_accounts`' three statements and
 * the providers' factories.
 *
 * The decider behind them is faked: what is under test is what each door does
 * *before and after* it, which is where a webhook is refused, deduplicated or
 * recorded as failed.
 */

import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import type { EnvService } from '../../../../src/env/env.service.js';
import { AdminStoreParityController } from '../../../../src/modules/commerce/store/admin-store-parity.controller.js';
import { AppleSignatureError } from '../../../../src/modules/commerce/store/apple-signed-data.js';
import { GooglePushRefusedError } from '../../../../src/modules/commerce/store/google-push-verifier.js';
import {
  MeStoreController,
  mapStoreError,
} from '../../../../src/modules/commerce/store/me-store.controller.js';
import { StoreAccountStore } from '../../../../src/modules/commerce/store/store-account.store.js';
import { StoreRejectedError } from '../../../../src/modules/commerce/store/store-billing.service.js';
import { STORE_PROVIDERS } from '../../../../src/modules/commerce/store/store.providers.js';
import { StoreWebhookController } from '../../../../src/modules/commerce/store/store-webhook.controller.js';
import type { Principal } from '../../../../src/modules/identity/identity.types.js';
import { ALICE } from '../support/commerce-fakes.js';

const principal = { id: ALICE } as Principal;

/*
 * ---------------------------------------------------------------- webhooks
 */

function webhooks(
  options: {
    apple?: boolean;
    duplicate?: boolean;
    outcome?: 'processed' | 'ignored' | Error;
    decoded?: Record<string, unknown> | Error;
    verify?: Error | null;
    throws?: unknown;
  } = {},
) {
  const claims: Record<string, unknown>[] = [];
  const settled: { id: string; status: string; error?: string }[] = [];
  const counted: string[] = [];
  const handled: { door: string; input: unknown }[] = [];
  const answer = async (door: string, input: unknown) => {
    handled.push({ door, input });
    if (options.throws !== undefined) throw options.throws;
    const outcome = options.outcome ?? 'processed';
    if (outcome instanceof Error) throw outcome;
    return outcome;
  };

  const controller = new StoreWebhookController(
    {
      appleNotification: (input: unknown) => answer('apple', input),
      googleNotification: (input: unknown) => answer('google', input),
    } as never,
    {
      claim: async (input: Record<string, unknown>) => {
        claims.push(input);
        return { won: options.duplicate !== true, id: 'log-1' };
      },
      settle: async (id: string, status: string, error?: string) => {
        settled.push({ id, status, ...(error === undefined ? {} : { error }) });
      },
    } as never,
    {
      recordStoreWebhook: (provider: string, label: string, status: string) => {
        counted.push(`${provider}:${label}:${status}`);
      },
    } as never,
    options.apple === false
      ? null
      : ({
          notification: async () => {
            const decoded = options.decoded ?? {
              notificationType: 'DID_RENEW',
              notificationUUID: 'uuid-1',
            };
            if (decoded instanceof Error) throw decoded;
            return { payload: decoded, environment: 'production' };
          },
        } as never),
    {
      verify: async () => {
        if (options.verify != null) throw options.verify;
      },
    } as never,
  );
  return { controller, claims, settled, counted, handled };
}

const push = (notification: unknown, messageId = 'msg-1') => ({
  message: {
    messageId,
    data: Buffer.from(JSON.stringify(notification)).toString('base64'),
  },
});

describe('POST /webhooks/apple', () => {
  it('is 503 on a deployment with no App Store verifier', async () => {
    const { controller } = webhooks({ apple: false });
    await expect(controller.appleNotification({ signedPayload: 'x' })).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('refuses a body with no signed payload, or one too large to be Apple’s', async () => {
    const { controller } = webhooks();
    await expect(controller.appleNotification(null)).rejects.toBeInstanceOf(BadRequestException);
    await expect(controller.appleNotification({ signedPayload: 7 })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(
      controller.appleNotification({ signedPayload: 'x'.repeat(65_537) }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('refuses a payload that does not verify, whatever the verifier threw', async () => {
    for (const decoded of [new AppleSignatureError('invalid_signature', null), new Error('x')]) {
      const { controller, claims } = webhooks({ decoded });
      // oxlint-disable-next-line no-await-in-loop -- two independent controllers
      await expect(controller.appleNotification({ signedPayload: 'jws' })).rejects.toThrow(
        'Signature verification failed.',
      );
      expect(claims).toHaveLength(0);
    }
  });

  it('refuses a verified payload with no notification id', async () => {
    const { controller } = webhooks({ decoded: { notificationType: 'DID_RENEW' } });
    await expect(controller.appleNotification({ signedPayload: 'jws' })).rejects.toThrow(
      'Missing notificationUUID.',
    );
  });

  it('claims, hands the decider only the fields it reads, settles and counts', async () => {
    const { controller, claims, settled, counted, handled } = webhooks({
      decoded: {
        notificationType: 'DID_RENEW',
        subtype: 'BILLING_RECOVERY',
        notificationUUID: 'uuid-2',
        signedDate: 1_790_000_000_000,
        data: {
          signedTransactionInfo: 'tx',
          signedRenewalInfo: 'rn',
          status: 1,
          bundleId: 'ignored',
        },
      },
    });

    expect(await controller.appleNotification({ signedPayload: 'jws' })).toEqual({
      received: true,
      status: 'processed',
    });
    expect(claims[0]).toMatchObject({
      provider: 'apple',
      eventId: 'uuid-2',
      type: 'DID_RENEW.BILLING_RECOVERY',
    });
    expect(handled[0]?.input).toEqual({
      notificationType: 'DID_RENEW',
      signedDate: 1_790_000_000_000,
      data: { signedTransactionInfo: 'tx', signedRenewalInfo: 'rn', status: 1 },
    });
    expect(settled).toEqual([{ id: 'log-1', status: 'processed' }]);
    expect(counted).toEqual(['apple:DID_RENEW:processed']);
  });

  it('passes an empty data object through, and labels an unknown type other', async () => {
    const { controller, handled, counted } = webhooks({
      decoded: { notificationUUID: 'uuid-3', data: { status: 'n/a' } },
      outcome: 'ignored',
    });

    await controller.appleNotification({ signedPayload: 'jws' });

    expect(handled[0]?.input).toEqual({ data: {} });
    expect(counted).toEqual(['apple:other:ignored']);
  });

  it('answers a delivery already claimed as duplicate without dispatching it', async () => {
    const { controller, handled, counted } = webhooks({ duplicate: true });

    expect((await controller.appleNotification({ signedPayload: 'jws' })).status).toBe('duplicate');
    expect(handled).toHaveLength(0);
    expect(counted).toEqual(['apple:DID_RENEW:duplicate']);
  });

  it('records a failed dispatch with its reason and still answers 200', async () => {
    const refused = webhooks({ outcome: new StoreRejectedError('unknown_product', 'nope') });
    expect((await refused.controller.appleNotification({ signedPayload: 'jws' })).status).toBe(
      'failed',
    );
    expect(refused.settled[0]).toEqual({
      id: 'log-1',
      status: 'failed',
      error: 'unknown_product: nope',
    });

    const broken = webhooks({ outcome: new Error('db down') });
    await broken.controller.appleNotification({ signedPayload: 'jws' });
    expect(broken.settled[0]?.error).toBe('db down');
  });

  it('records a thrown non-error as its string', async () => {
    const { controller, settled } = webhooks({ throws: 'plain' });
    await controller.appleNotification({ signedPayload: 'jws' });
    expect(settled[0]?.error).toBe('plain');
  });
});

describe('POST /webhooks/google', () => {
  it('is 503 when the push verifier is unconfigured and 401 for any other refusal', async () => {
    await expect(
      webhooks({
        verify: new GooglePushRefusedError('unconfigured'),
      }).controller.googleNotification(undefined, push({})),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(
      webhooks({
        verify: new GooglePushRefusedError('invalid_token'),
      }).controller.googleNotification('Bearer x', push({})),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(
      webhooks({ verify: new Error('certs down') }).controller.googleNotification(
        'Bearer x',
        push({}),
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('refuses a body that is not a Pub/Sub push, or data that is not JSON', async () => {
    const { controller } = webhooks();
    await expect(controller.googleNotification('Bearer x', null)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(
      controller.googleNotification('Bearer x', { message: { messageId: 1, data: 'x' } }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      controller.googleNotification('Bearer x', {
        message: { messageId: 'm', data: Buffer.from('{not json').toString('base64') },
      }),
    ).rejects.toThrow('The message data is not a Play notification.');
  });

  it.each([
    [{ subscriptionNotification: {} }, 'subscription'],
    [{ oneTimeProductNotification: {} }, 'one_time_product'],
    [{ voidedPurchaseNotification: {} }, 'voided_purchase'],
    [{ testNotification: {} }, 'test'],
    [{ packageName: 'x' }, 'other'],
  ])('labels %j as %s and dispatches the decoded notification', async (body, kind) => {
    const { controller, claims, handled, counted } = webhooks();

    expect(await controller.googleNotification('Bearer x', push(body))).toEqual({
      received: true,
      status: 'processed',
    });
    expect(claims[0]).toMatchObject({ provider: 'google', eventId: 'msg-1', type: kind });
    expect(handled[0]?.input).toEqual(body);
    expect(counted).toEqual([`google:${kind}:processed`]);
  });
});

/*
 * ---------------------------------------------------------------- /me/store
 */

function meStore(failure: unknown = null) {
  const calls: { method: string; args: unknown[] }[] = [];
  const answer = async (method: string, args: unknown[]) => {
    calls.push({ method, args });
    if (failure !== null) throw failure;
    return { method };
  };
  const controller = new MeStoreController({
    catalogue: (...args: unknown[]) => answer('catalogue', args),
    accountToken: async () => 'token-1',
    purchase: (...args: unknown[]) => answer('purchase', args),
    restore: (...args: unknown[]) => answer('restore', args),
  } as never);
  return { controller, calls };
}

describe('/me/store', () => {
  it('lists products, hands out the account token, and passes the request’s region', async () => {
    const { controller, calls } = meStore();

    await controller.products({ store: 'apple' } as never);
    expect(await controller.accountToken(principal)).toEqual({ appAccountToken: 'token-1' });
    await controller.purchase(principal, { geo: { country: 'GB' } }, {
      store: 'google',
      productId: 'p',
      purchaseToken: 't',
    } as never);
    await controller.restore(principal, {}, { store: 'apple', signedTransactions: [] } as never);

    expect(calls).toEqual([
      { method: 'catalogue', args: ['apple'] },
      {
        method: 'purchase',
        args: [ALICE, { store: 'google', productId: 'p', purchaseToken: 't' }, 'GB'],
      },
      { method: 'restore', args: [ALICE, { store: 'apple', signedTransactions: [] }, undefined] },
    ]);
  });

  it('refuses a body that is not a purchase or a restore for the store it names', async () => {
    const { controller, calls } = meStore();

    await expect(
      controller.purchase(principal, {}, { store: 'apple', signedTransaction: 'nope' } as never),
    ).rejects.toThrow('That is not a purchase from this store.');
    await expect(
      controller.restore(principal, {}, { store: 'google', signedTransactions: [] } as never),
    ).rejects.toThrow('That is not a restore for this store.');
    expect(calls).toHaveLength(0);
  });

  it('maps the decider’s refusals on every route', async () => {
    const { controller } = meStore(new StoreRejectedError('store_unavailable', 'off'));
    await expect(controller.products({ store: 'google' } as never)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );

    const purchase = meStore(new StoreRejectedError('owned_elsewhere', 'theirs')).controller;
    await expect(
      purchase.purchase(principal, {}, {
        store: 'google',
        productId: 'p',
        purchaseToken: 't',
      } as never),
    ).rejects.toBeInstanceOf(ConflictException);

    const restore = meStore(new StoreRejectedError('not_found', 'gone')).controller;
    await expect(
      restore.restore(principal, {}, { store: 'apple', signedTransactions: [] } as never),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('mapStoreError', () => {
  it('sends each catalogued refusal to the status a phone can act on', () => {
    const mapped = mapStoreError(new StoreRejectedError('sandbox_refused', 'no'));
    expect(mapped).toBeInstanceOf(BadRequestException);
    expect((mapped as BadRequestException).getResponse()).toMatchObject({
      reason: 'sandbox_refused',
    });
  });

  it('passes anything else through untouched', () => {
    const error = new Error('db');
    expect(mapStoreError(error)).toBe(error);
  });
});

/*
 * ---------------------------------------------------------------- admin parity
 */

describe('GET /admin/finance/store-parity', () => {
  it('reads the charged and catalogue prices out of the metadata, with fallbacks', async () => {
    const created = new Date('2026-09-01T00:00:00.000Z');
    const asked: number[] = [];
    const controller = new AdminStoreParityController({
      storeParityMismatches: async (limit: number) => {
        asked.push(limit);
        return [
          {
            transaction: {
              id: 't1',
              provider: 'apple',
              region: 'GB',
              amount: 999,
              currency: 'GBP',
              createdAt: created,
            },
            metadata: {
              product_id: 'premium',
              charged_amount: '899',
              charged_currency: 'GBP',
              catalogue_amount: '999',
              catalogue_currency: 'GBP',
            },
          },
          {
            transaction: {
              id: 't2',
              provider: 'google',
              region: null,
              amount: 499,
              currency: 'USD',
              createdAt: created,
            },
            metadata: { catalogue_amount: '499' },
          },
        ];
      },
    } as never);

    const first = await controller.list({ limit: 10 });
    await controller.list({});

    expect(asked).toEqual([10, 50]);
    expect(first.items).toEqual([
      {
        transactionId: 't1',
        store: 'apple',
        productId: 'premium',
        region: 'GB',
        charged: { amount: 899, currency: 'GBP' },
        catalogue: { amount: 999, currency: 'GBP' },
        createdAt: created,
      },
      {
        transactionId: 't2',
        store: 'google',
        productId: '',
        region: null,
        charged: { amount: 499, currency: 'USD' },
        catalogue: null,
        createdAt: created,
      },
    ]);
  });
});

/*
 * ---------------------------------------------------------------- store_accounts
 */

function accountsOver(answers: unknown[][]) {
  const queries: { sql: string; params: unknown[] }[] = [];
  const store = new StoreAccountStore({
    query: async (sql: string, params: unknown[]) => {
      queries.push({ sql, params });
      return answers.shift() ?? [];
    },
  } as never);
  return { store, queries };
}

describe('StoreAccountStore', () => {
  it('mints on first ask and reads the token back', async () => {
    const { store, queries } = accountsOver([[], [{ app_account_token: 'tok' }]]);

    expect(await store.tokenFor(ALICE)).toBe('tok');
    expect(queries[0]?.sql).toMatch(/ON CONFLICT \(user_id\) DO NOTHING/u);
  });

  it('throws when the row is not there after the insert', async () => {
    const { store } = accountsOver([[], []]);
    await expect(store.tokenFor(ALICE)).rejects.toThrow(/no row/u);
  });

  it('answers nobody for a malformed token without asking the database', async () => {
    const { store, queries } = accountsOver([]);
    expect(await store.userFor('not-a-uuid')).toBeNull();
    expect(queries).toHaveLength(0);
  });

  it('looks a token up lower-cased, and answers null when nobody holds it', async () => {
    const { store, queries } = accountsOver([[{ user_id: ALICE }], []]);
    const token = 'AAAAAAAA-2626-4626-8626-262626262626';

    expect(await store.userFor(token)).toBe(ALICE);
    expect(await store.userFor(token)).toBeNull();
    expect(queries[0]?.params).toEqual([token.toLowerCase()]);
  });

  it('erases the binding and counts what went', async () => {
    const { store } = accountsOver([[{ user_id: ALICE }]]);
    expect(await store.eraseFor(ALICE)).toBe(1);
  });
});

/*
 * ---------------------------------------------------------------- providers
 */

const factory = (token: symbol) => {
  const provider = STORE_PROVIDERS.find(
    (entry) => typeof entry === 'object' && 'provide' in entry && entry.provide === token,
  ) as { useFactory: (env: EnvService) => unknown } | undefined;
  if (provider === undefined) throw new Error('no provider');
  return provider.useFactory;
};
const env = (values: Record<string, string>) =>
  ({ optional: (key: string) => values[key] }) as unknown as EnvService;

describe('STORE_PROVIDERS', () => {
  it('builds no Apple verifier without a bundle id, and a push verifier either way', async () => {
    const { APPLE_SIGNED_DATA } =
      await import('../../../../src/modules/commerce/store/apple-signed-data.js');
    const { GOOGLE_PUSH_VERIFIER } =
      await import('../../../../src/modules/commerce/store/google-push-verifier.js');

    expect(factory(APPLE_SIGNED_DATA)(env({}))).toBeNull();
    const verifier = factory(GOOGLE_PUSH_VERIFIER)(env({})) as {
      verify(authorization?: string): Promise<void>;
    };
    await expect(verifier.verify('Bearer x')).rejects.toMatchObject({ code: 'unconfigured' });
  });

  it('builds the Apple verifier from the committed roots when a bundle id is set', async () => {
    const { APPLE_SIGNED_DATA } =
      await import('../../../../src/modules/commerce/store/apple-signed-data.js');

    const built = factory(APPLE_SIGNED_DATA)(
      env({ APPLE_BUNDLE_ID: 'app.jeiger.test', APPLE_ONLINE_CHECKS: 'false' }),
    );

    expect(built).not.toBeNull();
    expect((built as { options: { onlineChecks: boolean } }).options.onlineChecks).toBe(false);
  });
});
