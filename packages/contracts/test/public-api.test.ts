import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  ApiPlanFieldsSchema,
  ApiPlanInputSchema,
  PUBLIC_API_FIELDS,
  PUBLIC_API_RECORD_SCHEMAS,
  PUBLIC_API_RESOURCES,
  PUBLIC_API_SCOPES,
  PUBLIC_API_SCOPE_OF,
  apiOverageBase,
  apiUsageMonthBounds,
  apiUsageMonthOf,
  apiUsageRollup,
  effectivePublicFields,
  looksLikeApiSecret,
  maskPublicRecord,
  planSellsScope,
  publicApiOpenApiFor,
  type ApiPlan,
  type PublicApiPlace,
  API_OWNER_TYPES,
  ApiApplicationSchema,
  apiScopesForOwner,
} from '../src/index.js';

/**
 * P91 · `INT-1`, `MON-3`. The acceptance criteria this file carries: tier
 * field-masking (a field a tier does not sell is absent) and the metering
 * rollup (recomputed from rows, overage past the allowance). The OpenAPI
 * snapshots per tier are `apps/api/test/contract/openapi-tiers.e2e.test.ts`.
 */

const PLACE: PublicApiPlace = {
  id: '00000000-0000-4000-8000-000000000001',
  slug: 'cafe-one',
  name: 'Café One',
  description: null,
  phone: '+441234567890',
  website: 'https://cafe.example',
  coordinates: { latitude: 51.5, longitude: -0.12 },
  categoryIds: [],
  updatedAt: '2026-09-01T10:00:00.000Z',
};

function tier(
  fields: ApiPlan['fields'],
  scopes: ApiPlan['scopes'] = [...PUBLIC_API_SCOPES],
): Pick<ApiPlan, 'slug' | 'name' | 'scopes' | 'fields' | 'rateLimitPerMinute'> {
  return { slug: 'base', name: 'Base', scopes, fields, rateLimitPerMinute: 60 };
}

describe('the field catalogue', () => {
  it('lists every record field except id, for every resource', () => {
    for (const resource of PUBLIC_API_RESOURCES) {
      const keys = Object.keys(PUBLIC_API_RECORD_SCHEMAS[resource].shape);
      expect(keys).toContain('id');
      expect([...PUBLIC_API_FIELDS[resource]].toSorted()).toEqual(
        keys.filter((key) => key !== 'id').toSorted(),
      );
    }
  });

  it('never offers a person, an online link or a coordinate of a consumer', () => {
    const everything = PUBLIC_API_RESOURCES.flatMap((resource) => PUBLIC_API_FIELDS[resource]);
    for (const forbidden of ['ownerUserId', 'organizerUserId', 'onlineUrl', 'onlinePassword']) {
      expect(everything).not.toContain(forbidden);
    }
    expect(PUBLIC_API_FIELDS.leads).not.toContain('coordinates');
  });

  it('refuses a tier field the catalogue does not have, at its path', () => {
    const result = ApiPlanFieldsSchema.safeParse({ places: ['name', 'ownerUserId'] });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['places', 1]);
    expect(ApiPlanFieldsSchema.safeParse({ places: ['name', 'phone'] }).success).toBe(true);
  });

  it('refuses an unknown key in a plan', () => {
    const input = {
      slug: 'base',
      name: 'Base',
      description: null,
      includedCallsPerMonth: 1_000,
      rateLimitPerMinute: 60,
      scopes: ['places:read'],
      fields: { places: ['name'] },
      priceMinor: 0,
      currency: 'USD',
    };
    expect(ApiPlanInputSchema.safeParse(input).success).toBe(true);
    expect(ApiPlanInputSchema.safeParse({ ...input, overageRate: 5 }).success).toBe(false);
  });
});

describe('maskPublicRecord — tier field-masking', () => {
  it('keeps id and exactly the fields the tier serves', () => {
    expect(maskPublicRecord('places', PLACE, ['name', 'phone'])).toEqual({
      id: PLACE.id,
      name: 'Café One',
      phone: '+441234567890',
    });
  });

  it('makes a field the tier does not sell absent, never null', () => {
    const masked = maskPublicRecord('places', PLACE, ['name']);
    expect(Object.hasOwn(masked, 'phone')).toBe(false);
    expect(Object.hasOwn(masked, 'website')).toBe(false);
  });

  it('carries a genuine null through when the tier sells the field', () => {
    expect(maskPublicRecord('places', PLACE, ['description'])).toEqual({
      id: PLACE.id,
      description: null,
    });
  });

  it('never adds a field the record does not have', () => {
    expect(maskPublicRecord('places', PLACE, ['email'])).toEqual({ id: PLACE.id });
  });

  it('is a subset of the record and of the allowed set, for any allowed set', () => {
    const fields = fc.subarray([...PUBLIC_API_FIELDS.places]);
    fc.assert(
      fc.property(fields, (allowed) => {
        const masked = maskPublicRecord('places', PLACE, allowed) as Record<string, unknown>;
        for (const key of Object.keys(masked)) {
          expect(key === 'id' || allowed.includes(key)).toBe(true);
          expect(masked[key]).toEqual((PLACE as Record<string, unknown>)[key]);
        }
        for (const key of allowed) {
          if (Object.hasOwn(PLACE, key)) expect(Object.hasOwn(masked, key)).toBe(true);
        }
      }),
    );
  });

  it('answers something the record schema accepts', () => {
    const masked = maskPublicRecord('places', PLACE, ['name', 'coordinates']);
    expect(PUBLIC_API_RECORD_SCHEMAS.places.safeParse(masked).success).toBe(true);
  });
});

describe('effectivePublicFields and planSellsScope', () => {
  it('intersects the tier with the platform ceiling', () => {
    const plan = { fields: { places: ['name', 'phone', 'website'] } };
    expect(effectivePublicFields(plan, 'places')).toEqual(['name', 'phone', 'website']);
    expect(effectivePublicFields(plan, 'places', ['name', 'website'])).toEqual(['name', 'website']);
    // `business.api_fields` ships empty: nothing leaves until an administrator opts it in.
    expect(effectivePublicFields(plan, 'places', [])).toEqual([]);
  });

  it('serves nothing for a resource the tier does not list', () => {
    expect(effectivePublicFields({ fields: {} }, 'events')).toEqual([]);
  });

  it('sells a scope only when the tier lists both the scope and the resource', () => {
    expect(planSellsScope({ scopes: ['places:read'], fields: { places: [] } }, 'places:read')).toBe(
      true,
    );
    expect(planSellsScope({ scopes: ['places:read'], fields: {} }, 'places:read')).toBe(false);
    expect(planSellsScope({ scopes: [], fields: { places: ['name'] } }, 'places:read')).toBe(false);
  });

  it('maps every resource to its own read scope', () => {
    expect(Object.values(PUBLIC_API_SCOPE_OF).toSorted()).toEqual(
      [...PUBLIC_API_SCOPES].toSorted(),
    );
  });
});

describe('apiScopesForOwner — what an owner may hold at all (P100h, q922)', () => {
  it('keeps every scope for a business and every one but leads for a network', () => {
    expect(apiScopesForOwner('business')).toEqual(PUBLIC_API_SCOPES);
    expect(apiScopesForOwner('network')).toEqual(['places:read', 'events:read', 'products:read']);
  });

  it('never lets a network hold leads, whatever scopes are added later', () => {
    for (const owner of API_OWNER_TYPES) {
      for (const scope of apiScopesForOwner(owner)) expect(PUBLIC_API_SCOPES).toContain(scope);
    }
    expect(apiScopesForOwner('network')).not.toContain('leads:read');
  });

  it('carries the owner on the wire as a type and two ids', () => {
    const base = {
      id: '00000000-0000-4000-8000-000000000001',
      name: 'Sync',
      description: null,
      status: 'active',
      suspendedReason: null,
      billingStatus: 'current',
      apiPlanId: '00000000-0000-4000-8000-000000000002',
      apiVersion: '1',
      createdAt: '2026-09-30T00:00:00.000Z',
      updatedAt: '2026-09-30T00:00:00.000Z',
    };
    const network = '00000000-0000-4000-8000-000000000003';
    expect(
      ApiApplicationSchema.safeParse({
        ...base,
        ownerType: 'network',
        businessId: null,
        networkId: network,
      }).success,
    ).toBe(true);
    // `.strict()`: the pre-P100h shape (no owner type, no network id) is no longer the wire shape.
    expect(ApiApplicationSchema.safeParse({ ...base, businessId: network }).success).toBe(false);
  });
});

describe('apiUsageRollup — the metering rollup', () => {
  it('sums the days and bills what is past the allowance', () => {
    expect(apiUsageRollup([{ calls: 400 }, { calls: 700 }], 1_000)).toEqual({
      calls: 1_100,
      overageCalls: 100,
    });
    expect(apiUsageRollup([{ calls: 400 }], 1_000)).toEqual({ calls: 400, overageCalls: 0 });
    expect(apiUsageRollup([], 0)).toEqual({ calls: 0, overageCalls: 0 });
  });

  it('is the same however the days are ordered or split — recomputed, never incremented', () => {
    const days = fc.array(fc.nat({ max: 1_000_000 }), { maxLength: 31 });
    fc.assert(
      fc.property(days, fc.nat({ max: 5_000_000 }), (calls, included) => {
        const rows = calls.map((value) => ({ calls: value }));
        const forward = apiUsageRollup(rows, included);
        const backward = apiUsageRollup([...rows].toReversed(), included);
        expect(backward).toEqual(forward);
        const total = calls.reduce((sum, value) => sum + value, 0);
        expect(forward.calls).toBe(total);
        expect(forward.overageCalls).toBe(Math.max(0, total - included));
        // Running it again over the same rows is the same answer: a redelivered
        // flush or a second nightly run cannot double a month.
        expect(apiUsageRollup(rows, included)).toEqual(forward);
      }),
    );
  });

  it('hands the fee engine the overage call count', () => {
    expect(apiOverageBase({ calls: 1_100, overageCalls: 100 })).toBe(100);
  });

  it('names months in UTC and bounds them', () => {
    expect(apiUsageMonthOf(new Date('2026-09-30T23:59:59.999Z'))).toBe('2026-09');
    expect(apiUsageMonthOf(new Date('2026-10-01T00:00:00.000Z'))).toBe('2026-10');
    expect(apiUsageMonthBounds('2026-12')).toEqual({ from: '2026-12-01', until: '2027-01-01' });
    expect(apiUsageMonthBounds('2026-02')).toEqual({ from: '2026-02-01', until: '2026-03-01' });
  });
});

describe('looksLikeApiSecret', () => {
  it('accepts a prefix plus 43 base64url characters and nothing else', () => {
    const body = 'A'.repeat(43);
    expect(looksLikeApiSecret(`jk_${body}`, 'jk_')).toBe(true);
    expect(looksLikeApiSecret(`jk_${body}x`, 'jk_')).toBe(false);
    expect(looksLikeApiSecret(`jcs_${body}`, 'jk_')).toBe(false);
    expect(looksLikeApiSecret(`jk_${'A'.repeat(42)}=`, 'jk_')).toBe(false);
    expect(looksLikeApiSecret(undefined, 'jk_')).toBe(false);
  });
});

describe('publicApiOpenApiFor — the per-tier document', () => {
  const options = { serverUrl: 'https://api.example/api/v1/public', version: '1' };

  it('describes only the resources and fields the tier sells', () => {
    const doc = publicApiOpenApiFor(
      tier({ places: ['name', 'phone'] }, ['places:read']),
      options,
    ) as {
      paths: Record<string, unknown>;
      components: { schemas: Record<string, { properties?: Record<string, unknown> }> };
    };
    expect(Object.keys(doc.paths).toSorted()).toEqual(['/places', '/places/{id}']);
    expect(Object.keys(doc.components.schemas['Place']?.properties ?? {}).toSorted()).toEqual([
      'id',
      'name',
      'phone',
    ]);
    expect(doc.components.schemas['Event']).toBeUndefined();
  });

  it('applies the ceiling, as the response does', () => {
    const doc = publicApiOpenApiFor(tier({ places: ['name', 'phone'] }, ['places:read']), {
      ...options,
      ceilings: { places: ['name'] },
    }) as { components: { schemas: Record<string, { properties?: Record<string, unknown> }> } };
    expect(Object.keys(doc.components.schemas['Place']?.properties ?? {}).toSorted()).toEqual([
      'id',
      'name',
    ]);
  });

  it('is deterministic — the same tier is the same document', () => {
    const plan = tier({ places: ['name'], events: ['title', 'startsAt'] });
    expect(JSON.stringify(publicApiOpenApiFor(plan, options))).toBe(
      JSON.stringify(publicApiOpenApiFor(plan, options)),
    );
  });

  it('writes a document with no $schema keyword and no unresolved $defs', () => {
    const text = JSON.stringify(
      publicApiOpenApiFor(
        tier(Object.fromEntries(PUBLIC_API_RESOURCES.map((r) => [r, [...PUBLIC_API_FIELDS[r]]]))),
        options,
      ),
    );
    expect(text).not.toContain('$schema');
    expect(text).not.toContain('$defs');
  });
});
