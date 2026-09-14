/**
 * P45's cost-share vocabulary (`CS-1`, `CS-2`, `CS-7`).
 *
 * The catalogue is the PRD's list, both machines are walked over every pair,
 * and the form refuses what PDD §8.3 refuses before it reaches a service.
 */

import { describe, expect, it } from 'vitest';

import {
  canTransitionEventState,
  canTransitionParticipantStatus,
  COST_SHARE_SCHEME_DEFAULTS,
  CostShareSchemeAdminPatchSchema,
  CostShareWriteSchema,
  EVENT_STATE_TRANSITIONS,
  EVENT_STATE_TRIGGER_RULES,
  PARTICIPANT_STATUS_TRANSITIONS,
  PARTICIPANT_TRIGGER_RULES,
  schemeHidesCostInputs,
  schemeTakesPercentages,
} from '../src/cost-share.js';
import {
  COST_SHARE_SCHEMES,
  EVENT_PARTICIPANT_STATUSES,
  EVENT_STATES,
  type EventParticipantStatus,
  type EventState,
} from '../src/event.js';
import { isFeatureKey } from '../src/feature-keys.js';

function codesFor(type: 'meetup' | 'date'): string[] {
  return COST_SHARE_SCHEME_DEFAULTS.filter((row) => row.eventType === type)
    .toSorted((a, b) => a.position - b.position)
    .map((row) => row.code);
}

describe('COST_SHARE_SCHEME_DEFAULTS (CS-1, CS-2)', () => {
  it('offers a Meetup Event exactly CS-1’s three schemes, in order', () => {
    expect(codesFor('meetup')).toEqual(['ORGANIZER_ALL', 'EQUAL', 'CUSTOM']);
  });

  it('offers a Date Event exactly CS-2’s four schemes, in order', () => {
    expect(codesFor('date')).toEqual(['RPS_CHALLENGE', 'ORGANIZER_ALL', 'FIFTY_FIFTY', 'CUSTOM']);
  });

  it('names only catalogued capabilities, and gates RPS on rps.challenge', () => {
    for (const row of COST_SHARE_SCHEME_DEFAULTS) {
      if (row.featureKey !== null) expect(isFeatureKey(row.featureKey)).toBe(true);
    }
    expect(COST_SHARE_SCHEME_DEFAULTS.find((row) => row.code === 'RPS_CHALLENGE')?.featureKey).toBe(
      'rps.challenge',
    );
  });

  it('has unique (eventType, code) and (eventType, position)', () => {
    const codes = COST_SHARE_SCHEME_DEFAULTS.map((row) => `${row.eventType}:${row.code}`);
    const positions = COST_SHARE_SCHEME_DEFAULTS.map((row) => `${row.eventType}:${row.position}`);
    expect(new Set(codes).size).toBe(codes.length);
    expect(new Set(positions).size).toBe(positions.length);
  });

  it('hides cost inputs only under RPS and takes percentages only under CUSTOM', () => {
    expect(COST_SHARE_SCHEMES.filter(schemeHidesCostInputs)).toEqual(['RPS_CHALLENGE']);
    expect(COST_SHARE_SCHEMES.filter(schemeTakesPercentages)).toEqual(['CUSTOM']);
  });
});

describe('EVENT_STATE_TRANSITIONS (PDD §8.1)', () => {
  const allowed: ReadonlyArray<readonly [EventState, EventState]> = [
    ['Draft', 'Sent'],
    ['Sent', 'PartiallyAccepted'],
    ['Sent', 'Confirmed'],
    ['Sent', 'Cancelled'],
    ['Sent', 'Expired'],
    ['PartiallyAccepted', 'Confirmed'],
    ['PartiallyAccepted', 'Cancelled'],
    ['PartiallyAccepted', 'Expired'],
    ['Confirmed', 'Cancelled'],
  ];

  it('permits exactly the drawn arrows over every pair', () => {
    for (const from of EVENT_STATES) {
      for (const to of EVENT_STATES) {
        const expected = allowed.some(([a, b]) => a === from && b === to);
        expect(canTransitionEventState(from, to), `${from} → ${to}`).toBe(expected);
      }
    }
  });

  it('leaves Cancelled and Expired terminal', () => {
    expect(EVENT_STATE_TRANSITIONS.Cancelled).toEqual([]);
    expect(EVENT_STATE_TRANSITIONS.Expired).toEqual([]);
  });

  it('derives every trigger rule into the table', () => {
    for (const rule of Object.values(EVENT_STATE_TRIGGER_RULES)) {
      for (const from of rule.from) expect(canTransitionEventState(from, rule.to)).toBe(true);
    }
  });
});

describe('PARTICIPANT_STATUS_TRANSITIONS (PDD §8.2)', () => {
  const allowed: ReadonlyArray<readonly [EventParticipantStatus, EventParticipantStatus]> = [
    ['Invited', 'Accepted'],
    ['Invited', 'Rejected'],
    ['Invited', 'CounterProposed'],
    ['CounterProposed', 'Accepted'],
    ['CounterProposed', 'Invited'],
    ['CounterProposed', 'Rejected'],
    // P47: `terms_changed` re-invites an acceptance whose share moved.
    ['Accepted', 'Invited'],
  ];

  it('permits exactly the drawn arrows over every pair', () => {
    for (const from of EVENT_PARTICIPANT_STATUSES) {
      for (const to of EVENT_PARTICIPANT_STATUSES) {
        const expected = allowed.some(([a, b]) => a === from && b === to);
        expect(canTransitionParticipantStatus(from, to), `${from} → ${to}`).toBe(expected);
      }
    }
  });

  it('derives every trigger rule into the table', () => {
    for (const rule of Object.values(PARTICIPANT_TRIGGER_RULES)) {
      for (const from of rule.from) {
        for (const to of rule.to) expect(PARTICIPANT_STATUS_TRANSITIONS[from]).toContain(to);
      }
    }
  });
});

describe('CostShareWriteSchema', () => {
  it('accepts a custom split and an override', () => {
    expect(
      CostShareWriteSchema.safeParse({
        eventType: 'meetup',
        scheme: 'CUSTOM',
        shares: [
          { party: 'organizer', pct: 60 },
          { party: '0b6c8a52-6b0e-4c7e-9d1a-2f4f8e1a7c11', pct: 40 },
        ],
        estimatedCostOverrideMinor: 12_000,
      }).success,
    ).toBe(true);
  });

  it('refuses an unknown kind, a fractional or negative percentage, extra keys', () => {
    const base = { eventType: 'meetup', scheme: 'EQUAL' };
    expect(CostShareWriteSchema.safeParse({ ...base, eventType: 'standard' }).success).toBe(false);
    expect(
      CostShareWriteSchema.safeParse({ ...base, shares: [{ party: 'organizer', pct: 33.3 }] })
        .success,
    ).toBe(false);
    expect(
      CostShareWriteSchema.safeParse({ ...base, estimatedCostOverrideMinor: -1 }).success,
    ).toBe(false);
    expect(CostShareWriteSchema.safeParse({ ...base, currency: 'EUR' }).success).toBe(false);
  });

  it('lets an administrator name only catalogued capabilities and country codes', () => {
    expect(CostShareSchemeAdminPatchSchema.safeParse({ featureKey: 'rps.challenge' }).success).toBe(
      true,
    );
    expect(CostShareSchemeAdminPatchSchema.safeParse({ featureKey: 'plan.gold' }).success).toBe(
      false,
    );
    expect(CostShareSchemeAdminPatchSchema.safeParse({ enabledRegions: ['de'] }).success).toBe(
      false,
    );
  });
});
