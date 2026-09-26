/**
 * The consumables wallet (P68 · `PAY-2`; feature map §28, §29; ADR-076).
 *
 * Every mutation is one transaction under the wallet lock, in one order:
 *
 * 1. **settle** — every lot whose `expires_at` has passed with credit left
 *    gets an `expire` row and goes to zero. Lazy expiry is the correctness
 *    half: a spend can never take an expired credit, whatever the sweep did.
 *    The `wallet-sweep` job does the same for wallets nobody touches, so the
 *    ledger agrees with the clock (the ADR-021 argument: the scheduler is
 *    bookkeeping, not correctness).
 * 2. **grant** — for each kind whose `can()` answer carried a finite weekly
 *    limit, one lot of that limit expiring at the period end, keyed
 *    `walletGrantKey(user, kind, resetsAt)`; the unique key makes a second
 *    grant for the same period a no-op, which is what makes "weekly credit
 *    grants from entitlements" a row that appears at the first touch of a
 *    week rather than a job that must reach every account on Monday.
 * 3. the operation itself — spend, release, credit a purchase.
 *
 * `can()` is asked *before* the transaction: it reads Redis and the matrix
 * cache, and nothing that needs a connection runs while the lock is held (P60).
 */

import { Injectable, Logger } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import {
  availableCredits,
  CONSUMABLE_FEATURE_KEYS,
  CONSUMABLE_KINDS,
  lotsDueToExpire,
  spendOrder,
  walletGrantKey,
  type ConsumableKind,
  type WalletAllowance,
  type WalletLedgerEntryView,
  type WalletView,
} from '@jeiger/contracts';

import { EntitlementResolver } from '../../entitlement/can/entitlement-resolver.service.js';
import type { EntitlementContext } from '../../entitlement/can/entitlement-context.js';
import {
  WalletRefusedError,
  type WalletPort,
  type WalletReceipt,
  type WalletSpendRequest,
} from './wallet.port.js';
import { boostOf } from './consumable-catalog.service.js';
import { WalletStore, type StoredLot } from './wallet.store.js';

/** The ledger rows a wallet view carries. */
const VIEW_LEDGER_ROWS = 20;

/** `can()`'s answer for one kind, as the wallet reads it. */
export type AllowanceAnswer =
  | { readonly blocked: false; readonly allowance: WalletAllowance }
  | { readonly blocked: true; readonly reason: 'flag' | 'geo' | 'mode' | 'role' };

/** A purchase to credit — the fulfiller's input. */
export interface PurchaseCredit {
  readonly userId: string;
  readonly kind: ConsumableKind;
  readonly quantity: number;
  readonly expiresAt: Date | null;
  readonly transactionId: string;
  readonly skuId: string;
}

@Injectable()
export class WalletService implements WalletPort {
  private readonly logger = new Logger(WalletService.name);

  constructor(
    private readonly store: WalletStore,
    private readonly resolver: EntitlementResolver,
  ) {}

  async spend(request: WalletSpendRequest, now = new Date()): Promise<WalletReceipt> {
    const answer = await this.allowanceOf(request.entitlement, request.kind);
    if (answer.blocked) {
      throw new WalletRefusedError({ kind: 'denied', reason: answer.reason });
    }
    const { allowance } = answer;
    if (allowance.unlimited) {
      return {
        userId: request.userId,
        kind: request.kind,
        from: 'unlimited',
        available: null,
        lotId: null,
        boost: null,
        idempotencyKey: request.idempotencyKey,
      };
    }

    // A refusal decided after the settlement is returned and raised outside
    // the transaction: thrown inside, it would roll back the `expire` rows the
    // settlement just wrote (the P58/P67 rule).
    const outcome = await this.store.transaction(
      async (manager): Promise<WalletReceipt | 'insufficient'> => {
        await this.store.lock(manager, request.userId);

        const replay = await this.store.ledgerByKey(manager, request.idempotencyKey);
        if (replay !== null) {
          const source = (await this.store.lotSource(manager, replay.lotId)) ?? 'purchase';
          const lots = await this.store.lotsWithCredit(manager, request.userId, request.kind);
          return {
            userId: request.userId,
            kind: request.kind,
            from: source,
            available: availableCredits(lots, now),
            lotId: replay.lotId,
            boost: boostOf(await this.store.boostOfLot(manager, replay.lotId)),
            idempotencyKey: request.idempotencyKey,
          };
        }

        await this.settle(manager, request.userId, now);
        await this.grant(manager, request.userId, request.kind, allowance, now);

        const lots = await this.store.lotsWithCredit(manager, request.userId, request.kind);
        const lot = spendOrder(lots, now)[0];
        if (lot === undefined) return 'insufficient';

        await this.store.moveLot(manager, lot.id, -1);
        const balanceAfter = await this.store.moveBalance(
          manager,
          request.userId,
          request.kind,
          -1,
          now,
        );
        await this.store.appendLedger(manager, {
          userId: request.userId,
          kind: request.kind,
          lotId: lot.id,
          reason: 'spend',
          delta: -1,
          balanceAfter,
          reference: request.reference,
          idempotencyKey: request.idempotencyKey,
          at: now,
        });

        return {
          userId: request.userId,
          kind: request.kind,
          from: lot.source,
          available: availableCredits(lots, now) - 1,
          lotId: lot.id,
          boost: boostOf(await this.store.boostOfLot(manager, lot.id)),
          idempotencyKey: request.idempotencyKey,
        };
      },
    );
    if (outcome === 'insufficient') {
      throw new WalletRefusedError({ kind: 'insufficient', resetsAt: allowance.resetsAt });
    }
    return outcome;
  }

  async release(receipt: WalletReceipt | null, now = new Date()): Promise<void> {
    if (receipt === null || receipt.lotId === null) return;
    const lotId = receipt.lotId;
    const releaseKey = `${receipt.idempotencyKey}:release`;
    try {
      await this.store.transaction(async (manager) => {
        await this.store.lock(manager, receipt.userId);
        // A second release of one receipt is a no-op, so a caller that
        // releases on two failure paths cannot manufacture a credit.
        if ((await this.store.ledgerByKey(manager, releaseKey)) !== null) return;
        const spent = await this.store.ledgerByKey(manager, receipt.idempotencyKey);
        if (spent === null || spent.reason !== 'spend') return;

        await this.store.moveLot(manager, lotId, 1);
        const balanceAfter = await this.store.moveBalance(
          manager,
          receipt.userId,
          receipt.kind,
          1,
          now,
        );
        await this.store.appendLedger(manager, {
          userId: receipt.userId,
          kind: receipt.kind,
          lotId,
          reason: 'release',
          delta: 1,
          balanceAfter,
          reference: spent.reference,
          idempotencyKey: releaseKey,
          at: now,
        });
        // A lot that expired between the spend and this release is settled
        // again at once, so a release can never revive an expired credit.
        await this.settle(manager, receipt.userId, now);
      });
    } catch (error) {
      this.logger.error(
        `could not release a ${receipt.kind} credit for ${receipt.userId}; it stays spent: ${messageOf(error)}`,
      );
    }
  }

  async view(
    userId: string,
    entitlement: EntitlementContext,
    now = new Date(),
  ): Promise<WalletView> {
    const answers = new Map<ConsumableKind, AllowanceAnswer>();
    for (const kind of CONSUMABLE_KINDS) {
      // oxlint-disable-next-line no-await-in-loop -- three keys, sharing the resolver's warm cache
      answers.set(kind, await this.allowanceOf(entitlement, kind));
    }

    const lots = await this.store.transaction(async (manager) => {
      await this.store.lock(manager, userId);
      await this.settle(manager, userId, now);
      for (const [kind, answer] of answers) {
        // oxlint-disable-next-line no-await-in-loop -- one lock, one transaction
        if (!answer.blocked) await this.grant(manager, userId, kind, answer.allowance, now);
      }
      return this.store.lotsWithCredit(manager, userId);
    });
    const ledger = await this.store.recentLedger(userId, VIEW_LEDGER_ROWS);

    return {
      kinds: CONSUMABLE_KINDS.map((kind) => {
        const answer = answers.get(kind);
        const ofKind = lots.filter((lot) => lot.kind === kind);
        return {
          kind,
          available: availableCredits(ofKind, now),
          allowance:
            answer === undefined || answer.blocked
              ? { granted: false, unlimited: false, limit: null, resetsAt: null }
              : answer.allowance,
          lots: spendOrder(ofKind, now).map((lot) => ({
            id: lot.id,
            source: lot.source,
            quantity: lot.quantity,
            remaining: lot.remaining,
            expiresAt: lot.expiresAt,
            createdAt: lot.createdAt,
          })),
        };
      }),
      ledger: ledger.map((row): WalletLedgerEntryView => ({
        id: row.id,
        kind: row.kind,
        reason: row.reason,
        delta: row.delta,
        balanceAfter: row.balanceAfter,
        reference: row.reference,
        createdAt: row.createdAt.toISOString(),
      })),
    };
  }

  /**
   * Credit a paid purchase. `false` when this transaction was already
   * credited — a redelivered webhook — so the caller logs rather than
   * doubles. Idempotent on `transaction_id`, which is unique on the lot.
   */
  async creditPurchase(credit: PurchaseCredit, now = new Date()): Promise<boolean> {
    return this.store.transaction(async (manager) => {
      await this.store.lock(manager, credit.userId);
      await this.settle(manager, credit.userId, now);
      const lotId = await this.store.insertLot(manager, {
        userId: credit.userId,
        kind: credit.kind,
        source: 'purchase',
        quantity: credit.quantity,
        expiresAt: credit.expiresAt,
        transactionId: credit.transactionId,
        skuId: credit.skuId,
        at: now,
      });
      if (lotId === null) return false;
      const balanceAfter = await this.store.moveBalance(
        manager,
        credit.userId,
        credit.kind,
        credit.quantity,
        now,
      );
      await this.store.appendLedger(manager, {
        userId: credit.userId,
        kind: credit.kind,
        lotId,
        reason: 'purchase',
        delta: credit.quantity,
        balanceAfter,
        reference: `transaction:${credit.transactionId}`,
        idempotencyKey: `purchase:${credit.transactionId}`,
        at: now,
      });
      return true;
    });
  }

  /**
   * Take back what is left of a refunded purchase (P78: a store refund or
   * revocation; ADR-086 §5). Never more than is left — credits already spent
   * stay spent, because a refund cannot un-send a SuperSwipe — and idempotent
   * on the transaction (`revoke:<id>`), so a redelivered refund revokes once.
   * Answers the credits removed.
   */
  async revokePurchase(transactionId: string, now = new Date()): Promise<number> {
    return this.store.transaction(async (manager) => {
      const probe = await this.store.lotByTransaction(manager, transactionId);
      if (probe?.userId == null) return 0;
      await this.store.lock(manager, probe.userId);
      const key = `revoke:${transactionId}`;
      if ((await this.store.ledgerByKey(manager, key)) !== null) return 0;
      await this.settle(manager, probe.userId, now);

      // Re-read under the lock: a spend or an expiry may have moved it.
      const lot = await this.store.lotByTransaction(manager, transactionId);
      if (lot === null || lot.userId === null || lot.remaining === 0) return 0;
      const taken = lot.remaining;
      await this.store.moveLot(manager, lot.id, -taken);
      const balanceAfter = await this.store.moveBalance(manager, lot.userId, lot.kind, -taken, now);
      await this.store.appendLedger(manager, {
        userId: lot.userId,
        kind: lot.kind,
        lotId: lot.id,
        reason: 'revoke',
        delta: -taken,
        balanceAfter,
        reference: `transaction:${transactionId}`,
        idempotencyKey: key,
        at: now,
      });
      return taken;
    });
  }

  /** The sweep: settle expiry for up to `limit` wallets that have something due. */
  async settleDue(now: Date, limit: number): Promise<number> {
    const due = await this.store.walletsDue(now, limit);
    for (const userId of due) {
      // oxlint-disable-next-line no-await-in-loop -- one wallet lock at a time
      await this.store.transaction(async (manager) => {
        await this.store.lock(manager, userId);
        await this.settle(manager, userId, now);
      });
    }
    return due.length;
  }

  /** `can()` for one kind, peeked, read the way the wallet needs it. */
  async allowanceOf(context: EntitlementContext, kind: ConsumableKind): Promise<AllowanceAnswer> {
    const decision = await this.resolver.can(context, CONSUMABLE_FEATURE_KEYS[kind], {
      consume: false,
    });
    if (decision.allowed) {
      const limit = decision.entitlement?.limit ?? null;
      return {
        blocked: false,
        allowance: {
          granted: true,
          unlimited: limit === null,
          limit,
          resetsAt: limit === null ? null : (decision.entitlement?.resetsAt ?? null),
        },
      };
    }
    if (decision.reason === 'plan' || decision.reason === 'quota') {
      return {
        blocked: false,
        allowance: { granted: false, unlimited: false, limit: null, resetsAt: null },
      };
    }
    return { blocked: true, reason: decision.reason };
  }

  /* ---------------------------------------------------------------- private */

  /** Expire every lot past its expiry with credit left. Under the lock. */
  private async settle(manager: EntityManager, userId: string, now: Date): Promise<void> {
    const due = lotsDueToExpire(await this.store.lotsWithCredit(manager, userId), now);
    for (const lot of due as StoredLot[]) {
      // oxlint-disable-next-line no-await-in-loop -- each row's balance_after depends on the last
      await this.store.moveLot(manager, lot.id, -lot.remaining);
      // oxlint-disable-next-line no-await-in-loop
      const balanceAfter = await this.store.moveBalance(
        manager,
        userId,
        lot.kind,
        -lot.remaining,
        now,
      );
      // oxlint-disable-next-line no-await-in-loop
      await this.store.appendLedger(manager, {
        userId,
        kind: lot.kind,
        lotId: lot.id,
        reason: 'expire',
        delta: -lot.remaining,
        balanceAfter,
        reference: null,
        idempotencyKey: null,
        at: now,
      });
    }
  }

  /** This period's weekly allowance, once. Under the lock. */
  private async grant(
    manager: EntityManager,
    userId: string,
    kind: ConsumableKind,
    allowance: WalletAllowance,
    now: Date,
  ): Promise<void> {
    if (!allowance.granted || allowance.unlimited) return;
    const limit = allowance.limit ?? 0;
    if (limit <= 0) return;
    if (allowance.resetsAt === null) {
      // A finite quota grant always has a period end; one without is a matrix
      // cell whose kind is not `quota`, and granting it with no expiry would
      // hand out credits that never reset.
      this.logger.warn(`${kind} for ${userId} has a limit and no period end; nothing granted`);
      return;
    }
    const resetsAt = new Date(allowance.resetsAt);
    if (resetsAt.getTime() <= now.getTime()) return;

    const lotId = await this.store.insertLot(manager, {
      userId,
      kind,
      source: 'grant',
      quantity: limit,
      expiresAt: resetsAt,
      grantKey: walletGrantKey(userId, kind, allowance.resetsAt),
      at: now,
    });
    if (lotId === null) return;
    const balanceAfter = await this.store.moveBalance(manager, userId, kind, limit, now);
    await this.store.appendLedger(manager, {
      userId,
      kind,
      lotId,
      reason: 'grant',
      delta: limit,
      balanceAfter,
      reference: `period:${allowance.resetsAt}`,
      idempotencyKey: null,
      at: now,
    });
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
