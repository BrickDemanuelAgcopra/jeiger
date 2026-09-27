/**
 * `AppStoreClient` (P78 · ADR-086 §2): the App Store Server API's status
 * lookup. Apple's client is replaced by a stand-in, so these prove the
 * port's own rules — no credentials is `null` rather than an error, an
 * unreadable key file is logged and `null`, one client per environment, and
 * only the entry for the asked original transaction is answered.
 */

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

const apple = vi.hoisted(() => ({
  built: vi.fn(),
  statuses: vi.fn(),
}));

vi.mock('@apple/app-store-server-library', () => ({
  Environment: { PRODUCTION: 'Production', SANDBOX: 'Sandbox' },
  AppStoreServerAPIClient: class {
    constructor(...args: unknown[]) {
      apple.built(...args);
    }
    getAllSubscriptionStatuses(originalTransactionId: string) {
      return apple.statuses(originalTransactionId);
    }
  },
}));

import { AppStoreClient } from '../../../../src/modules/commerce/store/app-store.gateway.js';
import type { EnvService } from '../../../../src/env/env.service.js';

const keyDir = mkdtempSync(join(tmpdir(), 'jeiger-apple-key-'));
const KEY_PATH = join(keyDir, 'AuthKey.p8');
writeFileSync(KEY_PATH, '-----BEGIN PRIVATE KEY-----\nfake\n-----END PRIVATE KEY-----\n');

const CREDENTIALS = {
  APPLE_API_ISSUER_ID: 'issuer',
  APPLE_API_KEY_ID: 'KEY123',
  APPLE_API_PRIVATE_KEY_PATH: KEY_PATH,
  APPLE_BUNDLE_ID: 'app.jeiger.test',
};

function clientWith(env: Record<string, string>): AppStoreClient {
  return new AppStoreClient({ optional: (key: string) => env[key] } as unknown as EnvService);
}

beforeEach(() => {
  apple.built.mockReset();
  apple.statuses.mockReset();
});

describe('AppStoreClient.subscriptionStatus', () => {
  it('answers null without credentials, asking nobody', async () => {
    for (const missing of Object.keys(CREDENTIALS)) {
      const env: Record<string, string> = { ...CREDENTIALS };
      delete env[missing];
      // oxlint-disable-next-line no-await-in-loop -- one client per missing key
      expect(await clientWith(env).subscriptionStatus('1', 'production')).toBeNull();
    }
    expect(apple.built).not.toHaveBeenCalled();
  });

  it('answers null when the key file cannot be read', async () => {
    const client = clientWith({
      ...CREDENTIALS,
      APPLE_API_PRIVATE_KEY_PATH: join(keyDir, 'missing.p8'),
    });
    expect(await client.subscriptionStatus('1', 'sandbox')).toBeNull();
    expect(apple.built).not.toHaveBeenCalled();
  });

  it('builds one client per environment and finds the entry for the asked transaction', async () => {
    apple.statuses.mockResolvedValue({
      data: [
        { lastTransactions: [{ originalTransactionId: 'other', signedTransactionInfo: 'x' }] },
        {},
        {
          lastTransactions: [
            {
              originalTransactionId: '1',
              status: 4,
              signedTransactionInfo: 'tx',
              signedRenewalInfo: 'rn',
            },
          ],
        },
      ],
    });
    const client = clientWith(CREDENTIALS);

    const first = await client.subscriptionStatus('1', 'production');
    await client.subscriptionStatus('1', 'production');
    await client.subscriptionStatus('1', 'sandbox');

    expect(first).toEqual({ status: 4, signedTransactionInfo: 'tx', signedRenewalInfo: 'rn' });
    expect(apple.built).toHaveBeenCalledTimes(2);
    expect(apple.built.mock.calls.map((call) => call[4])).toEqual(['Production', 'Sandbox']);
    expect(apple.built.mock.calls[0]?.[0]).toMatch(/BEGIN PRIVATE KEY/u);
  });

  it('reads a missing status and renewal info as null', async () => {
    apple.statuses.mockResolvedValue({
      data: [{ lastTransactions: [{ originalTransactionId: '1', signedTransactionInfo: 'tx' }] }],
    });

    expect(await clientWith(CREDENTIALS).subscriptionStatus('1', 'production')).toEqual({
      status: null,
      signedTransactionInfo: 'tx',
      signedRenewalInfo: null,
    });
  });

  it('answers null when Apple lists nothing for the transaction', async () => {
    apple.statuses.mockResolvedValueOnce({});
    apple.statuses.mockResolvedValueOnce({
      data: [{ lastTransactions: [{ originalTransactionId: '1' }] }],
    });
    const client = clientWith(CREDENTIALS);

    expect(await client.subscriptionStatus('1', 'production')).toBeNull();
    expect(await client.subscriptionStatus('1', 'production')).toBeNull();
  });
});
