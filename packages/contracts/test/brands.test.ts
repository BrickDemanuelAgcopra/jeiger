import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  BRAND_ACTIONS,
  BRAND_FEATURE_SET_KEY,
  BRAND_OPERATOR_SETTINGS,
  BRAND_REVENUE_MAX_DAYS,
  BRAND_STATES,
  BrandRevenueQuerySchema,
  BrandDomainInputSchema,
  BrandFeatureSetWriteSchema,
  BrandHostnameSchema,
  BrandInputSchema,
  brandActionNeedsReason,
  brandDomainChallengeMet,
  brandDomainChallengeName,
  brandDomainChallengeValue,
  brandTransition,
  configKey,
  isBrandOperatorSetting,
  movementBrandOf,
  normalizeBrandHostname,
  resolveRequestBrand,
  rolesHavePermission,
  rolesInScope,
  sessionBrandAllowed,
  type BrandAction,
  type BrandState,
} from '../src/index.js';

describe('the brand machine', () => {
  const expected: Record<BrandState, Partial<Record<BrandAction, BrandState>>> = {
    draft: { activate: 'active', retire: 'retired' },
    active: { suspend: 'suspended', retire: 'retired' },
    suspended: { reinstate: 'active', retire: 'retired' },
    retired: {},
  };

  it('allows exactly the documented transitions, from every state', () => {
    for (const from of BRAND_STATES) {
      for (const action of BRAND_ACTIONS) {
        expect(brandTransition(from, action), `${from} --${action}-->`).toBe(
          expected[from][action] ?? null,
        );
      }
    }
  });

  it('never leaves retired', () => {
    for (const action of BRAND_ACTIONS) expect(brandTransition('retired', action)).toBeNull();
  });

  it('asks a reason only to take a storefront down', () => {
    expect(BRAND_ACTIONS.filter(brandActionNeedsReason)).toEqual(['suspend', 'retire']);
  });
});

describe('hostnames', () => {
  it('keeps the one stored form', () => {
    expect(normalizeBrandHostname('Shop.Example.COM')).toBe('shop.example.com');
    expect(normalizeBrandHostname('  date.acme.co.uk ')).toBe('date.acme.co.uk');
    expect(normalizeBrandHostname('xn--bcher-kva.example')).toBe('xn--bcher-kva.example');
    expect(normalizeBrandHostname('a-b.c1')).toBe('a-b.c1');
  });

  it.each([
    ['', 'empty'],
    ['localhost', 'one label'],
    ['shop.example.com.', 'a trailing dot'],
    ['shop.example.com:443', 'a port'],
    ['192.168.0.1', 'an address'],
    ['-shop.example.com', 'a leading hyphen'],
    ['shop-.example.com', 'a trailing hyphen'],
    ['shop..example.com', 'an empty label'],
    ['sh_op.example.com', 'an underscore'],
    ['bücher.example', 'a non-ASCII label'],
    ['https://shop.example.com', 'a URL'],
    [`${'a'.repeat(64)}.example.com`, 'a 64-character label'],
    [`${'a.'.repeat(126)}com`, 'more than 253 characters'],
  ])('refuses %j (%s)', (input) => {
    expect(normalizeBrandHostname(input)).toBeNull();
  });

  it('is idempotent, and the schema accepts exactly what it produces', () => {
    const label = fc.stringMatching(/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,8}[a-zA-Z0-9])?$/u);
    fc.assert(
      fc.property(fc.array(label, { minLength: 1, maxLength: 4 }), (labels) => {
        const input = [...labels, 'example'].join('.');
        const host = normalizeBrandHostname(input);
        if (host === null) return;
        expect(normalizeBrandHostname(host)).toBe(host);
        expect(BrandHostnameSchema.safeParse(host).success).toBe(true);
        expect(BrandHostnameSchema.safeParse(host.toUpperCase()).success).toBe(
          host === host.toUpperCase(),
        );
      }),
      { numRuns: 1_000 },
    );
  });

  it('normalises what the domain form is sent', () => {
    expect(BrandDomainInputSchema.parse({ hostname: 'Date.Acme.com' })).toEqual({
      hostname: 'date.acme.com',
    });
    expect(BrandDomainInputSchema.safeParse({ hostname: 'acme' }).success).toBe(false);
    expect(BrandDomainInputSchema.safeParse({ hostname: 'a.b', extra: 1 }).success).toBe(false);
  });
});

describe('the TXT challenge', () => {
  const token = 'Zk3-q_9';

  it('is published under the host', () => {
    expect(brandDomainChallengeName('date.acme.com')).toBe('_jeiger-verify.date.acme.com');
    expect(brandDomainChallengeValue(token)).toBe('jeiger-verify=Zk3-q_9');
  });

  it('is met by a record, joined from its strings, among others', () => {
    expect(brandDomainChallengeMet([['v=spf1 -all'], ['jeiger-verify=', 'Zk3-q_9']], token)).toBe(
      true,
    );
    expect(brandDomainChallengeMet([[' jeiger-verify=Zk3-q_9 ']], token)).toBe(true);
  });

  it('is not met by another token, a prefix or nothing', () => {
    expect(brandDomainChallengeMet([['jeiger-verify=other']], token)).toBe(false);
    expect(brandDomainChallengeMet([['jeiger-verify=Zk3-q_9x']], token)).toBe(false);
    expect(brandDomainChallengeMet([['jeiger-verify=Zk3'], ['-q_9']], token)).toBe(false);
    expect(brandDomainChallengeMet([], token)).toBe(false);
  });
});

describe('resolveRequestBrand', () => {
  it('is the core with neither a brand host nor a header', () => {
    expect(resolveRequestBrand({ hostBrand: null, header: null, headerBrand: false })).toEqual({
      kind: 'core',
    });
    expect(resolveRequestBrand({ hostBrand: null, header: '  ', headerBrand: false })).toEqual({
      kind: 'core',
    });
  });

  it('lets a verified host decide, with or without the same header', () => {
    expect(resolveRequestBrand({ hostBrand: 'acme', header: null, headerBrand: false })).toEqual({
      kind: 'brand',
      slug: 'acme',
    });
    expect(resolveRequestBrand({ hostBrand: 'acme', header: 'acme', headerBrand: true })).toEqual({
      kind: 'brand',
      slug: 'acme',
    });
  });

  it('refuses a header naming another brand on a brand host', () => {
    expect(resolveRequestBrand({ hostBrand: 'acme', header: 'zenith', headerBrand: true })).toEqual(
      { kind: 'refused', reason: 'brand_mismatch' },
    );
  });

  it('lets the header decide off a brand host, and refuses one naming no active brand', () => {
    expect(resolveRequestBrand({ hostBrand: null, header: 'zenith', headerBrand: true })).toEqual({
      kind: 'brand',
      slug: 'zenith',
    });
    expect(resolveRequestBrand({ hostBrand: null, header: 'ghost', headerBrand: false })).toEqual({
      kind: 'refused',
      reason: 'unknown_brand',
    });
  });

  it('never answers a brand other than the host’s (property)', () => {
    const slug = fc.stringMatching(/^[a-z0-9][a-z0-9-]{0,10}$/u);
    fc.assert(
      fc.property(slug, fc.option(slug, { nil: null }), fc.boolean(), (host, header, known) => {
        const verdict = resolveRequestBrand({ hostBrand: host, header, headerBrand: known });
        if (verdict.kind === 'brand') expect(verdict.slug).toBe(host);
        else expect(verdict).toEqual({ kind: 'refused', reason: 'brand_mismatch' });
      }),
      { numRuns: 2_000 },
    );
  });
});

describe('who runs a brand', () => {
  it('is the Owner and the Administrator of the operator business, and no other rung', () => {
    const holders = rolesInScope('business')
      .filter((role) => rolesHavePermission([role.key], 'permission.brand.manage'))
      .map((role) => role.key);
    expect(holders.toSorted()).toEqual(['business.administrator', 'business.owner']);
  });
});

describe('what an operator writes', () => {
  it('is the four site.* theme keys, each catalogued at brand scope', () => {
    expect([...BRAND_OPERATOR_SETTINGS]).toEqual([
      'site.name',
      'site.logo_url',
      'site.favicon_url',
      'site.brand_colors',
    ]);
    for (const key of BRAND_OPERATOR_SETTINGS) {
      expect(configKey(key)?.scope, key).toBe('brand');
      expect(isBrandOperatorSetting(key)).toBe(true);
    }
    expect(isBrandOperatorSetting('rps.best_of')).toBe(false);
    expect(isBrandOperatorSetting(BRAND_FEATURE_SET_KEY)).toBe(false);
  });

  it('keeps the feature set in a catalogued brand-scoped key that defaults to nothing off', () => {
    const definition = configKey(BRAND_FEATURE_SET_KEY);
    expect(definition?.scope).toBe('brand');
    expect(definition?.default).toEqual([]);
    expect(definition?.schema.safeParse(['white_label', 'calls']).success).toBe(true);
    expect(definition?.schema.safeParse(['calls', 'calls']).success).toBe(false);
    expect(definition?.schema.safeParse(['no_such_flag']).success).toBe(false);
  });

  it('refuses a feature set naming a flag twice or one that does not exist', () => {
    expect(BrandFeatureSetWriteSchema.safeParse({ disabled: ['calls'] }).success).toBe(true);
    expect(BrandFeatureSetWriteSchema.safeParse({ disabled: ['calls', 'calls'] }).success).toBe(
      false,
    );
    expect(BrandFeatureSetWriteSchema.safeParse({ disabled: ['nope'] }).success).toBe(false);
  });

  it('registers a brand only under a slug the config scope accepts', () => {
    const base = {
      name: 'Acme Dating',
      operatorPartnerId: 'a1b2c3d4-0000-4000-8000-000000000001',
      defaultCountry: 'GB',
    };
    expect(BrandInputSchema.safeParse({ ...base, slug: 'acme-dating' }).success).toBe(true);
    expect(BrandInputSchema.safeParse({ ...base, slug: 'Acme' }).success).toBe(false);
    expect(BrandInputSchema.safeParse({ ...base, slug: 'acme:x' }).success).toBe(false);
  });
});

/* ----------------------------------------------------------- TASK-107b */

const brandIds = fc.constantFrom(
  'b0000000-0000-4000-8000-000000000001',
  'b0000000-0000-4000-8000-000000000002',
  'b0000000-0000-4000-8000-000000000003',
);
const brandOrCore = fc.option(brandIds, { nil: null });

describe('sessionBrandAllowed (ADR-170 §2)', () => {
  it('binds nothing while the switch is off', () => {
    fc.assert(
      fc.property(brandOrCore, (home) => sessionBrandAllowed(undefined, home)),
      { numRuns: 200 },
    );
  });

  it('admits a session only on its own brand, the core included', () => {
    fc.assert(
      fc.property(brandOrCore, brandOrCore, (request, home) => {
        expect(sessionBrandAllowed(request, home)).toBe(request === home);
      }),
      { numRuns: 2000 },
    );
  });

  it('refuses a brand account on the core and a core account on a brand', () => {
    expect(sessionBrandAllowed(null, 'b0000000-0000-4000-8000-000000000001')).toBe(false);
    expect(sessionBrandAllowed('b0000000-0000-4000-8000-000000000001', null)).toBe(false);
    expect(sessionBrandAllowed(null, null)).toBe(true);
  });
});

describe('movementBrandOf (ADR-170 §4)', () => {
  const absent = fc.constant(undefined);

  it('takes the caller’s answer over everything, null included', () => {
    fc.assert(
      fc.property(
        brandOrCore,
        fc.oneof(absent, brandOrCore),
        fc.oneof(absent, brandOrCore),
        (explicit, payerHomeBrand, requestBrand) =>
          movementBrandOf({ explicit, payerHomeBrand, requestBrand }) === explicit,
      ),
      { numRuns: 1000 },
    );
  });

  it('is the paying account’s home brand whenever an account pays — never the request’s', () => {
    fc.assert(
      fc.property(brandOrCore, fc.oneof(absent, brandOrCore), (payerHomeBrand, requestBrand) => {
        expect(movementBrandOf({ payerHomeBrand, requestBrand })).toBe(payerHomeBrand);
      }),
      { numRuns: 2000 },
    );
  });

  it('is the request’s brand only when no account pays, and the core without one', () => {
    fc.assert(
      fc.property(fc.oneof(absent, brandOrCore), (requestBrand) => {
        expect(movementBrandOf({ requestBrand })).toBe(requestBrand ?? null);
      }),
      { numRuns: 500 },
    );
    expect(movementBrandOf({})).toBeNull();
  });
});

const at = (iso: string) => ({ from: '2026-01-01T00:00:00Z', to: iso });

describe('BrandRevenueQuerySchema', () => {
  it('takes a forward window of up to the maximum', () => {
    expect(BrandRevenueQuerySchema.safeParse(at('2026-01-02T00:00:00Z')).success).toBe(true);
    const longest = new Date(
      Date.parse('2026-01-01T00:00:00Z') + BRAND_REVENUE_MAX_DAYS * 86_400_000,
    );
    expect(BrandRevenueQuerySchema.safeParse(at(longest.toISOString())).success).toBe(true);
  });

  it('refuses an empty, reversed or over-long window, and anything unknown', () => {
    expect(BrandRevenueQuerySchema.safeParse(at('2026-01-01T00:00:00Z')).success).toBe(false);
    expect(BrandRevenueQuerySchema.safeParse(at('2025-12-31T00:00:00Z')).success).toBe(false);
    const over = new Date(
      Date.parse('2026-01-01T00:00:00Z') + (BRAND_REVENUE_MAX_DAYS * 86_400_000 + 1000),
    );
    expect(BrandRevenueQuerySchema.safeParse(at(over.toISOString())).success).toBe(false);
    expect(
      BrandRevenueQuerySchema.safeParse({ ...at('2026-02-01T00:00:00Z'), brand: 'x' }).success,
    ).toBe(false);
  });
});
