/**
 * Stripe Connect Express onboarding — `PAY-1`'s "Stripe Connect payouts" and
 * feature map §28's "Payout account (Stripe Connect) … connected accounts,
 * country restrictions, currencies".
 *
 * ## The country list has no default, and that is the whole design
 *
 * `billing.connect_countries` is in `CONFIG_KEYS_WITHOUT_DEFAULT`. Which
 * markets JEIGER may open a payout account in is a licensing question per
 * jurisdiction, not an engineering one, and an empty array would read as "every
 * country" to a resolver. So on a freshly migrated database **this endpoint
 * answers 503** until an administrator writes the list — the same shape
 * `geo.geocoder_provider = 'none'` and `security.captcha_provider` take, and
 * the reversible direction: a platform that cannot yet pay anybody out is a
 * platform that is not finished, while one that opens an account in a country
 * it is not licensed for is a regulatory incident.
 *
 * `billing.connect_currencies` is the same and for one more reason: a currency
 * JEIGER settles in is a currency it holds a balance in.
 *
 * ## The country is fixed at creation
 *
 * Stripe does not permit a connected account's country to change, and neither
 * does this: the country decides which Stripe entity holds the funds and under
 * whose licence. Moving is a new account, which is why the partial unique index
 * is on `disabled_at IS NULL` rather than on the owner alone.
 *
 * ## Ownership is checked by the caller, not here
 *
 * `ownerType: 'business'` means a business's payout account, and whether the
 * caller may act for that business is `permission.billing.manage` at that
 * scope — `RbacService`'s question, asked by the controller through
 * `@RequiresPermission('permission.billing.manage', { scopeParam: 'businessId' })`.
 * This service takes an owner it has been told is legitimate, which is the same
 * division every scoped surface in this repository uses.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  connectStatusOf,
  type CurrencyCode,
  type PayoutAccount,
  type PayoutAccountOwner,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { ConfigValueUnavailableError } from '../../config/config-store.types.js';
import { STRIPE_GATEWAY, type StripeGatewayPort } from '../stripe/stripe.gateway.js';
import { ConnectStore, toPayoutAccount } from './connect.store.js';

export class ConnectRejectedError extends Error {
  constructor(
    readonly reason:
      | 'not_configured'
      | 'countries_unset'
      | 'country_not_allowed'
      | 'currency_not_allowed'
      | 'already_exists'
      | 'not_found',
    message: string,
  ) {
    super(message);
    this.name = 'ConnectRejectedError';
  }
}

@Injectable()
export class ConnectService {
  private readonly logger = new Logger(ConnectService.name);

  constructor(
    private readonly store: ConnectStore,
    private readonly config: ConfigStore,
    @Inject(STRIPE_GATEWAY) private readonly stripe: StripeGatewayPort,
  ) {}

  /** The live payout account for an owner, or `null`. */
  /** TASK-193 (q1302): the subset of `ownerIds` whose live account can be paid out. */
  async payableOwners(
    ownerType: PayoutAccountOwner,
    ownerIds: readonly string[],
  ): Promise<ReadonlySet<string>> {
    return new Set(await this.store.payableOwnerIds(ownerType, ownerIds));
  }

  async accountFor(ownerType: PayoutAccountOwner, ownerId: string): Promise<PayoutAccount | null> {
    const row = await this.store.findLive(ownerType, ownerId);
    return row === null ? null : toPayoutAccount(row);
  }

  /**
   * Open an Express account and return the onboarding link.
   *
   * The account is created at Stripe first and recorded second: an account
   * recorded locally that does not exist at Stripe would be one nobody could
   * onboard and nothing could clean up, while a Stripe account with no local
   * row is visible in the Stripe dashboard and can be retried into existence by
   * calling this again (the partial unique index refuses the duplicate).
   */
  async onboard(args: {
    readonly ownerType: PayoutAccountOwner;
    readonly ownerId: string;
    readonly country: string;
    readonly currency?: CurrencyCode | undefined;
    readonly refreshUrl: string;
    readonly returnUrl: string;
  }): Promise<{ readonly account: PayoutAccount; readonly onboardingUrl: string }> {
    if (!this.stripe.isConfigured()) {
      throw new ConnectRejectedError(
        'not_configured',
        'This deployment cannot open payout accounts yet.',
      );
    }

    await this.assertAllowed(args.country, args.currency);

    const existing = await this.store.findLive(args.ownerType, args.ownerId);
    if (existing !== null) {
      // Not an error to ask again — an onboarding that was abandoned has to be
      // resumable, and Stripe's account links expire in hours. A *second*
      // account is refused; a second link is exactly what is wanted.
      const onboardingUrl = await this.stripe.createAccountLink({
        accountId: existing.stripeAccountId,
        refreshUrl: args.refreshUrl,
        returnUrl: args.returnUrl,
      });
      return { account: toPayoutAccount(existing), onboardingUrl };
    }

    const remote = await this.stripe.createConnectAccount({
      country: args.country,
      ...(args.currency === undefined ? {} : { defaultCurrency: args.currency }),
      metadata: { jeiger_owner_type: args.ownerType, jeiger_owner_id: args.ownerId },
    });

    const row = await this.store.create({
      ownerType: args.ownerType,
      ownerId: args.ownerId,
      stripeAccountId: remote.id,
      country: remote.country || args.country,
      defaultCurrency: remote.defaultCurrency,
      status: connectStatusOf(remote),
      chargesEnabled: remote.chargesEnabled,
      payoutsEnabled: remote.payoutsEnabled,
      detailsSubmitted: remote.detailsSubmitted,
      currentlyDue: remote.currentlyDue,
    });

    const onboardingUrl = await this.stripe.createAccountLink({
      accountId: remote.id,
      refreshUrl: args.refreshUrl,
      returnUrl: args.returnUrl,
    });

    return { account: toPayoutAccount(row), onboardingUrl };
  }

  /**
   * Re-read an account from Stripe and mirror it.
   *
   * Called by `account.updated` and by the dashboard's "check again" button.
   * Stripe is the authority on `charges_enabled` and friends; the local row is
   * a cache the dashboard renders "what is still missing" from.
   */
  async refresh(stripeAccountId: string): Promise<PayoutAccount | null> {
    const row = await this.store.findByStripeId(stripeAccountId);
    if (row === null) return null;
    if (!this.stripe.isConfigured()) return toPayoutAccount(row);

    const remote = await this.stripe.fetchConnectAccount(stripeAccountId);
    await this.store.patch(row.id, {
      status: connectStatusOf(remote),
      chargesEnabled: remote.chargesEnabled,
      payoutsEnabled: remote.payoutsEnabled,
      detailsSubmitted: remote.detailsSubmitted,
      currentlyDue: [...remote.currentlyDue],
      defaultCurrency: remote.defaultCurrency,
    });
    return this.store
      .findById(row.id)
      .then((updated) => (updated === null ? null : toPayoutAccount(updated)));
  }

  /**
   * Apply what an `account.updated` webhook already carries.
   *
   * Separate from {@link refresh} so the webhook path does not make a round
   * trip back to Stripe for data Stripe just sent — a hundred accounts updated
   * in a batch would otherwise be a hundred API calls.
   */
  async applyAccountUpdate(update: {
    readonly stripeAccountId: string;
    readonly chargesEnabled: boolean;
    readonly payoutsEnabled: boolean;
    readonly detailsSubmitted: boolean;
    readonly currentlyDue: readonly string[];
    readonly defaultCurrency: CurrencyCode | null;
  }): Promise<void> {
    const row = await this.store.findByStripeId(update.stripeAccountId);
    if (row === null) {
      this.logger.warn(
        `account.updated for ${update.stripeAccountId}, which this platform has no payout account for`,
      );
      return;
    }

    await this.store.patch(row.id, {
      status: connectStatusOf(update),
      chargesEnabled: update.chargesEnabled,
      payoutsEnabled: update.payoutsEnabled,
      detailsSubmitted: update.detailsSubmitted,
      currentlyDue: [...update.currentlyDue],
      defaultCurrency: update.defaultCurrency,
    });
  }

  /** Record a payout Stripe reported. Used by the `payout.*` handlers. */
  async recordPayout(input: {
    readonly stripeAccountId: string;
    readonly stripePayoutId: string;
    readonly amount: number;
    readonly currency: CurrencyCode;
    readonly status: 'pending' | 'in_transit' | 'paid' | 'failed' | 'canceled';
    readonly arrivalDate: Date | null;
    readonly failureCode: string | null;
  }): Promise<void> {
    const account = await this.store.findByStripeId(input.stripeAccountId);
    if (account === null) {
      this.logger.warn(
        `payout ${input.stripePayoutId} is for ${input.stripeAccountId}, which has no payout account here`,
      );
      return;
    }
    await this.store.upsertPayout({ payoutAccountId: account.id, ...input });
  }

  /** The admin console's list. */
  async listAccounts(): Promise<readonly PayoutAccount[]> {
    return (await this.store.list()).map(toPayoutAccount);
  }

  /**
   * The country and currency gates.
   *
   * A `ConfigValueUnavailableError` — which is what `ConfigStore` throws for a
   * key with no row and no catalogued default — becomes a distinct refusal, so
   * the console can say "an administrator has not set the country list" rather
   * than "your country is not allowed". Two very different things to be told.
   */
  private async assertAllowed(country: string, currency: CurrencyCode | undefined): Promise<void> {
    let countries: readonly string[];
    let currencies: readonly string[];
    try {
      [countries, currencies] = await Promise.all([
        this.config.get('billing.connect_countries'),
        this.config.get('billing.connect_currencies'),
      ]);
    } catch (error) {
      if (error instanceof ConfigValueUnavailableError) {
        throw new ConnectRejectedError(
          'countries_unset',
          'Payout accounts are not available: no administrator has set the permitted countries and currencies.',
        );
      }
      throw error;
    }

    if (!countries.includes(country)) {
      throw new ConnectRejectedError(
        'country_not_allowed',
        `Payout accounts cannot be opened in ${country}.`,
      );
    }
    if (currency !== undefined && !currencies.includes(currency)) {
      throw new ConnectRejectedError(
        'currency_not_allowed',
        `Payouts cannot be made in ${currency}.`,
      );
    }
  }
}
