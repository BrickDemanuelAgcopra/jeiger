/**
 * Enterprise lead routing's pure half (P101b · `ADS-3`; ADR-142 §1): each
 * condition, each action and the fallback against fixtures, and the
 * properties the engine promises — every lead gets exactly one decision, the
 * person it names may take it, and the first rule that can decide does.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  LeadRoutingInputSchema,
  leadConditionMatches,
  leadRoutingMembers,
  routeLead,
  validateLeadRouting,
  type LeadRoutingAction,
  type LeadRoutingCondition,
  type LeadRoutingFacts,
  type LeadRoutingInput,
  type LeadRoutingRule,
} from '../src/index.js';

const id = (n: number) => `0a0a0a0a-0000-4000-8000-${String(n).padStart(12, '0')}`;

const FLAGSHIP = id(1);
const DOWNTOWN = id(2);
const AIRPORT = id(3);
const NORTH = id(10);
const SOUTH = id(11);
const PLUMBING = id(20);
const DRAINS = id(21);
const ELECTRICAL = id(22);
const ANA = id(30);
const BEN = id(31);
const CHO = id(32);
const DEV = id(33);

const facts = (overrides: Partial<LeadRoutingFacts> = {}): LeadRoutingFacts => ({
  businessId: FLAGSHIP,
  groupIds: [NORTH],
  categoryPath: [PLUMBING, DRAINS],
  distanceKm: 4,
  ...overrides,
});

const everyone = () => true;
const rule = (name: string, when: LeadRoutingRule['when'], action: LeadRoutingAction) => ({
  name,
  when,
  action,
});

describe('leadConditionMatches — each condition against fixtures', () => {
  it('location: the receiving listing is one named', () => {
    const condition: LeadRoutingCondition = { kind: 'location', businessIds: [FLAGSHIP, AIRPORT] };
    expect(leadConditionMatches(condition, facts())).toBe(true);
    expect(leadConditionMatches(condition, facts({ businessId: DOWNTOWN }))).toBe(false);
  });

  it('location_group: the listing is in one of the groups now', () => {
    const condition: LeadRoutingCondition = { kind: 'location_group', groupIds: [SOUTH, NORTH] };
    expect(leadConditionMatches(condition, facts())).toBe(true);
    expect(leadConditionMatches(condition, facts({ groupIds: [] }))).toBe(false);
    expect(leadConditionMatches(condition, facts({ groupIds: [id(99)] }))).toBe(false);
  });

  it('category: an ancestor matches; a lead with no category never does', () => {
    const condition: LeadRoutingCondition = { kind: 'category', categoryIds: [PLUMBING] };
    expect(leadConditionMatches(condition, facts())).toBe(true);
    expect(leadConditionMatches(condition, facts({ categoryPath: [ELECTRICAL] }))).toBe(false);
    expect(leadConditionMatches(condition, facts({ categoryPath: null }))).toBe(false);
  });

  it('distance: within the radius, inclusive; an unknown distance never matches', () => {
    const condition: LeadRoutingCondition = { kind: 'distance', maxKm: 4 };
    expect(leadConditionMatches(condition, facts({ distanceKm: 4 }))).toBe(true);
    expect(leadConditionMatches(condition, facts({ distanceKm: 4.01 }))).toBe(false);
    expect(leadConditionMatches(condition, facts({ distanceKm: null }))).toBe(false);
  });
});

describe('routeLead — rules, actions and the fallback against fixtures', () => {
  const routing: LeadRoutingInput = {
    rules: [
      rule('Airport desk', [{ kind: 'location', businessIds: [AIRPORT] }], {
        kind: 'member',
        userId: ANA,
      }),
      rule(
        'North plumbing',
        [
          { kind: 'location_group', groupIds: [NORTH] },
          { kind: 'category', categoryIds: [PLUMBING] },
        ],
        { kind: 'round_robin', userIds: [BEN, CHO] },
      ),
      rule('Close by', [{ kind: 'distance', maxKm: 10 }], { kind: 'location_team' }),
    ],
    fallback: { kind: 'member', userId: DEV },
  };

  it('the first rule whose every condition matches decides', () => {
    expect(routeLead(routing, facts({ businessId: AIRPORT }), everyone)).toMatchObject({
      ruleIndex: 0,
      assigneeUserId: ANA,
    });
    // North + plumbing: rule 1, although rule 2 matches too.
    expect(routeLead(routing, facts(), everyone)).toMatchObject({
      ruleIndex: 1,
      assigneeUserId: BEN,
    });
  });

  it('a rule with one unmatched condition passes the lead on (AND)', () => {
    expect(routeLead(routing, facts({ categoryPath: [ELECTRICAL] }), everyone)).toMatchObject({
      ruleIndex: 2,
      assigneeUserId: null,
    });
  });

  it('round-robin takes turns and the positions come back to be stored', () => {
    const first = routeLead(routing, facts(), everyone);
    expect(first.cursors).toEqual({ '1': 1 });
    const second = routeLead(routing, facts(), everyone, first.cursors);
    expect(second.assigneeUserId).toBe(CHO);
    const third = routeLead(routing, facts(), everyone, second.cursors);
    expect(third.assigneeUserId).toBe(BEN);
  });

  it('round-robin skips somebody who cannot take the lead now', () => {
    const notBen = (userId: string) => userId !== BEN;
    expect(routeLead(routing, facts(), notBen)).toMatchObject({
      ruleIndex: 1,
      assigneeUserId: CHO,
      cursors: { '1': 0 },
    });
  });

  it('a named member who cannot take the lead passes it to the next rule', () => {
    const notAna = (userId: string) => userId !== ANA;
    expect(
      routeLead(routing, facts({ businessId: AIRPORT, groupIds: [], distanceKm: 2 }), notAna),
    ).toMatchObject({ ruleIndex: 2, assigneeUserId: null });
  });

  it('nothing matches: the fallback decides', () => {
    expect(
      routeLead(routing, facts({ businessId: DOWNTOWN, groupIds: [], distanceKm: null }), everyone),
    ).toEqual({ ruleIndex: null, assigneeUserId: DEV, cursors: {} });
  });

  it('a fallback whose person cannot take it ends at the listing’s team', () => {
    expect(
      routeLead(
        routing,
        facts({ businessId: DOWNTOWN, groupIds: [], distanceKm: null }),
        () => false,
      ),
    ).toEqual({ ruleIndex: null, assigneeUserId: null, cursors: {} });
  });

  it('a round-robin fallback keeps its own position', () => {
    const rr: LeadRoutingInput = {
      rules: [],
      fallback: { kind: 'round_robin', userIds: [ANA, BEN] },
    };
    const first = routeLead(rr, facts(), everyone);
    expect(first).toMatchObject({ assigneeUserId: ANA, cursors: { fallback: 1 } });
    expect(routeLead(rr, facts(), everyone, first.cursors).assigneeUserId).toBe(BEN);
  });
});

/* ------------------------------------------------------------- properties */

const anyId = fc.constantFrom(FLAGSHIP, DOWNTOWN, AIRPORT, NORTH, SOUTH, PLUMBING, DRAINS);
const people = fc.constantFrom(ANA, BEN, CHO, DEV);
const condition = fc.oneof(
  fc.record({
    kind: fc.constant('location' as const),
    businessIds: fc.array(anyId, { minLength: 1, maxLength: 3 }),
  }),
  fc.record({
    kind: fc.constant('location_group' as const),
    groupIds: fc.array(anyId, { minLength: 1, maxLength: 3 }),
  }),
  fc.record({
    kind: fc.constant('category' as const),
    categoryIds: fc.array(anyId, { minLength: 1, maxLength: 3 }),
  }),
  fc.record({ kind: fc.constant('distance' as const), maxKm: fc.integer({ min: 1, max: 50 }) }),
);
const action: fc.Arbitrary<LeadRoutingAction> = fc.oneof(
  fc.record({ kind: fc.constant('member' as const), userId: people }),
  fc.record({
    kind: fc.constant('round_robin' as const),
    userIds: fc.uniqueArray(people, { minLength: 2, maxLength: 4 }),
  }),
  fc.constant({ kind: 'location_team' as const }),
);
const routingArb: fc.Arbitrary<LeadRoutingInput> = fc.record({
  rules: fc.array(
    fc.record({
      name: fc.constant('rule'),
      when: fc.array(condition, { minLength: 1, maxLength: 3 }),
      action: action,
    }),
    { maxLength: 6 },
  ),
  fallback: action,
});
const factsArb: fc.Arbitrary<LeadRoutingFacts> = fc.record({
  businessId: anyId,
  groupIds: fc.array(anyId, { maxLength: 2 }),
  categoryPath: fc.option(fc.array(anyId, { minLength: 1, maxLength: 3 }), { nil: null }),
  distanceKm: fc.option(fc.integer({ min: 0, max: 80 }), { nil: null }),
});
const eligibleArb = fc.subarray([ANA, BEN, CHO, DEV]);

describe('routeLead — properties', () => {
  it('every lead gets exactly one decision, naming somebody eligible or the team', () => {
    fc.assert(
      fc.property(routingArb, factsArb, eligibleArb, (routing, lead, eligible) => {
        const decision = routeLead(routing, lead, (userId) => eligible.includes(userId));
        if (decision.assigneeUserId !== null) {
          expect(eligible).toContain(decision.assigneeUserId);
          expect(leadRoutingMembers(routing)).toContain(decision.assigneeUserId);
        }
        if (decision.ruleIndex !== null) {
          const decided = routing.rules[decision.ruleIndex];
          expect(decided?.when.every((c) => leadConditionMatches(c, lead))).toBe(true);
        }
      }),
    );
  });

  it('no earlier rule could have decided', () => {
    fc.assert(
      fc.property(routingArb, factsArb, eligibleArb, (routing, lead, eligible) => {
        const may = (userId: string) => eligible.includes(userId);
        const decision = routeLead(routing, lead, may);
        const end = decision.ruleIndex ?? routing.rules.length;
        for (const earlier of routing.rules.slice(0, end)) {
          const matched = earlier.when.every((c) => leadConditionMatches(c, lead));
          const somebody =
            earlier.action.kind === 'location_team' ||
            (earlier.action.kind === 'member' && may(earlier.action.userId)) ||
            (earlier.action.kind === 'round_robin' && earlier.action.userIds.some(may));
          expect(matched && somebody).toBe(false);
        }
      }),
    );
  });

  it('a round-robin over eligible people gives each a turn before anybody gets two', () => {
    fc.assert(
      fc.property(fc.uniqueArray(people, { minLength: 2, maxLength: 4 }), (userIds) => {
        const routing: LeadRoutingInput = { rules: [], fallback: { kind: 'round_robin', userIds } };
        let cursors = {};
        const picked: string[] = [];
        for (let turn = 0; turn < userIds.length; turn += 1) {
          const decision = routeLead(routing, facts(), everyone, cursors);
          picked.push(decision.assigneeUserId ?? '');
          cursors = decision.cursors;
        }
        expect(picked.toSorted()).toEqual([...userIds].toSorted());
      }),
    );
  });
});

/* -------------------------------------------------------------- validating */

describe('validateLeadRouting and the schema', () => {
  const context = {
    maxRules: 2,
    locationIds: new Set([FLAGSHIP, DOWNTOWN]),
    groupIds: new Set([NORTH]),
    memberIds: new Set([ANA, BEN]),
  };

  it('names every problem at its path', () => {
    const problems = validateLeadRouting(
      {
        rules: [
          rule('a', [{ kind: 'location', businessIds: [FLAGSHIP, AIRPORT] }], {
            kind: 'round_robin',
            userIds: [ANA, ANA],
          }),
          rule('b', [{ kind: 'location_group', groupIds: [SOUTH] }], {
            kind: 'member',
            userId: CHO,
          }),
          rule('c', [{ kind: 'distance', maxKm: 5 }], { kind: 'location_team' }),
        ],
        fallback: { kind: 'member', userId: DEV },
      },
      context,
    );
    expect(problems.map((problem) => [problem.path, problem.code])).toEqual([
      ['rules', 'too_many_rules'],
      ['rules.0.when.0.businessIds.1', 'not_a_location'],
      ['rules.0.action.userIds.1', 'duplicate'],
      ['rules.1.when.0.groupIds.0', 'not_a_location_group'],
      ['rules.1.action.userId', 'not_a_team_member'],
      ['fallback.userId', 'not_a_team_member'],
    ]);
  });

  it('accepts a set that names only the organization’s own', () => {
    expect(
      validateLeadRouting(
        {
          rules: [
            rule('a', [{ kind: 'location', businessIds: [FLAGSHIP] }], {
              kind: 'member',
              userId: ANA,
            }),
          ],
          fallback: { kind: 'location_team' },
        },
        context,
      ),
    ).toEqual([]);
  });

  it('requires a fallback, a condition per rule, and refuses a postcode or an unknown key', () => {
    expect(LeadRoutingInputSchema.safeParse({ rules: [] }).success).toBe(false);
    expect(
      LeadRoutingInputSchema.safeParse({
        rules: [{ name: 'all', when: [], action: { kind: 'location_team' } }],
        fallback: { kind: 'location_team' },
      }).success,
    ).toBe(false);
    expect(
      LeadRoutingInputSchema.safeParse({
        rules: [
          {
            name: 'zip',
            when: [{ kind: 'postcode', prefixes: ['SW1'] }],
            action: { kind: 'location_team' },
          },
        ],
        fallback: { kind: 'location_team' },
      }).success,
    ).toBe(false);
    expect(
      LeadRoutingInputSchema.safeParse({
        rules: [],
        fallback: { kind: 'member', userId: ANA, extra: true },
      }).success,
    ).toBe(false);
    expect(
      LeadRoutingInputSchema.safeParse({
        rules: [],
        fallback: { kind: 'round_robin', userIds: [ANA] },
      }).success,
    ).toBe(false);
  });
});
