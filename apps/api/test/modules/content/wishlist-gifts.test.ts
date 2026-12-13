/**
 * `WISHLIST_GIFTS` — every rule the port states, each refusal a `null` (or an
 * empty list), so commerce cannot use it to probe a private wishlist.
 */

import { describe, expect, it, vi } from 'vitest';

import { WishlistGiftsService } from '../../../src/modules/content/collections/wishlist-gifts.service.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';

const OWNER = '11111111-1111-4111-8111-111111111111';
const SENDER = '22222222-2222-4222-8222-222222222222';
const sender = { id: SENDER } as Principal;

interface Fixture {
  collections?: Record<string, { id: string; kind: string; ownerId: string; visibility: string }>;
  memberships?: Record<string, string>;
  items?: Record<
    string,
    { id?: string; collectionId: string; entityType: string; entityId: string }
  >;
  itemsByCollection?: Record<string, { entityType: string; entityId: string }[]>;
  /** TASK-294: the combination an item names. */
  variants?: Record<string, { variantId: string; variantLabel: string }>;
}

function service(fixture: Fixture = {}) {
  const store = {
    findById: vi.fn(async (id: string) => fixture.collections?.[id] ?? null),
    findCollaborator: vi.fn(async (collectionId: string) => {
      const status = fixture.memberships?.[collectionId];
      return status === undefined ? null : { status };
    }),
    itemById: vi.fn(async (id: string) => fixture.items?.[id] ?? null),
    listOwned: vi.fn(async () => Object.values(fixture.collections ?? {})),
    listItems: vi.fn(async (id: string) => fixture.itemsByCollection?.[id] ?? []),
    itemVariants: vi.fn(
      async (ids: readonly string[]) =>
        new Map(
          ids.flatMap((id) => {
            const variant = fixture.variants?.[id];
            return variant === undefined ? [] : [[id, variant] as const];
          }),
        ),
    ),
  };
  return { store, gifts: new WishlistGiftsService(store as never) };
}

const wishlist = (visibility: string, id = 'w') => ({
  id,
  kind: 'wishlist',
  ownerId: OWNER,
  visibility,
});

describe('giftTarget', () => {
  it('answers the combination the owner wished for (TASK-294)', async () => {
    const h = service({
      collections: { w: wishlist('public') },
      items: { i: { id: 'i', collectionId: 'w', entityType: 'product', entityId: 'p' } },
      variants: { i: { variantId: 'navy-m', variantLabel: 'Navy / M' } },
    });
    expect(await h.gifts.giftTarget(sender, 'w', 'i')).toEqual({
      ownerId: OWNER,
      productId: 'p',
      variantId: 'navy-m',
    });
  });

  it('answers the owner and product for a shared wishlist item', async () => {
    const h = service({
      collections: { w: wishlist('public') },
      items: { i: { collectionId: 'w', entityType: 'product', entityId: 'p' } },
    });
    expect(await h.gifts.giftTarget(sender, 'w', 'i')).toEqual({
      ownerId: OWNER,
      productId: 'p',
      variantId: null,
    });
    expect(h.store.findCollaborator).not.toHaveBeenCalled();
  });

  it('refuses a missing collection, another kind, and the owner themselves', async () => {
    expect(await service().gifts.giftTarget(sender, 'w', 'i')).toBeNull();
    expect(
      await service({
        collections: { w: { ...wishlist('public'), kind: 'custom' } },
      }).gifts.giftTarget(sender, 'w', 'i'),
    ).toBeNull();
    expect(
      await service({
        collections: { w: { ...wishlist('public'), ownerId: SENDER } },
      }).gifts.giftTarget(sender, 'w', 'i'),
    ).toBeNull();
  });

  it('lets an accepted collaborator through a private wishlist, and nobody else', async () => {
    const item = { i: { collectionId: 'w', entityType: 'product', entityId: 'p' } };
    expect(
      await service({ collections: { w: wishlist('private') }, items: item }).gifts.giftTarget(
        sender,
        'w',
        'i',
      ),
    ).toBeNull();
    expect(
      await service({
        collections: { w: wishlist('private') },
        memberships: { w: 'pending' },
        items: item,
      }).gifts.giftTarget(sender, 'w', 'i'),
    ).toBeNull();
    expect(
      await service({
        collections: { w: wishlist('private') },
        memberships: { w: 'accepted' },
        items: item,
      }).gifts.giftTarget(sender, 'w', 'i'),
    ).toEqual({
      ownerId: OWNER,
      productId: 'p',
      variantId: null,
    });
  });

  it('refuses an item that is missing, elsewhere, or not a product', async () => {
    const base = { collections: { w: wishlist('unlisted') } };
    expect(await service(base).gifts.giftTarget(sender, 'w', 'i')).toBeNull();
    expect(
      await service({
        ...base,
        items: { i: { collectionId: 'other', entityType: 'product', entityId: 'p' } },
      }).gifts.giftTarget(sender, 'w', 'i'),
    ).toBeNull();
    expect(
      await service({
        ...base,
        items: { i: { collectionId: 'w', entityType: 'business', entityId: 'b' } },
      }).gifts.giftTarget(sender, 'w', 'i'),
    ).toBeNull();
  });
});

describe('publicWishlistProducts', () => {
  it('answers nothing for yourself or a non-positive limit', async () => {
    const h = service({ collections: { w: wishlist('public') } });
    expect(await h.gifts.publicWishlistProducts({ id: OWNER } as Principal, OWNER, 5)).toEqual([]);
    expect(await h.gifts.publicWishlistProducts(sender, OWNER, 0)).toEqual([]);
    expect(h.store.listOwned).not.toHaveBeenCalled();
  });

  it('reads shared and collaborated wishlists only, products only, up to the limit', async () => {
    const h = service({
      collections: {
        pub: wishlist('public', 'pub'),
        priv: wishlist('private', 'priv'),
        joined: wishlist('private', 'joined'),
        custom: { id: 'custom', kind: 'custom', ownerId: OWNER, visibility: 'public' },
      },
      memberships: { joined: 'accepted' },
      itemsByCollection: {
        pub: [
          { entityType: 'product', entityId: 'p1' },
          { entityType: 'business', entityId: 'b1' },
          { entityType: 'product', entityId: 'p1' },
        ],
        priv: [{ entityType: 'product', entityId: 'secret' }],
        joined: [
          { entityType: 'product', entityId: 'p2' },
          { entityType: 'product', entityId: 'p3' },
        ],
        custom: [{ entityType: 'product', entityId: 'nope' }],
      },
    });

    expect(await h.gifts.publicWishlistProducts(sender, OWNER, 10)).toEqual(['p1', 'p2', 'p3']);
    expect(await h.gifts.publicWishlistProducts(sender, OWNER, 2)).toEqual(['p1', 'p2']);
  });
});
