/**
 * `APP_STORE_GATEWAY` — the App Store Server API calls this module makes, as a
 * narrow port (P78; the `STRIPE_GATEWAY` arrangement and its reasons).
 *
 * One call: a subscription's current status, which is what a phone's verify and
 * a restore need and a signed transaction alone does not say (whether it is in
 * the billing grace period or in billing retry lives in the renewal info). What
 * it answers is still **signed** — the caller verifies every JWS through
 * `AppleSignedData` exactly as it verifies the phone's — so this port moves
 * bytes and decides nothing, and the integration suite's fake returns JWS the
 * real verifier checks.
 *
 * Without API credentials (`APPLE_API_*`) the port answers `null` and the
 * service derives the state from the transaction the phone sent: its expiry
 * says whether it entitles, and the next notification corrects grace or retry.
 */

import { readFileSync } from 'node:fs';

import { Injectable, Logger } from '@nestjs/common';
import { AppStoreServerAPIClient, Environment } from '@apple/app-store-server-library';
import type { StoreEnvironment } from '@jeiger/contracts';

import { EnvService } from '../../../env/env.service.js';

export const APP_STORE_GATEWAY = Symbol('APP_STORE_GATEWAY');

/** Apple's answer for one subscription: its status and the two signed documents. */
export interface AppStoreSubscriptionStatus {
  readonly status: number | null;
  readonly signedTransactionInfo: string;
  readonly signedRenewalInfo: string | null;
}

export interface AppStoreGatewayPort {
  /** `null` when the deployment has no App Store Server API credentials. */
  subscriptionStatus(
    originalTransactionId: string,
    environment: StoreEnvironment,
  ): Promise<AppStoreSubscriptionStatus | null>;
}

@Injectable()
export class AppStoreClient implements AppStoreGatewayPort {
  private readonly logger = new Logger(AppStoreClient.name);
  private readonly clients = new Map<StoreEnvironment, AppStoreServerAPIClient>();

  constructor(private readonly env: EnvService) {}

  async subscriptionStatus(
    originalTransactionId: string,
    environment: StoreEnvironment,
  ): Promise<AppStoreSubscriptionStatus | null> {
    const client = this.clientFor(environment);
    if (client === null) return null;
    const response = await client.getAllSubscriptionStatuses(originalTransactionId);
    for (const group of response.data ?? []) {
      const item = (group.lastTransactions ?? []).find(
        (entry) => entry.originalTransactionId === originalTransactionId,
      );
      if (item?.signedTransactionInfo !== undefined) {
        return {
          status: typeof item.status === 'number' ? item.status : null,
          signedTransactionInfo: item.signedTransactionInfo,
          signedRenewalInfo: item.signedRenewalInfo ?? null,
        };
      }
    }
    return null;
  }

  private clientFor(environment: StoreEnvironment): AppStoreServerAPIClient | null {
    const cached = this.clients.get(environment);
    if (cached !== undefined) return cached;

    const issuerId = this.env.optional('APPLE_API_ISSUER_ID');
    const keyId = this.env.optional('APPLE_API_KEY_ID');
    const keyPath = this.env.optional('APPLE_API_PRIVATE_KEY_PATH');
    const bundleId = this.env.optional('APPLE_BUNDLE_ID');
    if (
      issuerId === undefined ||
      keyId === undefined ||
      keyPath === undefined ||
      bundleId === undefined
    ) {
      return null;
    }
    let signingKey: string;
    try {
      signingKey = readFileSync(keyPath, 'utf8');
    } catch (error) {
      this.logger.error(
        `APPLE_API_PRIVATE_KEY_PATH could not be read: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
    const client = new AppStoreServerAPIClient(
      signingKey,
      keyId,
      issuerId,
      bundleId,
      environment === 'production' ? Environment.PRODUCTION : Environment.SANDBOX,
    );
    this.clients.set(environment, client);
    return client;
  }
}
