/**
 * App Store and Google Play purchases — the one decider (P78 · `PAY-1` mobile,
 * `PLAN-1`; PDD §13 "Mobile billing"; ADR-086).
 *
 * Four doors lead here — the phone's verify, a restore, Apple's Server
 * Notifications v2 and Play's RTDN — and all four end in the same two methods,
 * {@link StoreBillingService.applySubscription} and
 * {@link StoreBillingService.applyConsumable} (which hands a coin pack, P102b,
 * to `applyCoinPack`). That is what makes the
 * acceptance's three words true at once:
 *
 * - **replay-safe** — the store's own ids are unique keys: a subscription is one
 *   `billing_subscriptions` row per `(store, store_original_id)`, a charge one
 *   `transactions` row per `(provider, provider_ref)`, a pack one wallet lot per
 *   transaction. A delivery seen twice finds the row and changes nothing.
 * - **state, not events** — a subscription is re-derived from what the store
 *   says *now* (Apple's signed transaction, renewal info and status; a fresh
 *   `subscriptionsv2` read from Play), and `store_state_at` refuses a snapshot
 *   older than the one applied. Notifications arrive out of order and nothing
 *   here depends on their order.
 * - **restore** — is just this, for every purchase the store says the device
 *   owns.
 *
 * ## Who a purchase belongs to
 *
 * A signed receipt is a bearer credential until it is bound to an account. The
 * phone hands the store the account's `app_account_token` with every purchase,
 * and the store signs it back into the transaction. So:
 *
 * - a token names the owner, and a caller who is not that owner is refused
 *   (`owned_elsewhere`) — posting somebody else's receipt buys nothing;
 * - a purchase without a token (bought before this app version, or elsewhere)
 *   belongs to the first account that presents it, and afterwards to that one
 *   only (PRD §12 q491);
 * - a notification whose purchase nobody has presented yet is `ignored`: the
 *   phone's verify will apply it, and a store has no other way to name a person.
 *
 * ## The two-row rule, and the ledger
 *
 * The P26 order: `billing_subscriptions` under its row lock, commit, then
 * `SubscriptionService.project` — which writes `user_subscriptions` through
 * `SUBSCRIPTION_WRITER` and publishes `subscription.changed`. Every store charge
 * is a `transactions` row (provider `apple`/`google`, the store's transaction or
 * order id as `provider_ref`), priced through `FEE_ENGINE` on the plan's
 * stream, with the store-price parity recorded beside it. A sandbox purchase is
 * a zero-amount row with its environment in the metadata: no money moved, and a
 * pack still needs a transaction to be credited against (q493).
 */

import countries from 'i18n-iso-countries';
import { createHash } from 'node:crypto';

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  appleMilliunitsToMinor,
  appleSubscriptionStatus,
  googleMoneyToMinor,
  googleSubscriptionStatus,
  isStoreStateCurrent,
  priceFor,
  storePriceParity,
  subscriptionStreamOf,
  subscriptionEntitles,
  type BillingStore,
  type CoinPack,
  type ConsumableSku,
  type CurrencyCode,
  type FeeStream,
  type StoreCatalog,
  type StoreEnvironment,
  type StorePurchaseRequest,
  type StorePurchaseResult,
  type StoreRefusalCode,
  type StoreRestoreRequest,
  type StoreRestoreResult,
  type StoreStatusAnswer,
  type SubscriptionStatus,
  type Transaction,
} from '@jeiger/contracts';
import type {
  JWSRenewalInfoDecodedPayload,
  JWSTransactionDecodedPayload,
} from '@apple/app-store-server-library';

import { ConfigStore } from '../../config/config-store.service.js';
import { CoinPurchaseService, coinPackTermsOf } from '../coins/coin-purchase.service.js';
import {
  PLAN_PRICING,
  type PlanPricingPort,
  type StorePlan,
} from '../../entitlement/subscriptions/plan-pricing.port.js';
import { LedgerService } from '../ledger/ledger.service.js';
import {
  LIFETIME_SALE_KEY,
  LifetimePurchaseService,
} from '../subscriptions/lifetime-purchase.service.js';
import { SubscriptionService } from '../subscriptions/subscription.service.js';
import { SubscriptionStore } from '../subscriptions/subscription.store.js';
import { ConsumableCatalogService } from '../wallet/consumable-catalog.service.js';
import { ConsumablePurchaseService } from '../wallet/consumable-purchase.service.js';
import { WalletService } from '../wallet/wallet.service.js';
import { CommerceMetrics } from '../webhooks/commerce-metrics.js';
import {
  AppleSignatureError,
  APPLE_SIGNED_DATA,
  type AppleSignedData,
} from './apple-signed-data.js';
import { APP_STORE_GATEWAY, type AppStoreGatewayPort } from './app-store.gateway.js';
import { PLAY_GATEWAY, type PlayGatewayPort } from './play.gateway.js';
import { StoreAccountStore } from './store-account.store.js';

/** A refusal the controller renders; `store_unavailable` is a 503, the rest are catalogued. */
export class StoreRejectedError extends Error {
  constructor(
    readonly code: StoreRefusalCode | 'store_unavailable',
    message: string,
  ) {
    super(message);
    this.name = 'StoreRejectedError';
  }
}

/**
 * Apple's `type` for an auto-renewable subscription, a consumable and — since
 * TASK-092b, a lifetime plan — a non-consumable (`Type` in
 * `@apple/app-store-server-library`).
 */
const APPLE_AUTO_RENEWABLE = 'Auto-Renewable Subscription';
const APPLE_CONSUMABLE = 'Consumable';
const APPLE_NON_CONSUMABLE = 'Non-Consumable';

/** Where a request came from. `callerId: null` is a store notification. */
interface ApplyContext {
  readonly callerId: string | null;
  readonly region?: string | undefined;
  readonly now: Date;
}

/** A store subscription as the store currently describes it. */
interface SubscriptionSnapshot {
  readonly store: BillingStore;
  readonly originalId: string;
  readonly productId: string;
  readonly environment: StoreEnvironment;
  readonly stateAt: Date;
  readonly answer: StoreStatusAnswer & { readonly cancelAtPeriodEnd: boolean };
  readonly autoRenew: boolean;
  readonly periodStart: Date | null;
  readonly periodEnd: Date | null;
  readonly trialEndsAt: Date | null;
  readonly accountToken: string | null;
  readonly region: string | null;
  /** The charge this snapshot carries — a purchase or a renewal. */
  readonly charge: {
    readonly ref: string;
    readonly charged: { amount: number; currency: string } | null;
  } | null;
  /** The store refunded or revoked that charge. */
  readonly chargeRevoked: boolean;
}

/**
 * TASK-092b · a lifetime plan's one-off store purchase: an App Store
 * non-consumable or a Play one-time product mapped to a `lifetime` plan.
 */
interface LifetimeEvent {
  readonly store: BillingStore;
  readonly productId: string;
  /** Apple's `originalTransactionId`, Play's purchase token — the row's key. */
  readonly originalId: string;
  /** Apple's `transactionId`, Play's order id — the charge's key. */
  readonly ref: string;
  readonly environment: StoreEnvironment;
  readonly charged: { amount: number; currency: string } | null;
  readonly accountToken: string | null;
  readonly region: string | null;
  readonly revoked: boolean;
  readonly purchasedAt: Date | null;
  readonly stateAt: Date;
}

interface ConsumableEvent {
  readonly store: BillingStore;
  readonly productId: string;
  readonly ref: string;
  readonly environment: StoreEnvironment;
  readonly charged: { amount: number; currency: string } | null;
  readonly accountToken: string | null;
  readonly region: string | null;
  readonly revoked: boolean;
}

/** What a notification did, for the webhook log. */
export type NotificationOutcome = 'processed' | 'ignored';

@Injectable()
export class StoreBillingService {
  private readonly logger = new Logger(StoreBillingService.name);

  constructor(
    private readonly accounts: StoreAccountStore,
    private readonly subscriptionRows: SubscriptionStore,
    private readonly subscriptions: SubscriptionService,
    private readonly ledger: LedgerService,
    private readonly catalog: ConsumableCatalogService,
    private readonly purchases: ConsumablePurchaseService,
    private readonly wallet: WalletService,
    private readonly config: ConfigStore,
    private readonly lifetime: LifetimePurchaseService,
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(PLAN_PRICING) private readonly pricing: PlanPricingPort,
    @Inject(APPLE_SIGNED_DATA) private readonly apple: AppleSignedData | null,
    @Inject(APP_STORE_GATEWAY) private readonly appStore: AppStoreGatewayPort,
    @Inject(PLAY_GATEWAY) private readonly play: PlayGatewayPort,
    // P102b · a store consumable may be a coin pack, credited through `COIN_WALLET`.
    private readonly coins: CoinPurchaseService,
    @Optional() private readonly metrics: CommerceMetrics = new CommerceMetrics(),
  ) {}

  /** Whether this deployment can take purchases at `store` at all. */
  available(store: BillingStore): boolean {
    return store === 'apple' ? this.apple !== null : this.play.packageName() !== null;
  }

  accountToken(userId: string): Promise<string> {
    return this.accounts.tokenFor(userId);
  }

  async catalogue(store: BillingStore): Promise<StoreCatalog> {
    this.assertAvailable(store);
    const [plans, packs] = await Promise.all([
      this.pricing.storeCatalogue(store),
      this.catalog.storePacks(store),
    ]);
    return {
      store,
      plans: plans.map(({ planId, name, audience, interval, productId }) => ({
        planId,
        name,
        audience,
        interval,
        productId,
      })),
      packs: packs.map((sku) => ({
        sku: sku.code,
        kind: sku.kind,
        quantity: sku.quantity,
        productId: sku.storeProducts[store] as string,
      })),
    };
  }

  /** `POST /me/store/purchases` — one purchase the phone was just handed. */
  async purchase(
    userId: string,
    request: StorePurchaseRequest,
    region?: string,
    now = new Date(),
  ): Promise<StorePurchaseResult> {
    this.assertAvailable(request.store);
    const context: ApplyContext = { callerId: userId, region, now };
    return request.store === 'apple'
      ? this.fromAppleTransaction(request.signedTransaction, context, null)
      : this.fromGooglePurchase(request.productId, request.purchaseToken, context);
  }

  /**
   * `POST /me/store/restore` — everything the store says this device owns. One
   * purchase that cannot be applied is reported and the rest still are; a
   * restore is how somebody gets back what they paid for, and one stale receipt
   * must not stop it.
   */
  async restore(
    userId: string,
    request: StoreRestoreRequest,
    region?: string,
    now = new Date(),
  ): Promise<StoreRestoreResult> {
    this.assertAvailable(request.store);
    const context: ApplyContext = { callerId: userId, region, now };
    const attempts: (() => Promise<StorePurchaseResult>)[] =
      request.store === 'apple'
        ? request.signedTransactions.map(
            (jws) => () => this.fromAppleTransaction(jws, context, null),
          )
        : request.purchases.map(
            (item) => () => this.fromGooglePurchase(item.productId, item.purchaseToken, context),
          );

    const result: {
      items: StorePurchaseResult[];
      refused: StoreRestoreResult['refused'][number][];
    } = { items: [], refused: [] };
    for (const [index, attempt] of attempts.entries()) {
      try {
        // One at a time, in the order the store listed them: a restore of a
        // subscription's history applies its snapshots in sequence, and two
        // attempts on one original id would only queue on its lock anyway.
        // oxlint-disable-next-line no-await-in-loop
        result.items.push(await attempt());
      } catch (error) {
        if (!(error instanceof StoreRejectedError) || error.code === 'store_unavailable') {
          throw error;
        }
        result.refused.push({ index, code: error.code });
      }
    }
    return result;
  }

  /*
   * ---------------------------------------------------------------- Apple
   */

  /**
   * One verified Server Notifications v2 payload (the controller verified the
   * outer JWS). `TEST` and the types that carry no purchase are recorded and
   * change nothing.
   */
  async appleNotification(
    notification: {
      readonly notificationType?: string;
      readonly signedDate?: number;
      readonly data?: {
        readonly signedTransactionInfo?: string;
        readonly signedRenewalInfo?: string;
        readonly status?: number;
      };
    },
    now = new Date(),
  ): Promise<NotificationOutcome> {
    const signedTransaction = notification.data?.signedTransactionInfo;
    if (notification.notificationType === 'TEST' || signedTransaction === undefined) {
      return 'ignored';
    }
    const stateAt =
      typeof notification.signedDate === 'number' ? new Date(notification.signedDate) : now;
    try {
      await this.fromAppleTransaction(
        signedTransaction,
        { callerId: null, now },
        {
          status: notification.data?.status ?? null,
          signedRenewalInfo: notification.data?.signedRenewalInfo ?? null,
          stateAt,
        },
      );
      return 'processed';
    } catch (error) {
      if (error instanceof NobodyYetError) return 'ignored';
      throw error;
    }
  }

  private async fromAppleTransaction(
    signedTransaction: string,
    context: ApplyContext,
    fromNotification: {
      readonly status: number | null;
      readonly signedRenewalInfo: string | null;
      readonly stateAt: Date;
    } | null,
  ): Promise<StorePurchaseResult> {
    const apple = this.requireApple();
    const { payload: sent, environment } = await verified(() =>
      apple.transaction(signedTransaction),
    );
    await this.assertEnvironmentAccepted(environment);

    if (sent.type === APPLE_CONSUMABLE) {
      return this.applyConsumable(
        {
          store: 'apple',
          productId: required(sent.productId),
          ref: required(sent.transactionId),
          environment,
          charged: appleMilliunitsToMinor(sent.price, sent.currency),
          accountToken: sent.appAccountToken ?? null,
          region: storefrontRegion(sent.storefront) ?? context.region ?? null,
          revoked: sent.revocationDate != null,
        },
        context,
      );
    }
    if (sent.type === APPLE_NON_CONSUMABLE) {
      return this.applyLifetime(
        {
          store: 'apple',
          productId: required(sent.productId),
          originalId: sent.originalTransactionId ?? required(sent.transactionId),
          ref: required(sent.transactionId),
          environment,
          charged: appleMilliunitsToMinor(sent.price, sent.currency),
          accountToken: sent.appAccountToken ?? null,
          region: storefrontRegion(sent.storefront) ?? context.region ?? null,
          revoked: sent.revocationDate != null,
          purchasedAt: instantOf(sent.purchaseDate),
          stateAt: fromNotification?.stateAt ?? instantOf(sent.signedDate) ?? context.now,
        },
        context,
      );
    }
    if (sent.type !== APPLE_AUTO_RENEWABLE) {
      throw new StoreRejectedError('unknown_product', 'JEIGER does not sell that product.');
    }

    // The phone's transaction says what was bought; whether the subscription
    // is in grace or billing retry *now* is Apple's status and renewal info.
    let transaction: JWSTransactionDecodedPayload = sent;
    let status: number | null = fromNotification?.status ?? null;
    let renewal: JWSRenewalInfoDecodedPayload | null = null;
    let stateAt = fromNotification?.stateAt ?? instantOf(sent.signedDate) ?? context.now;

    if (fromNotification?.signedRenewalInfo != null) {
      renewal = await verified(() =>
        apple.renewalInfo(fromNotification.signedRenewalInfo as string, environment),
      );
    } else if (fromNotification === null) {
      const current = await this.appStore
        .subscriptionStatus(required(sent.originalTransactionId), environment)
        .catch((error: unknown) => {
          this.logger.warn(
            `App Store status lookup failed; using the phone's transaction: ${text(error)}`,
          );
          return null;
        });
      if (current !== null) {
        const latest = await verified(() => apple.transaction(current.signedTransactionInfo));
        if (latest.payload.originalTransactionId === sent.originalTransactionId) {
          transaction = latest.payload;
          status = current.status;
          stateAt = instantOf(latest.payload.signedDate) ?? stateAt;
        }
        if (current.signedRenewalInfo !== null) {
          renewal = await verified(() =>
            apple.renewalInfo(current.signedRenewalInfo as string, environment),
          );
        }
      }
    }

    const freeTrial = transaction.offerDiscountType === 'FREE_TRIAL';
    const answer = appleSubscriptionStatus({
      status,
      expiresAt: instantOf(transaction.expiresDate),
      gracePeriodExpiresAt: instantOf(renewal?.gracePeriodExpiresDate),
      revokedAt: instantOf(transaction.revocationDate),
      inBillingRetry: renewal?.isInBillingRetryPeriod === true,
      freeTrial,
      now: context.now,
    });
    const autoRenew = renewal === null ? true : renewal.autoRenewStatus === 1;

    return this.applySubscription(
      {
        store: 'apple',
        originalId: required(transaction.originalTransactionId),
        productId: required(transaction.productId),
        environment,
        stateAt,
        answer: { ...answer, cancelAtPeriodEnd: !autoRenew },
        autoRenew,
        periodStart: instantOf(transaction.purchaseDate),
        periodEnd: instantOf(transaction.expiresDate),
        trialEndsAt: freeTrial ? instantOf(transaction.expiresDate) : null,
        accountToken: transaction.appAccountToken ?? renewal?.appAccountToken ?? null,
        // P92a · the storefront Apple sold it in, ahead of the request's country:
        // a renewal notification has no request, and a phone abroad is not where
        // the Apple account bills.
        region: storefrontRegion(transaction.storefront) ?? context.region ?? null,
        charge:
          transaction.transactionId === undefined
            ? null
            : {
                ref: transaction.transactionId,
                charged: appleMilliunitsToMinor(transaction.price, transaction.currency),
              },
        chargeRevoked: transaction.revocationDate != null,
      },
      context,
    );
  }

  /*
   * ---------------------------------------------------------------- Google
   */

  /**
   * One Play RTDN `DeveloperNotification` (the controller authenticated the
   * push). Play's message names a token and nothing else worth trusting, so
   * each kind re-reads the purchase from the Developer API.
   */
  async googleNotification(
    notification: {
      readonly packageName?: string;
      readonly subscriptionNotification?: { readonly purchaseToken?: string };
      readonly oneTimeProductNotification?: {
        readonly purchaseToken?: string;
        readonly sku?: string;
      };
      readonly voidedPurchaseNotification?: {
        readonly purchaseToken?: string;
        readonly orderId?: string;
        readonly productType?: number;
      };
      readonly testNotification?: unknown;
    },
    now = new Date(),
  ): Promise<NotificationOutcome> {
    const packageName = this.play.packageName();
    if (packageName === null) {
      throw new StoreRejectedError('store_unavailable', 'Play billing is not configured.');
    }
    if (notification.packageName !== packageName) return 'ignored';
    const context: ApplyContext = { callerId: null, now };

    try {
      const subscription = notification.subscriptionNotification?.purchaseToken;
      if (subscription !== undefined) {
        await this.fromGoogleSubscription(null, subscription, context);
        return 'processed';
      }
      const oneTime = notification.oneTimeProductNotification;
      if (oneTime?.purchaseToken !== undefined && oneTime.sku !== undefined) {
        await this.fromGoogleOneTime(oneTime.sku, oneTime.purchaseToken, context);
        return 'processed';
      }
      const voided = notification.voidedPurchaseNotification;
      if (voided?.orderId !== undefined) {
        // A voided one-time product that was a lifetime plan is ended by the
        // refund itself (`refundCharge` → `LifetimePurchaseService.revoke`).
        const refunded = await this.refundCharge('google', voided.orderId, context.now);
        // A voided subscription's state is re-read, so the entitlement follows.
        if (voided.productType === 1 && voided.purchaseToken !== undefined) {
          await this.fromGoogleSubscription(null, voided.purchaseToken, context).catch(
            (error: unknown) => {
              if (!(error instanceof NobodyYetError) && !(error instanceof StoreRejectedError)) {
                throw error;
              }
            },
          );
        }
        return refunded ? 'processed' : 'ignored';
      }
      return 'ignored';
    } catch (error) {
      if (error instanceof NobodyYetError) return 'ignored';
      throw error;
    }
  }

  /** The phone does not know which kind a product is; the catalogue does. */
  private async fromGooglePurchase(
    productId: string,
    purchaseToken: string,
    context: ApplyContext,
  ): Promise<StorePurchaseResult> {
    // P102b · a coin pack is a Play one-time product too.
    if (
      (await this.catalog.byStoreProduct('google', productId)) !== null ||
      (await this.coins.packForStoreProduct('google', productId)) !== null
    ) {
      return this.fromGoogleProduct(productId, purchaseToken, context);
    }
    if (await this.isLifetimeProduct('google', productId)) {
      return this.fromGoogleLifetime(productId, purchaseToken, context);
    }
    return this.fromGoogleSubscription(productId, purchaseToken, context);
  }

  /** A Play one-time product is a consumable pack or (TASK-092b) a lifetime plan. */
  private async fromGoogleOneTime(
    productId: string,
    purchaseToken: string,
    context: ApplyContext,
  ): Promise<StorePurchaseResult> {
    if (await this.isLifetimeProduct('google', productId)) {
      return this.fromGoogleLifetime(productId, purchaseToken, context);
    }
    return this.fromGoogleProduct(productId, purchaseToken, context);
  }

  private async isLifetimeProduct(store: BillingStore, productId: string): Promise<boolean> {
    return (await this.pricing.planForStoreProduct(store, productId))?.interval === 'lifetime';
  }

  /** TASK-092b · a Play one-time product mapped to a lifetime plan. */
  private async fromGoogleLifetime(
    productId: string,
    purchaseToken: string,
    context: ApplyContext,
  ): Promise<StorePurchaseResult> {
    const purchase = await this.play.getProduct(productId, purchaseToken);
    if (purchase === null) throw notFound();
    const environment: StoreEnvironment = purchase.testPurchase ? 'sandbox' : 'production';
    await this.assertEnvironmentAccepted(environment);
    if (purchase.purchaseState === 2) {
      return pendingResult('google', productId, 'subscription', environment);
    }

    const result = await this.applyLifetime(
      {
        store: 'google',
        productId,
        originalId: purchaseToken,
        ref:
          purchase.orderId ?? `token:${createHash('sha256').update(purchaseToken).digest('hex')}`,
        environment,
        // Play states no price for a one-time purchase: the catalogue's is recorded.
        charged: null,
        accountToken: purchase.obfuscatedAccountId,
        region: purchase.regionCode ?? context.region ?? null,
        revoked: purchase.purchaseState === 1,
        purchasedAt: purchase.purchasedAt,
        // Read just now, so "now" is the instant this state was true.
        stateAt: context.now,
      },
      context,
    );
    // Acknowledged, never consumed: a consumed product is one the buyer could
    // buy again and one a restore no longer reports. After commit and never
    // failing the request — the next verify, restore or notification retries.
    if (result.outcome !== 'revoked' && !purchase.acknowledged) {
      await this.play.acknowledgeProduct(productId, purchaseToken).catch((error: unknown) => {
        this.logger.error(`Play acknowledge failed for a lifetime plan: ${text(error)}`);
      });
    }
    return result;
  }

  private async fromGoogleSubscription(
    productId: string | null,
    purchaseToken: string,
    context: ApplyContext,
  ): Promise<StorePurchaseResult> {
    const subscription = await this.play.getSubscription(purchaseToken);
    if (subscription === null) throw notFound();
    const item =
      productId === null
        ? subscription.lineItems[0]
        : subscription.lineItems.find((line) => line.productId === productId);
    if (item === undefined) throw notFound();

    const environment: StoreEnvironment = subscription.testPurchase ? 'sandbox' : 'production';
    await this.assertEnvironmentAccepted(environment);

    const answer = googleSubscriptionStatus({
      state: subscription.state,
      expiresAt: item.expiresAt,
      freeTrial: item.freeTrial,
      now: context.now,
    });
    if (answer === null) {
      // Pending: nothing is granted and nothing recorded until Play says paid.
      return pendingResult('google', item.productId, 'subscription', environment);
    }

    const recurring = googleMoneyToMinor(item.recurringPrice);
    const result = await this.applySubscription(
      {
        store: 'google',
        originalId: purchaseToken,
        productId: item.productId,
        environment,
        // Read just now, so "now" is the instant this state was true.
        stateAt: context.now,
        answer,
        autoRenew: item.autoRenew,
        periodStart: subscription.startedAt,
        periodEnd: item.expiresAt,
        trialEndsAt: item.freeTrial ? item.expiresAt : null,
        accountToken: subscription.obfuscatedAccountId,
        region: subscription.regionCode ?? context.region ?? null,
        charge:
          item.latestOrderId === null
            ? null
            : {
                ref: item.latestOrderId,
                charged:
                  item.freeTrial && recurring !== null
                    ? { amount: 0, currency: recurring.currency }
                    : recurring,
              },
        chargeRevoked: false,
      },
      context,
    );

    // Play refunds a subscription purchase nobody acknowledged within three
    // days. After commit, and never failing the request: the next verify,
    // restore or notification acknowledges again.
    if (!subscription.acknowledged && subscriptionEntitles(answer.status)) {
      await this.play
        .acknowledgeSubscription(item.productId, purchaseToken)
        .catch((error: unknown) => {
          this.logger.error(`Play acknowledge failed for a subscription: ${text(error)}`);
        });
    }
    if (subscription.linkedPurchaseToken !== null && result.subscription !== null) {
      await this.supersede('google', subscription.linkedPurchaseToken, result.subscription.id);
    }
    return result;
  }

  private async fromGoogleProduct(
    productId: string,
    purchaseToken: string,
    context: ApplyContext,
  ): Promise<StorePurchaseResult> {
    const purchase = await this.play.getProduct(productId, purchaseToken);
    if (purchase === null) throw notFound();
    const environment: StoreEnvironment = purchase.testPurchase ? 'sandbox' : 'production';
    await this.assertEnvironmentAccepted(environment);
    if (purchase.purchaseState === 2) {
      const isCoins = (await this.coins.packForStoreProduct('google', productId)) !== null;
      return pendingResult('google', productId, isCoins ? 'coins' : 'consumable', environment);
    }

    const result = await this.applyConsumable(
      {
        store: 'google',
        productId,
        // An order id is Play's transaction; a purchase always has one once paid.
        ref:
          purchase.orderId ?? `token:${createHash('sha256').update(purchaseToken).digest('hex')}`,
        environment,
        // Play states no price for a one-time purchase: parity is `unknown`
        // and the ledger records the catalogue's price for the region.
        charged: null,
        accountToken: purchase.obfuscatedAccountId,
        region: purchase.regionCode ?? context.region ?? null,
        revoked: purchase.purchaseState === 1,
      },
      context,
    );
    if (result.outcome !== 'revoked' && purchase.consumptionState !== 1) {
      await this.play.consumeProduct(productId, purchaseToken).catch((error: unknown) => {
        this.logger.error(`Play consume failed for a credited pack: ${text(error)}`);
      });
    }
    return result;
  }

  /*
   * ---------------------------------------------------------------- the two decisions
   */

  private async applySubscription(
    snapshot: SubscriptionSnapshot,
    context: ApplyContext,
  ): Promise<StorePurchaseResult> {
    const plan = await this.pricing.planForStoreProduct(snapshot.store, snapshot.productId);
    // TASK-092b · a lifetime plan is a one-off product; a subscription product
    // mapped to one is a catalogue mistake, and applying it would put a period
    // end and auto-renewal on a plan that is sold never to renew.
    if (plan === null || plan.interval === 'lifetime') {
      throw new StoreRejectedError('unknown_product', 'JEIGER does not sell that product.');
    }
    const tokenOwner =
      snapshot.accountToken === null ? null : await this.accounts.userFor(snapshot.accountToken);
    const currency = await this.currencyFor(plan, snapshot);

    const { row, outcome } = await this.dataSource.transaction(async (manager) => {
      const existing = await this.subscriptionRows.lockStore(
        manager,
        snapshot.store,
        snapshot.originalId,
      );
      const owner = ownerOf({
        existingOwner: existing?.userId ?? null,
        hasToken: snapshot.accountToken !== null,
        tokenOwner,
        callerId: context.callerId,
      });

      if (existing !== null && !isStoreStateCurrent(existing.storeStateAt, snapshot.stateAt)) {
        return { row: existing, outcome: 'unchanged' as const };
      }

      const fields = {
        planId: plan.planId,
        status: snapshot.answer.status,
        storeProductId: snapshot.productId,
        storeStateAt: snapshot.stateAt,
        autoRenew: snapshot.autoRenew,
        currentPeriodStart: periodStartOf(snapshot),
        currentPeriodEnd: snapshot.periodEnd,
        trialEndsAt: snapshot.trialEndsAt,
        graceEndsAt: snapshot.answer.graceEndsAt,
      };

      if (existing === null) {
        const created = await this.subscriptionRows.createStore(manager, {
          userId: owner,
          ...fields,
          store: snapshot.store,
          storeOriginalId: snapshot.originalId,
          storeEnvironment: snapshot.environment,
          currency,
          region: snapshot.region,
        });
        return { row: created, outcome: 'applied' as const };
      }

      const changed =
        existing.planId !== fields.planId ||
        existing.status !== fields.status ||
        existing.autoRenew !== fields.autoRenew ||
        existing.storeProductId !== fields.storeProductId ||
        !sameInstant(existing.currentPeriodEnd, fields.currentPeriodEnd) ||
        !sameInstant(existing.graceEndsAt, fields.graceEndsAt);
      await this.subscriptionRows.patch(
        existing.id,
        {
          ...fields,
          cancelAtPeriodEnd: snapshot.answer.cancelAtPeriodEnd,
          // P92a · a storefront the store named replaces one it did not.
          ...(snapshot.region === null ? {} : { region: snapshot.region }),
        },
        manager,
      );
      return { row: existing, outcome: changed ? ('applied' as const) : ('unchanged' as const) };
    });

    // The projection, after commit — idempotent, so it runs on `unchanged` too
    // and repairs a projection an earlier delivery failed to write.
    await this.subscriptions.project(row.id);

    let finalOutcome: StorePurchaseResult['outcome'] = outcome;
    if (snapshot.charge !== null) {
      if (snapshot.chargeRevoked) {
        await this.refundCharge(snapshot.store, snapshot.charge.ref, context.now);
        finalOutcome = 'revoked';
      } else {
        // The charge happened whatever the subscription's state is now (an
        // expired subscription's last renewal was still paid for).
        await this.recordCharge({
          type: 'subscription',
          store: snapshot.store,
          ref: snapshot.charge.ref,
          userId: row.userId,
          productId: snapshot.productId,
          environment: snapshot.environment,
          charged: snapshot.charge.charged,
          catalogue: await this.planPrice(plan, snapshot.region, snapshot.store),
          stream: subscriptionStreamOf(plan.audience),
          region: snapshot.region,
          planId: plan.planId,
          metadata: { billing_subscription_id: row.id },
        });
      }
    }

    const current = (await this.subscriptionRows.findById(row.id)) ?? row;
    return {
      store: snapshot.store,
      productId: snapshot.productId,
      kind: 'subscription',
      outcome: finalOutcome,
      environment: snapshot.environment,
      subscription: {
        id: current.id,
        planId: current.planId,
        status: current.status,
        currentPeriodEnd: current.currentPeriodEnd?.toISOString() ?? null,
        autoRenew: current.autoRenew,
      },
      consumable: null,
      coins: null,
      finish: true,
    };
  }

  private async applyConsumable(
    event: ConsumableEvent,
    context: ApplyContext,
  ): Promise<StorePurchaseResult> {
    // P102b · a coin pack is a store consumable too; the catalogues refuse to
    // map one product twice, so at most one of the two answers.
    const pack = await this.coins.packForStoreProduct(event.store, event.productId);
    if (pack !== null) return this.applyCoinPack(event, pack, context);
    const sku = await this.catalog.byStoreProduct(event.store, event.productId);
    if (sku === null) {
      throw new StoreRejectedError('unknown_product', 'JEIGER does not sell that product.');
    }
    const provider = event.store;
    const describe = (outcome: StorePurchaseResult['outcome']): StorePurchaseResult => ({
      store: event.store,
      productId: event.productId,
      kind: 'consumable',
      outcome,
      environment: event.environment,
      subscription: null,
      consumable: { sku: sku.code, kind: sku.kind, quantity: sku.quantity },
      coins: null,
      finish: true,
    });
    // A refund needs no owner: it acts on a charge JEIGER recorded, or on nothing.
    if (event.revoked) {
      await this.refundCharge(provider, event.ref, context.now);
      return describe('revoked');
    }

    const existing = await this.ledger.findByProviderRef(provider, event.ref);
    const tokenOwner =
      event.accountToken === null ? null : await this.accounts.userFor(event.accountToken);
    const owner = ownerOf({
      existingOwner: existing?.payerId ?? null,
      hasToken: event.accountToken !== null,
      tokenOwner,
      callerId: context.callerId,
    });

    const { transaction } = await this.recordCharge({
      type: 'consumable',
      store: event.store,
      ref: event.ref,
      userId: owner,
      productId: event.productId,
      environment: event.environment,
      charged: event.charged,
      catalogue: priceFor(sku.prices, event.region ?? undefined),
      stream: 'consumables',
      region: event.region,
      planId: null,
      metadata: termsOf(sku),
    });
    const credited = await this.purchases.fulfil(transaction.id, context.now);
    return describe(credited ? 'applied' : 'unchanged');
  }

  /**
   * P102b · a coin pack bought at a store: the charge once (type and stream
   * `virtual_goods`), the coins it bought fixed beside it, then credited once
   * through `COIN_WALLET`. The store took the money, so neither the flag nor
   * the age gate is asked here — what was sold is recorded and delivered
   * (q1021); a revocation takes the whole pack back.
   */
  private async applyCoinPack(
    event: ConsumableEvent,
    pack: CoinPack,
    context: ApplyContext,
  ): Promise<StorePurchaseResult> {
    const describe = (outcome: StorePurchaseResult['outcome']): StorePurchaseResult => ({
      store: event.store,
      productId: event.productId,
      kind: 'coins',
      outcome,
      environment: event.environment,
      subscription: null,
      consumable: null,
      coins: { pack: pack.code, coins: pack.coins },
      finish: true,
    });
    if (event.revoked) {
      await this.refundCharge(event.store, event.ref, context.now);
      return describe('revoked');
    }

    const existing = await this.ledger.findByProviderRef(event.store, event.ref);
    const tokenOwner =
      event.accountToken === null ? null : await this.accounts.userFor(event.accountToken);
    const owner = ownerOf({
      existingOwner: existing?.payerId ?? null,
      hasToken: event.accountToken !== null,
      tokenOwner,
      callerId: context.callerId,
    });

    const { transaction } = await this.recordCharge({
      type: 'virtual_goods',
      store: event.store,
      ref: event.ref,
      userId: owner,
      productId: event.productId,
      environment: event.environment,
      charged: event.charged,
      catalogue: priceFor(pack.prices, event.region ?? undefined),
      stream: 'virtual_goods',
      region: event.region,
      planId: null,
      metadata: coinPackTermsOf(pack),
    });
    await this.coins.recordPurchase(transaction.id, pack, owner);
    const credited = await this.coins.fulfil(transaction.id, context.now);
    return describe(credited ? 'applied' : 'unchanged');
  }

  /**
   * TASK-092b · a lifetime plan bought at a store. The charge first (one
   * `transactions` row per store charge, like every other), then the perpetual
   * row keyed by the store's own id under its lock — so a replayed receipt, a
   * restore and a notification all find the same row — then the projection.
   */
  private async applyLifetime(
    event: LifetimeEvent,
    context: ApplyContext,
  ): Promise<StorePurchaseResult> {
    const plan = await this.pricing.planForStoreProduct(event.store, event.productId);
    if (plan === null || plan.interval !== 'lifetime') {
      throw new StoreRejectedError('unknown_product', 'JEIGER does not sell that product.');
    }
    const describe = (
      outcome: StorePurchaseResult['outcome'],
      row: {
        readonly id: string;
        readonly planId: string;
        readonly status: SubscriptionStatus;
      } | null,
    ): StorePurchaseResult => ({
      store: event.store,
      productId: event.productId,
      kind: 'subscription',
      outcome,
      environment: event.environment,
      subscription:
        row === null
          ? null
          : {
              id: row.id,
              planId: row.planId,
              status: row.status,
              currentPeriodEnd: null,
              autoRenew: false,
            },
      consumable: null,
      coins: null,
      finish: true,
    });

    // A revocation needs no owner: it acts on a charge JEIGER recorded, or on
    // nothing — and the store is the authority that it is over.
    if (event.revoked) {
      await this.refundCharge(event.store, event.ref, context.now);
      return describe(
        'revoked',
        await this.subscriptionRows.findByStoreId(event.store, event.originalId),
      );
    }

    const [existingRow, existingCharge] = await Promise.all([
      this.subscriptionRows.findByStoreId(event.store, event.originalId),
      this.ledger.findByProviderRef(event.store, event.ref),
    ]);
    const tokenOwner =
      event.accountToken === null ? null : await this.accounts.userFor(event.accountToken);
    const owner = ownerOf({
      existingOwner: existingRow?.userId ?? existingCharge?.payerId ?? null,
      hasToken: event.accountToken !== null,
      tokenOwner,
      callerId: context.callerId,
    });

    const { transaction } = await this.recordCharge({
      type: 'subscription',
      store: event.store,
      ref: event.ref,
      userId: owner,
      productId: event.productId,
      environment: event.environment,
      charged: event.charged,
      catalogue: await this.planPrice(plan, event.region, event.store),
      stream: subscriptionStreamOf(plan.audience),
      region: event.region,
      planId: plan.planId,
      metadata: { [LIFETIME_SALE_KEY]: plan.planId },
    });
    const store = event.store;

    const { row, created } = await this.dataSource.transaction(async (manager) => {
      const existing = await this.subscriptionRows.lockStore(manager, store, event.originalId);
      if (existing !== null) return { row: existing, created: false };
      const inserted = await this.subscriptionRows.createPerpetual(manager, {
        userId: owner,
        planId: plan.planId,
        purchaseTransactionId: transaction.id,
        purchasedAt: event.purchasedAt ?? context.now,
        currency: (event.charged?.currency ?? transaction.currency) as CurrencyCode,
        region: event.region,
        stripeCustomerId: null,
        store: {
          store,
          originalId: event.originalId,
          productId: event.productId,
          environment: event.environment,
          stateAt: event.stateAt,
        },
      });
      return { row: inserted, created: true };
    });

    // Idempotent, so it runs on a replay too and repairs an earlier failure.
    await this.subscriptions.project(row.id);
    const current = (await this.subscriptionRows.findById(row.id)) ?? row;
    return describe(created ? 'applied' : 'unchanged', current);
  }

  /*
   * ---------------------------------------------------------------- money
   */

  /**
   * One store charge, recorded once. A second delivery of the same charge finds
   * the row (`(provider, provider_ref)` is unique) and records nothing; two at
   * the same instant resolve through the unique index, the loser re-reading.
   */
  private async recordCharge(args: {
    readonly type: 'subscription' | 'consumable' | 'virtual_goods';
    readonly store: BillingStore;
    readonly ref: string;
    readonly userId: string;
    readonly productId: string;
    readonly environment: StoreEnvironment;
    readonly charged: { amount: number; currency: string } | null;
    readonly catalogue: { amount: number; currency: string } | null;
    readonly stream: FeeStream | null;
    readonly region: string | null;
    readonly planId: string | null;
    readonly metadata: Readonly<Record<string, string>>;
  }): Promise<{ transaction: Transaction; created: boolean }> {
    const existing = await this.ledger.findByProviderRef(args.store, args.ref);
    if (existing !== null) {
      if (existing.payerId !== null && existing.payerId !== args.userId) {
        throw new StoreRejectedError(
          'owned_elsewhere',
          'That purchase belongs to another account.',
        );
      }
      return { transaction: existing, created: false };
    }

    const parity = storePriceParity(
      args.catalogue,
      args.charged,
      await this.config.get('billing.store_price_parity_tolerance_bps', {}),
    );
    this.metrics.recordStorePriceParity(args.store, parity);
    if (parity === 'mismatch') {
      this.logger.warn(
        `store price parity: ${args.store} ${args.productId} charged ` +
          `${args.charged?.amount} ${args.charged?.currency}, catalogue ` +
          `${args.catalogue?.amount} ${args.catalogue?.currency} (${args.region ?? 'no region'})`,
      );
    }
    const basis = args.charged ?? args.catalogue;
    const currency =
      basis?.currency ??
      (await this.config.get(
        'billing.default_currency',
        args.region === null ? {} : { region: args.region },
      ));
    // A sandbox purchase moved no money: the row exists so a pack can be
    // credited against it and the purchase is findable, at zero (q493).
    const amount = args.environment === 'sandbox' ? 0 : (basis?.amount ?? 0);

    try {
      const transaction = await this.ledger.recordPriced({
        type: args.type,
        payerId: args.userId,
        amount,
        taxAmount: 0,
        currency,
        stream: args.stream,
        surface: 'checkout',
        ...(args.region === null ? {} : { region: args.region }),
        ...(args.planId === null ? {} : { planId: args.planId }),
        provider: args.store,
        providerRef: args.ref,
        status: 'succeeded',
        metadata: {
          ...args.metadata,
          store: args.store,
          product_id: args.productId,
          environment: args.environment,
          price_parity: parity,
          ...(args.charged === null
            ? {}
            : {
                charged_amount: String(args.charged.amount),
                charged_currency: args.charged.currency,
              }),
          ...(args.catalogue === null
            ? {}
            : {
                catalogue_amount: String(args.catalogue.amount),
                catalogue_currency: args.catalogue.currency,
              }),
        },
      });
      return { transaction, created: true };
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      const raced = await this.ledger.findByProviderRef(args.store, args.ref);
      if (raced === null) throw error;
      return { transaction: raced, created: false };
    }
  }

  /**
   * A store refunded or revoked a charge: a `refund` row against it (once —
   * `<ref>:refund` is its own unique reference) and, for a pack, what is left of
   * the credits it bought. `false` when JEIGER never recorded the charge.
   */
  private async refundCharge(store: BillingStore, ref: string, now: Date): Promise<boolean> {
    const parent = await this.ledger.findByProviderRef(store, ref);
    if (parent === null) return false;
    const refundRef = `${ref}:refund`;
    const outstanding = parent.amount - parent.refundedAmount;
    if (outstanding > 0 && (await this.ledger.findByProviderRef(store, refundRef)) === null) {
      try {
        await this.ledger.recordReversal({
          parentTransactionId: parent.id,
          type: 'refund',
          amount: outstanding,
          provider: store,
          providerRef: refundRef,
          status: 'succeeded',
          surface: 'checkout',
          metadata: { store, reason: 'store_refund' },
        });
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
      }
    }
    // P102b · a coin pack: the store's word is that the purchase is void, so the
    // whole pack — up to the balance; what was spent is recorded unrecovered.
    if (parent.type === 'virtual_goods') {
      const taken = await this.coins.revokeAll(parent.id, now);
      if (taken > 0) this.logger.log(`took back ${taken} coin(s) of refunded pack ${parent.id}`);
    }
    if (parent.type === 'consumable') {
      const taken = await this.wallet.revokePurchase(parent.id, now);
      if (taken > 0) this.logger.log(`revoked ${taken} credit(s) of refunded pack ${parent.id}`);
    }
    // TASK-092b · a store refund of a lifetime plan ends it — through `revoke`
    // rather than the ledger rule, because a sandbox purchase is a zero-amount
    // row with nothing to reverse, and the store is the authority either way.
    if (parent.type === 'subscription') await this.lifetime.revoke(parent.id);
    return true;
  }

  /**
   * Play's upgrade, downgrade or resubscribe issues a new token that names the
   * old one. The old row ends — its entitlement is the new row's now — but
   * only when both rows are the same account's.
   */
  private async supersede(
    store: BillingStore,
    oldOriginalId: string,
    newRowId: string,
  ): Promise<void> {
    const successor = await this.subscriptionRows.findById(newRowId);
    const ended = await this.dataSource.transaction(async (manager) => {
      const old = await this.subscriptionRows.lockStore(manager, store, oldOriginalId);
      if (old === null || successor === null || old.userId !== successor.userId) return null;
      if (old.status === 'expired' || old.status === 'cancelled') return null;
      await this.subscriptionRows.patch(old.id, { status: 'expired', autoRenew: false }, manager);
      return old.id;
    });
    if (ended !== null) await this.subscriptions.project(ended);
  }

  /*
   * ---------------------------------------------------------------- small rules
   */

  private assertAvailable(store: BillingStore): void {
    if (!this.available(store)) {
      throw new StoreRejectedError(
        'store_unavailable',
        store === 'apple'
          ? 'App Store purchases are not available on this deployment.'
          : 'Google Play purchases are not available on this deployment.',
      );
    }
  }

  private requireApple(): AppleSignedData {
    if (this.apple === null) {
      throw new StoreRejectedError('store_unavailable', 'App Store purchases are not available.');
    }
    return this.apple;
  }

  private async assertEnvironmentAccepted(environment: StoreEnvironment): Promise<void> {
    if (environment === 'production') return;
    if (!(await this.config.get('billing.store_sandbox_accepted', {}))) {
      throw new StoreRejectedError('sandbox_refused', 'Test purchases are not accepted here.');
    }
  }

  /**
   * The catalogue price a store charge is compared with — TASK-092c: the price
   * book's answer **for that store**, so a store price set apart from the web
   * one on purpose is a book row rather than a standing mismatch.
   */
  private async planPrice(
    plan: StorePlan,
    region: string | null,
    store: BillingStore,
  ): Promise<{ amount: number; currency: string } | null> {
    const price = await this.pricing.quote(plan.planId, {
      country: region ?? undefined,
      platform: store,
    });
    return price === null ? null : { amount: price.amount, currency: price.currency };
  }

  private async currencyFor(plan: StorePlan, snapshot: SubscriptionSnapshot) {
    return (
      snapshot.charge?.charged?.currency ??
      (await this.planPrice(plan, snapshot.region, snapshot.store))?.currency ??
      (await this.config.get(
        'billing.default_currency',
        snapshot.region === null ? {} : { region: snapshot.region },
      ))
    );
  }
}

/*
 * ---------------------------------------------------------------- helpers
 */

/** Thrown when a notification's purchase has no owner yet — `ignored`, never `failed`. */
class NobodyYetError extends Error {
  constructor() {
    super('No account has presented this purchase yet.');
    this.name = 'NobodyYetError';
  }
}

/**
 * The ownership rule (see the file header), as one function so the phone's
 * verify, a restore and both stores' notifications cannot disagree.
 *
 * @throws {StoreRejectedError} `owned_elsewhere`
 * @throws {NobodyYetError} a notification for a purchase nobody has presented
 */
/**
 * P92a · `MON-5`. Apple names the storefront in ISO 3166-1 **alpha-3** (`GBR`);
 * every region column in JEIGER is alpha-2. `null` for an absent or unknown
 * code, so the caller falls back rather than recording a guess.
 */
export function storefrontRegion(storefront: string | undefined | null): string | null {
  if (storefront === undefined || storefront === null) return null;
  return countries.alpha3ToAlpha2(storefront.trim().toUpperCase()) ?? null;
}

export function ownerOf(input: {
  readonly existingOwner: string | null;
  readonly hasToken: boolean;
  readonly tokenOwner: string | null;
  readonly callerId: string | null;
}): string {
  const elsewhere = () =>
    new StoreRejectedError('owned_elsewhere', 'That purchase belongs to another account.');
  const { existingOwner, hasToken, tokenOwner, callerId } = input;

  if (hasToken) {
    // A token that is nobody's (another deployment's, an erased account's) is
    // not the caller's either.
    if (tokenOwner === null) {
      if (callerId !== null) throw elsewhere();
      if (existingOwner !== null) return existingOwner;
      throw new NobodyYetError();
    }
    if (callerId !== null && callerId !== tokenOwner) throw elsewhere();
    if (existingOwner !== null && existingOwner !== tokenOwner) throw elsewhere();
    return tokenOwner;
  }

  if (existingOwner !== null) {
    if (callerId !== null && callerId !== existingOwner) throw elsewhere();
    return existingOwner;
  }
  if (callerId !== null) return callerId;
  throw new NobodyYetError();
}

/** The P68 terms `ConsumablePurchaseService.fulfil` reads back off the ledger row. */
function termsOf(sku: ConsumableSku): Record<string, string> {
  return {
    sku_id: sku.id,
    sku: sku.code,
    kind: sku.kind,
    quantity: String(sku.quantity),
    expiry_days: sku.expiryDays === null ? '' : String(sku.expiryDays),
  };
}

function pendingResult(
  store: BillingStore,
  productId: string,
  kind: StorePurchaseResult['kind'],
  environment: StoreEnvironment,
): StorePurchaseResult {
  return {
    store,
    productId,
    kind,
    outcome: 'pending',
    environment,
    subscription: null,
    consumable: null,
    coins: null,
    finish: false,
  };
}

/** `billing_subscriptions_period_check` wants end after start; a start we cannot vouch for is dropped. */
function periodStartOf(snapshot: SubscriptionSnapshot): Date | null {
  const { periodStart, periodEnd } = snapshot;
  if (periodStart === null || periodEnd === null) return periodStart;
  return periodEnd.getTime() > periodStart.getTime() ? periodStart : null;
}

async function verified<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof AppleSignatureError) {
      throw new StoreRejectedError(
        error.code,
        error.code === 'wrong_app'
          ? 'That purchase was made in another app.'
          : 'That purchase could not be verified.',
      );
    }
    throw error;
  }
}

function required(value: string | undefined): string {
  if (value === undefined || value.length === 0) {
    throw new StoreRejectedError('invalid_signature', 'That purchase is missing a field.');
  }
  return value;
}

function notFound(): StoreRejectedError {
  return new StoreRejectedError('not_found', 'The store does not know that purchase.');
}

function instantOf(millis: number | undefined): Date | null {
  return typeof millis === 'number' && Number.isFinite(millis) ? new Date(millis) : null;
}

function sameInstant(left: Date | null, right: Date | null): boolean {
  if (left === null || right === null) return left === right;
  return left.getTime() === right.getTime();
}

function isUniqueViolation(error: unknown): boolean {
  const direct = (error as { code?: unknown }).code;
  const driver = (error as { driverError?: { code?: unknown } }).driverError?.code;
  return direct === '23505' || driver === '23505';
}

function text(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
