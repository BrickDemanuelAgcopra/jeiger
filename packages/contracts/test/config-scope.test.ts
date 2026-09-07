import { describe, expect, it } from 'vitest';
import {
  CONFIG_SCOPE_GLOBAL,
  CONFIG_SCOPE_KINDS,
  ConfigScopeTokenSchema,
  configScopeChain,
  formatConfigScope,
  parseConfigScope,
  tryParseConfigScope,
} from '../src/config-scope.js';

const PLAN_ID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';

describe('CONFIG_SCOPE_KINDS', () => {
  it('is the precedence order itself, most specific first', () => {
    // Written down as an assertion because every override in JEIGER depends on
    // it: a brand must beat a plan, which must beat a region, which must beat
    // the global floor.
    expect([...CONFIG_SCOPE_KINDS]).toEqual(['brand', 'plan', 'region', 'global']);
  });
});

describe('formatConfigScope / parseConfigScope', () => {
  it('round-trips every kind', () => {
    const scopes = [
      { kind: 'global' },
      { kind: 'region', value: 'US' },
      { kind: 'plan', value: PLAN_ID },
      { kind: 'brand', value: 'acme-events' },
    ] as const;

    for (const scope of scopes) {
      expect(parseConfigScope(formatConfigScope(scope))).toEqual(scope);
    }
  });

  it('writes the tokens the config.scope column stores', () => {
    expect(formatConfigScope({ kind: 'global' })).toBe('global');
    expect(formatConfigScope({ kind: 'region', value: 'CA' })).toBe('region:CA');
    expect(formatConfigScope({ kind: 'brand', value: 'acme' })).toBe('brand:acme');
  });

  it('validates the value half, not just the prefix', () => {
    // A row scoped `region:notacountry` can never be resolved by anything, so
    // it must not be storable in the first place.
    expect(tryParseConfigScope('region:notacountry')).toBeUndefined();
    expect(tryParseConfigScope('region:us')).toBeUndefined();
    expect(tryParseConfigScope('plan:42')).toBeUndefined();
    expect(tryParseConfigScope('brand:Acme')).toBeUndefined();
  });

  it('rejects anything that is not one of the four kinds', () => {
    for (const token of ['', 'globals', 'tenant:acme', ':US', 'global:US']) {
      expect(tryParseConfigScope(token), token).toBeUndefined();
    }
    expect(() => parseConfigScope('tenant:acme')).toThrow(TypeError);
  });
});

describe('ConfigScopeTokenSchema', () => {
  it('accepts a legal token and rejects an illegal one', () => {
    expect(ConfigScopeTokenSchema.parse('region:GB')).toBe('region:GB');
    expect(ConfigScopeTokenSchema.safeParse('region:GBR').success).toBe(false);
  });
});

describe('configScopeChain', () => {
  it('orders brand before plan before region before global', () => {
    expect(configScopeChain({ brandId: 'acme', planId: PLAN_ID, region: 'US' })).toEqual([
      'brand:acme',
      `plan:${PLAN_ID}`,
      'region:US',
      CONFIG_SCOPE_GLOBAL,
    ]);
  });

  it('drops the levels the caller has no context for', () => {
    expect(configScopeChain({ region: 'US' })).toEqual(['region:US', 'global']);
    expect(configScopeChain({ planId: PLAN_ID })).toEqual([`plan:${PLAN_ID}`, 'global']);
  });

  it('always resolves global, even with no context at all', () => {
    // An anonymous request on the public masonry feed still needs an answer.
    expect(configScopeChain()).toEqual(['global']);
    expect(configScopeChain({})).toEqual(['global']);
  });

  it('skips a malformed context value rather than throwing', () => {
    // The caller is a request handler resolving a product rule. Answering from
    // the global default beats a 500 on a feed request, and the admin write
    // path validates its scope explicitly so nothing bad reaches the table.
    expect(configScopeChain({ region: 'united states', planId: 'not-a-uuid' })).toEqual(['global']);
  });
});
