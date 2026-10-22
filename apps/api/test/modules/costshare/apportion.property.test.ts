/**
 * P45's first acceptance criterion — **property tests pass** (`CS-1`, `CS-2`,
 * `CS-6`; PDD §8.3, §18 "apportionment engine (property-based: shares sum to
 * 100%, rounds ≤ max)").
 *
 * Every property is stated over generated inputs rather than examples:
 *
 * 1. **Shares sum to 100%** for every scheme that apportions, whatever the list.
 * 2. **Steps are respected**: `CUSTOM` is accepted exactly when every share is
 *    in the administrator's step list and they total 100 — for arbitrary step
 *    lists, not only the default.
 * 3. **Equal is equal**: no two shares differ by more than one point.
 * 4. **Money is exact**: `allocateMinor` hands out every cent and never more.
 * 5. **Rounds ≤ max**: no sequence of answers and organizer decisions takes a
 *    participant past `event.counter_proposal_max_rounds`.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  COST_SHARE_SCHEMES,
  EVENT_PARTICIPANT_STATUSES,
  ORGANIZER_PARTY,
  PARTICIPANT_TRIGGERS,
  perPersonEstimate,
  type CostShareEventType,
  type CostShareParty,
  type CostShareScheme,
  type EventParticipantStatus,
} from '@jeiger/contracts';

import {
  allocateMinor,
  apportion,
  equalSplit,
} from '../../../src/modules/costshare/engine/apportion.js';
import { nextParticipantState } from '../../../src/modules/costshare/engine/participant-state-machine.js';

const DEFAULT_STEPS = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
const RUNS = { numRuns: 500 };

function participantId(index: number): string {
  return `0b6c8a52-6b0e-4c7e-9d1a-${String(index).padStart(12, '0')}`;
}

/** The organizer and `n` participants, as the service orders them. */
function partiesFor(n: number): CostShareParty[] {
  return [ORGANIZER_PARTY, ...Array.from({ length: n }, (_, index) => participantId(index))];
}

const eventTypeArb = fc.constantFrom<CostShareEventType>('meetup', 'date');
const schemeArb = fc.constantFrom<CostShareScheme>(...COST_SHARE_SCHEMES);
const stepsArb = fc.uniqueArray(fc.integer({ min: 0, max: 100 }), { minLength: 1, maxLength: 20 });

describe('property 1 — shares sum to 100% (PDD §8.3)', () => {
  it('holds for every accepted apportionment that is not deferred', () => {
    fc.assert(
      fc.property(
        eventTypeArb,
        fc.constantFrom<CostShareScheme>('ORGANIZER_ALL', 'EQUAL', 'FIFTY_FIFTY'),
        fc.integer({ min: 0, max: 120 }),
        (eventType, scheme, participants) => {
          const result = apportion({
            eventType,
            scheme,
            parties: partiesFor(participants),
            shares: undefined,
            overrideProvided: false,
            steps: DEFAULT_STEPS,
          });
          if (!result.ok) return;
          const pcts = result.shares.map((share) => share.pct);
          expect(pcts.every((pct) => Number.isInteger(pct) && pct! >= 0 && pct! <= 100)).toBe(true);
          expect(pcts.reduce((sum: number, pct) => sum + pct!, 0)).toBe(100);
          expect(result.shares.map((share) => share.party)).toEqual(partiesFor(participants));
        },
      ),
      RUNS,
    );
  });

  it('holds for CUSTOM whenever it is accepted, for any step list', () => {
    fc.assert(
      fc.property(
        eventTypeArb,
        stepsArb,
        fc.integer({ min: 0, max: 12 }).chain((n) =>
          fc.tuple(
            fc.constant(n),
            fc.array(fc.integer({ min: 0, max: 100 }), {
              minLength: n + 1,
              maxLength: n + 1,
            }),
          ),
        ),
        (eventType, steps, [n, pcts]) => {
          const parties = partiesFor(n);
          const result = apportion({
            eventType,
            scheme: 'CUSTOM',
            parties,
            shares: parties.map((party, index) => ({ party, pct: pcts[index]! })),
            overrideProvided: false,
            steps,
          });
          if (result.ok) {
            expect(result.shares.reduce((sum, share) => sum + share.pct!, 0)).toBe(100);
          }
        },
      ),
      RUNS,
    );
  });

  it('leaves every share null under RPS_CHALLENGE, and only for two people', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 10 }), (n) => {
        const result = apportion({
          eventType: 'date',
          scheme: 'RPS_CHALLENGE',
          parties: partiesFor(n),
          shares: undefined,
          overrideProvided: false,
          steps: DEFAULT_STEPS,
        });
        expect(result.ok).toBe(n === 1);
        if (result.ok) expect(result.shares.every((share) => share.pct === null)).toBe(true);
      }),
      RUNS,
    );
  });
});

describe('property 2 — steps are respected (costshare.pct_steps)', () => {
  it('accepts CUSTOM exactly when every share is a step, each person has one and they total 100', () => {
    fc.assert(
      fc.property(
        eventTypeArb,
        stepsArb,
        fc
          .integer({ min: 0, max: 8 })
          .chain((n) =>
            fc.tuple(
              fc.constant(n),
              fc.array(fc.integer({ min: 0, max: 100 }), { minLength: n + 1, maxLength: n + 1 }),
            ),
          ),
        (eventType, steps, [n, pcts]) => {
          const parties = partiesFor(n);
          const partyCountOk = eventType === 'date' ? parties.length === 2 : parties.length >= 2;
          const expected =
            partyCountOk &&
            pcts.every((pct) => steps.includes(pct)) &&
            pcts.reduce((sum, pct) => sum + pct, 0) === 100;

          const result = apportion({
            eventType,
            scheme: 'CUSTOM',
            parties,
            shares: parties.map((party, index) => ({ party, pct: pcts[index]! })),
            overrideProvided: false,
            steps,
          });
          expect(result.ok).toBe(expected);
          if (result.ok) expect(result.shares.map((share) => share.pct)).toEqual(pcts);
        },
      ),
      RUNS,
    );
  });

  it('decides on the steps alone when the shares already total 100', () => {
    // Shares built to total 100, and a step list that holds some, all or none of
    // them — so the only thing left to decide the answer is step membership.
    const caseArb = fc.integer({ min: 1, max: 6 }).chain((n) =>
      fc
        .array(fc.integer({ min: 0, max: 100 }), { minLength: n, maxLength: n })
        .map((cuts) => {
          const bounds = [0, ...cuts.toSorted((a, b) => a - b), 100];
          return bounds.slice(1).map((bound, index) => bound - bounds[index]!);
        })
        .chain((pcts) =>
          fc.tuple(
            fc.constant(pcts),
            fc
              .tuple(
                fc.subarray([...new Set(pcts)]),
                fc.uniqueArray(fc.integer({ min: 0, max: 100 }), { maxLength: 5 }),
              )
              .map(([kept, extra]) => Array.from(new Set(kept.concat(extra))))
              .filter((steps) => steps.length > 0),
          ),
        ),
    );
    fc.assert(
      fc.property(caseArb, ([pcts, steps]) => {
        const parties = partiesFor(pcts.length - 1);
        const result = apportion({
          eventType: 'meetup',
          scheme: 'CUSTOM',
          parties,
          shares: parties.map((party, index) => ({ party, pct: pcts[index]! })),
          overrideProvided: false,
          steps,
        });
        expect(result.ok).toBe(pcts.every((pct) => steps.includes(pct)));
        if (!result.ok) {
          const offending = pcts.flatMap((pct, index) =>
            steps.includes(pct) ? [] : [`shares[${index}].pct`],
          );
          expect(result.errors.map((error) => error.field)).toEqual(offending);
        }
      }),
      RUNS,
    );
  });

  it('accepts every split of 100 into default steps among up to ten meetup parties', () => {
    // Constructive: cut 100 into `parts` multiples of ten, each at least ten.
    const splitArb = fc.integer({ min: 2, max: 10 }).chain((parts) =>
      fc
        .uniqueArray(fc.integer({ min: 1, max: 9 }), { minLength: parts - 1, maxLength: parts - 1 })
        .map((cuts) => {
          const bounds = [0, ...cuts.toSorted((a, b) => a - b), 10];
          return bounds.slice(1).map((bound, index) => (bound - bounds[index]!) * 10);
        }),
    );
    fc.assert(
      fc.property(splitArb, (pcts) => {
        const parties = partiesFor(pcts.length - 1);
        const result = apportion({
          eventType: 'meetup',
          scheme: 'CUSTOM',
          parties,
          shares: parties.map((party, index) => ({ party, pct: pcts[index]! })),
          overrideProvided: false,
          steps: DEFAULT_STEPS,
        });
        expect(result.ok).toBe(true);
      }),
      RUNS,
    );
  });

  it('marks the exact row of every share that is not a step', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 6 }),
        fc.integer({ min: 0, max: 6 }),
        fc.integer({ min: 1, max: 9 }),
        (n, rawIndex, offBy) => {
          const parties = partiesFor(n);
          const index = rawIndex % parties.length;
          const shares = parties.map((party, i) => ({ party, pct: i === index ? 50 + offBy : 10 }));
          const result = apportion({
            eventType: 'meetup',
            scheme: 'CUSTOM',
            parties,
            shares,
            overrideProvided: false,
            steps: DEFAULT_STEPS,
          });
          expect(result.ok).toBe(false);
          if (!result.ok) {
            const off = result.errors.filter((error) => error.code === 'not_in_steps');
            expect(off).toEqual([
              expect.objectContaining({ field: `shares[${index}].pct`, party: parties[index] }),
            ]);
          }
        },
      ),
      RUNS,
    );
  });

  it('refuses any percentage under a scheme that computes its own, and any override under RPS', () => {
    fc.assert(
      fc.property(
        schemeArb.filter((scheme) => scheme !== 'CUSTOM'),
        fc.boolean(),
        (scheme, override) => {
          const result = apportion({
            eventType: 'date',
            scheme,
            parties: partiesFor(1),
            shares: [{ party: ORGANIZER_PARTY, pct: 50 }],
            overrideProvided: override,
            steps: DEFAULT_STEPS,
          });
          expect(result.ok).toBe(false);
          if (!result.ok) {
            const fields = result.errors.map((error) => `${error.field}:${error.code}`);
            expect(fields).toContain('shares:unexpected_input');
            expect(fields.includes('estimatedCostOverrideMinor:unexpected_input')).toBe(
              scheme === 'RPS_CHALLENGE' && override,
            );
          }
        },
      ),
      RUNS,
    );
  });
});

describe('property 3 — equal is equal', () => {
  it('never lets two shares differ by more than one point, and gives the leftover to the first rows', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 250 }), (n) => {
        const split = equalSplit(n);
        expect(split).toHaveLength(n);
        expect(split.reduce((sum, pct) => sum + pct, 0)).toBe(100);
        expect(Math.max(...split) - Math.min(...split)).toBeLessThanOrEqual(1);
        expect(split.toSorted((a, b) => b - a)).toEqual(split);
      }),
      RUNS,
    );
  });
});

describe('property 4 — money is exact (allocateMinor)', () => {
  const pctsArb = fc
    .array(fc.integer({ min: 0, max: 100 }), { minLength: 1, maxLength: 30 })
    .map((raw) => {
      // Normalise any vector to one that sums to 100, keeping whole numbers.
      const total = raw.reduce((sum, value) => sum + value, 0);
      if (total === 0) return raw.map((_, index) => (index === 0 ? 100 : 0));
      const scaled = raw.map((value) => Math.floor((value * 100) / total));
      scaled[0] = scaled[0]! + (100 - scaled.reduce((sum, value) => sum + value, 0));
      return scaled;
    });

  it('hands out exactly the total, each part within one minor unit of its exact share', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 10_000_000_000 }), pctsArb, (total, pcts) => {
        const parts = allocateMinor(total, pcts);
        expect(parts.reduce((sum, part) => sum + part, 0)).toBe(total);
        for (const [index, part] of parts.entries()) {
          const exact = (total * pcts[index]!) / 100;
          expect(Math.abs(part - exact)).toBeLessThan(1);
          expect(Number.isInteger(part)).toBe(true);
        }
      }),
      RUNS,
    );
  });

  it('refuses percentages that do not total 100 and amounts that are not safe', () => {
    expect(() => allocateMinor(100, [50, 40])).toThrow(RangeError);
    expect(() => allocateMinor(-1, [100])).toThrow(RangeError);
    expect(() => allocateMinor(Number.MAX_SAFE_INTEGER, [100])).toThrow(RangeError);
  });
});

describe('property 5 — rounds ≤ max (event.counter_proposal_max_rounds)', () => {
  it('keeps every reachable round within 1..max over any sequence of triggers', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10 }),
        fc.array(fc.constantFrom(...PARTICIPANT_TRIGGERS), { maxLength: 60 }),
        (maxRounds, triggers) => {
          let status: EventParticipantStatus = 'Invited';
          let round = 1;
          for (const trigger of triggers) {
            const move = nextParticipantState(status, trigger, { round, maxRounds });
            if (move === null) continue;
            expect(move.round).toBeGreaterThanOrEqual(round);
            status = move.to;
            round = move.round;
            expect(round).toBeGreaterThanOrEqual(1);
            expect(round).toBeLessThanOrEqual(maxRounds);
          }
          expect(EVENT_PARTICIPANT_STATUSES).toContain(status);
        },
      ),
      RUNS,
    );
  });

  it('ends in Rejected exactly when the organizer rejects the counter-proposal of the last round', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 10 }), (maxRounds) => {
        let status: EventParticipantStatus = 'Invited';
        let round = 1;
        let rejections = 0;
        while (status !== 'Rejected') {
          const countered = nextParticipantState(status, 'counter', { round, maxRounds });
          expect(countered).not.toBeNull();
          const decided = nextParticipantState(countered!.to, 'organizer_reject', {
            round: countered!.round,
            maxRounds,
          });
          status = decided!.to;
          round = decided!.round;
          rejections += 1;
        }
        expect(rejections).toBe(maxRounds);
        expect(round).toBe(maxRounds);
      }),
      RUNS,
    );
  });
});

describe('property 6 — saving is not sending (TASK-132, PRD §12 q1235)', () => {
  const alone = (
    eventType: CostShareEventType,
    scheme: CostShareScheme,
    participants: number,
    requireParties: boolean,
  ) =>
    apportion({
      eventType,
      scheme,
      parties: partiesFor(participants),
      shares: scheme === 'CUSTOM' ? [{ party: ORGANIZER_PARTY, pct: 100 }] : undefined,
      overrideProvided: false,
      steps: DEFAULT_STEPS,
      requireParties,
    });

  it('saves a Meetup’s Organizer covers all and Equal with nobody invited, the organizer holding 100%', () => {
    for (const scheme of ['ORGANIZER_ALL', 'EQUAL'] as const) {
      const result = alone('meetup', scheme, 0, false);
      expect(result).toEqual({ ok: true, shares: [{ party: ORGANIZER_PARTY, pct: 100 }] });
    }
  });

  it('still refuses every scheme at Send below two people, and Custom and the two-person schemes at save', () => {
    fc.assert(
      fc.property(eventTypeArb, schemeArb, (eventType, scheme) => {
        const sent = alone(eventType, scheme, 0, true);
        expect(sent.ok).toBe(false);
        const relaxed =
          eventType === 'meetup' && (scheme === 'ORGANIZER_ALL' || scheme === 'EQUAL');
        const saved = alone(eventType, scheme, 0, false);
        expect(saved.ok).toBe(relaxed);
        if (!saved.ok) {
          expect(saved.errors.map((error) => error.code)).toContain('party_count');
        }
      }),
      RUNS,
    );
  });

  it('changes nothing from two people up: save and send answer alike', () => {
    fc.assert(
      fc.property(
        eventTypeArb,
        schemeArb,
        fc.integer({ min: 1, max: 60 }),
        (eventType, scheme, n) => {
          expect(alone(eventType, scheme, n, false)).toEqual(alone(eventType, scheme, n, true));
        },
      ),
      RUNS,
    );
  });
});

describe('property 7 — the per-person estimate is the bill’s rounding (TASK-132)', () => {
  it('per-person × (N − 1) + the organizer’s row is the total, and matches what Send bills', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 10_000_000 }),
        fc.integer({ min: 2, max: 200 }),
        (total, headcount) => {
          const estimate = perPersonEstimate(total, headcount);
          if (estimate === null) throw new Error('two or more people always have an estimate');
          expect(estimate.perPersonMinor * (headcount - 1) + estimate.organizerMinor).toBe(total);
          expect(estimate.organizerMinor).toBeGreaterThanOrEqual(estimate.perPersonMinor);
          // The same split Send bills an EQUAL event of that many people.
          const billed = allocateMinor(total, equalSplit(headcount));
          expect(Math.min(...billed.slice(1))).toBe(estimate.perPersonMinor);
          expect(billed.reduce((sum, part) => sum + part, 0)).toBe(total);
        },
      ),
      RUNS,
    );
  });

  it('has nothing to say below two people', () => {
    expect(perPersonEstimate(1_000, 1)).toBeNull();
    expect(perPersonEstimate(1_000, 0)).toBeNull();
  });
});
