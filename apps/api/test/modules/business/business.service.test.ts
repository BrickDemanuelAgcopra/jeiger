/**
 * `BusinessService` — `BIZ-1`'s listing, and the rules that are `config` rather
 * than constants.
 *
 * The properties worth pinning, each because getting it wrong is invisible
 * until somebody complains:
 *
 * 1. **Every length and limit comes from `ConfigStore`.** The fake resolves the
 *    real catalogue defaults, so these assert the behaviour ADR-026's working
 *    defaults produce — and an override changes the answer, which is the whole
 *    point of the key existing.
 * 2. **The region is derived from the listing's own location**, never from a
 *    caller-supplied field, so a `region`-scoped key resolves at the market the
 *    business is actually in.
 * 3. **`name` is not patchable.** Feature map §7 puts the rename behind the §8
 *    queue, and a `PATCH` that accepted one would be that approval step with no
 *    approval in it.
 * 4. **Highlights are refused against a vocabulary that ships empty.** That is
 *    the placeholder working rather than a stub: the gate is real, the list is
 *    an administrator's.
 * 5. **The pin is validated three ways** — off the earth, Null Island, and
 *    outside the location it claims.
 */

import { describe, expect, it } from 'vitest';

import { BusinessEvents } from '../../../src/modules/business/business.events.js';
import { BUSINESS_AUDIT_ACTIONS } from '../../../src/modules/business/business.constants.js';
import {
  BusinessService,
  slugify,
} from '../../../src/modules/business/listing/business.service.js';
import {
  ADMIN,
  ATTRIBUTE,
  BUSINESS,
  DENTIST,
  FakeAttributeService,
  FakeAudit,
  FakeBusinessStore,
  FakeCategoryService,
  FakeEventBus,
  FakeLocationService,
  LOCATION,
  OWNER,
  RESTAURANT,
  businessRow,
  fakeConfig,
  fakeDataSource,
} from './support/fakes.js';

function build(
  configOverrides: Record<string, unknown> = {},
  locations = new FakeLocationService(),
) {
  const store = new FakeBusinessStore();
  const audit = new FakeAudit();
  const bus = new FakeEventBus();
  const businesses = new BusinessService(
    fakeDataSource(),
    store as never,
    fakeConfig(configOverrides),
    new FakeCategoryService() as never,
    new FakeAttributeService() as never,
    locations as never,
    audit as never,
    new BusinessEvents(bus as never),
  );
  return { store, audit, bus, businesses, locations };
}

describe('slugs', () => {
  it('folds a name into a URL segment', () => {
    expect(slugify("Joe's Bakery")).toBe('joes-bakery');
    expect(slugify('Café Crème & Co.')).toBe('cafe-creme-co');
    expect(slugify('  Blue   Bottle  ')).toBe('blue-bottle');
  });

  it('numbers a collision rather than randomising it', async () => {
    const { businesses, store } = build();
    store.put(businessRow({ id: BUSINESS, slug: 'joes-bakery' }));

    const created = await businesses.create(
      { name: "Joe's Bakery", categoryIds: [RESTAURANT] },
      OWNER,
    );
    expect(created.slug).toBe('joes-bakery-2');
  });

  it('honours business.slug_max_length', async () => {
    const { businesses } = build({ 'business.slug_max_length': 12 });
    const created = await businesses.create(
      { name: 'The Extremely Long Bakery Name', categoryIds: [RESTAURANT] },
      OWNER,
    );
    expect(created.slug.length).toBeLessThanOrEqual(12);
  });
});

describe('config-driven limits', () => {
  it('refuses a description longer than business.description_max_length', async () => {
    const { businesses, store } = build({ 'business.description_max_length': 10 });
    store.put(businessRow({ id: BUSINESS }));

    await expect(
      businesses.update(BUSINESS, { description: 'far too long to fit' }, OWNER),
    ).rejects.toMatchObject({ reason: 'too_long' });
  });

  it('refuses more specialties than business.specialties_max', async () => {
    const { businesses, store } = build({ 'business.specialties_max': 2 });
    store.put(businessRow({ id: BUSINESS }));

    await expect(
      businesses.update(BUSINESS, { specialties: ['a', 'b', 'c'] }, OWNER),
    ).rejects.toMatchObject({ reason: 'too_many' });
  });

  it('refuses more categories than catalog.max_categories_per_business', async () => {
    const { businesses } = build({ 'catalog.max_categories_per_business': 1 });

    await expect(
      businesses.create({ name: 'Two Trades', categoryIds: [RESTAURANT, DENTIST] }, OWNER),
    ).rejects.toMatchObject({ reason: 'too_many' });
  });

  it('resolves a region-scoped key at the listing’s own country', async () => {
    const locations = new FakeLocationService('CA');
    const { businesses } = build({}, locations);
    const context = await businesses.configContext(LOCATION);
    expect(context).toEqual({ region: 'CA' });
  });

  it('resolves no region for a listing with no location', async () => {
    const { businesses } = build();
    expect(await businesses.configContext(null)).toEqual({});
  });
});

describe('categories', () => {
  it('refuses a category that is not in the taxonomy', async () => {
    const { businesses } = build();
    await expect(
      businesses.create({ name: 'Nowhere', categoryIds: ['not-a-category'] }, OWNER),
    ).rejects.toMatchObject({ reason: 'unknown_category' });
  });

  it('refuses a primary category that is not one of the listing’s', async () => {
    const { businesses, store } = build();
    store.put(businessRow({ id: BUSINESS }));

    await expect(
      businesses.setCategories(BUSINESS, [RESTAURANT], DENTIST, OWNER),
    ).rejects.toMatchObject({ reason: 'no_primary_category' });
  });

  it('marks exactly one primary', async () => {
    const { businesses, store } = build({ 'catalog.max_categories_per_business': 5 });
    store.put(businessRow({ id: BUSINESS }));

    await businesses.setCategories(BUSINESS, [RESTAURANT, DENTIST], DENTIST, OWNER);
    const held = await store.categoriesOf(BUSINESS);
    expect(held.filter((row) => row.isPrimary).map((row) => row.categoryId)).toEqual([DENTIST]);
  });

  it('publishes business.updated with change: categories', async () => {
    const { businesses, store, bus } = build();
    store.put(businessRow({ id: BUSINESS }));

    await businesses.setCategories(BUSINESS, [RESTAURANT], RESTAURANT, OWNER);
    expect(bus.published).toContainEqual({
      name: 'business.updated',
      payload: { businessId: BUSINESS, change: 'categories' },
    });
  });
});

describe('attributes', () => {
  it('accepts a valid multi-select answer of option ids', async () => {
    const { businesses, store } = build();
    store.put(businessRow({ id: BUSINESS }));

    await businesses.putAttribute(BUSINESS, ATTRIBUTE, ['option-cash'], OWNER);
    expect(await store.attributesOf(BUSINESS)).toEqual([
      { attributeId: ATTRIBUTE, value: ['option-cash'] },
    ]);
  });

  it('refuses an option the attribute does not offer', async () => {
    const { businesses, store } = build();
    store.put(businessRow({ id: BUSINESS }));

    await expect(
      businesses.putAttribute(BUSINESS, ATTRIBUTE, ['option-crypto'], OWNER),
    ).rejects.toMatchObject({ reason: 'invalid_attribute' });
  });

  it('refuses an answer of the wrong shape entirely', async () => {
    const { businesses, store } = build();
    store.put(businessRow({ id: BUSINESS }));

    await expect(
      businesses.putAttribute(BUSINESS, ATTRIBUTE, 'option-cash', OWNER),
    ).rejects.toMatchObject({ reason: 'invalid_attribute' });
  });

  it('refuses an attribute that is not in the catalogue', async () => {
    const { businesses, store } = build();
    store.put(businessRow({ id: BUSINESS }));

    await expect(
      businesses.putAttribute(BUSINESS, 'no-such-attribute', true, OWNER),
    ).rejects.toMatchObject({ reason: 'unknown_attribute' });
  });

  it('applies business.max_attributes_per_business to new answers only', async () => {
    const { businesses, store } = build({ 'business.max_attributes_per_business': 1 });
    store.put(businessRow({ id: BUSINESS }));

    await businesses.putAttribute(BUSINESS, ATTRIBUTE, ['option-cash'], OWNER);
    // Re-answering the same attribute is an update, not a new row.
    await businesses.putAttribute(BUSINESS, ATTRIBUTE, ['option-card'], OWNER);
    expect(await store.countAttributes(BUSINESS)).toBe(1);
  });
});

describe('highlights', () => {
  it('refuses everything while the vocabulary is empty', async () => {
    // `business.highlight_keys` ships `[]`, deliberately: feature map §7 gives
    // the Super Admin "highlight definitions" and names not one.
    const { businesses, store } = build();
    store.put(businessRow({ id: BUSINESS }));

    await expect(businesses.setHighlights(BUSINESS, ['free-wifi'], OWNER)).rejects.toMatchObject({
      reason: 'unknown_highlight',
    });
  });

  it('accepts the empty list, which is the only legal write until then', async () => {
    const { businesses, store } = build();
    store.put(businessRow({ id: BUSINESS }));
    expect(await businesses.setHighlights(BUSINESS, [], OWNER)).toEqual([]);
  });

  it('accepts a key once an administrator has defined it', async () => {
    const { businesses, store } = build({
      'business.highlight_keys': ['free-wifi', 'family-friendly'],
    });
    store.put(businessRow({ id: BUSINESS }));

    expect(await businesses.setHighlights(BUSINESS, ['free-wifi', 'free-wifi'], OWNER)).toEqual([
      'free-wifi',
    ]);
  });
});

describe('the map pin', () => {
  it('refuses Null Island', async () => {
    const { businesses, store } = build();
    store.put(businessRow({ id: BUSINESS }));

    await expect(
      businesses.update(BUSINESS, { coordinates: { latitude: 0, longitude: 0 } }, OWNER),
    ).rejects.toMatchObject({ reason: 'invalid_coordinates' });
  });

  it('refuses a point off the earth', async () => {
    const { businesses, store } = build();
    store.put(businessRow({ id: BUSINESS }));

    await expect(
      businesses.update(BUSINESS, { coordinates: { latitude: 91, longitude: 0 } }, OWNER),
    ).rejects.toMatchObject({ reason: 'invalid_coordinates' });
  });

  it('refuses a pin outside the location the listing claims', async () => {
    const locations = new FakeLocationService();
    locations.containingId = 'somewhere-else';
    const { businesses, store } = build({}, locations);
    store.put(businessRow({ id: BUSINESS, locationId: LOCATION }));

    await expect(
      businesses.update(BUSINESS, { coordinates: { latitude: 51.5, longitude: -0.08 } }, OWNER),
    ).rejects.toMatchObject({ reason: 'invalid_coordinates' });
  });

  it('accepts a pin when no boundary can answer', async () => {
    // P15 imports centroids long before polygons; refusing every listing in a
    // city whose boundary is not uploaded would make the platform unusable in
    // exactly the markets it is opening in.
    const { businesses, store } = build();
    store.put(businessRow({ id: BUSINESS, locationId: LOCATION }));

    const updated = await businesses.update(
      BUSINESS,
      { coordinates: { latitude: 51.5, longitude: -0.08 } },
      OWNER,
    );
    expect(updated.id).toBe(BUSINESS);
    expect(store.pins.get(BUSINESS)).toEqual({ latitude: 51.5, longitude: -0.08 });
  });
});

describe('renaming and status', () => {
  it('renames only through the queue’s own method, and moves the slug with it', async () => {
    const { businesses, store } = build();
    store.put(businessRow({ id: BUSINESS }));

    const renamed = await businesses.rename(BUSINESS, 'Joe & Daughters', ADMIN);
    expect(renamed.name).toBe('Joe & Daughters');
    expect(renamed.slug).toBe('joe-daughters');
    expect(store.businesses.get(BUSINESS)?.slug).toBe('joe-daughters');
  });

  it('audits a status change with the before and after', async () => {
    const { businesses, store, audit } = build();
    store.put(businessRow({ id: BUSINESS, status: 'pending' }));

    await businesses.setStatus(BUSINESS, 'published', ADMIN, 'Reviewed.');
    expect(audit.records).toContainEqual({
      action: BUSINESS_AUDIT_ACTIONS.statusChange,
      entityId: BUSINESS,
      before: { status: 'pending' },
      after: { status: 'published', note: 'Reviewed.' },
    });
  });

  it('audits an administrator’s edit with the moderated fields', async () => {
    const { businesses, store, audit } = build();
    store.put(businessRow({ id: BUSINESS }));

    await businesses.updateAsAdmin(BUSINESS, { website: 'https://example.com' }, ADMIN);
    const record = audit.records.find(
      (entry) => entry.action === BUSINESS_AUDIT_ACTIONS.listingUpdate,
    );
    expect(record?.before).toMatchObject({ website: null });
    expect(record?.after).toMatchObject({ website: 'https://example.com' });
  });

  /*
   * `TASK-033`. Until the business dashboard existed, only *admin* paths
   * audited — so the activity log a business reads would have shown every
   * change except the ones the business made. These four are that gap closed.
   */
  it('audits the business’s own edit, not only an administrator’s', async () => {
    const { businesses, store, audit } = build();
    store.put(businessRow({ id: BUSINESS }));

    await businesses.update(BUSINESS, { website: 'https://example.com' }, OWNER);

    const record = audit.records.find(
      (entry) => entry.action === BUSINESS_AUDIT_ACTIONS.listingUpdate,
    );
    expect(record?.after).toMatchObject({ website: 'https://example.com' });
  });

  it('records one row for an administrator’s edit, not two', async () => {
    const { businesses, store, audit } = build();
    store.put(businessRow({ id: BUSINESS }));

    await businesses.updateAsAdmin(BUSINESS, { website: 'https://example.com' }, ADMIN);

    expect(
      audit.records.filter((entry) => entry.action === BUSINESS_AUDIT_ACTIONS.listingUpdate),
    ).toHaveLength(1);
  });

  it('audits a category change with both sides', async () => {
    const { businesses, store, audit } = build();
    store.put(businessRow({ id: BUSINESS }));

    await businesses.setCategories(BUSINESS, [RESTAURANT], RESTAURANT, OWNER);

    const record = audit.records.find(
      (entry) => entry.action === BUSINESS_AUDIT_ACTIONS.categoriesSet,
    );
    expect(record?.before).toEqual({ categories: [] });
    expect(record?.after).toEqual({
      categories: [{ categoryId: RESTAURANT, isPrimary: true }],
    });
  });

  it('audits an attribute answer and its removal', async () => {
    const { businesses, store, audit } = build();
    store.put(businessRow({ id: BUSINESS }));

    await businesses.putAttribute(BUSINESS, ATTRIBUTE, ['option-cash'], OWNER);
    await businesses.removeAttribute(BUSINESS, ATTRIBUTE, OWNER);

    expect(audit.records.map((entry) => entry.action)).toEqual([
      BUSINESS_AUDIT_ACTIONS.attributeSet,
      BUSINESS_AUDIT_ACTIONS.attributeRemove,
    ]);
    expect(audit.records[0]?.before).toBeNull();
    expect(audit.records[0]?.after).toEqual({ attributeId: ATTRIBUTE, value: ['option-cash'] });
    expect(audit.records[1]?.after).toBeNull();
  });
});

describe('lookup', () => {
  it('resolves by id or by slug through one route', async () => {
    const { businesses, store } = build();
    store.put(businessRow({ id: BUSINESS, slug: 'joes-bakery' }));

    expect((await businesses.getByIdOrSlug(BUSINESS)).id).toBe(BUSINESS);
    expect((await businesses.getByIdOrSlug('joes-bakery')).id).toBe(BUSINESS);
  });

  it('reports a missing listing as not found', async () => {
    const { businesses } = build();
    await expect(businesses.getByIdOrSlug('nobody')).rejects.toMatchObject({
      reason: 'not_found',
    });
  });
});

/*
 * TASK-253: an `add` approved with a pin and no location had no zone, so its
 * hours and venue read "Availability not stated" (Casa Lumbre Kitchen, prod).
 */
describe('a new listing keeps the clock of where it is', () => {
  const SAN_FRANCISCO = { latitude: 37.7525, longitude: -122.4206 };

  it('stores the zone of the pin when nothing names a location', async () => {
    const { businesses } = build({}, new FakeLocationService('US', null));
    const created = await businesses.create(
      { name: 'Casa Lumbre Kitchen', categoryIds: [RESTAURANT], coordinates: SAN_FRANCISCO },
      OWNER,
    );
    expect(created.locationId).toBeNull();
    expect(created.timezone).toBe('America/Los_Angeles');
  });

  it("fills the location from the pin and leaves the zone to the location's own", async () => {
    const locations = new FakeLocationService('US', 'America/Los_Angeles');
    locations.containingId = LOCATION;
    const { businesses } = build({}, locations);
    const created = await businesses.create(
      { name: 'Casa Lumbre Kitchen', categoryIds: [RESTAURANT], coordinates: SAN_FRANCISCO },
      OWNER,
    );
    expect(created.locationId).toBe(LOCATION);
    expect(created.timezone).toBeNull();
  });

  it('stores the zone of the pin when the containing location has none', async () => {
    const locations = new FakeLocationService('US', null);
    locations.containingId = LOCATION;
    const { businesses } = build({}, locations);
    const created = await businesses.create(
      { name: 'Casa Lumbre Kitchen', categoryIds: [RESTAURANT], coordinates: SAN_FRANCISCO },
      OWNER,
    );
    expect(created.locationId).toBe(LOCATION);
    expect(created.timezone).toBe('America/Los_Angeles');
  });

  it('sets no zone for a listing with no pin', async () => {
    const { businesses } = build({}, new FakeLocationService('US', null));
    const created = await businesses.create(
      { name: 'Casa Lumbre Kitchen', categoryIds: [RESTAURANT] },
      OWNER,
    );
    expect(created.timezone).toBeNull();
  });
});
