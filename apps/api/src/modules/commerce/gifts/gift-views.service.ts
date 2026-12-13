/**
 * Every read of a gift, shaped for whoever is reading (P76 · `HOME-5`; ADR-084).
 *
 * Four audiences, four shapes, and each leaves out what its reader has no
 * business with:
 *
 * - the **sender** sees what they paid and a *masked* recipient — an address
 *   they typed is opened only to be masked, never returned whole;
 * - the **recipient** sees the gift and who it is from, and **never** the code
 *   (that is `POST /me/gifts/:id/code`, which issues a fresh one);
 * - the **business** sees the product, its payout and the status — no sender,
 *   no recipient: the code is the credential, and a business has no reason to
 *   know who bought what for whom;
 * - the **finance console** sees the money and the ids.
 */

import { Inject, Injectable } from '@nestjs/common';
import {
  giftChargeFor,
  giftPayoutFor,
  maskGiftContact,
  type AdminGift,
  type AdminGiftList,
  type BusinessGift,
  type GiftStatus,
  type ReceivedGift,
  type SentGift,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { CONTACT_VAULT, type ContactVault } from '../../identity/crypto/contact-vault.port.js';
import { minorUnits } from '../entities/transaction.entity.js';
import { ANONYMOUS_SENDER, GiftAnnouncer } from './gift-announcer.js';
import type { GiftRow } from './gift.entity.js';
import { termsOf } from './gift.service.js';
import { GiftStore } from './gift.store.js';

/** How many gifts a person's own lists show. */
export const MY_GIFTS_LIMIT = 100;

@Injectable()
export class GiftViewsService {
  constructor(
    private readonly store: GiftStore,
    private readonly config: ConfigStore,
    private readonly announcer: GiftAnnouncer,
    @Inject(CONTACT_VAULT) private readonly vault: ContactVault,
  ) {}

  async sent(senderId: string): Promise<SentGift[]> {
    const rows = await this.store.listSent(senderId, MY_GIFTS_LIMIT);
    const labels = await this.labelsOf(rows);
    return Promise.all(rows.map((row) => this.sentView(row, labels.get(row.id))));
  }

  async received(userId: string): Promise<ReceivedGift[]> {
    const rows = await this.store.listReceived(userId, MY_GIFTS_LIMIT);
    const labels = await this.labelsOf(rows);
    return Promise.all(rows.map((row) => this.receivedView(row, labels.get(row.id))));
  }

  /** TASK-294 · each gift's combination label; none read for an empty page. */
  private async labelsOf(rows: readonly GiftRow[]): Promise<Map<string, string>> {
    return rows.length === 0 ? new Map() : this.store.variantLabels(rows.map((row) => row.id));
  }

  /** A redeemed (or any one) gift as its business sees it, with its combination (TASK-294). */
  async businessView(row: GiftRow): Promise<BusinessGift> {
    return toBusinessGift(row, (await this.labelsOf([row])).get(row.id));
  }

  /** One received gift, or `null` when it is not this person's (a 404 either way). */
  async receivedOne(giftId: string, userId: string): Promise<ReceivedGift | null> {
    const row = await this.store.findById(giftId);
    if (row === null || row.recipientUserId !== userId) return null;
    if (row.status === 'pending' || row.status === 'cancelled') return null;
    return this.receivedView(row, (await this.labelsOf([row])).get(row.id));
  }

  async forBusiness(filter: {
    readonly businessId: string;
    readonly status?: GiftStatus | undefined;
    readonly limit: number;
    readonly offset: number;
  }): Promise<{ readonly items: BusinessGift[]; readonly total: number }> {
    const page = await this.store.listForBusiness(filter);
    const labels = await this.labelsOf(page.items);
    return {
      items: page.items.map((row) => toBusinessGift(row, labels.get(row.id))),
      total: page.total,
    };
  }

  async forAdmin(filter: {
    readonly businessId?: string | undefined;
    readonly status?: GiftStatus | undefined;
    readonly limit: number;
    readonly offset: number;
  }): Promise<AdminGiftList> {
    const page = await this.store.listAll(filter);
    return { items: page.items.map(toAdminGift), total: page.total, totals: page.totals };
  }

  private async sentView(row: GiftRow, variantLabel?: string): Promise<SentGift> {
    const terms = termsOf(row);
    const rules = await this.config.get(
      'gift.refund_rules',
      row.region === null ? {} : { region: row.region },
    );
    return {
      ...common(row, variantLabel),
      price: terms.price,
      giftFee: terms.giftFee,
      total: giftChargeFor(terms),
      recipientKind: row.recipientKind,
      recipientLabel: await this.recipientLabel(row),
      cancellable: row.status === 'active' && rules.senderMayCancel,
    };
  }

  private async receivedView(row: GiftRow, variantLabel?: string): Promise<ReceivedGift> {
    const senderName = await this.announcer.nameOf(row.senderId);
    return {
      ...common(row, variantLabel),
      price: termsOf(row).price,
      fromWishlist: row.recipientKind === 'wishlist',
      senderName: senderName === ANONYMOUS_SENDER ? null : senderName,
    };
  }

  private async recipientLabel(row: GiftRow): Promise<string> {
    if (row.recipientKind === 'user' || row.recipientKind === 'wishlist') {
      return this.announcer.nameOf(row.recipientUserId);
    }
    const contact = await this.store.contactOf(row.id);
    if (row.recipientKind === 'email' && contact.email !== null) {
      return maskGiftContact('email', this.vault.open('gifts.recipient_email', contact.email));
    }
    if (row.recipientKind === 'phone' && contact.phone !== null) {
      return maskGiftContact('phone', this.vault.open('gifts.recipient_phone', contact.phone));
    }
    return '•••';
  }
}

function iso(value: Date | null): string | null {
  return value === null ? null : value.toISOString();
}

function common(row: GiftRow, variantLabel?: string) {
  return {
    ...(variantLabel === undefined ? {} : { variantLabel }),
    id: row.id,
    productId: row.productId,
    productName: row.productName,
    businessId: row.businessId,
    businessName: row.businessName,
    currency: row.currency,
    status: row.status,
    expiresAt: iso(row.expiresAt),
    redeemedAt: iso(row.redeemedAt),
    createdAt: row.createdAt.toISOString(),
  };
}

export function toBusinessGift(row: GiftRow, variantLabel?: string): BusinessGift {
  const terms = termsOf(row);
  return {
    ...common(row, variantLabel),
    price: terms.price,
    commission: terms.commission,
    payout: giftPayoutFor(terms),
    payoutStatus: row.payoutStatus,
  };
}

export function toAdminGift(row: GiftRow): AdminGift {
  const terms = termsOf(row);
  return {
    ...common(row),
    price: terms.price,
    giftFee: terms.giftFee,
    commission: terms.commission,
    payout: giftPayoutFor(terms),
    payoutStatus: row.payoutStatus,
    breakageAmount: minorUnits(row.breakageAmount) ?? 0,
    region: row.region,
    senderId: row.senderId,
    recipientKind: row.recipientKind,
    recipientUserId: row.recipientUserId,
    transactionId: row.transactionId,
    payoutTransactionId: row.payoutTransactionId,
    refundTransactionId: row.refundTransactionId,
  };
}
