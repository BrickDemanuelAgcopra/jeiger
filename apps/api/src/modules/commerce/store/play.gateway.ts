/**
 * `PLAY_GATEWAY` — the Google Play Developer API calls this module makes, as a
 * narrow port (P78; the `STRIPE_GATEWAY` arrangement and its reasons).
 *
 * Play's purchase token is not signed data the server can check offline, the
 * way Apple's JWS is: **the API is the verification**. A token the API does not
 * know answers `null` here (404/410), and a token for another package cannot be
 * looked up under this one. So everything the service decides about a Play
 * purchase is what this port read from Google, never what the phone said — the
 * phone's product id is only the key to ask with.
 *
 * The shapes are JEIGER's, not `androidpublisher_v3`'s: the fields the service
 * reads, with instants as `Date`. Without `GOOGLE_PLAY_*` the port reports
 * itself unconfigured and the store routes answer 503.
 */

import { Injectable, Logger } from '@nestjs/common';
import { androidpublisher, auth, type androidpublisher_v3 } from '@googleapis/androidpublisher';

import { EnvService } from '../../../env/env.service.js';

export const PLAY_GATEWAY = Symbol('PLAY_GATEWAY');

/** One line item of a Play subscription (a base plan in force). */
export interface PlayLineItem {
  readonly productId: string;
  readonly expiresAt: Date | null;
  readonly autoRenew: boolean;
  readonly freeTrial: boolean;
  readonly recurringPrice: {
    readonly units: string | null;
    readonly nanos: number | null;
    readonly currencyCode: string | null;
  } | null;
  readonly latestOrderId: string | null;
}

/** `purchases.subscriptionsv2.get`, as the service reads it. */
export interface PlaySubscription {
  readonly state: string | null;
  readonly startedAt: Date | null;
  readonly linkedPurchaseToken: string | null;
  readonly acknowledged: boolean;
  readonly obfuscatedAccountId: string | null;
  readonly regionCode: string | null;
  readonly testPurchase: boolean;
  readonly lineItems: readonly PlayLineItem[];
}

/** `purchases.products.get`, as the service reads it. */
export interface PlayProductPurchase {
  readonly productId: string;
  readonly orderId: string | null;
  /** 0 purchased, 1 cancelled, 2 pending. */
  readonly purchaseState: number | null;
  /** 0 yet to be consumed, 1 consumed. */
  readonly consumptionState: number | null;
  readonly acknowledged: boolean;
  readonly obfuscatedAccountId: string | null;
  readonly regionCode: string | null;
  /** `purchaseType` 0 — a licence tester's purchase, which moves no money. */
  readonly testPurchase: boolean;
  readonly purchasedAt: Date | null;
}

export interface PlayGatewayPort {
  /** The package the deployment sells under, or `null` when Play billing is not configured. */
  packageName(): string | null;
  getSubscription(purchaseToken: string): Promise<PlaySubscription | null>;
  getProduct(productId: string, purchaseToken: string): Promise<PlayProductPurchase | null>;
  acknowledgeSubscription(productId: string, purchaseToken: string): Promise<void>;
  /** Consuming also acknowledges; it is what lets the buyer buy the same pack again. */
  consumeProduct(productId: string, purchaseToken: string): Promise<void>;
  /**
   * TASK-092b · a lifetime plan's one-time product is acknowledged, never
   * consumed: consuming would let the buyer buy it again and would end the
   * purchase Play reports on a restore. Unacknowledged for three days, Play
   * refunds it.
   */
  acknowledgeProduct(productId: string, purchaseToken: string): Promise<void>;
}

@Injectable()
export class PlayClient implements PlayGatewayPort {
  private readonly logger = new Logger(PlayClient.name);
  private api: androidpublisher_v3.Androidpublisher | null = null;

  constructor(private readonly env: EnvService) {}

  packageName(): string | null {
    const name = this.env.optional('GOOGLE_PLAY_PACKAGE_NAME');
    const key = this.env.optional('GOOGLE_PLAY_SERVICE_ACCOUNT_KEY_PATH');
    return name !== undefined && key !== undefined ? name : null;
  }

  async getSubscription(purchaseToken: string): Promise<PlaySubscription | null> {
    const { api, packageName } = this.client();
    try {
      const { data } = await api.purchases.subscriptionsv2.get({
        packageName,
        token: purchaseToken,
      });
      return {
        state: data.subscriptionState ?? null,
        startedAt: instant(data.startTime),
        linkedPurchaseToken: data.linkedPurchaseToken ?? null,
        acknowledged: data.acknowledgementState === 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED',
        obfuscatedAccountId: data.externalAccountIdentifiers?.obfuscatedExternalAccountId ?? null,
        regionCode: data.regionCode ?? null,
        testPurchase: data.testPurchase != null,
        lineItems: (data.lineItems ?? []).map((item) => ({
          productId: item.productId ?? '',
          expiresAt: instant(item.expiryTime),
          autoRenew: item.autoRenewingPlan?.autoRenewEnabled === true,
          freeTrial: item.offerPhase?.freeTrial != null,
          recurringPrice:
            item.autoRenewingPlan?.recurringPrice == null
              ? null
              : {
                  units: item.autoRenewingPlan.recurringPrice.units ?? null,
                  nanos: item.autoRenewingPlan.recurringPrice.nanos ?? null,
                  currencyCode: item.autoRenewingPlan.recurringPrice.currencyCode ?? null,
                },
          latestOrderId: item.latestSuccessfulOrderId ?? null,
        })),
      };
    } catch (error) {
      if (isGone(error)) return null;
      throw error;
    }
  }

  async getProduct(productId: string, purchaseToken: string): Promise<PlayProductPurchase | null> {
    const { api, packageName } = this.client();
    try {
      const { data } = await api.purchases.products.get({
        packageName,
        productId,
        token: purchaseToken,
      });
      const millis = Number(data.purchaseTimeMillis);
      return {
        productId: data.productId ?? productId,
        orderId: data.orderId ?? null,
        purchaseState: data.purchaseState ?? null,
        consumptionState: data.consumptionState ?? null,
        acknowledged: data.acknowledgementState === 1,
        obfuscatedAccountId: data.obfuscatedExternalAccountId ?? null,
        regionCode: data.regionCode ?? null,
        testPurchase: data.purchaseType === 0,
        purchasedAt: Number.isFinite(millis) && millis > 0 ? new Date(millis) : null,
      };
    } catch (error) {
      if (isGone(error)) return null;
      throw error;
    }
  }

  async acknowledgeSubscription(productId: string, purchaseToken: string): Promise<void> {
    const { api, packageName } = this.client();
    await api.purchases.subscriptions.acknowledge({
      packageName,
      subscriptionId: productId,
      token: purchaseToken,
      requestBody: {},
    });
  }

  async consumeProduct(productId: string, purchaseToken: string): Promise<void> {
    const { api, packageName } = this.client();
    await api.purchases.products.consume({ packageName, productId, token: purchaseToken });
  }

  async acknowledgeProduct(productId: string, purchaseToken: string): Promise<void> {
    const { api, packageName } = this.client();
    await api.purchases.products.acknowledge({
      packageName,
      productId,
      token: purchaseToken,
      requestBody: {},
    });
  }

  private client(): { api: androidpublisher_v3.Androidpublisher; packageName: string } {
    const packageName = this.packageName();
    const keyFile = this.env.optional('GOOGLE_PLAY_SERVICE_ACCOUNT_KEY_PATH');
    if (packageName === null || keyFile === undefined) {
      throw new Error('Google Play billing is not configured on this deployment.');
    }
    if (this.api === null) {
      this.api = androidpublisher({
        version: 'v3',
        auth: new auth.GoogleAuth({
          keyFile,
          scopes: ['https://www.googleapis.com/auth/androidpublisher'],
        }),
      });
      this.logger.log(`Play Developer API client ready for ${packageName}`);
    }
    return { api: this.api, packageName };
  }
}

function instant(value: string | null | undefined): Date | null {
  if (value == null) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** A token Play does not know (404) or has purged (410). */
function isGone(error: unknown): boolean {
  const status =
    (error as { status?: unknown }).status ??
    (error as { response?: { status?: unknown } }).response?.status;
  return status === 404 || status === 410;
}
