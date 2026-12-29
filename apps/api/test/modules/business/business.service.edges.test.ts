/**
 * `BusinessService` — the branches `business.service.test.ts` leaves (`BIZ-1`).
 *
 * Every field an edit may carry, the refusals that only fire on a lost row, a
 * pin inside or outside the location it is filed under, the attribute ceiling
 * and a removal of an answer that was never given, the highlight vocabulary's
 * two sentences, and a name that slugifies to nothing.
 */

import { describe, expect, it } from 'vitest';

import { BusinessEvents } from '../../../src/modules/business/business.events.js';
import {
  BusinessRejectedError,
  BusinessService,
} from '../../../src/modules/business/listing/business.service.js';
import {
  ADMIN,
  ATTRIBUTE,
  BUSINESS,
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

const LONDON_PIN = { latitude: 51.5, longitude: -0.12 };

function build(config: Record<string, unknown> = {}, country: string | null = 'GB') {
  const store = new FakeBusinessStore();
  const audit = new FakeAudit();
  const bus = new FakeEventBus();
  const locations = new FakeLocationService(country);
  const service = new BusinessService(
    fakeDataSource(),
    store as never,
    fakeConfig(config),
    new FakeCategoryService() as never,
    new FakeAttributeService() as never,
    locations as never,
    audit as never,
    new BusinessEvents(bus as never),
  );
  return { store, audit, bus, locations, service };
}

async function reason(promise: Promise<unknown>): Promise<string> {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(BusinessRejectedError);
  return (error as BusinessRejectedError).reason;
}

describe('reads', () => {
  it('aggregates a listing’s pin, categories and attribute answers', async () => {
    const h = build();
    const row = h.store.put(businessRow());
    h.store.categories.set(BUSINESS, [
      { businessId: BUSINESS, categoryId: RESTAURANT, isPrimary: true } as never,
    ]);
    await h.store.putAttribute(BUSINESS, ATTRIBUTE, ['option-cash']);
    const aggregate = await h.service.aggregate(row);
    expect(aggregate.categories).toEqual([{ categoryId: RESTAURANT, isPrimary: true }]);
    expect(aggregate.attributes).toEqual([{ attributeId: ATTRIBUTE, value: ['option-cash'] }]);
  });

  it('404s a slug nobody holds', async () => {
    expect(await reason(build().service.getByIdOrSlug('nobody'))).toBe('not_found');
  });
});

describe('create', () => {
  it('writes every optional field it is given and claims for an owner', async () => {
    const h = build();
    const created = await h.service.create(
      {
        name: 'Full Listing',
        categoryIds: [RESTAURANT],
        description: 'Desc',
        specialties: ['bread'],
        history: 'Since 1990',
        meetTheOwner: { name: 'Joe', bio: 'Baker' } as never,
        phone: '+44',
        website: 'https://example.com',
        email: 'a@example.com',
        priceLevel: 2,
        yearsInBusiness: 30,
        ownerUserId: OWNER,
        status: 'published',
      },
      ADMIN,
    );
    expect(created).toMatchObject({
      specialties: ['bread'],
      history: 'Since 1990',
      priceLevel: 2,
      yearsInBusiness: 30,
      ownerUserId: OWNER,
      status: 'published',
    });
    expect(created.claimedAt).toBeInstanceOf(Date);
  });

  it('falls back to a generic slug for a name with no letters in it', async () => {
    const h = build();
    const created = await h.service.create({ name: '!!!', categoryIds: [RESTAURANT] }, ADMIN);
    expect(created.slug).toBe('business');
  });

  it('refuses no category, too many and an unknown one', async () => {
    const h = build({ 'catalog.max_categories_per_business': 1 });
    expect(await reason(h.service.create({ name: 'X', categoryIds: [] }, ADMIN))).toBe(
      'no_primary_category',
    );
    expect(
      await reason(h.service.create({ name: 'X', categoryIds: [RESTAURANT, 'other'] }, ADMIN)),
    ).toBe('too_many');
    expect(await reason(h.service.create({ name: 'X', categoryIds: ['nope'] }, ADMIN))).toBe(
      'unknown_category',
    );
  });

  it('refuses a slug it cannot make unique', async () => {
    const h = build();
    h.store.slugTaken = async () => true;
    expect(
      await reason(h.service.create({ name: 'Taken', categoryIds: [RESTAURANT] }, ADMIN)),
    ).toBe('slug_taken');
  });
});

describe('update', () => {
  it('writes every section an edit carries, clearing with null', async () => {
    const h = build();
    h.store.put(businessRow({ description: 'old', phone: '+1' }));
    const updated = await h.service.update(
      BUSINESS,
      {
        description: null,
        specialties: ['cake'],
        history: null,
        meetTheOwner: null,
        address: null,
        locationId: null,
        phone: null,
        website: null,
        email: null,
        priceLevel: null,
        yearsInBusiness: null,
        coordinates: null,
      },
      OWNER,
    );
    expect(updated).toMatchObject({ description: null, specialties: ['cake'], phone: null });
    expect(h.audit.records.at(-1)?.action).toBeDefined();
  });

  it('refuses over-long text and too many specialties', async () => {
    const h = build({ 'business.description_max_length': 5, 'business.specialties_max': 1 });
    h.store.put(businessRow());
    expect(await reason(h.service.update(BUSINESS, { history: 'far too long' }, OWNER))).toBe(
      'too_long',
    );
    expect(
      await reason(
        h.service.update(
          BUSINESS,
          { meetTheOwner: { name: 'J', bio: 'far too long' } as never },
          OWNER,
        ),
      ),
    ).toBe('too_long');
    expect(await reason(h.service.update(BUSINESS, { specialties: ['a', 'b'] }, OWNER))).toBe(
      'too_many',
    );
  });

  it('accepts a pin inside the filed location, or where no boundary can answer', async () => {
    const h = build();
    h.store.put(businessRow({ locationId: LOCATION }));
    await h.service.update(BUSINESS, { coordinates: LONDON_PIN }, OWNER);

    h.locations.containingId = LOCATION;
    await h.service.update(BUSINESS, { coordinates: LONDON_PIN }, OWNER);
    expect(h.store.pins.get(BUSINESS)).toEqual(LONDON_PIN);

    h.locations.containingId = 'country';
    await h.service.update(BUSINESS, { coordinates: LONDON_PIN, locationId: 'country' }, OWNER);
  });

  it('refuses a pin at null island, off the earth, or outside the filed location', async () => {
    const h = build(undefined, null);
    h.store.put(businessRow({ locationId: LOCATION }));
    expect(
      await reason(
        h.service.update(BUSINESS, { coordinates: { latitude: 0, longitude: 0 } }, OWNER),
      ),
    ).toBe('invalid_coordinates');
    expect(
      await reason(
        h.service.update(BUSINESS, { coordinates: { latitude: 120, longitude: 0 } }, OWNER),
      ),
    ).toBe('invalid_coordinates');

    h.locations.containingId = 'elsewhere';
    expect(await reason(h.service.update(BUSINESS, { coordinates: LONDON_PIN }, OWNER))).toBe(
      'invalid_coordinates',
    );
  });

  it('404s when the row vanished mid-write, for an edit, a rename and a status change', async () => {
    const h = build();
    h.store.put(businessRow());
    h.store.update = async () => undefined;
    expect(await reason(h.service.update(BUSINESS, { phone: '+2' }, OWNER))).toBe('not_found');
    expect(await reason(h.service.rename(BUSINESS, 'New', ADMIN))).toBe('not_found');
    expect(await reason(h.service.setStatus(BUSINESS, 'suspended', ADMIN, 'why'))).toBe(
      'not_found',
    );
  });

  it('records the note beside a status change', async () => {
    const h = build();
    h.store.put(businessRow());
    await h.service.setStatus(BUSINESS, 'suspended', ADMIN, 'Spam');
    expect(h.audit.records.at(-1)?.after).toEqual({ status: 'suspended', note: 'Spam' });
  });
});

describe('attributes', () => {
  it('refuses a new answer past the ceiling but lets an existing one change', async () => {
    const h = build({ 'business.max_attributes_per_business': 1 });
    h.store.put(businessRow());
    await h.store.putAttribute(BUSINESS, 'other', true);
    expect(await reason(h.service.putAttribute(BUSINESS, ATTRIBUTE, ['option-cash'], OWNER))).toBe(
      'too_many',
    );

    const replacing = build({ 'business.max_attributes_per_business': 1 });
    replacing.store.put(businessRow());
    await replacing.store.putAttribute(BUSINESS, ATTRIBUTE, ['option-card']);
    await replacing.service.putAttribute(BUSINESS, ATTRIBUTE, ['option-cash'], OWNER);
    expect(replacing.audit.records.at(-1)?.before).toEqual({
      attributeId: ATTRIBUTE,
      value: ['option-card'],
    });
  });

  it('removes an answer with its previous value, and refuses one never given', async () => {
    const h = build();
    h.store.put(businessRow());
    await h.store.putAttribute(BUSINESS, ATTRIBUTE, ['option-cash']);
    await h.service.removeAttribute(BUSINESS, ATTRIBUTE, OWNER);
    expect(h.audit.records.at(-1)?.before).toEqual({
      attributeId: ATTRIBUTE,
      value: ['option-cash'],
    });
    expect(await reason(h.service.removeAttribute(BUSINESS, ATTRIBUTE, OWNER))).toBe(
      'unknown_attribute',
    );
  });
});

describe('highlights and context', () => {
  it('names the unknown highlight when a vocabulary exists, and dedupes', async () => {
    const h = build({ 'business.highlight_keys': ['wifi', 'patio'] });
    h.store.put(businessRow());
    const error = await h.service
      .setHighlights(BUSINESS, ['wifi', 'pool'], OWNER)
      .catch((caught: unknown) => caught);
    expect((error as Error).message).toBe('"pool" is not a defined highlight.');
    expect(await h.service.setHighlights(BUSINESS, ['wifi', 'wifi'], OWNER)).toEqual(['wifi']);
  });

  it('offers the vocabulary where the listing is, beside what the listing holds (TASK-325)', async () => {
    const h = build({ 'business.highlight_keys': ['wifi', 'patio'] });
    // `retired` was chosen when it was still in the vocabulary.
    h.store.put(businessRow({ highlights: ['patio', 'retired'] } as never));
    expect(await h.service.highlightOptions(BUSINESS)).toEqual({
      options: ['wifi', 'patio'],
      selected: ['patio', 'retired'],
    });

    const empty = build();
    empty.store.put(businessRow());
    expect(await empty.service.highlightOptions(BUSINESS)).toEqual({ options: [], selected: [] });
  });

  it('resolves no region for a location with no country, or one it cannot read', async () => {
    expect(await build(undefined, null).service.configContext(LOCATION)).toEqual({});
    const broken = build();
    broken.locations.ancestors = async () => {
      throw new Error('down');
    };
    expect(await broken.service.configContext(LOCATION)).toEqual({});
    expect(await build().service.configContext(LOCATION)).toEqual({ region: 'GB' });
  });
});
