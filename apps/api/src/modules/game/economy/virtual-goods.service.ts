/**
 * The RPS virtual-goods economy (P102a · `RPS-8`; PDD §9.4; ADR-146).
 *
 * The service locks, re-reads, asks a `@jeiger/contracts` rule, writes — P58's
 * shape. What makes it non-gambling is listed in `virtual-goods.ts`'s header;
 * what this file adds is where each rule is asked:
 *
 * - **The compliance guard** on every administrator write *and* on every
 *   purchase and gift, so a row edited by hand is refused at the till too.
 * - **The age gate** (`virtual_goods.min_age_years`, never under 18; an unknown
 *   age refuses) on every purchase, gift (both people), equip and earning.
 *   It is a hard check here rather than an `eligibility_rules` row, because
 *   that table ships empty and an operator's omission must not sell coins to a
 *   minor (PRD §12.1 #6).
 * - **The flag** (`virtual_goods`) by `@Requires('rps.cosmetics')` on the
 *   routes, and asked here where there is no route: earning, the recipient of
 *   a gift and the room's read. Off, every seat shows the defaults.
 * - **No transfer**: the only write that touches a second account is
 *   `gift`, which spends the sender's coins and inserts the recipient's item.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  DEFAULT_ARENA_THEME_SKU,
  DEFAULT_SEAT_COSMETICS,
  EQUIP_SLOTS,
  VIRTUAL_GOOD_ASSET_SCHEMAS,
  VIRTUAL_GOODS_MIN_AGE_FLOOR,
  COIN_REASON_SIGN,
  earnAmount,
  earnsFromGame,
  pickDrop,
  virtualGoodCatalogueViolations,
  virtualGoodComplianceViolations,
  type AdminVirtualGoodCreate,
  type AdminVirtualGoodUpdate,
  type CoinLedgerPage,
  type CoinLedgerReason,
  type EquipSlot,
  type Equipped,
  type MeVirtualGoods,
  type RpsSeatCosmetics,
  type VirtualGood,
  type VirtualGoodAcquisition,
  type VirtualGoodComplianceViolation,
  type VirtualGoodEquipRequest,
  type VirtualGoodsEligibility,
  type VirtualGoodsRefusal,
} from '@jeiger/contracts';
import { createHash } from 'node:crypto';
import type { EntityManager } from 'typeorm';

import { ConfigStore } from '../../config/config-store.service.js';
import { ConfigValueUnavailableError } from '../../config/config-store.types.js';
import { FlagsService } from '../../flags/flags.service.js';
import { ProfileAgeService } from '../../profile/age/profile-age.service.js';
import { SOCIAL_GRAPH, type SocialGraph } from '../../social/blocks/social-graph.port.js';
import type { CoinCredit, CoinTakeBack, CoinWalletPort } from './coin-wallet.port.js';
import {
  VirtualGoodsStore,
  type StoredCoinRow,
  type VirtualGoodWrite,
} from './virtual-goods.store.js';

export class VirtualGoodsRefusedError extends Error {
  constructor(
    readonly reason: VirtualGoodsRefusal,
    message: string,
    readonly violations: readonly VirtualGoodComplianceViolation[] = [],
  ) {
    super(message);
    this.name = 'VirtualGoodsRefusedError';
  }
}

/** Where the caller is, for the region-scoped age floor. */
export interface EconomyContext {
  readonly region?: string | undefined;
  readonly now?: Date | undefined;
}

const LEDGER_PAGE_MAX = 100;
/**
 * A drop's roll, derived from the game and the player rather than drawn: a
 * redelivered `rps.result` (the bus is at-least-once) must land on the same
 * item — already owned by then, so nothing — instead of rolling again. Both
 * ids are server-minted, so nobody can choose a roll. 48 bits, in [0, 1).
 */
export function dropRollOf(gameId: string, userId: string): number {
  const digest = createHash('sha256').update(`virtual_goods:drop:${gameId}:${userId}`).digest();
  return digest.readUIntBE(0, 6) / 2 ** 48;
}

const startOfUtcDay = (now: Date): Date =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

@Injectable()
export class VirtualGoodsService implements CoinWalletPort {
  private readonly logger = new Logger(VirtualGoodsService.name);

  constructor(
    private readonly store: VirtualGoodsStore,
    private readonly config: ConfigStore,
    private readonly flags: FlagsService,
    private readonly ages: ProfileAgeService,
    @Optional() @Inject(SOCIAL_GRAPH) private readonly graph?: SocialGraph,
  ) {}

  /* ----------------------------- eligibility ---------------------------- */

  /** The age gate. An unknown age is refused (`age_unknown`), never assumed. */
  async eligibility(
    userId: string,
    context: EconomyContext = {},
  ): Promise<VirtualGoodsEligibility> {
    const now = context.now ?? new Date();
    const [minimum, age] = await Promise.all([
      this.config.get('virtual_goods.min_age_years', { region: context.region }),
      this.ages.ageYearsOf(userId, now),
    ]);
    // The schema says ≥ 18; this says it again for a row a schema change let through.
    const floor = Math.max(minimum, VIRTUAL_GOODS_MIN_AGE_FLOOR);
    if (age === undefined) return { allowed: false, reason: 'age_unknown' };
    return age >= floor ? { allowed: true, reason: null } : { allowed: false, reason: 'age' };
  }

  private async requireEligible(userId: string, context: EconomyContext): Promise<void> {
    const decision = await this.eligibility(userId, context);
    if (!decision.allowed && decision.reason !== null) {
      throw new VirtualGoodsRefusedError(
        decision.reason,
        decision.reason === 'age'
          ? 'Coins and virtual goods are for adults only.'
          : 'Add your date of birth to use coins and virtual goods.',
      );
    }
  }

  /** The guard at the till: a row an administrator could not have saved is not sold. */
  private requireCompliant(item: VirtualGood): void {
    const violations = virtualGoodComplianceViolations(item);
    if (violations.length > 0) {
      this.logger.error(`virtual good ${item.sku} fails the compliance guard and was not sold`);
      throw new VirtualGoodsRefusedError('compliance', 'This item is not available.', violations);
    }
  }

  /* -------------------------------- reads ------------------------------- */

  async view(userId: string, context: EconomyContext = {}): Promise<MeVirtualGoods> {
    const [eligibility, balance, catalogue, inventory, equips] = await Promise.all([
      this.eligibility(userId, context),
      this.store.balanceOf(userId),
      this.store.items({ activeOnly: true }),
      this.store.inventoryOf(userId),
      this.store.equipsOf([userId]),
    ]);
    const equipped = Object.fromEntries(EQUIP_SLOTS.map((slot) => [slot, null])) as Record<
      EquipSlot,
      string | null
    >;
    for (const row of equips) equipped[row.slot] = row.itemId;
    const cosmetics = eligibility.allowed
      ? ((await this.cosmeticsOf([userId], { assumeOn: true })).get(userId) ??
        DEFAULT_SEAT_COSMETICS)
      : DEFAULT_SEAT_COSMETICS;
    return {
      eligibility,
      coins: { balance },
      catalogue,
      owned: inventory.map((row) => row.itemId),
      equipped: equipped as Equipped,
      cosmetics,
    };
  }

  async ledger(userId: string, before: string | null, limit: number): Promise<CoinLedgerPage> {
    const size = Math.min(Math.max(1, limit), LEDGER_PAGE_MAX);
    const [balance, rows] = await Promise.all([
      this.store.balanceOf(userId),
      this.store.ledgerPage(userId, before, size + 1),
    ]);
    const page = rows.slice(0, size);
    return {
      balance,
      rows: page.map((row) => ({
        id: row.id,
        reason: row.reason,
        delta: row.delta,
        balanceAfter: row.balanceAfter,
        reference: row.reference,
        createdAt: row.createdAt.toISOString(),
      })),
      next: rows.length > size ? (page.at(-1)?.id ?? null) : null,
    };
  }

  /**
   * What each seat shows and may send, for the room (read at join). The
   * defaults for an account the flag is off for, or that fails the age gate —
   * an under-age player's equipped items are not drawn to anybody.
   */
  async cosmeticsOf(
    userIds: readonly string[],
    options: { readonly assumeOn?: boolean; readonly now?: Date } = {},
  ): Promise<Map<string, RpsSeatCosmetics>> {
    const result = new Map<string, RpsSeatCosmetics>(
      userIds.map((userId) => [userId, DEFAULT_SEAT_COSMETICS]),
    );
    const live =
      options.assumeOn === true ? [...userIds] : await this.participating(userIds, options.now);
    if (live.length === 0) return result;

    const [equips, ownedEmotes, defaults] = await Promise.all([
      this.store.equipsOf(live),
      this.store.ownedEmotesOf(live),
      this.store.items({ activeOnly: true }),
    ]);
    const byId = new Map<string, VirtualGood>();
    const equippedItems = await Promise.all(
      [...new Set(equips.map((row) => row.itemId))].map((id) => this.store.itemById(id)),
    );
    for (const item of equippedItems) if (item !== null) byId.set(item.id, item);
    const defaultEmotes = defaults
      .filter((item) => item.kind === 'emote' && item.defaultOwned)
      .map((item) => item.sku);

    for (const userId of live) {
      const mine = equips.filter((row) => row.userId === userId);
      const skuIn = (slot: EquipSlot): VirtualGood | undefined => {
        const row = mine.find((entry) => entry.slot === slot);
        return row === undefined ? undefined : byId.get(row.itemId);
      };
      const animation = skuIn('animation');
      const animationAssets =
        animation === undefined
          ? undefined
          : VIRTUAL_GOOD_ASSET_SCHEMAS.animation.safeParse(animation.assets).data;
      result.set(userId, {
        arenaSkin: skuIn('arena_theme')?.sku ?? DEFAULT_ARENA_THEME_SKU,
        skin: skuIn('skin')?.sku ?? null,
        victoryAnimation: animationAssets?.animation ?? null,
        badge: skuIn('badge')?.sku ?? null,
        emotes: [...new Set([...defaultEmotes, ...(ownedEmotes.get(userId) ?? [])])].toSorted(),
      });
    }
    return result;
  }

  /**
   * The accounts the economy is on for: the flag, then the age gate. Either
   * failing to answer counts as off — a seat shows the defaults rather than
   * an under-age player's purchases.
   */
  private async participating(userIds: readonly string[], now?: Date): Promise<string[]> {
    const decisions = await Promise.all(
      userIds.map(async (userId) => {
        const on = await this.flags.isOn('virtual_goods', { userId }).catch(() => false);
        if (!on) return false;
        return (await this.eligibility(userId, { now }).catch(() => ({ allowed: false }))).allowed;
      }),
    );
    return userIds.filter((_, index) => decisions[index] === true);
  }

  /* -------------------------------- coins ------------------------------- */

  /**
   * One coin movement under the account's lock. A key already used answers the
   * row it wrote; a debit that would overdraw is refused.
   */
  private async move(
    manager: EntityManager,
    input: {
      readonly userId: string;
      readonly reason: CoinLedgerReason;
      readonly amount: number;
      readonly reference: string | null;
      readonly idempotencyKey: string | null;
      readonly at: Date;
    },
  ): Promise<{ readonly row: StoredCoinRow; readonly replayed: boolean }> {
    if (input.idempotencyKey !== null) {
      const existing = await this.store.coinRowByKey(manager, input.idempotencyKey);
      if (existing !== null) return { row: existing, replayed: true };
    }
    if (!Number.isInteger(input.amount) || input.amount <= 0) {
      throw new RangeError(`a coin movement is a positive whole number, not ${input.amount}`);
    }
    const balance = await this.store.balanceOf(input.userId, manager);
    const delta = COIN_REASON_SIGN[input.reason] * input.amount;
    if (balance + delta < 0) {
      throw new VirtualGoodsRefusedError('insufficient_coins', 'Not enough coins.');
    }
    const row = await this.store.appendCoins(manager, {
      userId: input.userId,
      reason: input.reason,
      delta,
      balanceAfter: balance + delta,
      reference: input.reference,
      idempotencyKey: input.idempotencyKey,
      at: input.at,
    });
    return { row, replayed: false };
  }

  /** `COIN_WALLET`: P102b's money purchases and their reversals. Never a transfer. */
  async credit(
    credit: CoinCredit,
  ): Promise<{ readonly balance: number; readonly replayed: boolean }> {
    const at = credit.at ?? new Date();
    return this.store.transaction(async (manager) => {
      await this.store.lock(manager, credit.userId);
      const { row, replayed } = await this.move(manager, {
        userId: credit.userId,
        reason: credit.reason,
        amount: credit.amount,
        reference: credit.reference,
        idempotencyKey: credit.idempotencyKey,
        at,
      });
      return {
        balance: replayed ? await this.store.balanceOf(credit.userId, manager) : row.balanceAfter,
        replayed,
      };
    });
  }

  async balanceOf(userId: string): Promise<number> {
    return this.store.balanceOf(userId);
  }

  /** `COIN_WALLET` (P102b): a reversal takes what is left, never more than the balance. */
  async takeBack(
    request: CoinTakeBack,
  ): Promise<{ readonly taken: number; readonly balance: number; readonly replayed: boolean }> {
    if (!Number.isInteger(request.amount) || request.amount <= 0) {
      throw new RangeError(`a coin take-back is a positive whole number, not ${request.amount}`);
    }
    const at = request.at ?? new Date();
    return this.store.transaction(async (manager) => {
      await this.store.lock(manager, request.userId);
      const existing = await this.store.coinRowByKey(manager, request.idempotencyKey);
      if (existing !== null) {
        return {
          taken: -existing.delta,
          balance: await this.store.balanceOf(request.userId, manager),
          replayed: true,
        };
      }
      const balance = await this.store.balanceOf(request.userId, manager);
      const taken = Math.min(request.amount, balance);
      if (taken === 0) return { taken: 0, balance, replayed: false };
      const { row } = await this.move(manager, {
        userId: request.userId,
        reason: 'revoke',
        amount: taken,
        reference: request.reference,
        idempotencyKey: request.idempotencyKey,
        at,
      });
      return { taken, balance: row.balanceAfter, replayed: false };
    });
  }

  /* ------------------------------- buying ------------------------------- */

  async purchase(input: {
    readonly userId: string;
    readonly itemId: string;
    readonly idempotencyKey: string;
    readonly context?: EconomyContext;
  }): Promise<VirtualGoodAcquisition> {
    const context = input.context ?? {};
    await this.requireEligible(input.userId, context);
    return this.acquire({
      payerId: input.userId,
      ownerId: input.userId,
      itemId: input.itemId,
      idempotencyKey: `vg:buy:${input.userId}:${input.idempotencyKey}`,
      at: context.now ?? new Date(),
    });
  }

  /**
   * The one thing that reaches another person: an item the sender buys for the
   * recipient. A recipient who is under age, unknown, out of the flag, blocked
   * either way, or already owns it is one answer — `recipient_ineligible` or
   * `already_owned` — so a sender learns nothing about why.
   */
  async gift(input: {
    readonly senderId: string;
    readonly recipientUserId: string;
    readonly itemId: string;
    readonly idempotencyKey: string;
    readonly context?: EconomyContext;
  }): Promise<VirtualGoodAcquisition> {
    const context = input.context ?? {};
    if (input.senderId === input.recipientUserId) {
      throw new VirtualGoodsRefusedError('self_gift', 'Buy it for yourself instead.');
    }
    await this.requireEligible(input.senderId, context);
    const [recipientOn, recipient, blocked] = await Promise.all([
      this.flags.isOn('virtual_goods', { userId: input.recipientUserId }).catch(() => false),
      // The recipient's region is not the sender's; the floor is never below 18 either way.
      this.eligibility(input.recipientUserId, { now: context.now }),
      this.isBlocked(input.senderId, input.recipientUserId),
    ]);
    if (!recipientOn || !recipient.allowed || blocked) {
      throw new VirtualGoodsRefusedError(
        'recipient_ineligible',
        'This person cannot receive gifts.',
      );
    }
    return this.acquire({
      payerId: input.senderId,
      ownerId: input.recipientUserId,
      itemId: input.itemId,
      idempotencyKey: `vg:gift:${input.senderId}:${input.idempotencyKey}`,
      at: context.now ?? new Date(),
    });
  }

  /** Fails closed: a graph that cannot answer refuses the gift. */
  private async isBlocked(a: string, b: string): Promise<boolean> {
    if (this.graph === undefined) return false;
    try {
      return await this.graph.isBlockedEitherWay(a, b);
    } catch {
      return true;
    }
  }

  /** Spend the payer's coins and give the owner the item, in one transaction under the payer's lock. */
  private async acquire(input: {
    readonly payerId: string;
    readonly ownerId: string;
    readonly itemId: string;
    readonly idempotencyKey: string;
    readonly at: Date;
  }): Promise<VirtualGoodAcquisition> {
    return this.store.transaction(async (manager) => {
      await this.store.lock(manager, input.payerId);

      const replay = await this.store.coinRowByKey(manager, input.idempotencyKey);
      if (replay !== null) {
        return {
          itemId: input.itemId,
          ownerId: input.ownerId,
          source: input.payerId === input.ownerId ? 'purchase' : 'gift',
          coinsSpent: -replay.delta,
          balance: await this.store.balanceOf(input.payerId, manager),
        };
      }

      const item = await this.store.itemById(input.itemId, manager);
      if (item === null) throw new VirtualGoodsRefusedError('unknown_item', 'No such item.');
      if (item.defaultOwned) {
        throw new VirtualGoodsRefusedError('already_owned', 'Everyone already has this one.');
      }
      if (!item.active || item.priceCoins === null) {
        throw new VirtualGoodsRefusedError('not_for_sale', 'This item is not for sale.');
      }
      this.requireCompliant(item);
      if (await this.store.owns(manager, input.ownerId, item.id)) {
        throw new VirtualGoodsRefusedError('already_owned', 'Already owned.');
      }

      const gift = input.payerId !== input.ownerId;
      const { row } = await this.move(manager, {
        userId: input.payerId,
        reason: 'spend',
        amount: item.priceCoins,
        reference: `virtual_good:${item.sku}${gift ? ':gift' : ''}`,
        idempotencyKey: input.idempotencyKey,
        at: input.at,
      });
      const added = await this.store.addToInventory(manager, {
        userId: input.ownerId,
        itemId: item.id,
        source: gift ? 'gift' : 'purchase',
        coinLedgerId: row.id,
        giftedBy: gift ? input.payerId : null,
        at: input.at,
      });
      // Owned since the check above (the recipient's own purchase): undo the spend.
      if (!added) throw new VirtualGoodsRefusedError('already_owned', 'Already owned.');
      return {
        itemId: item.id,
        ownerId: input.ownerId,
        source: gift ? 'gift' : 'purchase',
        coinsSpent: item.priceCoins,
        balance: row.balanceAfter,
      };
    });
  }

  /* ------------------------------- equipping ---------------------------- */

  async equip(input: {
    readonly userId: string;
    readonly request: VirtualGoodEquipRequest;
    readonly context?: EconomyContext;
  }): Promise<MeVirtualGoods> {
    const context = input.context ?? {};
    await this.requireEligible(input.userId, context);
    const at = context.now ?? new Date();
    await this.store.transaction(async (manager) => {
      await this.store.lock(manager, input.userId);
      // One transaction's connection: the statements run one after another by nature.
      /* oxlint-disable no-await-in-loop */
      for (const slot of EQUIP_SLOTS) {
        if (!(slot in input.request)) continue;
        const itemId = input.request[slot];
        if (itemId === null || itemId === undefined) {
          await this.store.clearEquip(manager, input.userId, slot);
          continue;
        }
        const item = await this.store.itemById(itemId, manager);
        if (item === null) throw new VirtualGoodsRefusedError('unknown_item', 'No such item.');
        if (item.kind !== slot) {
          throw new VirtualGoodsRefusedError(
            'wrong_slot',
            `A ${item.kind} does not go in ${slot}.`,
          );
        }
        if (!item.defaultOwned && !(await this.store.owns(manager, input.userId, item.id))) {
          throw new VirtualGoodsRefusedError('not_owned', 'You do not own this item.');
        }
        await this.store.setEquip(manager, input.userId, slot, item.id, at);
      }
      /* oxlint-enable no-await-in-loop */
    });
    return this.view(input.userId, context);
  }

  /* -------------------------------- earning ----------------------------- */

  /**
   * `rps.result`: each player of a game decided by play earns
   * `virtual_goods.earn_rules.perGame`, under the daily cap, and may be dropped
   * one free item. Winner and loser alike — participation, not a prize
   * (PRD §12 q1014). Idempotent per game and player.
   */
  async earnFromGame(
    result: {
      readonly gameId: string;
      readonly winnerId: string;
      readonly loserId: string;
      readonly byForfeit: boolean;
    },
    options: { readonly now?: Date; readonly roll?: (userId: string) => number } = {},
  ): Promise<
    readonly { readonly userId: string; readonly coins: number; readonly dropped: string | null }[]
  > {
    if (
      !earnsFromGame({
        winner: result.winnerId,
        forfeitedBy: result.byForfeit ? result.loserId : null,
        fallbackReason: null,
      })
    ) {
      return [];
    }
    let rules;
    try {
      rules = await this.config.get('virtual_goods.earn_rules');
    } catch (error) {
      if (error instanceof ConfigValueUnavailableError) return [];
      throw error;
    }
    const now = options.now ?? new Date();
    const roll = options.roll ?? ((userId: string) => dropRollOf(result.gameId, userId));
    const catalogue = await this.store.items({ activeOnly: true });
    const players = await this.participating([result.winnerId, result.loserId], now);
    // Each player is their own transaction under their own lock, so the two run side by side.
    const outcomes = await Promise.all(
      players.map((userId) =>
        this.store.transaction(async (manager) => {
          await this.store.lock(manager, userId);
          const key = `earn:rps:${result.gameId}:${userId}`;
          if ((await this.store.coinRowByKey(manager, key)) !== null) return null;
          const amount = earnAmount(
            rules,
            await this.store.earnedSince(manager, userId, startOfUtcDay(now)),
          );
          let coins = 0;
          if (amount > 0) {
            await this.move(manager, {
              userId,
              reason: 'earn',
              amount,
              reference: `rps_game:${result.gameId}`,
              idempotencyKey: key,
              at: now,
            });
            coins = amount;
          }
          const owned = new Set(
            (await this.store.inventoryOf(userId, manager)).map((row) => row.itemId),
          );
          const drop = pickDrop(
            catalogue.filter((item) => virtualGoodComplianceViolations(item).length === 0),
            owned,
            roll(userId),
          );
          if (drop !== null) {
            await this.store.addToInventory(manager, {
              userId,
              itemId: drop.id,
              source: 'drop',
              coinLedgerId: null,
              giftedBy: null,
              at: now,
            });
          }
          return { userId, coins, dropped: drop?.sku ?? null };
        }),
      ),
    );
    return outcomes.filter((outcome) => outcome !== null);
  }

  /* ---------------------------- the catalogue --------------------------- */

  async adminItems(): Promise<VirtualGood[]> {
    return this.store.items();
  }

  async createItem(
    draft: AdminVirtualGoodCreate,
    audit: (manager: EntityManager, item: VirtualGood) => Promise<void>,
  ): Promise<VirtualGood> {
    const write: VirtualGoodWrite = { ...draft };
    this.refuseNonCompliant(write);
    return this.store.transaction(async (manager) => {
      await this.store.lockCatalogue(manager);
      if ((await this.store.itemBySku(draft.sku, manager)) !== null) {
        throw new VirtualGoodsRefusedError('sku_taken', `SKU ${draft.sku} is taken.`);
      }
      const item = await this.store.insertItem(manager, write);
      await this.refuseCatalogue(manager);
      await audit(manager, item);
      return item;
    });
  }

  async updateItem(
    id: string,
    change: AdminVirtualGoodUpdate,
    audit: (manager: EntityManager, before: VirtualGood, after: VirtualGood) => Promise<void>,
  ): Promise<VirtualGood> {
    return this.store.transaction(async (manager) => {
      await this.store.lockCatalogue(manager);
      const before = await this.store.itemById(id, manager);
      if (before === null) throw new VirtualGoodsRefusedError('unknown_item', 'No such item.');
      const write: VirtualGoodWrite = {
        sku: before.sku,
        kind: before.kind,
        name: change.name ?? before.name,
        description: change.description ?? before.description,
        rarity: change.rarity ?? before.rarity,
        dropRate: change.dropRate === undefined ? before.dropRate : change.dropRate,
        priceCoins: change.priceCoins === undefined ? before.priceCoins : change.priceCoins,
        defaultOwned: change.defaultOwned ?? before.defaultOwned,
        active: change.active ?? before.active,
        assets: change.assets ?? before.assets,
      };
      this.refuseNonCompliant(write);
      const after = await this.store.updateItem(manager, id, write);
      await this.refuseCatalogue(manager);
      await audit(manager, before, after);
      return after;
    });
  }

  private refuseNonCompliant(item: VirtualGoodWrite): void {
    const violations = virtualGoodComplianceViolations(item);
    if (violations.length > 0) {
      throw new VirtualGoodsRefusedError(
        'compliance',
        'The item fails the compliance guard.',
        violations,
      );
    }
  }

  private async refuseCatalogue(manager: EntityManager): Promise<void> {
    const violations = virtualGoodCatalogueViolations(await this.store.items({}, manager));
    if (violations.length > 0) {
      throw new VirtualGoodsRefusedError(
        'compliance',
        'The catalogue fails the compliance guard.',
        violations,
      );
    }
  }
}
