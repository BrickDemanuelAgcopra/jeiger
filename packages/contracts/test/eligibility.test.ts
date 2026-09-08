/**
 * The country and age eligibility engine (`AUTH-7`).
 *
 * The three semantics the header of `src/eligibility.ts` states are the three
 * things worth testing, and two of them are refusals: an unanswerable `deny`
 * denies, and an `allow` rule turns its keys into an allow-list. The third —
 * "no rule means eligible" — is the one that keeps the migration that created
 * the table from switching the product off.
 */

import { describe, expect, it } from 'vitest';

import {
  ELIGIBILITY_EFFECTS,
  EligibilityRuleInputSchema,
  EligibilityRuleSchema,
  ageInYears,
  evaluateEligibility,
  type EligibilityRule,
} from '../src/eligibility.js';

function rule(overrides: Partial<EligibilityRule> = {}): EligibilityRule {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    featureKeys: ['event.create.date'],
    countries: [],
    minAgeYears: null,
    maxAgeYears: null,
    effect: 'deny',
    enabled: true,
    note: null,
    updatedBy: null,
    updatedAt: '2026-09-07T00:00:00.000Z',
    ...overrides,
  };
}

describe('evaluateEligibility', () => {
  it('is eligible when the table is empty', () => {
    expect(evaluateEligibility([], 'event.create.date', { country: 'US' })).toEqual({
      eligible: true,
    });
  });

  it('ignores rules that name another capability', () => {
    const rules = [rule({ featureKeys: ['rps.challenge'] })];
    expect(evaluateEligibility(rules, 'event.create.date', {}).eligible).toBe(true);
  });

  it('ignores a disabled rule', () => {
    // Switching a rule off has to be a real switch, not a delete — the note on
    // the row is why it existed.
    const rules = [rule({ enabled: false })];
    expect(evaluateEligibility(rules, 'event.create.date', {}).eligible).toBe(true);
  });

  describe('deny rules', () => {
    it('denies outright when the rule states no dimension', () => {
      const decision = evaluateEligibility([rule()], 'event.create.date', { country: 'US' });
      expect(decision.eligible).toBe(false);
      expect(decision.dimension).toBe('country');
    });

    it('denies inside the listed countries and allows outside them', () => {
      const rules = [rule({ countries: ['DE', 'FR'] })];
      expect(evaluateEligibility(rules, 'event.create.date', { country: 'DE' }).eligible).toBe(
        false,
      );
      expect(evaluateEligibility(rules, 'event.create.date', { country: 'US' }).eligible).toBe(
        true,
      );
    });

    it('matches a country case-insensitively', () => {
      const rules = [rule({ countries: ['DE'] })];
      expect(evaluateEligibility(rules, 'event.create.date', { country: 'de' }).eligible).toBe(
        false,
      );
    });

    it('denies a caller whose country the request could not establish', () => {
      // Fail closed. A restriction anyone can pass by not saying where they are
      // is not a restriction.
      const rules = [rule({ countries: ['DE'] })];
      const decision = evaluateEligibility(rules, 'event.create.date', {});
      expect(decision.eligible).toBe(false);
      expect(decision.dimension).toBe('country');
    });

    it('denies below a minimum age and allows at or above it', () => {
      const rules = [rule({ minAgeYears: 0, maxAgeYears: 17 })];
      expect(evaluateEligibility(rules, 'event.create.date', { ageYears: 16 }).eligible).toBe(
        false,
      );
      expect(evaluateEligibility(rules, 'event.create.date', { ageYears: 18 }).eligible).toBe(true);
      expect(evaluateEligibility(rules, 'event.create.date', { ageYears: 17 }).eligible).toBe(
        false,
      );
    });

    it('denies a caller whose age is unknown', () => {
      // CLAUDE.md: age gating is enforced server-side. Until a birthdate exists
      // (P18) every age rule refuses, which is the honest reading — and the
      // reason an administrator writing one is writing a switch-off.
      const rules = [rule({ minAgeYears: 0, maxAgeYears: 17 })];
      const decision = evaluateEligibility(rules, 'event.create.date', { country: 'US' });
      expect(decision.eligible).toBe(false);
      expect(decision.dimension).toBe('age');
    });

    it('needs both dimensions to match when it states both', () => {
      const rules = [rule({ countries: ['DE'], minAgeYears: 0, maxAgeYears: 17 })];
      // Right country, wrong age band: the rule does not apply.
      expect(
        evaluateEligibility(rules, 'event.create.date', { country: 'DE', ageYears: 30 }).eligible,
      ).toBe(true);
      // Right country, inside the band.
      expect(
        evaluateEligibility(rules, 'event.create.date', { country: 'DE', ageYears: 15 }).eligible,
      ).toBe(false);
      // Wrong country: the age is irrelevant, and an unknown age does not deny
      // because the country half already ruled the rule out.
      expect(evaluateEligibility(rules, 'event.create.date', { country: 'US' }).eligible).toBe(
        true,
      );
    });

    it('names the rule that decided', () => {
      const rules = [rule({ id: '22222222-2222-4222-8222-222222222222' })];
      expect(evaluateEligibility(rules, 'event.create.date', { country: 'US' }).ruleId).toBe(
        '22222222-2222-4222-8222-222222222222',
      );
    });

    it('wins over an allow rule for the same key', () => {
      const rules = [
        rule({ id: '33333333-3333-4333-8333-333333333333', effect: 'allow', countries: ['US'] }),
        rule({ countries: ['US'] }),
      ];
      expect(evaluateEligibility(rules, 'event.create.date', { country: 'US' }).eligible).toBe(
        false,
      );
    });
  });

  describe('allow rules', () => {
    it('turn the key into an allow-list', () => {
      const rules = [rule({ effect: 'allow', countries: ['US', 'CA'] })];
      expect(evaluateEligibility(rules, 'event.create.date', { country: 'US' }).eligible).toBe(
        true,
      );
      expect(evaluateEligibility(rules, 'event.create.date', { country: 'GB' }).eligible).toBe(
        false,
      );
    });

    it('do not match a dimension the caller cannot answer', () => {
      // The same reading flag targeting takes (ADR-015): an unknown country
      // cannot slip past a launch-market restriction.
      const rules = [rule({ effect: 'allow', countries: ['US'] })];
      expect(evaluateEligibility(rules, 'event.create.date', {}).eligible).toBe(false);
    });

    it('accept a caller matching any one of several', () => {
      const rules = [
        rule({ id: '44444444-4444-4444-8444-444444444444', effect: 'allow', countries: ['US'] }),
        rule({ id: '55555555-5555-4555-8555-555555555555', effect: 'allow', countries: ['GB'] }),
      ];
      const decision = evaluateEligibility(rules, 'event.create.date', { country: 'GB' });
      expect(decision.eligible).toBe(true);
      expect(decision.ruleId).toBe('55555555-5555-4555-8555-555555555555');
    });

    it('leave other capabilities alone', () => {
      const rules = [rule({ effect: 'allow', countries: ['US'] })];
      expect(evaluateEligibility(rules, 'rps.challenge', { country: 'GB' }).eligible).toBe(true);
    });
  });

  it('applies one rule to every capability it names', () => {
    const rules = [
      rule({ featureKeys: ['event.create.date', 'rps.challenge', 'gift.send'], countries: ['GB'] }),
    ];
    for (const key of ['event.create.date', 'rps.challenge', 'gift.send'] as const) {
      expect(evaluateEligibility(rules, key, { country: 'GB' }).eligible).toBe(false);
    }
  });
});

describe('the schemas', () => {
  it('accepts a well-formed row', () => {
    expect(EligibilityRuleSchema.safeParse(rule()).success).toBe(true);
  });

  it('refuses an age band whose floor is above its ceiling', () => {
    const parsed = EligibilityRuleInputSchema.safeParse({
      featureKeys: ['event.create.date'],
      effect: 'deny',
      minAgeYears: 30,
      maxAgeYears: 18,
    });
    expect(parsed.success).toBe(false);
  });

  it('refuses a rule that names no capability', () => {
    expect(EligibilityRuleInputSchema.safeParse({ featureKeys: [], effect: 'deny' }).success).toBe(
      false,
    );
  });

  it('refuses an uncatalogued feature key', () => {
    expect(
      EligibilityRuleInputSchema.safeParse({ featureKeys: ['make.coffee'], effect: 'deny' })
        .success,
    ).toBe(false);
  });

  it('defaults an unrestricted rule to every country and enabled', () => {
    const parsed = EligibilityRuleInputSchema.parse({
      featureKeys: ['event.create.date'],
      effect: 'deny',
    });
    expect(parsed.countries).toEqual([]);
    expect(parsed.enabled).toBe(true);
  });

  it('offers exactly two effects', () => {
    expect(ELIGIBILITY_EFFECTS).toEqual(['allow', 'deny']);
  });
});

describe('ageInYears', () => {
  it('counts whole years', () => {
    expect(ageInYears(new Date('2000-01-01T00:00:00Z'), new Date('2026-09-07T00:00:00Z'))).toBe(26);
  });

  it('counts a birthday today', () => {
    // The boundary that decides whether somebody may use the product on the
    // morning of their eighteenth birthday.
    expect(ageInYears(new Date('2008-09-07T00:00:00Z'), new Date('2026-09-07T00:00:00Z'))).toBe(18);
  });

  it('does not count a birthday tomorrow', () => {
    expect(ageInYears(new Date('2008-09-08T00:00:00Z'), new Date('2026-09-07T00:00:00Z'))).toBe(17);
  });

  it('never returns a negative age', () => {
    expect(ageInYears(new Date('2030-01-01T00:00:00Z'), new Date('2026-09-07T00:00:00Z'))).toBe(0);
  });
});
