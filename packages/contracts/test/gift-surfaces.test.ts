/**
 * "Gift this" as the surfaces draw it (P94d): the checkout path the phone opens
 * and the web's wishlist rows link to, and when a collection row offers it.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  COLLECTION_ENTITY_TYPES,
  COLLECTION_KINDS,
  COLLECTION_RELATIONS,
  GIFT_CHECKOUT_PATH,
  RECEIVED_GIFTS_PATH,
  SENT_GIFTS_PATH,
  giftCheckoutPath,
  receivedGiftPath,
  wishlistRowGiftable,
} from '../src/index.js';

const PRODUCT = '0b7a3f64-1c1e-4f3a-9d2b-2f6f3b8a0c11';
const LIST = '6f1d2a9e-3b4c-4d5e-8f60-718293a4b5c6';
const ITEM = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';

describe('giftCheckoutPath', () => {
  it('names the product alone for a gift from a product', () => {
    const path = giftCheckoutPath(PRODUCT);
    expect(path).toBe(`${GIFT_CHECKOUT_PATH}?productId=${PRODUCT}`);
    expect(giftCheckoutPath(PRODUCT, null)).toBe(path);
  });

  it('carries the list and the row the web page reads as a wishlist gift', () => {
    const url = new URL(
      giftCheckoutPath(PRODUCT, { collectionId: LIST, itemId: ITEM }),
      'https://jeiger.com',
    );
    expect(url.pathname).toBe(GIFT_CHECKOUT_PATH);
    // The three names apps/web `/gifts/new` reads, and nothing about the owner.
    expect(Object.fromEntries(url.searchParams)).toEqual({
      productId: PRODUCT,
      collectionId: LIST,
      itemId: ITEM,
    });
  });

  it('cannot be steered by what an id contains', () => {
    fc.assert(
      fc.property(fc.string(), fc.string(), fc.string(), (productId, collectionId, itemId) => {
        const url = new URL(giftCheckoutPath(productId, { collectionId, itemId }), 'https://x.y');
        expect(url.pathname).toBe(GIFT_CHECKOUT_PATH);
        expect(url.searchParams.get('productId')).toBe(productId);
        expect(url.searchParams.get('collectionId')).toBe(collectionId);
        expect(url.searchParams.get('itemId')).toBe(itemId);
      }),
    );
  });
});

describe('the list paths', () => {
  it('are the paths the seeded gift copy links to', () => {
    expect(SENT_GIFTS_PATH).toBe('/gifts/sent');
    expect(receivedGiftPath(ITEM)).toBe(`${RECEIVED_GIFTS_PATH}/${ITEM}`);
    expect(receivedGiftPath('a/b')).toBe(`${RECEIVED_GIFTS_PATH}/a%2Fb`);
  });
});

describe('wishlistRowGiftable', () => {
  it('offers a product on somebody else’s Wishlist, and nothing else', () => {
    for (const kind of COLLECTION_KINDS) {
      for (const relation of [...COLLECTION_RELATIONS, undefined]) {
        for (const entityType of COLLECTION_ENTITY_TYPES) {
          expect(wishlistRowGiftable({ kind, relation }, { entityType })).toBe(
            kind === 'wishlist' && relation !== 'owner' && entityType === 'product',
          );
        }
      }
    }
  });
});
