/**
 * `AUTH-6` for `modules/commerce` — and the first contributor in this platform
 * that **retains** rather than deletes.
 *
 * ## The ledger is not erased, and that is not an oversight
 *
 * A `transactions` row is a financial record. Every jurisdiction JEIGER is
 * documented for requires transaction and invoice records to be kept for years
 * — seven in most — and the lawful basis for keeping them is a **legal
 * obligation**, not consent, so it survives a withdrawal of consent. Deleting
 * them on request would also make "delete my account" a way to erase a
 * chargeback history, which is the same argument
 * `TrustDataRightsContributor` makes about a moderation case.
 *
 * So erasure here is a **detachment**: `transactions.payer_id` and
 * `payee_id`, and `invoices.user_id`, are nulled. The money is still countable,
 * the tax records still reconcile, and the account is no longer findable
 * through any of them. What *is* deleted is everything that is about the person
 * rather than about the money: the billing profile, the saved payment methods
 * (and the Stripe customer they hang on), the commerce-side subscription rows,
 * the coupon redemptions, and a personal payout account.
 *
 * Recorded as a PRD §12 open question — the retention period and the basis both
 * want counsel's confirmation, and `privacy.*` has no key for a financial
 * retention window.
 *
 * ## The Stripe customer is deleted, not detached
 *
 * It is the one piece of personal data that lives *outside* JEIGER, and leaving
 * it would mean an erasure that did not reach the processor. It goes **first**,
 * before the `billing_profiles` row that names it: a failure then leaves the
 * pointer intact and the job retries, whereas the other order would delete the
 * only record of which customer to remove. Deleting a Stripe customer cancels
 * its subscriptions and detaches its payment methods, so nothing has to be
 * unwound first.
 *
 * **A deployment with no Stripe credentials skips it** rather than failing the
 * erasure — there is no customer to delete, because nothing ever created one.
 *
 * ## The export is what the person is entitled to see
 *
 * Their billing profile, their saved methods (brand and last four — the only
 * card data that exists), their subscriptions, their invoices and every
 * transaction they were party to. It is built from the same tables the erasure
 * touches, which is what makes the two impossible to implement one-and-not-the-
 * other: `DataRightsRegistry` takes them as one interface.
 */

import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import { Inject } from '@nestjs/common';

import { DataRightsRegistry } from '../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../infra/data-rights/data-rights.types.js';
import { BillingStore } from './billing/billing.store.js';
import { ConnectStore } from './connect/connect.store.js';
import { CouponStore } from './coupons/coupon.store.js';
import { TransactionRow } from './entities/transaction.entity.js';
import { InvoiceStore, toInvoice } from './invoices/invoice.store.js';
import { toContract } from './ledger/ledger.store.js';
import { StoreAccountStore } from './store/store-account.store.js';
import { STRIPE_GATEWAY, type StripeGatewayPort } from './stripe/stripe.gateway.js';
import { SubscriptionStore, toBillingSubscription } from './subscriptions/subscription.store.js';
import { WalletStore } from './wallet/wallet.store.js';

/** Wallet rows an export carries, newest first (P68). Beyond this it is a dump, not a record. */
const WALLET_EXPORT_LIMIT = 5_000;

interface CoinPurchaseExportRecord {
  transaction_id: string;
  pack: string;
  coins: number;
  credited_at: Date | null;
  revoked_coins: number;
  unrecovered_coins: number;
  created_at: Date;
}

@Injectable()
export class CommerceDataRightsContributor implements OnModuleInit {
  private readonly logger = new Logger(CommerceDataRightsContributor.name);

  constructor(
    private readonly registry: DataRightsRegistry,
    private readonly billing: BillingStore,
    private readonly subscriptions: SubscriptionStore,
    private readonly invoices: InvoiceStore,
    private readonly coupons: CouponStore,
    private readonly connect: ConnectStore,
    private readonly wallet: WalletStore,
    private readonly storeAccounts: StoreAccountStore,
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(STRIPE_GATEWAY) private readonly stripe: StripeGatewayPort,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'commerce',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  private async erase(userId: string): Promise<ErasureOutcome> {
    const removed: Record<string, number> = {};
    const retained: Record<string, number> = {};

    // The processor first — see the header for the ordering.
    await this.deleteStripeCustomer(userId);

    // Deleted: everything about the person rather than about the money.
    Object.assign(removed, await this.billing.eraseFor(userId));
    removed['billing_subscriptions'] = await this.subscriptions.eraseFor(userId);
    removed['coupon_redemptions'] = await this.coupons.eraseFor(userId);
    removed['payout_accounts'] = await this.connect.eraseFor(userId);
    // P78: the store binding. A store subscription's row went with
    // `billing_subscriptions`; the store keeps billing until the person cancels
    // there, and its later notifications find no owner and are ignored.
    removed['store_accounts'] = await this.storeAccounts.eraseFor(userId);

    // Retained and detached: the financial record. See the header.
    retained['invoices'] = await this.invoices.detachFrom(userId);
    retained['transactions'] = await this.detachLedger(userId);

    // P68: the wallet ledger is append-only and the lots it points at stay with
    // it, both detached; the balance snapshot is only ever a derived figure.
    const wallet = await this.wallet.detach(userId);
    retained['wallet_ledger'] = wallet.ledger;
    retained['wallet_lots'] = wallet.lots;
    removed['wallet_balances'] = wallet.balances;

    // P102b: a coin purchase row says what a retained charge bought; it stays
    // beside the charge, detached. The coins are `modules/game`'s contributor's.
    const coinPurchases = await this.dataSource.query<unknown[]>(
      `WITH detached AS (
         UPDATE coin_pack_purchases SET user_id = NULL, updated_at = now()
          WHERE user_id = $1 RETURNING 1
       )
       SELECT 1 FROM detached`,
      [userId],
    );
    retained['coin_pack_purchases'] = coinPurchases.length;

    return { removed, retained };
  }

  /**
   * Remove the customer at Stripe, so the erasure reaches the processor.
   *
   * A failure is thrown, not swallowed: `DataRightsRegistry` collects a
   * contributor's failure and `ErasureService` keeps the account findable so
   * the job can retry — which is the right outcome for personal data still
   * sitting at a third party, and the wrong one to paper over.
   */
  private async deleteStripeCustomer(userId: string): Promise<void> {
    if (!this.stripe.isConfigured()) return;
    const profile = await this.billing.findProfile(userId);
    if (profile?.stripeCustomerId == null) return;

    await this.stripe.deleteCustomer(profile.stripeCustomerId);
    this.logger.log(`deleted Stripe customer ${profile.stripeCustomerId} for an erased account`);
  }

  /**
   * Null the ledger's pointers at one account.
   *
   * A narrowed UPDATE naming only `payer_id` and `payee_id`. Those two columns
   * are deliberately **outside** `transactions_money_immutable()`'s list, and
   * this method is the reason: an erasure may not delete a financial record, so
   * detaching it is the only thing it can do, and a trigger that froze the
   * pointers would make the ledger the one place an erasure could not reach.
   * Everything that is actually money — amount, fee, tax, currency, type,
   * stream, surface, provider, parent — stays frozen.
   */
  private async detachLedger(userId: string): Promise<number> {
    const asPayer = await this.dataSource
      .createQueryBuilder()
      .update(TransactionRow)
      .set({ payerId: () => 'NULL' })
      .where('payer_id = :userId', { userId })
      .execute();

    const asPayee = await this.dataSource
      .createQueryBuilder()
      .update(TransactionRow)
      .set({ payeeId: () => 'NULL' })
      .where('payee_id = :userId', { userId })
      .execute();

    return (asPayer.affected ?? 0) + (asPayee.affected ?? 0);
  }

  private async exportFor(userId: string): Promise<Record<string, unknown>> {
    const [profile, methods, subscriptions, invoices, walletLots, walletLedger, coinPurchases] =
      await Promise.all([
        this.billing.findProfile(userId),
        this.billing.listMethods(userId),
        this.subscriptions.listFor(userId),
        this.invoices.listFor(userId, 1_000),
        this.wallet.lotsForExport(userId, WALLET_EXPORT_LIMIT),
        this.wallet.recentLedger(userId, WALLET_EXPORT_LIMIT),
        // P102b: what each coin purchase bought, and what reversals took back.
        this.dataSource.query<CoinPurchaseExportRecord[]>(
          `SELECT p.transaction_id, k.code AS pack, p.coins, p.credited_at,
                  p.revoked_coins, p.unrecovered_coins, p.created_at
             FROM coin_pack_purchases p JOIN coin_packs k ON k.id = p.pack_id
            WHERE p.user_id = $1
            ORDER BY p.created_at DESC
            LIMIT ${WALLET_EXPORT_LIMIT}`,
          [userId],
        ),
      ]);

    const transactions = await this.dataSource
      .getRepository(TransactionRow)
      .createQueryBuilder('t')
      .where('t.payer_id = :userId OR t.payee_id = :userId', { userId })
      .orderBy('t.created_at', 'DESC')
      .take(5_000)
      .getMany();

    return {
      billingProfile:
        profile === null
          ? null
          : {
              country: profile.country,
              currency: profile.currency,
              taxId: profile.taxId,
              createdAt: profile.createdAt.toISOString(),
            },
      // Brand, last four and expiry — the only card data that exists here.
      paymentMethods: methods.map((method) => ({
        kind: method.kind,
        brand: method.brand,
        last4: method.last4,
        expMonth: method.expMonth,
        expYear: method.expYear,
        isDefault: method.isDefault,
        createdAt: method.createdAt.toISOString(),
      })),
      subscriptions: subscriptions.map(toBillingSubscription),
      invoices: invoices.map(toInvoice),
      transactions: transactions.map(toContract),
      wallet: {
        lots: walletLots.map(({ userId: _owner, ...lot }) => lot),
        ledger: walletLedger.map((row) => ({
          kind: row.kind,
          reason: row.reason,
          delta: row.delta,
          balanceAfter: row.balanceAfter,
          reference: row.reference,
          createdAt: row.createdAt.toISOString(),
        })),
      },
      coinPurchases: coinPurchases.map((row) => ({
        transactionId: row.transaction_id,
        pack: row.pack,
        coins: row.coins,
        creditedAt: row.credited_at?.toISOString() ?? null,
        revokedCoins: row.revoked_coins,
        unrecoveredCoins: row.unrecovered_coins,
        createdAt: row.created_at.toISOString(),
      })),
    };
  }
}
