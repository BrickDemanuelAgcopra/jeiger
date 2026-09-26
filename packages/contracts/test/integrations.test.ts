/**
 * The integration provider catalogue and its failover order (P91c · `INT-1`;
 * ADR-120): the catalogue's invariants, and `integrationFailoverOrder` swept
 * against a naive reference.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  AI_FAILOVER_CAPABILITIES,
  AI_PROVIDERS,
  CAPTCHA_PROVIDERS,
  EMAIL_PROVIDER_NAMES,
  GEOCODER_PROVIDERS,
  INTEGRATION_FAILOVER_KINDS,
  INTEGRATION_KINDS,
  INTEGRATION_PROVIDERS,
  IntegrationProviderSettingsSchema,
  integrationFailoverOrder,
  integrationProviderKeyOf,
  type IntegrationKind,
  type IntegrationProviderState,
} from '../src/index.js';

describe('the provider catalogue', () => {
  it('keys each provider `<kind>.<name>`, uniquely, in a catalogued kind', () => {
    const keys = INTEGRATION_PROVIDERS.map((entry) => entry.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const entry of INTEGRATION_PROVIDERS) {
      expect(entry.key).toBe(`${entry.kind}.${entry.name}`);
      expect(INTEGRATION_KINDS).toContain(entry.kind);
    }
  });

  it('names environment variables exactly when the secret is an environment value', () => {
    for (const entry of INTEGRATION_PROVIDERS) {
      expect(entry.secretEnv.length > 0, entry.key).toBe(entry.secretSource === 'environment');
      for (const name of entry.secretEnv) expect(name).toMatch(/^[A-Z][A-Z0-9_]+$/u);
    }
  });

  it('catalogues every adapter the four failover-reading subsystems can select', () => {
    for (const name of EMAIL_PROVIDER_NAMES) {
      expect(integrationProviderKeyOf('email', name)).toBe(`email.${name}`);
    }
    for (const name of AI_PROVIDERS)
      expect(integrationProviderKeyOf('ai', name)).toBe(`ai.${name}`);
    for (const name of GEOCODER_PROVIDERS.filter((value) => value !== 'none')) {
      expect(integrationProviderKeyOf('geocoder', name)).toBe(`geocoder.${name}`);
    }
    for (const name of CAPTCHA_PROVIDERS.filter((value) => value !== 'none')) {
      expect(integrationProviderKeyOf('captcha', name)).toBe(`captcha.${name}`);
    }
    expect(integrationProviderKeyOf('email', 'postmark')).toBeUndefined();
  });

  it('never fails CAPTCHA over, and never fails an embedding over', () => {
    expect(INTEGRATION_FAILOVER_KINDS).not.toContain('captcha');
    expect(AI_FAILOVER_CAPABILITIES).not.toContain('embed');
  });

  it('accepts per-capability models and nothing else in settings', () => {
    expect(IntegrationProviderSettingsSchema.safeParse({ models: { chat: 'm-1' } }).success).toBe(
      true,
    );
    expect(IntegrationProviderSettingsSchema.safeParse({ models: { think: 'm' } }).success).toBe(
      false,
    );
    expect(IntegrationProviderSettingsSchema.safeParse({ apiKey: 'sk' }).success).toBe(false);
  });
});

/** The rule written the long way: primaries first, then priorities. */
function reference(
  kind: IntegrationKind,
  primaries: readonly string[],
  states: readonly IntegrationProviderState[],
): string[] {
  const out: string[] = [];
  for (const key of primaries) {
    const state = states.find((candidate) => candidate.key === key);
    if (state !== undefined && !state.enabled) continue;
    if (!out.includes(key)) out.push(key);
  }
  if (!(INTEGRATION_FAILOVER_KINDS as readonly string[]).includes(kind)) return out;
  const rest = states
    .filter(
      (state) =>
        state.key.startsWith(`${kind}.`) &&
        state.enabled &&
        state.priority !== null &&
        !out.includes(state.key),
    )
    .map((state) => ({ key: state.key, priority: state.priority ?? 0 }));
  // Selection sort: the smallest (priority, key) each time.
  while (rest.length > 0) {
    let best = 0;
    for (let index = 1; index < rest.length; index += 1) {
      const a = rest[index];
      const b = rest[best];
      if (a === undefined || b === undefined) continue;
      if (a.priority < b.priority || (a.priority === b.priority && a.key < b.key)) best = index;
    }
    const [taken] = rest.splice(best, 1);
    if (taken !== undefined) out.push(taken.key);
  }
  return out;
}

const names = ['a', 'b', 'c', 'd', 'e'];

describe('integrationFailoverOrder', () => {
  it('is the primaries alone in the seeded state (no priorities)', () => {
    const states = EMAIL_PROVIDER_NAMES.map((name) => ({
      key: `email.${name}`,
      enabled: true,
      priority: null,
    }));
    expect(integrationFailoverOrder('email', ['email.sendgrid', 'email.brevo'], states)).toEqual([
      'email.sendgrid',
      'email.brevo',
    ]);
  });

  it('drops a disabled primary and appends enabled secondaries by priority', () => {
    const states: IntegrationProviderState[] = [
      { key: 'geocoder.google', enabled: false, priority: 1 },
      { key: 'geocoder.mapbox', enabled: true, priority: 20 },
      { key: 'geocoder.nominatim', enabled: true, priority: 10 },
    ];
    expect(integrationFailoverOrder('geocoder', ['geocoder.google'], states)).toEqual([
      'geocoder.nominatim',
      'geocoder.mapbox',
    ]);
  });

  it('gives a kind that does not fail over its primaries alone', () => {
    const states: IntegrationProviderState[] = [
      { key: 'captcha.hcaptcha', enabled: true, priority: 1 },
    ];
    expect(integrationFailoverOrder('captcha', ['captcha.turnstile'], states)).toEqual([
      'captcha.turnstile',
    ]);
  });

  it('agrees with the reference for arbitrary states', () => {
    const kinds = ['email', 'geocoder', 'ai', 'captcha', 'sms'] as const;
    const key = fc
      .tuple(fc.constantFrom(...kinds), fc.constantFrom(...names))
      .map(([kind, name]) => `${kind}.${name}`);
    fc.assert(
      fc.property(
        fc.constantFrom(...kinds),
        fc.array(key, { maxLength: 4 }),
        fc.uniqueArray(
          fc.record({
            key,
            enabled: fc.boolean(),
            priority: fc.option(fc.integer({ min: 1, max: 5 }), { nil: null }),
          }),
          { selector: (state) => state.key, maxLength: 12 },
        ),
        (kind, primaries, states) => {
          const order = integrationFailoverOrder(kind, primaries, states);
          expect(order).toEqual(reference(kind, primaries, states));
          expect(new Set(order).size).toBe(order.length);
        },
      ),
    );
  });
});
