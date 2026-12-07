/**
 * Venues, spaces and courts say Open, Fully booked or Temporarily closed —
 * TASK-275 (`BIZ-3`, PRD §12 q1491).
 */

import { describe, expect, it } from 'vitest';

import {
  BOOKING_STOCK_STATUSES,
  FEED_HIDDEN_STOCK_STATUSES,
  GOODS_STOCK_STATUSES,
  STOCK_STATUSES,
  StockStatusSchema,
  stockAvailabilityOf,
  stockGiftable,
  stockStatusInVocabulary,
  stockVocabularyOf,
  stockVocabularyOfRoot,
} from '../src/index.js';

describe('booking stock statuses', () => {
  it('extends the goods four without changing them', () => {
    expect(STOCK_STATUSES.slice(0, 4)).toEqual([
      'in_stock',
      'out_of_stock',
      'preorder',
      'discontinued',
    ]);
    expect(STOCK_STATUSES).toHaveLength(
      GOODS_STOCK_STATUSES.length + BOOKING_STOCK_STATUSES.length,
    );
    for (const status of BOOKING_STOCK_STATUSES) {
      expect(StockStatusSchema.parse(status)).toBe(status);
    }
  });

  it('gifts what is bookable now or ahead, never what is full or closed', () => {
    expect(STOCK_STATUSES.filter((status) => stockGiftable(status))).toEqual([
      'in_stock',
      'preorder',
      'open',
      'limited_availability',
      'opening_soon',
    ]);
  });

  it('hides only what never comes back from the home feed', () => {
    expect([...FEED_HIDDEN_STOCK_STATUSES]).toEqual(['discontinued', 'permanently_closed']);
    expect(stockAvailabilityOf('fully_booked')).toBe('paused');
  });

  it('offers the booking words under the three booking roots only', () => {
    expect(stockVocabularyOfRoot('sports-recreation')).toBe('booking');
    expect(stockVocabularyOfRoot('events-venues')).toBe('booking');
    expect(stockVocabularyOfRoot('hotels-lodging')).toBe('booking');
    expect(stockVocabularyOfRoot('food-drink')).toBe('goods');
    expect(stockVocabularyOfRoot(null)).toBe('goods');
  });

  it('carries a status across to the same meaning in the other vocabulary', () => {
    expect(stockStatusInVocabulary('in_stock', 'booking')).toBe('open');
    expect(stockStatusInVocabulary('out_of_stock', 'booking')).toBe('fully_booked');
    expect(stockStatusInVocabulary('preorder', 'booking')).toBe('opening_soon');
    expect(stockStatusInVocabulary('discontinued', 'booking')).toBe('permanently_closed');
    expect(stockStatusInVocabulary('temporarily_closed', 'goods')).toBe('out_of_stock');
    expect(stockStatusInVocabulary('limited_availability', 'goods')).toBe('in_stock');
    for (const status of STOCK_STATUSES) {
      const vocabulary = stockVocabularyOf(status);
      expect(stockStatusInVocabulary(status, vocabulary)).toBe(status);
      for (const target of ['goods', 'booking'] as const) {
        expect(stockAvailabilityOf(stockStatusInVocabulary(status, target))).toBe(
          stockAvailabilityOf(status),
        );
      }
    }
  });
});
