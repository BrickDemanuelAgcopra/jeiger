/**
 * The public API's contract, one document per tier (PDD §18: "Contract: OpenAPI
 * schema tests for public API tiers"; P91 acceptance: "OpenAPI snapshot per
 * tier").
 *
 * A tier is data — an `api_plans` row an administrator writes — so there is no
 * fixed list of tiers to snapshot. What is fixed is the function every tier's
 * document comes from (`publicApiOpenApiFor`) and the masking it describes
 * (`maskPublicRecord`). So this file pins **three fixture tiers** shaped like
 * feature map §39's "e.g., Base / Enhanced / Premium", and asserts two things:
 *
 * 1. each tier's document equals its committed snapshot — a change to a record
 *    schema, a field, a scope or a route is a diff somebody reads;
 * 2. the document and the response **agree**: for every resource a tier sells,
 *    the properties the document declares are exactly the keys the masked
 *    response of a full record carries. A document that promised a field the
 *    response withheld, or the reverse, fails here rather than in a customer's
 *    generated client.
 *
 * Regenerate deliberately:
 *
 * ```
 * UPDATE_OPENAPI_SNAPSHOT=1 pnpm --filter api test -- test/contract
 * ```
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  PUBLIC_API_FIELDS,
  PUBLIC_API_RESOURCES,
  PUBLIC_API_SCOPE_OF,
  effectivePublicFields,
  maskPublicRecord,
  planSellsScope,
  publicApiOpenApiFor,
  type ApiPlanTerms,
  type PublicApiRecordOf,
  type PublicApiResource,
} from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

const UPDATING = process.env['UPDATE_OPENAPI_SNAPSHOT'] === '1';
const OPTIONS = { serverUrl: 'https://api.jeiger.app/api/v1/public', version: '1' } as const;

/** The Places ceiling a platform might opt in — `business.api_fields` ships empty. */
const PLACES_CEILING = [...PUBLIC_API_FIELDS.places];

const TIERS: readonly ApiPlanTerms[] = [
  {
    slug: 'base',
    name: 'Base',
    rateLimitPerMinute: 60,
    scopes: ['places:read'],
    fields: { places: ['name', 'address', 'categoryIds'] },
  },
  {
    slug: 'enhanced',
    name: 'Enhanced',
    rateLimitPerMinute: 600,
    scopes: ['places:read', 'events:read', 'products:read'],
    fields: {
      places: ['name', 'address', 'coordinates', 'categoryIds', 'phone', 'website', 'openNow'],
      events: ['title', 'startsAt', 'timezone', 'format', 'status'],
      products: ['businessId', 'name', 'priceMinor', 'currency'],
    },
  },
  {
    slug: 'premium',
    name: 'Premium',
    rateLimitPerMinute: 6_000,
    scopes: ['places:read', 'events:read', 'products:read', 'leads:read'],
    fields: Object.fromEntries(
      PUBLIC_API_RESOURCES.map((resource) => [resource, [...PUBLIC_API_FIELDS[resource]]]),
    ),
  },
];

/** One record per resource with every field present, so masking decides alone what is left. */
const FULL: { [R in PublicApiResource]: PublicApiRecordOf[R] } = {
  places: {
    id: '00000000-0000-4000-8000-000000000001',
    slug: 'cafe',
    name: 'Café',
    description: 'Coffee',
    specialties: ['espresso'],
    address: { line1: '1 High St', country: 'GB' },
    coordinates: { latitude: 51.5, longitude: -0.1 },
    locationId: '00000000-0000-4000-8000-000000000009',
    phone: '+441234567890',
    website: 'https://cafe.example',
    email: 'hi@cafe.example',
    priceLevel: 2,
    yearsInBusiness: 3,
    categoryIds: [],
    primaryCategoryId: null,
    highlights: [],
    timezone: 'Europe/London',
    openNow: true,
    verified: false,
    updatedAt: '2026-09-01T00:00:00.000Z',
  },
  events: {
    id: '00000000-0000-4000-8000-000000000002',
    type: 'meetup',
    status: 'published',
    title: 'Walk',
    description: null,
    startsAt: '2026-10-01T10:00:00.000Z',
    durationMin: 90,
    timezone: 'Europe/London',
    format: 'in_person',
    isPaid: false,
    venueBusinessId: null,
    locationId: null,
    address: null,
    categoryId: null,
    groupId: null,
    seriesId: null,
    currency: 'GBP',
    estimatedCostMinor: null,
    publishedAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
  },
  products: {
    id: '00000000-0000-4000-8000-000000000003',
    businessId: '00000000-0000-4000-8000-000000000001',
    slug: 'flat-white',
    name: 'Flat white',
    description: null,
    priceMinor: 350,
    currency: 'GBP',
    categoryId: null,
    tags: [],
    stockStatus: 'in_stock',
    url: null,
    featured: false,
    updatedAt: '2026-09-01T00:00:00.000Z',
  },
  leads: {
    id: '00000000-0000-4000-8000-000000000004',
    status: 'new',
    source: 'direct',
    deliveredAt: '2026-09-01T00:00:00.000Z',
    viewedAt: null,
    firstResponseAt: null,
    categoryId: '00000000-0000-4000-8000-000000000005',
    title: 'Fix a tap',
    description: 'Dripping',
    timing: 'flexible',
    desiredDate: null,
    budget: null,
    locationLabel: 'Camden',
  },
};

type Doc = {
  paths: Record<string, unknown>;
  components: { schemas: Record<string, { properties?: Record<string, unknown> }> };
};

const NAMES: Record<PublicApiResource, string> = {
  places: 'Place',
  events: 'Event',
  products: 'Product',
  leads: 'Lead',
};

describe('the public API’s OpenAPI document, per tier', () => {
  it.each(TIERS.map((tier) => [tier.slug, tier] as const))(
    'the %s tier matches its committed snapshot',
    (slug, tier) => {
      const document = publicApiOpenApiFor(tier, {
        ...OPTIONS,
        ceilings: { places: PLACES_CEILING },
      });
      const path = join(import.meta.dirname, `openapi-tier-${slug}.json`);
      const text = `${JSON.stringify(document, null, 2)}\n`;
      if (UPDATING || !existsSync(path)) writeFileSync(path, text);
      expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(JSON.parse(text));
    },
  );

  it.each(TIERS.map((tier) => [tier.slug, tier] as const))(
    'the %s tier’s document declares exactly what its responses carry',
    (_slug, tier) => {
      const document = publicApiOpenApiFor(tier, {
        ...OPTIONS,
        ceilings: { places: PLACES_CEILING },
      }) as unknown as Doc;
      for (const resource of PUBLIC_API_RESOURCES) {
        const schema = document.components.schemas[NAMES[resource]];
        if (!planSellsScope(tier, PUBLIC_API_SCOPE_OF[resource])) {
          expect(schema, `${resource} is not sold and has no schema`).toBeUndefined();
          expect(document.paths[`/${resource}`]).toBeUndefined();
          continue;
        }
        const fields = effectivePublicFields(
          tier,
          resource,
          resource === 'places' ? PLACES_CEILING : undefined,
        );
        const masked = maskPublicRecord(resource, FULL[resource] as never, fields);
        expect(Object.keys(schema?.properties ?? {}).toSorted()).toEqual(
          Object.keys(masked).toSorted(),
        );
      }
    },
  );

  it('grows strictly from Base to Premium', () => {
    const counts = TIERS.map((tier) => {
      const document = publicApiOpenApiFor(tier, OPTIONS) as unknown as Doc;
      return Object.values(document.components.schemas).reduce(
        (total, schema) => total + Object.keys(schema.properties ?? {}).length,
        0,
      );
    });
    expect(counts[0]).toBeLessThan(counts[1] ?? 0);
    expect(counts[1]).toBeLessThan(counts[2] ?? 0);
  });

  it('describes a Places field the platform has not opted in as absent, whatever the tier sells', () => {
    // `business.api_fields` ships empty: a Premium tier on a fresh install serves ids only.
    const premium = TIERS[2] as ApiPlanTerms;
    const document = publicApiOpenApiFor(premium, {
      ...OPTIONS,
      ceilings: { places: [] },
    }) as unknown as Doc;
    expect(Object.keys(document.components.schemas['Place']?.properties ?? {})).toEqual(['id']);
  });
});
