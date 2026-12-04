/**
 * The four form parsers, which is where most of what can go wrong in this app
 * actually lives.
 *
 * A `FormData` is all strings. Turning forty inputs into the shapes the API
 * accepts is where a cleared field becomes `null` or `undefined`, a price
 * becomes an integer or a float, a half-filled pin becomes Null Island, and a
 * grid of forty-two time inputs becomes a weekly schedule — or loses Tuesday
 * afternoon.
 *
 * All four are pure, so all four are tested with no request and no network.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { STOCK_STATUSES, type Category } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import {
  ListingPatchSchema,
  parseListingForm,
  parseServiceAreaForm,
  ServiceAreaFormSchema,
} from '@/lib/listing-form';
import { MAX_INTERVALS_PER_DAY, parseWeeklyHours, rowsForDay } from '@/lib/hours-form';
import {
  fromMinorUnits,
  parseProductForm,
  productCategoryOptions,
  productControlOf,
  productControlsWithErrors,
  ProductWriteSchema,
  splitTags,
  toMinorUnits,
} from '@/lib/product-form';
import { parseVenueForm, splitDates, VenueFormSchema } from '@/lib/venue-form';

function form(entries: Record<string, string | string[]>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) {
    for (const entry of Array.isArray(value) ? value : [value]) data.append(key, entry);
  }
  return data;
}

describe('parseListingForm — absent versus empty', () => {
  it('omits a field the form did not carry', () => {
    // A per-section save posts one section. Everything else must be left alone.
    const patch = parseListingForm(form({ phone: '+442071234567' }));
    expect(Object.keys(patch)).toEqual(['phone']);
  });

  it('clears a field the form carried empty', () => {
    // "Remove my website" has to be expressible, and `null` is how.
    expect(parseListingForm(form({ website: '' }))['website']).toBeNull();
  });

  it('reads specialties as one phrase per line, dropping blanks', () => {
    const patch = parseListingForm(form({ specialties: 'Sourdough\n\n  Rye  \n' }));
    expect(patch['specialties']).toEqual(['Sourdough', 'Rye']);
  });

  it('clears the owner block when the name is emptied', () => {
    // A "meet the owner" section with no name is not a section with an empty
    // heading; it is the absence of one.
    expect(
      parseListingForm(form({ ownerName: '', ownerRole: 'Baker' }))['meetTheOwner'],
    ).toBeNull();
  });

  it('keeps the owner block when the name is there', () => {
    const patch = parseListingForm(form({ ownerName: 'Jo', ownerRole: '', ownerBio: 'Bakes.' }));
    expect(patch['meetTheOwner']).toEqual({ name: 'Jo', role: null, bio: 'Bakes.' });
  });

  it('clears the address when the street line or the country is emptied', () => {
    expect(parseListingForm(form({ line1: '', country: 'GB' }))['address']).toBeNull();
    expect(parseListingForm(form({ line1: '1 St', country: '' }))['address']).toBeNull();
  });

  it('sends `locality`, which is what the contract calls it', () => {
    /*
     * `apps/web` sent `city` here and `BusinessAddressSchema` is `.strict()`,
     * so every add-a-business submission was refused with
     * `Unrecognized key: "city"` from P29 until P33 found it. The field name is
     * pinned so the same mistake cannot be made twice.
     */
    const patch = parseListingForm(form({ line1: '1 St', country: 'gb', locality: 'London' }));
    expect(patch['address']).toMatchObject({ locality: 'London' });
    expect(JSON.stringify(patch)).not.toContain('"city"');
  });

  it('refuses half a pin rather than sending Null Island', () => {
    // `(0, 0)` is what a form submits when the map never loaded, and the API
    // refuses it precisely because it looks like a real place.
    expect(parseListingForm(form({ latitude: '51.5', longitude: '' }))['coordinates']).toBeNull();
    expect(parseListingForm(form({ latitude: '', longitude: '' }))['coordinates']).toBeNull();
  });

  it('sends a whole pin', () => {
    expect(parseListingForm(form({ latitude: '51.5', longitude: '-0.1' }))['coordinates']).toEqual({
      latitude: 51.5,
      longitude: -0.1,
    });
  });

  it('produces something the patch schema accepts', () => {
    const patch = parseListingForm(
      form({
        description: 'A bakery.',
        line1: '1 St',
        country: 'gb',
        latitude: '51.5',
        longitude: '-0.1',
        priceLevel: '2',
        yearsInBusiness: '12',
      }),
    );
    const parsed = ListingPatchSchema.safeParse(patch);
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.address?.country).toBe('GB');
  });
});

describe('parseServiceAreaForm', () => {
  it('reads a named place', () => {
    const parsed = ServiceAreaFormSchema.safeParse(
      parseServiceAreaForm(
        form({ shape: 'location', locationId: '11111111-1111-4111-8111-111111111111' }),
      ),
    );
    expect(parsed.success).toBe(true);
  });

  it('converts kilometres to metres once', () => {
    const area = parseServiceAreaForm(
      form({ shape: 'radius', centerLatitude: '51.5', centerLongitude: '-0.1', radiusKm: '12.5' }),
    );
    expect(area['radiusM']).toBe(12_500);
  });

  it('refuses a radius with no centre', () => {
    const parsed = ServiceAreaFormSchema.safeParse(
      parseServiceAreaForm(form({ shape: 'radius', radiusKm: '10' })),
    );
    expect(parsed.success).toBe(false);
  });

  it('refuses two shapes at once, mirroring the API', () => {
    const parsed = ServiceAreaFormSchema.safeParse({
      label: null,
      locationId: '11111111-1111-4111-8111-111111111111',
      center: { latitude: 51.5, longitude: -0.1 },
      radiusM: 5_000,
    });
    expect(parsed.success).toBe(false);
  });
});

describe('parseWeeklyHours', () => {
  it('reads a day with one interval', () => {
    const result = parseWeeklyHours(form({ 'day-1-opens-0': '09:00', 'day-1-closes-0': '17:00' }));
    expect(result.ok && result.hours).toEqual({ '1': [{ opens: '09:00', closes: '17:00' }] });
  });

  it('reads a split shift without losing the second half', () => {
    const result = parseWeeklyHours(
      form({
        'day-2-opens-0': '09:00',
        'day-2-closes-0': '12:00',
        'day-2-opens-1': '14:00',
        'day-2-closes-1': '18:00',
      }),
    );
    expect(result.ok && result.hours['2']).toHaveLength(2);
  });

  it('treats an empty pair as a deleted interval, and an empty day as closed', () => {
    const result = parseWeeklyHours(form({ 'day-3-opens-0': '', 'day-3-closes-0': '' }));
    // Absent rather than `[]`: the engine reads a missing key as closed, and
    // the two would be indistinguishable in the JSON anyway.
    expect(result.ok && result.hours).toEqual({});
  });

  it('refuses half an interval, naming the side that is missing', () => {
    const result = parseWeeklyHours(form({ 'day-4-opens-0': '09:00', 'day-4-closes-0': '' }));
    expect(result.ok).toBe(false);
    expect(!result.ok && result.failure.fieldErrors[0]?.path).toBe('day-4-closes-0');
  });

  it('accepts 24:00, which is how a shop says "until midnight"', () => {
    // `closes <= opens` is overnight, so `00:00` would read as "closes
    // twenty-four hours later".
    const result = parseWeeklyHours(form({ 'day-5-opens-0': '18:00', 'day-5-closes-0': '24:00' }));
    expect(result.ok).toBe(true);
  });

  it('refuses a time that is not one', () => {
    expect(parseWeeklyHours(form({ 'day-6-opens-0': '9am', 'day-6-closes-0': '5pm' })).ok).toBe(
      false,
    );
  });

  it('reads at most the API ceiling', () => {
    expect(MAX_INTERVALS_PER_DAY).toBe(6);
  });
});

describe('rowsForDay', () => {
  it('pads to a fixed number of slots, so the field names stay stable', () => {
    const rows = rowsForDay({ '1': [{ opens: '09:00', closes: '17:00' }] }, '1', 3);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toEqual({ opens: '09:00', closes: '17:00' });
    expect(rows[2]).toEqual({ opens: '', closes: '' });
  });

  it('truncates rather than growing the grid under somebody mid-edit', () => {
    const six = Array.from({ length: 6 }, () => ({ opens: '09:00', closes: '10:00' }));
    expect(rowsForDay({ '1': six }, '1', 3)).toHaveLength(3);
  });
});

describe('money', () => {
  it('converts to minor units once, rounding rather than truncating', () => {
    expect(toMinorUnits('12.50')).toBe(1250);
    expect(toMinorUnits('12.345')).toBe(1235);
    expect(toMinorUnits('0')).toBe(0);
  });

  it('reads an empty price as null, never as zero', () => {
    // "From £12", "free" and "we do not list a price" are three things.
    expect(toMinorUnits('')).toBeNull();
    expect(toMinorUnits('   ')).toBeNull();
  });

  it('refuses a negative or unparseable amount', () => {
    expect(toMinorUnits('-5')).toBeNull();
    expect(toMinorUnits('twelve')).toBeNull();
  });

  it('round-trips back into the input', () => {
    expect(fromMinorUnits(1250)).toBe('12.50');
    expect(fromMinorUnits(null)).toBe('');
  });

  it('never produces a float on the wire', () => {
    for (const value of ['0.01', '1.005', '99999.99']) {
      expect(Number.isInteger(toMinorUnits(value))).toBe(true);
    }
  });
});

describe('parseProductForm', () => {
  it('omits the currency rather than sending an empty one', () => {
    // The API falls back to `locale.default_currency`, which is the right
    // answer for a business that has not chosen.
    expect(Object.keys(parseProductForm(form({ name: 'Loaf', currency: '' })))).not.toContain(
      'currency',
    );
  });

  it('uppercases a currency somebody typed in lower case', () => {
    expect(parseProductForm(form({ name: 'Loaf', currency: 'gbp' }))['currency']).toBe('GBP');
  });

  it('splits and de-duplicates tags', () => {
    expect(splitTags('gift, hand made ,, gift')).toEqual(['gift', 'hand made']);
  });

  it('keeps the image order the gallery editor produced', () => {
    const ids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
    expect(parseProductForm(form({ name: 'Loaf', images: ids }))['images']).toEqual(ids);
  });
});

function catalogue(locale: string): { products: { stockStatuses: Record<string, string> } } {
  return JSON.parse(
    readFileSync(resolve(import.meta.dirname, `../../messages/${locale}.json`), 'utf8'),
  );
}

describe('product stock — the API vocabulary, worded in both languages', () => {
  // The editor once offered `low_stock` and `made_to_order`, which the API's
  // `@IsIn(STOCK_STATUSES)` refused: every save choosing them answered a bare
  // "Validation failed" and React emptied the form (prod, 2026-12-04).
  it.each(STOCK_STATUSES)('accepts %s, the value the API accepts', (status) => {
    const parsed = ProductWriteSchema.safeParse(
      parseProductForm(form({ name: 'Loaf', stockStatus: status })),
    );
    expect(parsed.success).toBe(true);
  });

  it.each(['low_stock', 'made_to_order'])('refuses %s before any request', (status) => {
    const parsed = ProductWriteSchema.safeParse(
      parseProductForm(form({ name: 'Loaf', stockStatus: status })),
    );
    expect(parsed.success).toBe(false);
  });

  it.each(['en', 'es'])('labels exactly the API statuses in %s', (locale) => {
    expect(Object.keys(catalogue(locale).products.stockStatuses).toSorted()).toEqual(
      [...STOCK_STATUSES].toSorted(),
    );
  });
});

function fieldError(path: string): { path: string; code: string; message: string } {
  return { path, code: 'invalid', message: 'x' };
}

describe('product refusals — said on the box they are about', () => {
  // The editor answered every refused save with a bare "Validation failed" and
  // marked no box (prod, 2026-12-04).
  it.each([
    ['name', 'name'],
    ['priceMinor', 'price'],
    ['currency', 'currency'],
    ['categoryId', 'categoryId'],
    ['tags', 'tags'],
    ['tags.3', 'tags'],
    ['stockStatus', 'stockStatus'],
    ['url', 'url'],
    ['images.1', 'images'],
  ])('puts %s on the %s box', (path, control) => {
    expect(productControlOf(path)).toBe(control);
  });

  it('names no box for a path the form does not hold', () => {
    expect(productControlOf('featured')).toBeNull();
    expect(productControlOf('')).toBeNull();
  });

  it('lists each flagged box once, in form order', () => {
    expect(
      productControlsWithErrors([
        fieldError('stockStatus'),
        fieldError('tags.1'),
        fieldError('tags.0'),
        fieldError('name'),
      ]),
    ).toEqual(['name', 'tags', 'stockStatus']);
  });

  it('refuses a price nobody can read on the price box, rather than saving no price', () => {
    const parsed = ProductWriteSchema.safeParse(
      parseProductForm(form({ name: 'Loaf', price: 'abc' })),
    );
    expect(parsed.success).toBe(false);
    expect(parsed.success ? [] : parsed.error.issues.map((issue) => issue.path.join('.'))).toEqual([
      'priceMinor',
    ]);
  });

  it('still reads an empty price as no price', () => {
    expect(parseProductForm(form({ name: 'Loaf', price: '' }))['priceMinor']).toBeNull();
  });
});

let nextCategory = 0;
function categoryRow(overrides: Partial<Category> & Pick<Category, 'slug' | 'name'>): Category {
  nextCategory += 1;
  return {
    id: `00000000-0000-4000-8000-${String(nextCategory).padStart(12, '0')}`,
    kind: 'product',
    parentId: null,
    icon: null,
    imageUrl: null,
    synonyms: [],
    seo: {},
    status: 'active',
    position: 0,
    createdAt: '2026-12-04T00:00:00.000Z',
    updatedAt: '2026-12-04T00:00:00.000Z',
    ...overrides,
  };
}

const tooBroad = (name: string): string => `${name} (too broad)`;

describe('product categories — the most specific only (TASK-257b)', () => {
  const food = categoryRow({ slug: 'food-drink', name: 'Food & Drink' });
  const desserts = categoryRow({
    slug: 'desserts',
    name: 'Desserts',
    parentId: food.id,
    position: 2,
  });
  const drinks = categoryRow({ slug: 'drinks', name: 'Drinks', parentId: food.id, position: 100 });
  const gifts = categoryRow({ slug: 'flowers-gifts', name: 'Flowers & Gifts' });
  const retired = categoryRow({
    slug: 'retired',
    name: 'Retired',
    parentId: food.id,
    status: 'disabled',
  });
  const rows = [drinks, gifts, retired, food, desserts];

  it('offers each kind under its path, and a root only when it has no kinds', () => {
    expect(productCategoryOptions(rows, null, tooBroad)).toEqual([
      { value: '', label: '—' },
      { value: gifts.id, label: 'Flowers & Gifts' },
      { value: desserts.id, label: 'Food & Drink › Desserts' },
      { value: drinks.id, label: 'Food & Drink › Drinks' },
    ]);
  });

  it('keeps a product’s current root that has kinds, worded as too broad', () => {
    const options = productCategoryOptions(rows, food.id, tooBroad);
    expect(options.at(-1)).toEqual({ value: food.id, label: 'Food & Drink (too broad)' });
    expect(options.filter((option) => option.value === food.id)).toHaveLength(1);
  });

  it('adds nothing for a current category it offers, or one it cannot find', () => {
    expect(productCategoryOptions(rows, drinks.id, tooBroad)).toHaveLength(4);
    expect(productCategoryOptions(rows, 'gone', tooBroad)).toHaveLength(4);
  });

  it('words the hint and the too-broad choice in both languages', () => {
    for (const locale of ['en', 'es']) {
      const products = (
        JSON.parse(
          readFileSync(resolve(import.meta.dirname, `../../messages/${locale}.json`), 'utf8'),
        ) as { products: Record<string, unknown> }
      ).products;
      expect(typeof products['categoryHint']).toBe('string');
      expect(products['categoryTooBroad']).toEqual(expect.stringContaining('{name}'));
    }
  });
});

describe('parseVenueForm', () => {
  it('sends the flag alone when the capability goes off', () => {
    /*
     * The API clears capacity, pricing and availability itself. A hidden field
     * carrying last month's prices into an "off" request is how they come back
     * the next time somebody ticks the box.
     */
    expect(parseVenueForm(form({ venueCapable: 'false', venueCapacity: '40' }))).toEqual({
      venueCapable: false,
    });
  });

  it('requires a capacity when it is on', () => {
    const parsed = VenueFormSchema.safeParse(parseVenueForm(form({ venueCapable: 'on' })));
    expect(parsed.success).toBe(false);
  });

  it('reads pricing in minor units with the currency it was given', () => {
    const venue = parseVenueForm(
      form({
        venueCapable: 'on',
        venueCapacity: '40',
        venueCurrency: 'eur',
        venueFlat: '250.00',
        venuePerPerson: '12.50',
      }),
    ) as { venuePricing: Record<string, unknown> };

    expect(venue.venuePricing).toMatchObject({
      currency: 'EUR',
      flat: 25_000,
      perPerson: 1_250,
    });
  });

  it('drops the price list when no currency was given', () => {
    // An amount with no currency is a number nobody can charge.
    const venue = parseVenueForm(
      form({ venueCapable: 'on', venueCapacity: '40', venueFlat: '250' }),
    );
    expect(venue['venuePricing']).toBeNull();
  });

  it('accepts a week with only some days set', () => {
    /*
     * In zod 4 a `record` with an enum key is **exhaustive**, so the first
     * version of `VenueFormSchema` demanded all seven weekdays and refused a
     * venue that takes bookings on Friday evenings and nothing else — six
     * "required" errors on days it had deliberately left empty.
     * `WeeklyHoursSchema` in `@jeiger/contracts` uses `partialRecord`; so does
     * this now. Found by the browser spec, pinned here.
     */
    const parsed = VenueFormSchema.safeParse(
      parseVenueForm(
        form({
          venueCapable: 'on',
          venueCapacity: '40',
          'day-5-opens-0': '18:00',
          'day-5-closes-0': '23:00',
        }),
      ),
    );
    expect(parsed.success).toBe(true);
  });

  it('accepts a venue with no availability set at all', () => {
    const parsed = VenueFormSchema.safeParse(
      parseVenueForm(form({ venueCapable: 'on', venueCapacity: '40' })),
    );
    expect(parsed.success).toBe(true);
  });

  it('reuses the hours grid for the availability calendar', () => {
    const venue = parseVenueForm(
      form({
        venueCapable: 'on',
        venueCapacity: '40',
        'day-5-opens-0': '18:00',
        'day-5-closes-0': '23:00',
      }),
    ) as { venueAvailability: { weekly: Record<string, unknown> } };

    expect(venue.venueAvailability.weekly).toEqual({
      '5': [{ opens: '18:00', closes: '23:00' }],
    });
  });

  it('keeps only well-formed blackout dates', () => {
    expect(splitDates('2026-12-25\nnot-a-date, 2026-12-26\n2026-12-25')).toEqual([
      '2026-12-25',
      '2026-12-26',
    ]);
  });
});
