/**
 * P84a · `gift-ai.ts` — a model may order the list it was given and say why,
 * and it may not add to it.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  AI_REASON_MAX,
  GIFT_SUGGESTION_MAX,
  parseGiftSuggestions,
  productTag,
  type AiCandidate,
  type GiftCandidateProduct,
} from '../src/index.js';

const CANDLE = '11111111-8484-4848-8484-848484848484';
const MUG = '22222222-8484-4848-8484-848484848484';
const SHOP = '33333333-8484-4848-8484-848484848484';

const candidates: readonly AiCandidate<GiftCandidateProduct>[] = [
  {
    tag: productTag(0),
    value: {
      productId: CANDLE,
      productName: 'Beeswax candle',
      businessId: SHOP,
      businessName: 'Hive & Wick',
    },
  },
  {
    tag: productTag(1),
    value: {
      productId: MUG,
      productName: 'Stoneware mug',
      businessId: SHOP,
      businessName: 'Hive & Wick',
    },
  },
];

const answer = (suggestions: unknown[]): string => JSON.stringify({ suggestions });

describe('parseGiftSuggestions', () => {
  it('resolves tags back to the products they stand for', () => {
    const items = parseGiftSuggestions(
      answer([{ product: 'P2', why: 'They drink a lot of tea.' }]),
      candidates,
    );

    expect(items).toEqual([
      {
        productId: MUG,
        productName: 'Stoneware mug',
        businessId: SHOP,
        businessName: 'Hive & Wick',
        why: 'They drink a lot of tea.',
      },
    ]);
  });

  it('keeps the model’s order', () => {
    // It was asked to rank. Re-sorting its answer by anything the platform
    // knows would be the platform's ranking presented as the model's.
    const items = parseGiftSuggestions(
      answer([
        { product: 'P2', why: 'Tea.' },
        { product: 'P1', why: 'Candles.' },
      ]),
      candidates,
    );

    expect(items?.map((item) => item.productId)).toEqual([MUG, CANDLE]);
  });

  it('drops an invented tag, a repeat, and an entry with no reason', () => {
    const items = parseGiftSuggestions(
      answer([
        { product: 'P9', why: 'Invented.' },
        { product: 'P1', why: 'Candles.' },
        { product: 'P1', why: 'Candles again.' },
        { product: 'P2', why: '   ' },
      ]),
      candidates,
    );

    expect(items?.map((item) => item.productId)).toEqual([CANDLE]);
  });

  it('refuses prose, the wrong shape, and an answer in which nothing was real', () => {
    expect(parseGiftSuggestions('How about flowers?', candidates)).toBeNull();
    expect(parseGiftSuggestions(JSON.stringify({ items: [] }), candidates)).toBeNull();
    expect(
      parseGiftSuggestions(answer([{ product: 'P9', why: 'Invented.' }]), candidates),
    ).toBeNull();
  });

  it('never answers a product nobody offered, whatever the model writes', () => {
    const offered = new Set(candidates.map((candidate) => candidate.value.productId));
    fc.assert(
      fc.property(fc.string(), (text) => {
        const items = parseGiftSuggestions(text, candidates);
        if (items === null) return true;
        return (
          items.length > 0 &&
          items.length <= GIFT_SUGGESTION_MAX &&
          items.every(
            (item) =>
              offered.has(item.productId) &&
              item.why.length > 0 &&
              item.why.length <= AI_REASON_MAX,
          )
        );
      }),
    );
  });
});
