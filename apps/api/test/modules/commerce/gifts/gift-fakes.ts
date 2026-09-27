/**
 * In-memory stand-ins for the gift module's own store and the ports its
 * services call (P76 · ADR-084). The SQL — locks, the transition log, the
 * totals — runs against PostgreSQL in `gifts.integration.test.ts`; these hold
 * rows in a map so the services' decisions can be driven one branch at a time.
 */

import type { GiftStatus } from '@jeiger/contracts';

import type { GiftRow } from '../../../../src/modules/commerce/gifts/gift.entity.js';
import type {
  GiftActor,
  GiftPatch,
  NewGift,
} from '../../../../src/modules/commerce/gifts/gift.store.js';

export const GIFT = '76767676-bbbb-4bbb-8bbb-76767676bb01';
export const SENDER = '76767676-bbbb-4bbb-8bbb-76767676bb02';
export const FRIEND = '76767676-bbbb-4bbb-8bbb-76767676bb03';
export const PRODUCT = '76767676-bbbb-4bbb-8bbb-76767676bb04';
export const BUSINESS = '76767676-bbbb-4bbb-8bbb-76767676bb05';
export const CHARGE = '76767676-bbbb-4bbb-8bbb-76767676bb06';
export const STAFF = '76767676-bbbb-4bbb-8bbb-76767676bb07';

export const AT = new Date('2026-09-20T12:00:00.000Z');

/** A gift with the columns a freshly activated one has, overridable per test. */
export function giftRow(overrides: Partial<GiftRow> = {}): GiftRow {
  return {
    id: GIFT,
    productId: PRODUCT,
    businessId: BUSINESS,
    productName: 'Chocolate cake',
    businessName: 'The Bakery',
    senderId: SENDER,
    recipientKind: 'user',
    recipientUserId: FRIEND,
    recipientEmailEncrypted: null,
    recipientEmailIndex: null,
    recipientPhoneEncrypted: null,
    recipientPhoneIndex: null,
    collectionId: null,
    collectionItemId: null,
    currency: 'GBP',
    region: 'GB',
    priceAmount: '2500',
    giftFeeAmount: '150',
    commissionAmount: '250',
    commissionFeeScheduleId: null,
    breakageAmount: '0',
    status: 'active',
    payoutStatus: 'none',
    redeemCodeHash: null,
    codeIssuedAt: null,
    expiresAt: new Date(AT.getTime() + 30 * 86_400_000),
    transactionId: CHARGE,
    payoutTransactionId: null,
    refundTransactionId: null,
    activatedAt: AT,
    redeemedAt: null,
    redeemedBy: null,
    closedAt: null,
    createdAt: AT,
    updatedAt: AT,
    ...overrides,
  };
}

/** `GiftStore`, over a map. Every transition is logged so a test can read the reasons. */
export class FakeGiftStore {
  readonly rows = new Map<string, GiftRow>();
  readonly transitions: {
    giftId: string;
    from: GiftStatus;
    to: GiftStatus;
    actor: GiftActor;
    reason: string;
  }[] = [];
  readonly inserted: NewGift[] = [];
  readonly attached: { id: string; transactionId: string }[] = [];
  readonly locked: string[] = [];
  sentToday = 0;
  open = 0;
  due: string[] = [];
  contact: { email: Buffer | null; phone: Buffer | null } = { email: null, phone: null };
  failPatch = false;

  put(row: GiftRow): this {
    this.rows.set(row.id, { ...row });
    return this;
  }

  get(id: string): GiftRow | undefined {
    return this.rows.get(id);
  }

  async transaction<T>(work: (manager: unknown) => Promise<T>): Promise<T> {
    return work({});
  }

  async lockSender(_manager: unknown, senderId: string): Promise<void> {
    this.locked.push(senderId);
  }

  async countSentSince(): Promise<number> {
    return this.sentToday;
  }

  async countOpen(): Promise<number> {
    return this.open;
  }

  async insert(_manager: unknown, gift: NewGift): Promise<GiftRow> {
    this.inserted.push(gift);
    const row = giftRow({ status: 'pending', transactionId: null, expiresAt: null });
    this.rows.set(row.id, row);
    return row;
  }

  async attachTransaction(id: string, transactionId: string): Promise<void> {
    this.attached.push({ id, transactionId });
  }

  async findById(id: string): Promise<GiftRow | null> {
    const row = this.rows.get(id);
    return row === undefined ? null : { ...row };
  }

  async findForUpdate(_manager: unknown, id: string): Promise<GiftRow | null> {
    return this.findById(id);
  }

  async findByTransactionForUpdate(
    _manager: unknown,
    transactionId: string,
  ): Promise<GiftRow | null> {
    const row = [...this.rows.values()].find((gift) => gift.transactionId === transactionId);
    return row === undefined ? null : { ...row };
  }

  async findByCodeHashForUpdate(_manager: unknown, hash: string): Promise<GiftRow | null> {
    const row = [...this.rows.values()].find((gift) => gift.redeemCodeHash === hash);
    return row === undefined ? null : { ...row };
  }

  async transition(
    manager: unknown,
    gift: GiftRow,
    to: GiftStatus,
    actor: GiftActor,
    reason: string,
    patch: GiftPatch = {},
  ): Promise<void> {
    await this.patch(manager, gift.id, { ...patch, status: to });
    this.transitions.push({ giftId: gift.id, from: gift.status, to, actor, reason });
  }

  async patch(
    _manager: unknown,
    id: string,
    patch: GiftPatch & { readonly status?: GiftStatus },
  ): Promise<void> {
    if (this.failPatch) throw new Error('database unavailable');
    const row = this.rows.get(id);
    if (row === undefined) return;
    const next: Record<string, unknown> = { ...row };
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) continue;
      next[key] = key === 'breakageAmount' ? String(value) : value;
    }
    this.rows.set(id, next as unknown as GiftRow);
  }

  async dueForExpiry(): Promise<string[]> {
    return this.due;
  }

  async contactOf(): Promise<{ email: Buffer | null; phone: Buffer | null }> {
    return this.contact;
  }

  reasons(): string[] {
    return this.transitions.map((transition) => transition.reason);
  }
}

/** `LedgerService`: records rows and the advances made on them. */
export class FakeGiftLedger {
  readonly recorded: Record<string, unknown>[] = [];
  readonly advanced: { id: string; status: string; ref?: string | undefined }[] = [];
  readonly refs: { id: string; ref: string }[] = [];
  failRecord = false;

  async record(input: Record<string, unknown>): Promise<{ id: string }> {
    if (this.failRecord) throw new Error('ledger refused');
    this.recorded.push(input);
    return { id: `txn-${this.recorded.length}` };
  }

  async advance(id: string, status: string, ref?: string): Promise<void> {
    this.advanced.push({ id, status, ...(ref === undefined ? {} : { ref }) });
  }

  async attachProviderRef(id: string, ref: string): Promise<void> {
    this.refs.push({ id, ref });
  }
}

/** `RefundService.refund`. */
export class FakeRefunds {
  readonly issued: Record<string, unknown>[] = [];
  fail = false;

  async refund(input: Record<string, unknown>): Promise<{ id: string }> {
    if (this.fail) throw new Error('refund refused');
    this.issued.push(input);
    return { id: `refund-${this.issued.length}` };
  }
}

/** `ConnectService.accountFor`. */
export class FakeConnect {
  account: { stripeAccountId: string; payoutsEnabled: boolean } | null = {
    stripeAccountId: 'acct_bakery',
    payoutsEnabled: true,
  };

  async accountFor(): Promise<{ stripeAccountId: string; payoutsEnabled: boolean } | null> {
    return this.account;
  }
}

/** `GiftAnnouncer`, recording what was announced. */
export class FakeGiftAnnouncer {
  readonly received: { gift: GiftRow; code: string; days: number }[] = [];
  readonly redeemed: { gift: GiftRow; actorId: string }[] = [];
  readonly changed: { gift: GiftRow; change: string; actor: GiftActor }[] = [];

  readonly announcer = {
    received: async (gift: GiftRow, code: string, days: number) => {
      this.received.push({ gift, code, days });
    },
    redeemed: async (gift: GiftRow, actorId: string) => {
      this.redeemed.push({ gift, actorId });
    },
    changed: async (gift: GiftRow, change: string, actor: GiftActor) => {
      this.changed.push({ gift, change, actor });
    },
  };

  changes(): string[] {
    return this.changed.map((entry) => entry.change);
  }
}
