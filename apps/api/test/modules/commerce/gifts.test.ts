/**
 * The seams around "Gift this" that the integration suite does not reach
 * (P76 · `HOME-5`, `COL-2`; ADR-084): how every refusal becomes a status, what
 * the announcer says to whom (and that the code never reaches an inbox), the
 * sweep job, the wishlist port, and the product counter's listener.
 *
 * The money path — purchase, webhook, redeem, transfer, breakage, refunds,
 * disputes — runs against PostgreSQL in `gifts.integration.test.ts`.
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  HttpException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { ProductGiftListener } from '../../../src/modules/business/products/product-gift.listener.js';
import { WishlistGiftsService } from '../../../src/modules/content/collections/wishlist-gifts.service.js';
import {
  ANONYMOUS_SENDER,
  GiftAnnouncer,
} from '../../../src/modules/commerce/gifts/gift-announcer.js';
import type { GiftRow } from '../../../src/modules/commerce/gifts/gift.entity.js';
import {
  GiftSweepProcessor,
  GiftSweepScheduler,
} from '../../../src/modules/commerce/gifts/gift.jobs.js';
import {
  GiftRejectedError,
  hashRedeemCode,
  mintRedeemCode,
  type GiftRefusal,
} from '../../../src/modules/commerce/gifts/gift.service.js';
import { BillingRejectedError } from '../../../src/modules/commerce/billing/billing.service.js';
import {
  GiftsController,
  mapGiftError,
  mapGiftSendError,
} from '../../../src/modules/commerce/gifts/gifts.controller.js';
import {
  StripeCallError,
  StripeNotConfiguredError,
} from '../../../src/modules/commerce/stripe/stripe.gateway.js';
import type { NotificationTrigger } from '../../../src/modules/notification/notification.types.js';

const GIFT = '76767676-aaaa-4aaa-8aaa-76767676aa01';
const SENDER = '76767676-aaaa-4aaa-8aaa-76767676aa02';
const FRIEND = '76767676-aaaa-4aaa-8aaa-76767676aa03';
const PRODUCT = '76767676-aaaa-4aaa-8aaa-76767676aa04';
const BUSINESS = '76767676-aaaa-4aaa-8aaa-76767676aa05';

function gift(overrides: Partial<GiftRow> = {}): GiftRow {
  return {
    id: GIFT,
    productId: PRODUCT,
    businessId: BUSINESS,
    productName: 'Chocolate cake',
    businessName: 'The Bakery',
    senderId: SENDER,
    recipientKind: 'user',
    recipientUserId: FRIEND,
    collectionId: null,
    collectionItemId: null,
    currency: 'GBP',
    region: 'GB',
    priceAmount: '2500',
    giftFeeAmount: '150',
    commissionAmount: '250',
    status: 'active',
    payoutStatus: 'none',
    ...overrides,
  } as GiftRow;
}

function sweepProcessor(settled: number, batch = 2) {
  const added: unknown[] = [];
  const queues = { add: async (...args: unknown[]) => void added.push(args) };
  const job = new GiftSweepProcessor(
    queues as never,
    { settleDue: async () => settled } as never,
    { get: async () => batch } as never,
  );
  return { job, added };
}

function wishlistService(
  collection: Record<string, unknown> | null,
  item: Record<string, unknown> | null,
  collaborator: Record<string, unknown> | null = null,
) {
  return new WishlistGiftsService({
    findById: async () => collection,
    itemById: async () => item,
    findCollaborator: async () => collaborator,
    // TASK-294: no entry names a combination here.
    itemVariants: async () => new Map(),
  } as never);
}

describe('mapGiftError', () => {
  const cases: [GiftRefusal, new (...args: never[]) => HttpException, number][] = [
    ['not_found', NotFoundException, 404],
    ['recipient_not_found', NotFoundException, 404],
    ['unknown_method', NotFoundException, 404],
    ['self_gift', BadRequestException, 400],
    ['cancel_not_allowed', ForbiddenException, 403],
    ['expired', GoneException, 410],
    ['limit_reached', HttpException, 429],
    ['already_redeemed', ConflictException, 409],
    ['on_hold', ConflictException, 409],
    ['business_not_payable', ConflictException, 409],
    ['not_priced', ConflictException, 409],
  ];

  it.each(cases)('answers %s as the status a client can act on', (reason, type, status) => {
    const mapped = mapGiftError(new GiftRejectedError(reason, 'why')) as HttpException;
    expect(mapped).toBeInstanceOf(type);
    expect(mapped.getStatus()).toBe(status);
    expect(mapped.getResponse()).toMatchObject({ reason, message: 'why' });
  });

  it('hands everything else to the purchase mapping', () => {
    expect(mapGiftError(new StripeNotConfiguredError())).toBeInstanceOf(
      ServiceUnavailableException,
    );
  });
});

describe('mapGiftSendError (TASK-146)', () => {
  const unavailable: [string, unknown][] = [
    ['no usable key', new StripeNotConfiguredError()],
    ['billing says not configured', new BillingRejectedError('not_configured', 'no')],
    ['Stripe unreachable', new StripeCallError('paymentIntents.create', 'down', 'provider')],
    ['Stripe throttling', new StripeCallError('paymentIntents.create', 'slow', 'rate_limited')],
  ];

  it.each(unavailable)('answers %s as a 503 payments_unavailable, never a 500', (_label, error) => {
    const mapped = mapGiftSendError(error) as HttpException;
    expect(mapped).toBeInstanceOf(ServiceUnavailableException);
    expect(mapped.getStatus()).toBe(503);
    expect(mapped.getResponse()).toMatchObject({ reason: 'payments_unavailable' });
  });

  it('keeps a declined card a 400 and a gift refusal its own status', () => {
    const declined = mapGiftSendError(
      new StripeCallError('paymentIntents.create', 'Your card was declined.', 'card_declined'),
    ) as HttpException;
    expect(declined.getStatus()).toBe(400);
    expect(declined.getResponse()).toMatchObject({ reason: 'card_declined' });
    const busy = mapGiftSendError(
      new GiftRejectedError('business_not_payable', 'not yet'),
    ) as HttpException;
    expect(busy.getStatus()).toBe(409);
  });

  it('leaves other billing refusals and unknown errors to the existing mapping', () => {
    const frozen = mapGiftSendError(
      new BillingRejectedError('payments_frozen', 'frozen'),
    ) as HttpException;
    expect(frozen.getStatus()).toBe(403);
    const unknown = new Error('a bug');
    expect(mapGiftSendError(unknown)).toBe(unknown);
  });
});

describe('POST /gifts', () => {
  it('refuses a recipient with another kind’s field before anything is priced', async () => {
    const controller = new GiftsController(
      {
        purchase: async () => {
          throw new Error('must not be reached');
        },
      } as never,
      // P84a: the suggestions service is a second constructor argument and is
      // not reached on this path.
      {} as never,
      // TASK-193: the payability service, not reached on this path.
      {} as never,
    );
    await expect(
      controller.send(
        { id: SENDER } as never,
        {} as never,
        {
          productId: PRODUCT,
          recipient: { kind: 'user', userId: FRIEND, email: 'a@b.co' },
        } as never,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('the redeem code', () => {
  it('mints 12 Crockford characters and hashes the canonical form', () => {
    const codes = new Set(Array.from({ length: 200 }, () => mintRedeemCode()));
    expect(codes.size).toBe(200);
    for (const code of codes) expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{12}$/u);
    expect(hashRedeemCode('K7Q29MZX4TRB')).toMatch(/^[0-9a-f]{64}$/u);
  });
});

describe('GiftAnnouncer', () => {
  function announcer(
    options: {
      failNotify?: boolean;
      contact?: { email?: string; phone?: string };
      staff?: readonly string[];
    } = {},
  ) {
    const triggers: NotificationTrigger[] = [];
    const events: { name: string; payload: unknown; actor: unknown }[] = [];
    const store = {
      contactOf: async () => ({
        email: options.contact?.email === undefined ? null : Buffer.from(options.contact.email),
        phone: options.contact?.phone === undefined ? null : Buffer.from(options.contact.phone),
      }),
    };
    const instance = new GiftAnnouncer(
      {
        trigger: async (trigger: NotificationTrigger) => {
          if (options.failNotify === true) throw new Error('queue down');
          triggers.push(trigger);
          return { notificationId: 'n', enqueued: 1 };
        },
      } as never,
      { publish: async (event: (typeof events)[number]) => void events.push(event) } as never,
      store as never,
      {
        open: (_field: string, envelope: Buffer) => envelope.toString(),
        seal: () => ({}),
      } as never,
      {
        displayNamesOf: async (ids: readonly string[]) =>
          new Map(ids.filter((id) => id === SENDER).map((id) => [id, 'Sam'])),
      },
      {
        assignmentsAt: async () => (options.staff ?? []).map((userId) => ({ userId })),
        can: async (userId: string, permission: string) =>
          permission === 'permission.gift.redeem' && userId !== 'marketing',
      } as never,
    );
    return { instance, triggers, events };
  }

  it('gives an account recipient no code — push and inbox never carry one', async () => {
    const { instance, triggers, events } = announcer();
    await instance.received(gift(), 'K7Q2-9MZX-4TRB', 90);
    expect(triggers).toEqual([
      expect.objectContaining({
        templateKey: 'new.gift_received',
        recipients: [{ userId: FRIEND }],
        idempotencyKey: `gift-received:${GIFT}`,
        variables: expect.objectContaining({
          redeemCode: '',
          senderName: 'Sam',
          expiresInDays: 90,
        }),
      }),
    ]);
    expect(events).toEqual([
      expect.objectContaining({
        name: 'gift.updated',
        payload: {
          giftId: GIFT,
          productId: PRODUCT,
          businessId: BUSINESS,
          change: 'sent',
          fromWishlist: false,
        },
      }),
    ]);
  });

  it('tells the members who may redeem it that a gift was bought, never its code', async () => {
    const { instance, triggers } = announcer({ staff: ['clerk', 'marketing'] });
    await instance.received(gift(), 'K7Q2-9MZX-4TRB', 90);

    const sold = triggers.filter((trigger) => trigger.templateKey === 'business.gift_purchased');
    expect(sold).toEqual([
      expect.objectContaining({
        recipients: [{ userId: 'clerk' }],
        idempotencyKey: `gift-purchased:${GIFT}`,
      }),
    ]);
    expect(JSON.stringify(sold)).not.toContain('K7Q2');
  });

  it('sends the code by email or text to a contact, and the wishlist template to a list owner', async () => {
    const byEmail = announcer({ contact: { email: 'fran@example.com' } });
    await byEmail.instance.received(
      gift({ recipientKind: 'email', recipientUserId: null }),
      'K7Q2-9MZX-4TRB',
      30,
    );
    expect(byEmail.triggers[0]).toMatchObject({
      recipients: [{ email: 'fran@example.com' }],
      variables: { redeemCode: 'K7Q2-9MZX-4TRB' },
    });

    const byPhone = announcer({ contact: { phone: '+447700900123' } });
    await byPhone.instance.received(
      gift({ recipientKind: 'phone', recipientUserId: null }),
      'X',
      30,
    );
    expect(byPhone.triggers[0]?.recipients).toEqual([{ phone: '+447700900123' }]);

    const wishlist = announcer();
    await wishlist.instance.received(gift({ recipientKind: 'wishlist' }), 'X', 30);
    expect(wishlist.triggers[0]?.templateKey).toBe('new.wishlist_item_gifted');
    expect(wishlist.events[0]?.payload).toMatchObject({ fromWishlist: true });
  });

  it('tells nobody when the recipient has been erased, and never fails the caller', async () => {
    const erased = announcer();
    await erased.instance.received(
      gift({ recipientKind: 'email', recipientUserId: null }),
      'X',
      30,
    );
    expect(erased.triggers).toEqual([]);

    const broken = announcer({ failNotify: true });
    await expect(broken.instance.received(gift(), 'X', 30)).resolves.toBeUndefined();
    await expect(broken.instance.redeemed(gift(), 'clerk')).resolves.toBeUndefined();
    expect(broken.events.map((event) => event.name)).toEqual(['gift.updated', 'gift.redeemed']);
  });

  it('tells the sender of a redemption, and skips a sender who has been erased', async () => {
    const { instance, triggers, events } = announcer();
    await instance.redeemed(gift(), 'clerk');
    await instance.redeemed(gift({ senderId: null }), 'clerk');
    expect(triggers.map((trigger) => trigger.templateKey)).toEqual(['new.gift_redeemed']);
    expect(events.map((event) => event.name)).toEqual(['gift.redeemed', 'gift.redeemed']);
  });

  it('names an unknown or absent sender anonymously', async () => {
    const { instance } = announcer();
    expect(await instance.nameOf(null)).toBe(ANONYMOUS_SENDER);
    expect(await instance.nameOf(FRIEND)).toBe(ANONYMOUS_SENDER);
    expect(await instance.nameOf(SENDER)).toBe('Sam');
  });
});

describe('the gift sweep', () => {
  it('settles a batch and re-enqueues itself while a batch comes back full', async () => {
    const full = sweepProcessor(2);
    await expect(
      full.job.process({ name: 'gift-sweep', data: undefined, attemptsMade: 0, opts: {} } as never),
    ).resolves.toEqual({
      settled: 2,
      more: true,
    });
    expect(full.added).toHaveLength(1);

    const partial = sweepProcessor(1);
    await expect(
      partial.job.process({
        name: 'gift-sweep',
        data: undefined,
        attemptsMade: 0,
        opts: {},
      } as never),
    ).resolves.toEqual({ settled: 1, more: false });
    expect(partial.added).toHaveLength(0);
  });

  it('fails a job name it does not know', async () => {
    await expect(
      sweepProcessor(0).job.process({
        name: 'mystery',
        data: undefined,
        attemptsMade: 0,
        opts: {},
      } as never),
    ).rejects.toThrow(/unknown job name/u);
  });

  it('registers its schedule, and survives a queue that cannot', async () => {
    const schedules: unknown[] = [];
    const queues = {
      queueFor: () => ({
        upsertJobScheduler: async (...args: unknown[]) => void schedules.push(args),
      }),
    };
    await new GiftSweepScheduler(
      queues as never,
      { get: async () => '40 * * * *' } as never,
    ).onApplicationBootstrap();
    expect(schedules).toEqual([
      ['gift-sweep:v1', { pattern: '40 * * * *', tz: 'UTC' }, { name: 'gift-sweep' }],
    ]);

    const broken = {
      queueFor: () => ({
        upsertJobScheduler: async () => {
          throw new Error('redis down');
        },
      }),
    };
    await expect(
      new GiftSweepScheduler(
        broken as never,
        { get: async () => '40 * * * *' } as never,
      ).onApplicationBootstrap(),
    ).resolves.toBeUndefined();
  });
});

describe('WishlistGiftsService', () => {
  const LIST = '76767676-aaaa-4aaa-8aaa-76767676aa06';
  const ITEM = '76767676-aaaa-4aaa-8aaa-76767676aa07';

  const viewer = { id: SENDER } as never;
  const wishlist = { id: LIST, kind: 'wishlist', ownerId: FRIEND, visibility: 'unlisted' };
  const product = { id: ITEM, collectionId: LIST, entityType: 'product', entityId: PRODUCT };

  it('answers the owner and the product for a shared wishlist item', async () => {
    expect(await wishlistService(wishlist, product).giftTarget(viewer, LIST, ITEM)).toEqual({
      ownerId: FRIEND,
      productId: PRODUCT,
      variantId: null,
    });
  });

  it('answers a collaborator on a private wishlist', async () => {
    expect(
      await wishlistService({ ...wishlist, visibility: 'private' }, product, {
        status: 'accepted',
      }).giftTarget(viewer, LIST, ITEM),
    ).toEqual({ ownerId: FRIEND, productId: PRODUCT, variantId: null });
  });

  it.each([
    ['no such list', null, product, null],
    ['not a wishlist', { ...wishlist, kind: 'custom' }, product, null],
    ['your own list', { ...wishlist, ownerId: SENDER }, product, null],
    ['a private list you are not on', { ...wishlist, visibility: 'private' }, product, null],
    [
      'a pending invitation',
      { ...wishlist, visibility: 'private' },
      product,
      { status: 'pending' },
    ],
    ['no such item', wishlist, null, null],
    ['an item on another list', wishlist, { ...product, collectionId: ITEM }, null],
    ['an item that is not a product', wishlist, { ...product, entityType: 'event' }, null],
  ])('answers nothing for %s', async (_label, collection, item, collaborator) => {
    expect(
      await wishlistService(collection, item, collaborator).giftTarget(viewer, LIST, ITEM),
    ).toBeNull();
  });
});

describe('ProductGiftListener', () => {
  const envelope = (
    payload: unknown,
    actor: Record<string, unknown> = { type: 'user', id: SENDER },
  ) =>
    ({
      id: GIFT,
      name: 'gift.updated',
      version: 1,
      occurredAt: '2026-09-19T10:00:00.000Z',
      actor,
      subject: { type: 'gift', id: GIFT },
      payload,
    }) as DomainEventEnvelope;

  it('counts a gift once its payment has arrived, for the sender', async () => {
    const counted: unknown[] = [];
    const listener = new ProductGiftListener({
      recordGift: async (...args: unknown[]) => void counted.push(args),
    } as never);
    await listener.handle(envelope({ productId: PRODUCT, change: 'sent' }));
    await listener.handle(envelope({ productId: PRODUCT, change: 'refunded' }));
    await listener.handle(envelope({ productId: PRODUCT, change: 'sent' }, { type: 'system' }));
    await listener.handle(envelope(null));
    expect(counted).toEqual([[PRODUCT, SENDER, new Date('2026-09-19T10:00:00.000Z')]]);
  });

  it('acknowledges a failure rather than retrying an engagement metric', async () => {
    const listener = new ProductGiftListener({
      recordGift: async () => {
        throw new Error('cassandra down');
      },
    } as never);
    await expect(
      listener.handle(envelope({ productId: PRODUCT, change: 'sent' })),
    ).resolves.toBeUndefined();
  });
});
