/**
 * `PublicResourcesService` — the filters each list passes to its owner, the
 * page-size clamp, the per-record reads and a resource nobody serves.
 *
 * The filters are the only request input that reaches another module, so
 * each list passes **exactly** the ones it states: places and events take a
 * category and a location, products a category and a business, leads nothing
 * but the credential's own business.
 */

import { describe, expect, it, vi } from 'vitest';
import type { PublicApiResource } from '@jeiger/contracts';

import { PublicResourcesService } from '../../../../src/modules/monetization/public-api/resources/public-resources.service.js';
import { PublicApiRejectedError } from '../../../../src/modules/monetization/public-api/public-api.errors.js';
import type { ApiCaller } from '../../../../src/modules/monetization/public-api/public-api.types.js';
import {
  BUSINESS,
  DEFAULT_CONFIG,
  applicationRow,
  fakeConfig,
  planRow,
} from './support/public-api-fakes.js';

const caller: ApiCaller = {
  application: applicationRow(),
  plan: planRow({ fields: { places: ['name'], events: ['title'], products: [], leads: [] } }),
  scopes: ['places:read', 'events:read', 'leads:read'],
  credential: { kind: 'key', id: 'k', lastUsedAt: null },
};

const EMPTY = { items: [], nextAfter: null };

function build() {
  const business = {
    place: vi.fn(async () => null),
    places: vi.fn(async () => EMPTY),
    product: vi.fn(async () => ({ id: 'prod-1' })),
    products: vi.fn(async () => EMPTY),
  };
  const events = {
    get: vi.fn(async () => ({ id: 'event-1', title: 'Quiz' })),
    list: vi.fn(async () => EMPTY),
  };
  const leads = {
    get: vi.fn(async () => ({ id: 'lead-1' })),
    list: vi.fn(async () => EMPTY),
  };
  const service = new PublicResourcesService(
    business as never,
    events as never,
    leads as never,
    fakeConfig({ ...DEFAULT_CONFIG, 'public_api.page_size_max': 50 }),
  );
  return { service, business, events, leads };
}

describe('PublicResourcesService lists', () => {
  it('passes products their category and business, clamping the page size', async () => {
    const h = build();
    await h.service.list(caller, 'products', {
      limit: 500,
      categoryId: 'cat',
      businessId: BUSINESS,
      locationId: 'ignored',
    });
    expect(h.business.products).toHaveBeenCalledWith({
      after: null,
      limit: 50,
      categoryId: 'cat',
      businessId: BUSINESS,
    });
    await h.service.list(caller, 'products', { limit: 0 });
    expect(h.business.products).toHaveBeenLastCalledWith({ after: null, limit: 1 });
  });

  it('passes events and places their category and location', async () => {
    const h = build();
    await h.service.list(caller, 'events', { categoryId: 'cat', locationId: 'loc' });
    expect(h.events.list).toHaveBeenCalledWith({
      after: null,
      limit: expect.any(Number),
      categoryId: 'cat',
      locationId: 'loc',
    });
    await h.service.list(caller, 'places', { locationId: 'loc' });
    expect(h.business.places).toHaveBeenCalledWith({
      after: null,
      limit: expect.any(Number),
      locationId: 'loc',
    });
  });

  it('refuses a resource nobody serves', async () => {
    const h = build();
    const error = await h.service
      .list(caller, 'unknown' as PublicApiResource, {})
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PublicApiRejectedError);
    expect((error as PublicApiRejectedError).reason).toBe('not_found');
  });
});

describe('PublicResourcesService records', () => {
  it('reads a product, an event and a lead, the lead for the caller’s own business', async () => {
    const h = build();
    expect(await h.service.get(caller, 'products', 'prod-1')).toMatchObject({ id: 'prod-1' });
    expect(await h.service.get(caller, 'events', 'event-1')).toMatchObject({
      id: 'event-1',
      title: 'Quiz',
    });
    expect(await h.service.get(caller, 'leads', 'lead-1')).toMatchObject({ id: 'lead-1' });
    expect(h.leads.get).toHaveBeenCalledWith(BUSINESS, 'lead-1');
  });

  it('asks no ceiling for anything but places', async () => {
    const h = build();
    expect(await h.service.ceilingFor('events')).toBeUndefined();
    expect(await h.service.ceilingFor('places')).toEqual(DEFAULT_CONFIG['business.api_fields']);
  });
});
