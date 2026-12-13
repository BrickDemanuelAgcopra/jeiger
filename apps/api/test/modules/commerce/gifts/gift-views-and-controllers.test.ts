/**
 * The reads of a gift and the routes over them (P76 · `HOME-5`; ADR-084).
 *
 * `GiftViewsService` gives four audiences four shapes, and what matters is
 * what each leaves out: the sender sees a **masked** contact, the recipient
 * never sees the code or a sender who is anonymous, the business sees no
 * people. The controllers are thin — each test proves the route hands its
 * arguments through and maps a refusal to the status a client acts on.
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import { ANONYMOUS_SENDER } from '../../../../src/modules/commerce/gifts/gift-announcer.js';
import { GiftDataRightsContributor } from '../../../../src/modules/commerce/gifts/gift-data-rights.contributor.js';
import {
  GiftViewsService,
  MY_GIFTS_LIMIT,
  toAdminGift,
  toBusinessGift,
} from '../../../../src/modules/commerce/gifts/gift-views.service.js';
import { GiftRejectedError } from '../../../../src/modules/commerce/gifts/gift.service.js';
import {
  AdminGiftsController,
  BusinessGiftsController,
  GiftsController,
  MeGiftsController,
  mapGiftError,
} from '../../../../src/modules/commerce/gifts/gifts.controller.js';
import type { GiftRow } from '../../../../src/modules/commerce/gifts/gift.entity.js';
import { FakeConfigStore } from '../support/commerce-fakes.js';
import {
  AT,
  BUSINESS,
  FRIEND,
  FakeGiftStore,
  GIFT,
  PRODUCT,
  SENDER,
  STAFF,
  giftRow,
} from './gift-fakes.js';

function views(config = new FakeConfigStore()) {
  const store = new FakeGiftStore();
  const listed: { method: string; args: unknown[] }[] = [];
  const rows: GiftRow[] = [];
  const labelled = new Set<string>();
  const pagedStore = Object.assign(store, {
    listSent: async (...args: unknown[]) => {
      listed.push({ method: 'listSent', args });
      return rows;
    },
    listReceived: async (...args: unknown[]) => {
      listed.push({ method: 'listReceived', args });
      return rows;
    },
    listForBusiness: async (filter: unknown) => {
      listed.push({ method: 'listForBusiness', args: [filter] });
      return { items: rows, total: rows.length };
    },
    // TASK-294: the combination labels; only the gift `labelled` names one.
    variantLabels: async (ids: readonly string[]) =>
      new Map(ids.filter((id) => labelled.has(id)).map((id) => [id, 'Navy / M'] as const)),
    listAll: async (filter: unknown) => {
      listed.push({ method: 'listAll', args: [filter] });
      return {
        items: rows,
        total: rows.length,
        totals: [{ currency: 'GBP', gmv: 1, breakage: 0, count: 1 }],
      };
    },
  });
  const names = new Map<string | null, string>([
    [FRIEND, 'Friend'],
    [SENDER, 'Sender'],
  ]);
  const announcer = { nameOf: async (id: string | null) => names.get(id) ?? ANONYMOUS_SENDER };
  const vault = { open: (_field: string, sealed: Buffer) => sealed.toString('utf8') };
  const service = new GiftViewsService(
    pagedStore as never,
    config as never,
    announcer as never,
    vault as never,
  );
  return { service, store, rows, listed, names, labelled };
}

describe('GiftViewsService.sent', () => {
  it('shows the sender what they paid, the recipient’s name and whether they may still cancel', async () => {
    const { service, rows, listed } = views();
    rows.push(giftRow(), giftRow({ status: 'redeemed', region: null, redeemedAt: AT }));

    const sent = await service.sent(SENDER);

    expect(listed[0]).toEqual({ method: 'listSent', args: [SENDER, MY_GIFTS_LIMIT] });
    expect(sent[0]).toMatchObject({
      id: GIFT,
      productId: PRODUCT,
      price: 2500,
      giftFee: 150,
      total: 2650,
      recipientKind: 'user',
      recipientLabel: 'Friend',
      cancellable: true,
      redeemedAt: null,
      createdAt: AT.toISOString(),
    });
    expect(sent[1]).toMatchObject({ cancellable: false, redeemedAt: AT.toISOString() });
  });

  it('is never cancellable where the region switches cancelling off', async () => {
    const { service, rows } = views(
      new FakeConfigStore({ 'gift.refund_rules': { senderMayCancel: false, refundGiftFee: true } }),
    );
    rows.push(giftRow());
    expect((await service.sent(SENDER))[0]?.cancellable).toBe(false);
  });

  it('masks an address or a number it opens, and shows dots when there is nothing to open', async () => {
    const { service, rows, store } = views();
    rows.push(
      giftRow({ recipientKind: 'email', recipientUserId: null }),
      giftRow({ recipientKind: 'phone', recipientUserId: null }),
    );
    store.contact = {
      email: Buffer.from('alice@example.test'),
      phone: Buffer.from('+447700900123'),
    };

    const [email, phone] = await service.sent(SENDER);
    expect(email?.recipientLabel).toBe('a•••@example.test');
    expect(phone?.recipientLabel).toBe('•••0123');

    store.contact = { email: null, phone: null };
    const [noEmail, noPhone] = await service.sent(SENDER);
    expect(noEmail?.recipientLabel).toBe('•••');
    expect(noPhone?.recipientLabel).toBe('•••');
  });

  it('names a wishlist owner the way it names an account', async () => {
    const { service, rows } = views();
    rows.push(giftRow({ recipientKind: 'wishlist' }));
    expect((await service.sent(SENDER))[0]?.recipientLabel).toBe('Friend');
  });
});

describe('GiftViewsService.received', () => {
  it('names the sender and says whether it came from a wishlist', async () => {
    const { service, rows } = views();
    rows.push(giftRow(), giftRow({ recipientKind: 'wishlist', senderId: null }));

    const [direct, fromList] = await service.received(FRIEND);

    expect(direct).toMatchObject({ senderName: 'Sender', fromWishlist: false, price: 2500 });
    expect(direct).not.toHaveProperty('giftFee');
    expect(fromList).toMatchObject({ senderName: null, fromWishlist: true });
  });

  it('answers one gift only to its recipient and only once it was sent', async () => {
    const { service, store } = views();
    store.put(giftRow());
    expect(await service.receivedOne(GIFT, FRIEND)).toMatchObject({ id: GIFT });
    expect(await service.receivedOne(GIFT, SENDER)).toBeNull();
    expect(await service.receivedOne('missing', FRIEND)).toBeNull();
    for (const status of ['pending', 'cancelled'] as const) {
      store.put(giftRow({ status }));
      // oxlint-disable-next-line no-await-in-loop -- sequential cases on one store.
      expect(await service.receivedOne(GIFT, FRIEND)).toBeNull();
    }
  });
});

describe('GiftViewsService for a business and the console', () => {
  it('shows a business the payout and no people', async () => {
    const { service, rows, listed } = views();
    rows.push(giftRow({ status: 'redeemed', payoutStatus: 'paid' }));

    const page = await service.forBusiness({ businessId: BUSINESS, limit: 10, offset: 0 });

    expect(listed[0]?.method).toBe('listForBusiness');
    expect(page.total).toBe(1);
    expect(page.items[0]).toMatchObject({ commission: 250, payout: 2250, payoutStatus: 'paid' });
    expect(page.items[0]).not.toHaveProperty('senderId');
    expect(page.items[0]).not.toHaveProperty('recipientUserId');
  });

  it('shows the console the money, the ids and the totals', async () => {
    const { service, rows } = views();
    rows.push(giftRow({ breakageAmount: null } as unknown as Partial<GiftRow>));

    const page = await service.forAdmin({ limit: 10, offset: 0 });

    expect(page.totals).toHaveLength(1);
    expect(page.items[0]).toMatchObject({
      senderId: SENDER,
      recipientUserId: FRIEND,
      breakageAmount: 0,
      giftFee: 150,
      region: 'GB',
    });
  });

  it('writes a missing expiry as null', () => {
    expect(toBusinessGift(giftRow({ expiresAt: null })).expiresAt).toBeNull();
    expect(toAdminGift(giftRow({ breakageAmount: '400' })).breakageAmount).toBe(400);
  });
});

/** Registers the contributor and hands back what it registered. */
function contributor() {
  let registered:
    | {
        name: string;
        erase: (userId: string) => Promise<unknown>;
        exportFor: (userId: string) => Promise<Record<string, unknown>>;
      }
    | undefined;
  const registry = { register: (entry: typeof registered) => void (registered = entry) };
  const store = {
    detach: async () => ({ sent: 2, received: 1 }),
    involving: async () => [
      giftRow(),
      giftRow({ id: 'other', senderId: 'someone', recipientUserId: SENDER }),
    ],
  };
  new GiftDataRightsContributor(registry as never, store as never).onModuleInit();
  if (registered === undefined) throw new Error('not registered');
  return registered;
}

describe('GiftDataRightsContributor', () => {
  it('registers under gifts and unlinks rather than deletes', async () => {
    const entry = contributor();
    expect(entry.name).toBe('gifts');
    expect(await entry.erase(SENDER)).toEqual({
      removed: {},
      retained: { gifts_sent: 2, gifts_received: 1 },
    });
  });

  it('exports each gift with the person’s role, and the fee only to its payer', async () => {
    const { gifts } = (await contributor().exportFor(SENDER)) as {
      gifts: Record<string, unknown>[];
    };
    expect(gifts[0]).toMatchObject({ role: 'sender', giftFee: 150, price: 2500 });
    expect(gifts[1]).toMatchObject({ role: 'recipient', giftFee: undefined });
  });
});

describe('mapGiftError', () => {
  it('maps every reason to the status a client acts on', () => {
    const cases: [
      ConstructorParameters<typeof GiftRejectedError>[0],
      new (...args: never[]) => HttpException,
      number,
    ][] = [
      ['not_found', NotFoundException, 404],
      ['recipient_not_found', NotFoundException, 404],
      ['unknown_method', NotFoundException, 404],
      ['self_gift', BadRequestException, 400],
      ['cancel_not_allowed', ForbiddenException, 403],
      ['expired', GoneException, 410],
      ['limit_reached', HttpException, 429],
      ['on_hold', ConflictException, 409],
    ];
    for (const [reason, type, status] of cases) {
      const mapped = mapGiftError(new GiftRejectedError(reason, 'why')) as HttpException;
      expect(mapped).toBeInstanceOf(type);
      expect(mapped.getStatus()).toBe(status);
      expect(mapped.getResponse()).toEqual({ message: 'why', reason });
    }
  });
});

/** A service method that refuses with `reason`. */
function refuseWith(reason: ConstructorParameters<typeof GiftRejectedError>[0]) {
  return async (): Promise<never> => {
    throw new GiftRejectedError(reason, 'refused');
  };
}

describe('the gift routes', () => {
  const principal = { id: SENDER } as never;
  const request = { geo: { country: 'GB' }, headers: { 'idempotency-key': 'k1' } } as never;

  it('suggests with the caller’s region, quotes, and sends with the idempotency key', async () => {
    const seen: Record<string, unknown>[] = [];
    const controller = new GiftsController(
      {
        quote: async (productId: string, region: string | undefined) => ({ productId, region }),
        purchase: async (args: Record<string, unknown>) => {
          seen.push(args);
          return { giftId: GIFT };
        },
      } as never,
      { suggest: async (args: Record<string, unknown>) => args } as never,
      {} as never,
    );

    expect(
      await controller.suggest(principal, request, { recipientUserId: FRIEND } as never),
    ).toEqual({
      principal,
      recipientUserId: FRIEND,
      region: 'GB',
    });
    expect(
      await controller.suggest(principal, {} as never, { recipientUserId: FRIEND } as never),
    ).toMatchObject({ region: null });
    expect(await controller.quote({ productId: PRODUCT } as never, request)).toEqual({
      productId: PRODUCT,
      region: 'GB',
    });
    await controller.send(principal, request, {
      productId: PRODUCT,
      recipient: { kind: 'user', userId: FRIEND },
    } as never);
    expect(seen[0]).toMatchObject({ region: 'GB', idempotencyKey: 'gift:k1' });
  });

  it('maps a checkout refusal on send and quote', async () => {
    const refuse = refuseWith('limit_reached');
    const controller = new GiftsController(
      { quote: refuse, purchase: refuse } as never,
      {} as never,
      {} as never,
    );
    await expect(controller.quote({ productId: PRODUCT } as never, request)).rejects.toMatchObject({
      status: 429,
    });
    await expect(
      controller.send(principal, request, {
        productId: PRODUCT,
        recipient: { kind: 'user', userId: FRIEND },
      } as never),
    ).rejects.toMatchObject({ status: 429 });
  });

  // TASK-193 (PRD §12 q1302, q1304): `null` is unknown, passed through as is.
  it('answers which shops can be paid for a gift, with the flag context of the request', async () => {
    const asked: unknown[] = [];
    const answerWith = (ids: string[] | null) =>
      new GiftsController(
        {} as never,
        {} as never,
        {
          payableBusinesses: async (businessIds: string[], flags: unknown) => {
            asked.push({ businessIds, flags });
            return ids;
          },
        } as never,
      );

    expect(
      await answerWith([PRODUCT]).payableBusinesses({ businessId: [PRODUCT, FRIEND] }, request),
    ).toEqual({ payableBusinessIds: [PRODUCT] });
    expect(await answerWith(null).payableBusinesses({ businessId: [PRODUCT] }, request)).toEqual({
      payableBusinessIds: null,
    });
    expect(asked[0]).toMatchObject({ businessIds: [PRODUCT, FRIEND], flags: { country: 'GB' } });
  });

  it('lists, reveals and cancels a person’s own gifts', async () => {
    const gifts = {
      revealCode: async () => ({ code: 'ABCD-2345-EFGH', expiresAt: AT }),
      cancelBySender: async () => giftRow({ status: 'refunded' }),
    };
    const view = {
      sent: async () => ['s'],
      received: async () => ['r'],
      receivedOne: async (id: string) => (id === GIFT ? { id } : null),
    };
    const controller = new MeGiftsController(gifts as never, view as never);

    expect(await controller.sent(principal)).toEqual({ items: ['s'] });
    expect(await controller.received(principal)).toEqual({ items: ['r'] });
    expect(await controller.receivedOne(principal, GIFT)).toEqual({ id: GIFT });
    await expect(controller.receivedOne(principal, 'other')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(await controller.code(principal, GIFT)).toEqual({
      giftId: GIFT,
      code: 'ABCD-2345-EFGH',
      expiresAt: AT.toISOString(),
    });
    expect(await controller.cancel(principal, GIFT)).toEqual({ id: GIFT, status: 'refunded' });
  });

  it('maps a refused reveal or cancel', async () => {
    const refuse = refuseWith('expired');
    const controller = new MeGiftsController(
      { revealCode: refuse, cancelBySender: refuse } as never,
      {} as never,
    );
    await expect(controller.code(principal, GIFT)).rejects.toBeInstanceOf(GoneException);
    await expect(controller.cancel(principal, GIFT)).rejects.toBeInstanceOf(GoneException);
  });

  it('pages a business’s gifts with defaults and redeems at the counter', async () => {
    const filters: unknown[] = [];
    const controller = new BusinessGiftsController(
      { redeem: async () => giftRow({ status: 'redeemed' }) } as never,
      {
        forBusiness: async (filter: unknown) => void filters.push(filter),
        // TASK-294: the redeemed gift with the combination it was bought as.
        businessView: async (row: GiftRow) => toBusinessGift(row, 'Navy / M'),
      } as never,
    );

    await controller.list(BUSINESS, {} as never);
    await controller.list(BUSINESS, { status: 'active', limit: 5, offset: 10 } as never);
    expect(filters).toEqual([
      { businessId: BUSINESS, status: undefined, limit: 50, offset: 0 },
      { businessId: BUSINESS, status: 'active', limit: 5, offset: 10 },
    ]);
    expect(
      await controller.redeem(BUSINESS, { id: STAFF } as never, { code: 'x' } as never),
    ).toMatchObject({ status: 'redeemed', payout: 2250, variantLabel: 'Navy / M' });
  });

  it('pages the console with defaults, and refunds or retries a payout', async () => {
    const filters: unknown[] = [];
    const controller = new AdminGiftsController(
      {
        refundByAdmin: async () => giftRow({ status: 'refunded' }),
        retryPayout: async () => {
          throw new GiftRejectedError('not_refundable', 'nothing to retry');
        },
      } as never,
      { forAdmin: async (filter: unknown) => void filters.push(filter) } as never,
    );

    await controller.list({} as never);
    await controller.list({
      businessId: BUSINESS,
      status: 'expired',
      limit: 1,
      offset: 2,
    } as never);
    expect(filters).toEqual([
      { businessId: undefined, status: undefined, limit: 50, offset: 0 },
      { businessId: BUSINESS, status: 'expired', limit: 1, offset: 2 },
    ]);
    expect(await controller.refund({ id: STAFF } as never, GIFT)).toMatchObject({
      status: 'refunded',
    });
    await expect(controller.payout({ id: STAFF } as never, GIFT)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });
});

describe('GiftViewsService — the combination bought (TASK-294)', () => {
  it('names it on the sent, received and business lists, and only where there is one', async () => {
    const { service, rows, labelled } = views();
    const other = '76767676-bbbb-4bbb-8bbb-767676767699';
    rows.push(giftRow(), giftRow({ id: other }));
    labelled.add(GIFT);

    const sent = await service.sent(SENDER);
    expect(sent.map((gift) => gift.variantLabel)).toEqual(['Navy / M', undefined]);
    const received = await service.received(FRIEND);
    expect(received[0]?.variantLabel).toBe('Navy / M');
    const business = await service.forBusiness({ businessId: BUSINESS, limit: 10, offset: 0 });
    expect(business.items.map((gift) => 'variantLabel' in gift)).toEqual([true, false]);
  });
});
