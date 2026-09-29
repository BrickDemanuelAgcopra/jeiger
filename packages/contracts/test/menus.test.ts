import { describe, expect, it } from 'vitest';

import {
  FEE_STREAM_CATALOGUE,
  MENU_DRAFT_MAX_ITEMS,
  MenuDraftSchema,
  MenuItemWriteSchema,
  MenuUpdateSchema,
  MenuVisionOutputSchema,
  configKey,
  dietaryLabelsFor,
  dietaryMarksOf,
  OrderReferralCreateSchema,
  OrderingCallbackEventSchema,
  payerAudiencesOf,
  parsePrintedPrice,
} from '../src/index.js';

describe('parsePrintedPrice (P98a · RST-3)', () => {
  it.each([
    ['12.50', 'USD', 1250],
    ['$12.50', 'USD', 1250],
    ['12,50 €', 'EUR', 1250],
    ['USD 9', 'USD', 900],
    ['9.5', 'USD', 950],
    ['1200', 'JPY', 1200],
    ['¥1200', 'JPY', 1200],
    ['12000000', 'VND', 12_000_000],
    ['100000000', 'JPY', 100_000_000],
    ['1000000.00', 'USD', 100_000_000],
  ])('reads %s in %s as %d minor units', (text, currency, minor) => {
    expect(parsePrintedPrice(text, currency)).toBe(minor);
  });

  it.each([
    ['market price', 'USD'],
    ['12/18', 'USD'],
    ['1,250.00', 'USD'],
    ['12.505', 'USD'],
    ['12.5', 'JPY'],
    ['', 'USD'],
    ['from 9', 'USD'],
    // Past the typo guard, however it is written.
    ['100000001', 'JPY'],
    ['1000000.01', 'USD'],
    ['1234567890', 'VND'],
  ])('answers null for %s in %s rather than guessing', (text, currency) => {
    expect(parsePrintedPrice(text, currency)).toBeNull();
  });

  it('answers null for no text', () => {
    expect(parsePrintedPrice(null, 'USD')).toBeNull();
    expect(parsePrintedPrice(undefined, 'USD')).toBeNull();
  });
});

describe('menu schemas', () => {
  it('fills an item’s defaults and refuses a duplicated dietary key or photo', () => {
    expect(MenuItemWriteSchema.parse({ name: 'Soup' })).toEqual({
      name: 'Soup',
      description: null,
      priceMinor: null,
      dietary: [],
      popular: false,
      photoIds: [],
      available: true,
      position: 0,
    });
    expect(
      MenuItemWriteSchema.safeParse({ name: 'Soup', dietary: ['vegan', 'vegan'] }).success,
    ).toBe(false);
    expect(MenuItemWriteSchema.safeParse({ name: 'Soup', priceMinor: -1 }).success).toBe(false);
    expect(MenuItemWriteSchema.safeParse({ name: 'Soup', priceMinor: 1.5 }).success).toBe(false);
  });

  it('never lets an update re-denominate a menu', () => {
    expect(MenuUpdateSchema.safeParse({ name: 'Dinner', currency: 'EUR' }).success).toBe(false);
  });

  it('drops keys a model adds but holds the reviewed draft strictly', () => {
    const output = MenuVisionOutputSchema.parse({
      sections: [{ name: 'Mains', items: [{ name: 'Pie', price: '9', confidence: 0.9 }] }],
      note: 'extra',
    });
    expect(output).toEqual({ sections: [{ name: 'Mains', items: [{ name: 'Pie', price: '9' }] }] });
    expect(
      MenuDraftSchema.safeParse({
        name: 'Menu',
        sections: [{ name: 'Mains', items: [{ name: 'Pie', confidence: 0.9 }] }],
      }).success,
    ).toBe(false);
  });

  it('caps a draft at the item limit across sections', () => {
    const items = Array.from({ length: MENU_DRAFT_MAX_ITEMS / 2 + 1 }, (_, index) => ({
      name: `Dish ${index}`,
    }));
    const result = MenuDraftSchema.safeParse({
      name: 'Menu',
      sections: [
        { name: 'A', items },
        { name: 'B', items },
      ],
    });
    expect(result.success).toBe(false);
  });
});

describe('ordering', () => {
  it('defaults a referral to the business page', () => {
    expect(
      OrderReferralCreateSchema.parse({ linkId: '00000000-0000-4000-8000-000000000001' }),
    ).toEqual({ linkId: '00000000-0000-4000-8000-000000000001', surface: 'business_page' });
    expect(
      OrderReferralCreateSchema.safeParse({
        linkId: '00000000-0000-4000-8000-000000000001',
        surface: 'admin',
      }).success,
    ).toBe(false);
  });

  it('refuses a callback event with a negative or fractional subtotal', () => {
    const event = {
      providerOrderId: 'o-1',
      reference: null,
      status: 'completed',
      subtotalMinor: 1200,
      currency: 'USD',
      occurredAt: '2026-09-28T12:00:00Z',
    };
    expect(OrderingCallbackEventSchema.safeParse(event).success).toBe(true);
    expect(OrderingCallbackEventSchema.safeParse({ ...event, subtotalMinor: -1 }).success).toBe(
      false,
    );
    expect(OrderingCallbackEventSchema.safeParse({ ...event, subtotalMinor: 1.5 }).success).toBe(
      false,
    );
  });

  it('catalogues commission_ordering outside MON-2, paid on a business’s order', () => {
    expect(FEE_STREAM_CATALOGUE.commission_ordering).toEqual({ wave: null, named: null });
    expect(payerAudiencesOf('commission_ordering')).toEqual(['business']);
  });

  it('ships `direct` as the only ordering provider and a vision prompt nobody registered', () => {
    expect(configKey('ordering.providers')?.default).toEqual(['direct']);
    expect(configKey('ordering.attribution_window_hours')?.default).toBe(24);
    expect(configKey('menu.vision_prompt_key')?.default).toBe('restaurant.menu_vision');
  });
});

function attribute(key: string, position: number, status = 'active') {
  return { key, label: key.toUpperCase(), status, position };
}

describe('dietary marks (P98c · RST-3, PRD §12 q885)', () => {
  const tree = [
    { key: 'amenities', status: 'active', attributes: [attribute('wifi', 0)] },
    {
      key: 'dietary',
      status: 'active',
      attributes: [attribute('vegan', 2), attribute('halal', 0), attribute('kosher', 1, 'retired')],
    },
  ];

  it('reads the active marks of the active dietary group, in the administrator’s order', () => {
    expect(dietaryMarksOf(tree)).toEqual([
      { key: 'halal', label: 'HALAL' },
      { key: 'vegan', label: 'VEGAN' },
    ]);
  });

  it('offers nothing while the group is retired or absent', () => {
    expect(dietaryMarksOf([{ ...tree[1]!, status: 'retired' }])).toEqual([]);
    expect(dietaryMarksOf([tree[0]!])).toEqual([]);
  });

  it('labels a dish in the catalogue’s order and drops a mark the catalogue no longer lists', () => {
    const marks = dietaryMarksOf(tree);
    expect(dietaryLabelsFor({ dietary: ['vegan', 'kosher', 'halal'] }, marks)).toEqual([
      'HALAL',
      'VEGAN',
    ]);
  });
});
