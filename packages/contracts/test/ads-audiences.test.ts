/**
 * Enterprise audiences (P101g · `ADS-3`; ADR-145): the closed rule
 * vocabulary, which rules need an account, the locations a rule is about at
 * the serve, and the problems a definition can have.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  AD_AUDIENCE_RULES,
  AD_AUDIENCE_RULE_KINDS,
  AdAudienceRulesSchema,
  AdAudienceWriteSchema,
  AdsAudienceRulesSchema,
  DEFAULT_AD_AUDIENCE_RULES,
  audienceRuleIsPersonal,
  audienceRuleScope,
  audienceRulesProblems,
  type AdAudienceRule,
} from '../src/index.js';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const C = '00000000-0000-4000-8000-00000000000c';
const ALL = new Set(AD_AUDIENCE_RULE_KINDS);

describe('the audience vocabulary', () => {
  it('names an owner for every kind, and only retargeting matches without an account', () => {
    expect(Object.keys(AD_AUDIENCE_RULES).toSorted()).toEqual(
      [...AD_AUDIENCE_RULE_KINDS].toSorted(),
    );
    expect(AD_AUDIENCE_RULE_KINDS.filter((kind) => !AD_AUDIENCE_RULES[kind].personal)).toEqual([
      'retargeting',
    ]);
  });

  it('parses each kind and defaults a location list to all locations', () => {
    const parsed = AdAudienceRulesSchema.parse([
      { kind: 'retargeting', event: 'clicked', withinDays: 7 },
      { kind: 'followers' },
      { kind: 'reviewers', withinDays: 90 },
      { kind: 'diners', withinDays: 30, locationIds: [A] },
      { kind: 'service_customers', withinDays: 365 },
    ]);
    expect(parsed.map((rule) => rule.kind)).toEqual([...AD_AUDIENCE_RULE_KINDS]);
    expect(parsed[1]).toEqual({ kind: 'followers', locationIds: [] });
    expect(audienceRuleIsPersonal(parsed[0] as AdAudienceRule)).toBe(false);
    expect(audienceRuleIsPersonal(parsed[3] as AdAudienceRule)).toBe(true);
  });

  it('refuses a repeated kind, an unknown kind, an unknown field and an empty definition', () => {
    expect(
      AdAudienceRulesSchema.safeParse([
        { kind: 'followers' },
        { kind: 'followers', locationIds: [A] },
      ]).success,
    ).toBe(false);
    expect(AdAudienceRulesSchema.safeParse([{ kind: 'age', min: 18 }]).success).toBe(false);
    expect(AdAudienceRulesSchema.safeParse([{ kind: 'followers', userIds: [A] }]).success).toBe(
      false,
    );
    expect(AdAudienceRulesSchema.safeParse([]).success).toBe(false);
  });

  it('bounds the windows: retargeting at 30 days, the rest at a year', () => {
    expect(
      AdAudienceRulesSchema.safeParse([{ kind: 'retargeting', event: 'seen', withinDays: 31 }])
        .success,
    ).toBe(false);
    expect(AdAudienceRulesSchema.safeParse([{ kind: 'diners', withinDays: 366 }]).success).toBe(
      false,
    );
    expect(AdAudienceRulesSchema.safeParse([{ kind: 'diners', withinDays: 0 }]).success).toBe(
      false,
    );
  });

  it('refuses a location listed twice', () => {
    expect(
      AdAudienceRulesSchema.safeParse([{ kind: 'followers', locationIds: [A, A] }]).success,
    ).toBe(false);
  });

  it('names an audience', () => {
    expect(
      AdAudienceWriteSchema.safeParse({ name: '  ', rules: [{ kind: 'followers' }] }).success,
    ).toBe(false);
    expect(
      AdAudienceWriteSchema.parse({ name: ' Regulars ', rules: [{ kind: 'followers' }] }).name,
    ).toBe('Regulars');
  });
});

describe('audienceRuleScope', () => {
  const active = new Set([A, B]);

  it('is every active location when the rule names none', () => {
    expect(audienceRuleScope({ kind: 'followers', locationIds: [] }, active)).toEqual([A, B]);
  });

  it('keeps only the named locations that are still active — one that left is nobody’s evidence', () => {
    expect(
      audienceRuleScope({ kind: 'diners', withinDays: 5, locationIds: [B, C] }, active),
    ).toEqual([B]);
    expect(audienceRuleScope({ kind: 'diners', withinDays: 5, locationIds: [C] }, active)).toEqual(
      [],
    );
  });

  it('never reaches outside the active set (property)', () => {
    const id = fc.constantFrom<string>(A, B, C);
    fc.assert(
      fc.property(fc.uniqueArray(id), fc.uniqueArray(id), (named, activeIds) => {
        const scope = audienceRuleScope(
          { kind: 'followers', locationIds: named },
          new Set(activeIds),
        );
        expect(scope.every((location) => activeIds.includes(location))).toBe(true);
        if (named.length > 0)
          expect(scope.every((location) => named.includes(location))).toBe(true);
      }),
    );
  });
});

describe('audienceRulesProblems', () => {
  it('binds a foreign location to its rule’s position', () => {
    expect(
      audienceRulesProblems(
        [
          { kind: 'retargeting', event: 'seen', withinDays: 3 },
          { kind: 'reviewers', withinDays: 30, locationIds: [A, C] },
        ],
        new Set([A, B]),
        30,
        ALL,
      ),
    ).toEqual([expect.objectContaining({ field: 'rules.1.locationIds', code: 'not_a_location' })]);
  });

  it('refuses retargeting longer than retention is configured to remember', () => {
    expect(
      audienceRulesProblems(
        [{ kind: 'retargeting', event: 'seen', withinDays: 14 }],
        new Set(),
        7,
        ALL,
      ),
    ).toEqual([expect.objectContaining({ field: 'rules.0.withinDays', code: 'beyond_retention' })]);
  });

  it('refuses a rule nothing in this process answers', () => {
    expect(
      audienceRulesProblems(
        [{ kind: 'diners', withinDays: 30, locationIds: [] }],
        new Set(),
        30,
        new Set(['followers'] as const),
      ),
    ).toEqual([expect.objectContaining({ field: 'rules.0', code: 'unanswered' })]);
  });
});

describe('ads.audiences', () => {
  it('ships defaults its own schema accepts unchanged', () => {
    expect(AdsAudienceRulesSchema.parse(DEFAULT_AD_AUDIENCE_RULES)).toEqual(
      DEFAULT_AD_AUDIENCE_RULES,
    );
  });

  it('cannot remember retargeting longer than a rule can ask for', () => {
    expect(
      AdsAudienceRulesSchema.safeParse({ ...DEFAULT_AD_AUDIENCE_RULES, retargetingDays: 31 })
        .success,
    ).toBe(false);
  });
});
