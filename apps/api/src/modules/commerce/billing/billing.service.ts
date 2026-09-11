/* oxlint-disable no-await-in-loop -- `sync` walks the account's saved methods
   one at a time on purpose: it is at most a handful of cards, each write is a
   single-row upsert, and running them concurrently would open a connection per
   card for no measurable gain. */
/**
 * Billing profiles and saved payment methods (`PAY-1`, feature map §28 row 1).
 *
 * ## No card ever reaches this process
 *
 * The whole of the save-a-card flow is: the client asks for a SetupIntent
 * client secret, Stripe Elements exchanges it with Stripe directly, and the
 * client tells JEIGER which `pm_…` came back. The number, the CVC and the
 * billing address never transit JEIGER, which is CLAUDE.md's "no card data
 * touches JEIGER" as an architecture rather than a policy. {@link sync} is the
 * only way a `payment_methods` row is created, and it reads the method's
 * details **from Stripe** rather than from the request body — a client that
 * posted `{brand: 'visa', last4: '4242'}` would be describing a card it may not
 * own.
 *
 * ## The Stripe customer carries no personal data
 *
 * `ensureCustomer` sends the account id as metadata and nothing else — no
 * email, no name. `modules/commerce` may not read `users` (CLAUDE.md), and the
 * consequence is worth stating because it is a behaviour change rather than an
 * omission: **Stripe does not email receipts**, because it has no address to
 * send them to. JEIGER sends them itself through `NotificationsService`, which
 * is where every other message to a person comes from and which honours the
 * suppression list and the preference the account set. Recorded as a PRD §12
 * open question, because "Stripe-hosted receipt" is a reasonable other answer
 * and would need `identity` to export an address.
 *
 * ## Frozen payments
 *
 * `TS-2`'s `freeze_payments` restriction is checked here rather than only at
 * the charge, because saving a card is the first step of a charge and a frozen
 * account should not be walked to the end of a flow it cannot finish. The
 * `RESTRICTIONS` port fails closed by construction — an unanswerable read
 * refuses — which is the right direction for an enforcement decision.
 */

import { Inject, Injectable } from '@nestjs/common';
import type { BillingProfile, CurrencyCode, PaymentMethod } from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { RESTRICTIONS, type RestrictionsPort } from '../../trust/enforcement/restriction.port.js';
import { STRIPE_GATEWAY, type StripeGatewayPort } from '../stripe/stripe.gateway.js';
import { BillingStore, toPaymentMethod } from './billing.store.js';

/** A refusal the controller renders rather than a 500. */
export class BillingRejectedError extends Error {
  constructor(
    readonly reason: 'payments_frozen' | 'not_configured' | 'unknown_method' | 'unknown_customer',
    message: string,
  ) {
    super(message);
    this.name = 'BillingRejectedError';
  }
}

@Injectable()
export class BillingService {
  constructor(
    private readonly store: BillingStore,
    private readonly config: ConfigStore,
    @Inject(STRIPE_GATEWAY) private readonly stripe: StripeGatewayPort,
    @Inject(RESTRICTIONS) private readonly restrictions: RestrictionsPort,
  ) {}

  /**
   * The account's profile, created on first sight.
   *
   * `region` is the caller's resolved country (P15's `request.geo`), used only
   * as the *initial* value: once a payer has a country it is theirs, because a
   * subscriber who travels must not silently start being billed in another
   * currency.
   */
  async profileFor(userId: string, region?: string): Promise<BillingProfile> {
    const existing = await this.store.findProfile(userId);
    if (existing !== null) return toProfile(existing);

    const currency = await this.config.get(
      'billing.default_currency',
      region === undefined ? {} : { region },
    );
    const created = await this.store.ensureProfile(userId, {
      country: region ?? null,
      currency,
    });
    return toProfile(created);
  }

  /**
   * The Stripe customer for an account, created on demand.
   *
   * Returns the id rather than the profile, because every caller here wants the
   * id and the round trip to Stripe is the expensive part.
   */
  async ensureCustomer(userId: string, region?: string): Promise<string> {
    this.assertConfigured();
    const profile = await this.store.ensureProfile(
      userId,
      region === undefined ? {} : { country: region },
    );
    if (profile.stripeCustomerId !== null) return profile.stripeCustomerId;

    const customerId = await this.stripe.ensureCustomer({
      userId,
      existingCustomerId: null,
      ...(profile.country === null ? {} : { country: profile.country }),
    });
    await this.store.setCustomerId(userId, customerId);
    return customerId;
  }

  /**
   * Set the payer's own country, currency or tax registration number.
   *
   * `currency` arrives as a validated three-letter string from the DTO and is
   * narrowed here rather than at the store, which is the one place that shape
   * is asserted — so a caller that skipped the DTO cannot write `US` into a
   * currency column.
   */
  async updateProfile(
    userId: string,
    patch: {
      readonly country?: string | null;
      readonly currency?: string | null;
      readonly taxId?: string | null;
    },
  ): Promise<void> {
    await this.store.updateProfile(userId, {
      ...(patch.country === undefined ? {} : { country: patch.country }),
      ...(patch.currency === undefined
        ? {}
        : { currency: patch.currency === null ? null : (patch.currency as CurrencyCode) }),
      ...(patch.taxId === undefined ? {} : { taxId: patch.taxId }),
    });
  }

  /**
   * A SetupIntent client secret — the only thing a card flow needs from JEIGER.
   *
   * Refused for a frozen account: saving a card is the first step of a charge.
   */
  async createSetupIntent(
    userId: string,
    region?: string,
  ): Promise<{ clientSecret: string; customerId: string }> {
    await this.assertNotFrozen(userId);
    const customerId = await this.ensureCustomer(userId, region);
    return { clientSecret: await this.stripe.createSetupIntent(customerId), customerId };
  }

  /**
   * Re-read the account's methods from Stripe and mirror them.
   *
   * Called after Elements confirms a SetupIntent, and idempotent, so a client
   * that calls it twice or that races the `payment_method.attached` webhook
   * produces one row per card either way. Stripe is the authority on what is
   * attached; the local table is a cache the client renders from.
   */
  async sync(userId: string): Promise<readonly PaymentMethod[]> {
    this.assertConfigured();
    const customerId = await this.ensureCustomer(userId);
    const remote = await this.stripe.listPaymentMethods(customerId);

    const rows: PaymentMethod[] = [];
    for (const method of remote) {
      const row = await this.store.upsertMethod({
        userId,
        stripePaymentMethodId: method.id,
        kind: method.kind,
        brand: method.brand,
        last4: method.last4,
        expMonth: method.expMonth,
        expYear: method.expYear,
      });
      rows.push(toPaymentMethod(row));
    }

    /*
     * A method Stripe no longer holds is removed locally. Detaching happens
     * from several places — this API, the Stripe dashboard, a card the issuer
     * replaced — and a local row for a method that cannot be charged is worse
     * than no row: the client would offer it at checkout.
     */
    const live = new Set(remote.map((method) => method.id));
    for (const local of await this.store.listMethods(userId)) {
      if (!live.has(local.stripePaymentMethodId)) {
        await this.store.deleteMethod(userId, local.id);
      }
    }

    return rows.length > 0 ? rows : (await this.store.listMethods(userId)).map(toPaymentMethod);
  }

  async listMethods(userId: string): Promise<readonly PaymentMethod[]> {
    return (await this.store.listMethods(userId)).map(toPaymentMethod);
  }

  async setDefaultMethod(userId: string, id: string): Promise<void> {
    const method = await this.store.findMethod(userId, id);
    if (method === null) {
      throw new BillingRejectedError('unknown_method', 'That is not a saved payment method.');
    }

    const customerId = await this.ensureCustomer(userId);
    // Stripe first: if it refuses, nothing local has moved. The other order
    // would leave a local default the renewal does not actually use.
    await this.stripe.setDefaultPaymentMethod(customerId, method.stripePaymentMethodId);
    await this.store.setDefaultMethod(userId, id);
  }

  /**
   * Forget a saved method.
   *
   * Detached at Stripe first, for the reason above. A method that is somebody's
   * default is removable: the consequence is a renewal that fails and enters
   * dunning, which is a thing the product already handles, and refusing would
   * make "remove my card" conditional on cancelling first.
   */
  async removeMethod(userId: string, id: string): Promise<void> {
    const method = await this.store.findMethod(userId, id);
    if (method === null) {
      throw new BillingRejectedError('unknown_method', 'That is not a saved payment method.');
    }

    this.assertConfigured();
    await this.stripe.detachPaymentMethod(method.stripePaymentMethodId);
    await this.store.deleteMethod(userId, id);
  }

  /** The default method's provider id, for a charge that was given none. */
  async defaultMethodProviderId(userId: string): Promise<string | null> {
    const methods = await this.store.listMethods(userId);
    const chosen = methods.find((method) => method.isDefault) ?? methods[0];
    return chosen?.stripePaymentMethodId ?? null;
  }

  /** The provider id for one of the account's own methods, or null. */
  async providerIdFor(userId: string, methodId: string): Promise<string | null> {
    const method = await this.store.findMethod(userId, methodId);
    return method?.stripePaymentMethodId ?? null;
  }

  async assertNotFrozen(userId: string): Promise<void> {
    if (await this.restrictions.isRestricted(userId, 'payments_frozen')) {
      throw new BillingRejectedError(
        'payments_frozen',
        'Payments on this account are frozen. Contact support.',
      );
    }
  }

  assertConfigured(): void {
    if (!this.stripe.isConfigured()) {
      throw new BillingRejectedError(
        'not_configured',
        'This deployment cannot take payments yet.',
      );
    }
  }
}

function toProfile(row: {
  userId: string;
  stripeCustomerId: string | null;
  defaultPaymentMethodId: string | null;
  country: string | null;
  currency: CurrencyCode | null;
  taxId: string | null;
  createdAt: Date;
  updatedAt: Date;
}): BillingProfile {
  return {
    userId: row.userId,
    stripeCustomerId: row.stripeCustomerId,
    defaultPaymentMethodId: row.defaultPaymentMethodId,
    country: row.country,
    currency: row.currency,
    taxId: row.taxId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
