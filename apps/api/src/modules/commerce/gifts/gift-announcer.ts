/**
 * Everything a gift says to anybody, after the decision has committed
 * (P76 · `HOME-5`, `COL-2`, `NOT-2`; ADR-084).
 *
 * Two outlets, both **best-effort and after commit** (P60's rule: nothing that
 * needs a connection runs while a row lock is held, and a rolled-back decision
 * announces nothing): the notification engine and the domain-event bus. A
 * failure here is logged and swallowed — the gift is already paid or already
 * redeemed, and failing the request that did it because a queue blinked would
 * be the worse outcome. Each trigger carries an idempotency key derived from
 * the gift and the moment, so a retried call enqueues once.
 *
 * ## Where the code goes
 *
 * `received` is the only message that carries a redeem code, and only in the
 * variables the email and SMS copy read (`gift-copy.ts`). The code is passed
 * in by the caller that minted it, used once, and never logged: the log line
 * names the gift.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';

import { EventBusPublisher } from '../../../infra/event-bus/event-bus.publisher.js';
import { CONTACT_VAULT, type ContactVault } from '../../identity/crypto/contact-vault.port.js';
import type { NotificationRecipient } from '../../notification/notification.types.js';
import { NotificationsService } from '../../notification/notifications.service.js';
import {
  PROFILE_NAMES,
  type ProfileNameLookup,
} from '../../profile/directory/profile-names.port.js';
import { permissionHoldersAt } from '../../config/rbac/permission-holders.js';
import { RbacService } from '../../config/rbac/rbac.service.js';
import type { GiftRow } from './gift.entity.js';
import { GiftStore } from './gift.store.js';

/** What `gift.updated`'s `change` may say. */
export type GiftChange =
  'sent' | 'cancelled' | 'refunded' | 'expired' | 'disputed' | 'reinstated' | 'charged_back';

/** The name a gift is from when the sender cannot be named. */
export const ANONYMOUS_SENDER = 'Someone';

@Injectable()
export class GiftAnnouncer {
  private readonly logger = new Logger(GiftAnnouncer.name);

  constructor(
    private readonly notifications: NotificationsService,
    private readonly events: EventBusPublisher,
    private readonly store: GiftStore,
    @Inject(CONTACT_VAULT) private readonly vault: ContactVault,
    @Optional() @Inject(PROFILE_NAMES) private readonly names?: ProfileNameLookup,
    /** Who works at the business. Absent: no member is told. */
    @Optional() private readonly rbac?: RbacService,
  ) {}

  /** The recipient is told, with the code in the channels that may carry it. */
  async received(gift: GiftRow, code: string, expiresInDays: number): Promise<void> {
    await this.safely(`gift.received for ${gift.id}`, async () => {
      const recipient = await this.recipientOf(gift);
      if (recipient === null) return;
      const senderName = await this.nameOf(gift.senderId);
      await this.notifications.trigger({
        templateKey:
          gift.recipientKind === 'wishlist' ? 'new.wishlist_item_gifted' : 'new.gift_received',
        recipients: [recipient],
        variables: {
          giftId: gift.id,
          productName: gift.productName,
          businessName: gift.businessName,
          senderName,
          expiresInDays,
          // An account is reached by push and inbox only (q247), which never
          // show a code; handing it the code would put it in a job for nothing.
          redeemCode: recipient.userId === undefined ? code : '',
        },
        idempotencyKey: `gift-received:${gift.id}`,
      });
    });
    await this.sold(gift);
    await this.changed(gift, 'sent', { type: 'user', id: gift.senderId });
  }

  /** TASK-309: the members who may redeem it hear a gift was bought, never its code. */
  private async sold(gift: GiftRow): Promise<void> {
    const { rbac } = this;
    if (rbac === undefined) return;
    await this.safely(`business.gift_purchased for ${gift.id}`, async () => {
      const team = await permissionHoldersAt(rbac, 'permission.gift.redeem', gift.businessId);
      if (team.length === 0) return;
      await this.notifications.trigger({
        templateKey: 'business.gift_purchased',
        recipients: team.map((userId) => ({ userId })),
        variables: {
          businessName: gift.businessName,
          productName: gift.productName,
          businessId: gift.businessId,
        },
        idempotencyKey: `gift-purchased:${gift.id}`,
      });
    });
  }

  /** The sender is told their gift was redeemed, and `gift.redeemed` is published. */
  async redeemed(gift: GiftRow, actorId: string): Promise<void> {
    if (gift.senderId !== null) {
      const senderId = gift.senderId;
      await this.safely(`gift.redeemed notice for ${gift.id}`, () =>
        this.notifications.trigger({
          templateKey: 'new.gift_redeemed',
          recipients: [{ userId: senderId }],
          variables: {
            giftId: gift.id,
            productName: gift.productName,
            businessName: gift.businessName,
          },
          idempotencyKey: `gift-redeemed:${gift.id}`,
        }),
      );
    }
    await this.safely(`gift.redeemed event for ${gift.id}`, () =>
      this.events.publish({
        name: 'gift.redeemed',
        actor: { type: 'business', id: gift.businessId },
        subject: { type: 'gift', id: gift.id },
        payload: { giftId: gift.id, productId: gift.productId, businessId: gift.businessId },
        correlationId: actorId,
      }),
    );
  }

  /** `gift.updated` — every other change, ids only. */
  async changed(
    gift: GiftRow,
    change: GiftChange,
    actor: { readonly type: 'user' | 'admin' | 'system'; readonly id: string | null },
  ): Promise<void> {
    await this.safely(`gift.updated(${change}) for ${gift.id}`, () =>
      this.events.publish({
        name: 'gift.updated',
        actor: actor.id === null ? { type: actor.type } : { type: actor.type, id: actor.id },
        subject: { type: 'gift', id: gift.id },
        payload: {
          giftId: gift.id,
          productId: gift.productId,
          businessId: gift.businessId,
          change,
          fromWishlist: gift.recipientKind === 'wishlist',
        },
      }),
    );
  }

  /** A display name, or {@link ANONYMOUS_SENDER}; never a failure. */
  async nameOf(userId: string | null): Promise<string> {
    if (userId === null || this.names === undefined) return ANONYMOUS_SENDER;
    try {
      return (await this.names.displayNamesOf([userId])).get(userId) ?? ANONYMOUS_SENDER;
    } catch {
      return ANONYMOUS_SENDER;
    }
  }

  private async recipientOf(gift: GiftRow): Promise<NotificationRecipient | null> {
    if (gift.recipientUserId !== null) return { userId: gift.recipientUserId };
    const contact = await this.store.contactOf(gift.id);
    if (gift.recipientKind === 'email' && contact.email !== null) {
      return { email: this.vault.open('gifts.recipient_email', contact.email) };
    }
    if (gift.recipientKind === 'phone' && contact.phone !== null) {
      return { phone: this.vault.open('gifts.recipient_phone', contact.phone) };
    }
    // Erased, or an account that has since gone: nobody left to tell.
    return null;
  }

  private async safely(what: string, work: () => Promise<unknown>): Promise<void> {
    try {
      await work();
    } catch (error) {
      this.logger.error(
        `could not announce ${what}: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }
  }
}
