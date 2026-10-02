/**
 * Buying coins with money, and taking them back when the money goes back
 * (P102b · `RPS-8`, `MON-1`, `PAY-1`, `PAY-2`; PDD §9.4, §13; ADR-147).
 *
 * ## Buying — P68's consumable order, with the age gate first
 *
 * 1. a frozen account or an unconfigured deployment refuses;
 * 2. **the age gate** (`COIN_WALLET.eligibility`: `virtual_goods.min_age_years`,
 *    never under 18, an unknown age refused) — before a card is touched;
 * 3. the pack must be on sale and **priced where the payer is**;
 * 4. the ledger row is recorded **`pending` before Stripe is asked**, type and
 *    stream `virtual_goods`, its fee resolved through `FEE_ENGINE` (`MON-1`'s
 *    "virtual-goods price" stream), and beside it the `coin_pack_purchases`
 *    row fixing the coins that were sold;
 * 5. the PaymentIntent, keyed by the platform's `Idempotency-Key`;
 * 6. coins arrive **only when the money has**: {@link fulfil} credits
 *    `COIN_WALLET` once, keyed `coin-pack:<transaction>`, whichever of the
 *    synchronous answer, the webhook or a store's door gets there first.
 *
 * A store purchase (P78's decider) records its own charge and then calls
 * {@link recordPurchase} and {@link fulfil}: the store took the money, so
 * it is credited whatever the flag or the age gate say now (q1021).
 *
 * ## Taking back — one rule, every door
 *
 * {@link reconcile} reads the charge's ledger row and takes back
 * `coinsToTakeBack(coins, amount, refunded)` — the share the reversed money
 * paid for, rounded up — less what earlier reversals took. A `disputed` charge
 * is undecided and changes nothing. A store revocation is the store's word
 * that the purchase is void ({@link revokeAll}): the whole pack. The wallet
 * takes **up to the balance**; coins already spent are recorded as
 * `unrecovered_coins` and the items they bought stay (q1020). Each take-back
 * is keyed by what was already settled, so a retried door replays it.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import {
  coinsToTakeBack,
  priceFor,
  type BillingStore,
  type CoinPack,
  type CoinPurchaseRequest,
  type CoinPurchaseResult,
  type TransactionStatus,
} from '@jeiger/contracts';

import { COIN_WALLET, type CoinWalletPort } from '../../game/economy/coin-wallet.port.js';
import { BillingService } from '../billing/billing.service.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { STRIPE_GATEWAY, type StripeGatewayPort } from '../stripe/stripe.gateway.js';
import { CoinPackCatalogService, pricedPack } from './coin-pack-catalog.service.js';

export class CoinPurchaseRejectedError extends Error {
  constructor(
    readonly reason: 'not_found' | 'not_sold_here' | 'unknown_method' | 'age' | 'age_unknown',
    message: string,
  ) {
    super(message);
    this.name = 'CoinPurchaseRejectedError';
  }
}

/** The ledger type and fee stream a coin purchase is recorded under. */
export const COIN_PURCHASE_TRANSACTION_TYPE = 'virtual_goods';

/** Statuses a charge reaches only after its money arrived — a pack in one of them is credited. */
const MONEY_ARRIVED: ReadonlySet<TransactionStatus> = new Set([
  'succeeded',
  'partially_refunded',
  'refunded',
  'disputed',
  'reversed',
]);

interface PurchaseRecord {
  transaction_id: string;
  user_id: string | null;
  pack_id: string;
  coins: number;
  credited_at: Date | null;
  revoked_coins: number;
  unrecovered_coins: number;
}

const PURCHASE_COLUMNS =
  'transaction_id, user_id, pack_id, coins, credited_at, revoked_coins, unrecovered_coins';

export interface CoinPurchaseState {
  readonly transactionId: string;
  readonly userId: string | null;
  readonly coins: number;
  readonly creditedAt: Date | null;
  readonly revokedCoins: number;
  readonly unrecoveredCoins: number;
}

@Injectable()
export class CoinPurchaseService {
  private readonly logger = new Logger(CoinPurchaseService.name);

  constructor(
    private readonly catalog: CoinPackCatalogService,
    private readonly billing: BillingService,
    private readonly ledger: LedgerService,
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(COIN_WALLET) private readonly coins: CoinWalletPort,
    @Inject(STRIPE_GATEWAY) private readonly stripe: StripeGatewayPort,
  ) {}

  async purchase(args: {
    readonly userId: string;
    readonly request: CoinPurchaseRequest;
    readonly region?: string | undefined;
    readonly idempotencyKey?: string | undefined;
  }): Promise<CoinPurchaseResult> {
    const { userId, request, region } = args;

    // 1.
    await this.billing.assertNotFrozen(userId);
    this.billing.assertConfigured();

    // 2.
    const gate = await this.coins.eligibility(userId, { region });
    if (!gate.allowed) {
      throw gate.reason === 'age_unknown'
        ? new CoinPurchaseRejectedError(
            'age_unknown',
            'Add your date of birth to use coins and virtual goods.',
          )
        : new CoinPurchaseRejectedError('age', 'Coins and virtual goods are for adults only.');
    }

    // 3.
    const pack = await this.catalog.activeByCode(request.pack);
    if (pack === null)
      throw new CoinPurchaseRejectedError('not_found', 'That pack is not on sale.');
    const price = priceFor(pack.prices, region);
    if (price === null) {
      throw new CoinPurchaseRejectedError('not_sold_here', 'That pack is not sold where you are.');
    }

    const customerId = await this.billing.ensureCustomer(userId, region);
    let paymentMethodId: string | undefined;
    if (request.paymentMethodId != null) {
      const provider = await this.billing.providerIdFor(userId, request.paymentMethodId);
      if (provider === null) {
        throw new CoinPurchaseRejectedError('unknown_method', 'That payment method is not yours.');
      }
      paymentMethodId = provider;
    }

    // 4.
    const transaction = await this.ledger.recordPriced({
      type: COIN_PURCHASE_TRANSACTION_TYPE,
      payerId: userId,
      amount: price.amount,
      taxAmount: 0,
      currency: price.currency,
      stream: 'virtual_goods',
      surface: 'checkout',
      ...(region === undefined ? {} : { region }),
      provider: 'stripe',
      status: 'pending',
      metadata: coinPackTermsOf(pack),
    });
    await this.recordPurchase(transaction.id, pack, userId);

    // 5.
    let intent;
    try {
      intent = await this.stripe.createPaymentIntent({
        customerId,
        amount: price.amount,
        currency: price.currency,
        ...(paymentMethodId === undefined ? {} : { paymentMethodId }),
        idempotencyKey: args.idempotencyKey ?? `coins:${transaction.id}`,
        metadata: {
          jeiger_user_id: userId,
          jeiger_transaction_id: transaction.id,
          jeiger_coin_pack: pack.code,
        },
      });
    } catch (error) {
      // No intent exists, so no webhook will ever settle this row.
      await this.ledger.advance(transaction.id, 'failed');
      throw error;
    }
    await this.ledger.attachProviderRef(transaction.id, intent.id);

    let status: CoinPurchaseResult['status'] = 'pending';
    if (intent.status === 'succeeded') {
      await this.ledger.advance(transaction.id, 'succeeded');
      await this.fulfil(transaction.id);
      status = 'succeeded';
    } else if (intent.status === 'requires_action') {
      await this.ledger.advance(transaction.id, 'requires_action');
      status = 'requires_action';
    } else if (intent.status === 'canceled') {
      await this.ledger.advance(transaction.id, 'cancelled');
      status = 'cancelled';
    }

    return {
      transactionId: transaction.id,
      status,
      clientSecret: intent.clientSecret,
      pack: pricedPack(pack, price),
    };
  }

  /** P78's decider asks this first for every store consumable: a coin pack, or `null`. */
  async packForStoreProduct(store: BillingStore, productId: string): Promise<CoinPack | null> {
    return this.catalog.byStoreProduct(store, productId);
  }

  /**
   * The coins a charge bought, fixed beside it. Idempotent on the charge: a
   * store purchase redelivered finds the row it wrote.
   */
  async recordPurchase(transactionId: string, pack: CoinPack, userId: string): Promise<void> {
    await this.dataSource.query(
      `INSERT INTO coin_pack_purchases (transaction_id, user_id, pack_id, coins)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (transaction_id) DO NOTHING`,
      [transactionId, userId, pack.id, pack.coins],
    );
  }

  /**
   * Credit a paid coin purchase. Safe to call any number of times: only a
   * charge whose money arrived is credited, once (`credited_at` under the row
   * lock, and the wallet's own key behind it). A reversal recorded before the
   * credit — webhooks are not ordered — is then applied at once.
   */
  async fulfil(transactionId: string, now = new Date()): Promise<boolean> {
    const transaction = await this.ledger.findById(transactionId);
    if (transaction === null || transaction.type !== COIN_PURCHASE_TRANSACTION_TYPE) return false;
    if (!MONEY_ARRIVED.has(transaction.status)) return false;

    const credited = await this.dataSource.transaction(async (manager) => {
      const row = await lockPurchase(manager, transactionId);
      if (row === null) {
        this.logger.error(
          `coin transaction ${transactionId} has no purchase row; nothing credited`,
        );
        return false;
      }
      if (row.credited_at !== null || row.user_id === null) return false;
      await this.coins.credit({
        userId: row.user_id,
        reason: 'purchase',
        amount: row.coins,
        reference: transactionId,
        idempotencyKey: `coin-pack:${transactionId}`,
        at: now,
      });
      await manager.query(
        `UPDATE coin_pack_purchases SET credited_at = $2, updated_at = now() WHERE transaction_id = $1`,
        [transactionId, now],
      );
      return true;
    });
    if (credited && transaction.status !== 'succeeded') await this.reconcile(transactionId, now);
    return credited;
  }

  /**
   * After any reversal through Stripe — the finance console's refund, a
   * dispute decided — take back what the reversed money paid for. A no-op for
   * every charge that is not a coin purchase, and while one is `disputed`.
   */
  async reconcile(transactionId: string, now = new Date()): Promise<number> {
    const transaction = await this.ledger.findById(transactionId);
    if (transaction === null || transaction.type !== COIN_PURCHASE_TRANSACTION_TYPE) return 0;
    if (transaction.status === 'disputed') return 0;
    return this.takeBackTo(
      transactionId,
      (row) =>
        coinsToTakeBack({
          coins: row.coins,
          amount: transaction.amount,
          reversedAmount: transaction.refundedAmount,
        }),
      now,
    );
  }

  /**
   * A store refunded or revoked the purchase: the whole pack. The store is
   * the authority, and a sandbox charge's zero amount has nothing for
   * {@link reconcile}'s share to divide.
   */
  async revokeAll(transactionId: string, now = new Date()): Promise<number> {
    return this.takeBackTo(transactionId, (row) => row.coins, now);
  }

  async stateOf(transactionId: string): Promise<CoinPurchaseState | null> {
    const rows = await this.dataSource.query<PurchaseRecord[]>(
      `SELECT ${PURCHASE_COLUMNS} FROM coin_pack_purchases WHERE transaction_id = $1`,
      [transactionId],
    );
    const row = rows[0];
    return row === undefined
      ? null
      : {
          transactionId: row.transaction_id,
          userId: row.user_id,
          coins: row.coins,
          creditedAt: row.credited_at,
          revokedCoins: row.revoked_coins,
          unrecoveredCoins: row.unrecovered_coins,
        };
  }

  /* ---------------------------------------------------------------- private */

  /** Settle the purchase to `target` coins taken back, under its row lock. Returns what this call took. */
  private async takeBackTo(
    transactionId: string,
    target: (row: PurchaseRecord) => number,
    now: Date,
  ): Promise<number> {
    return this.dataSource.transaction(async (manager) => {
      const row = await lockPurchase(manager, transactionId);
      // Nothing credited, nothing to take; an erased account has no coins left.
      if (row === null || row.credited_at === null || row.user_id === null) return 0;
      const settled = row.revoked_coins + row.unrecovered_coins;
      const owed = Math.min(target(row), row.coins) - settled;
      if (owed <= 0) return 0;

      const { taken } = await this.coins.takeBack({
        userId: row.user_id,
        amount: owed,
        reference: transactionId,
        // Keyed by what was settled before: a retry of this step replays it,
        // and a later, larger reversal is a new step.
        idempotencyKey: `coin-pack:${transactionId}:revoke:${settled}`,
        at: now,
      });
      const short = owed - taken;
      await manager.query(
        `UPDATE coin_pack_purchases
            SET revoked_coins = revoked_coins + $2,
                unrecovered_coins = unrecovered_coins + $3,
                updated_at = now()
          WHERE transaction_id = $1`,
        [transactionId, taken, short],
      );
      if (short > 0) {
        this.logger.warn(
          `coin purchase ${transactionId}: ${short} of ${owed} coin(s) owed back were already spent`,
        );
      }
      return taken;
    });
  }
}

/** The terms a coin charge carries in its ledger metadata — what was sold, in words a report reads. */
export function coinPackTermsOf(pack: CoinPack): Record<string, string> {
  return { coin_pack_id: pack.id, coin_pack: pack.code, coins: String(pack.coins) };
}

async function lockPurchase(
  manager: EntityManager,
  transactionId: string,
): Promise<PurchaseRecord | null> {
  const rows = await manager.query<PurchaseRecord[]>(
    `SELECT ${PURCHASE_COLUMNS} FROM coin_pack_purchases WHERE transaction_id = $1 FOR UPDATE`,
    [transactionId],
  );
  return rows[0] ?? null;
}
