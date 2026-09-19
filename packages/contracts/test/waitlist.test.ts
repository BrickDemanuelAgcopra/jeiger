/**
 * The restaurant waitlist rules (P81 · `RST-1`; feature map §22; ADR-089): the
 * line's order, the next party a table goes to, the fallback estimate and the
 * model's answer.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  WAITLIST_STATUSES,
  canTransitionWaitlist,
  claimDeadline,
  heuristicWaitMinutes,
  measuredMinutesPerParty,
  nextWaitlistParty,
  parseAiWaitEstimate,
  positionInLine,
  waitlistLine,
  type WaitEstimateRules,
  type WaitlistEntry,
} from '../src/index.js';

const MINUTE = 60_000;
const NOW = new Date('2026-06-16T19:00:00Z');
const RULES: WaitEstimateRules = {
  defaultMinutesPerParty: 10,
  lookbackMinutes: 120,
  minSamples: 3,
  maxMinutes: 240,
};

const entryArbitrary = fc.record({
  id: fc.uuid(),
  status: fc.constantFrom(...WAITLIST_STATUSES),
  partySize: fc.integer({ min: 1, max: 12 }),
  joinedAt: fc.integer({ min: 0, max: 120 }).map((m) => new Date(NOW.getTime() - m * MINUTE)),
});

describe('the line', () => {
  it('is first come, first served, whatever order the rows were read in', () => {
    fc.assert(
      fc.property(fc.array(entryArbitrary, { maxLength: 30 }), (entries) => {
        const line = waitlistLine(entries);
        const reversed = waitlistLine(entries.toReversed());
        expect(line.map((e) => e.id)).toEqual(reversed.map((e) => e.id));
        expect(line.every((entry) => entry.status === 'waiting')).toBe(true);
        for (let index = 1; index < line.length; index += 1) {
          const before = line[index - 1] as WaitlistEntry;
          const after = line[index] as WaitlistEntry;
          expect(before.joinedAt.getTime()).toBeLessThanOrEqual(after.joinedAt.getTime());
        }
      }),
    );
  });

  it('closes the gap when a party ahead leaves', () => {
    const entries: WaitlistEntry[] = [
      { id: 'a', status: 'waiting', partySize: 2, joinedAt: new Date(1) },
      { id: 'b', status: 'waiting', partySize: 4, joinedAt: new Date(2) },
      { id: 'c', status: 'waiting', partySize: 2, joinedAt: new Date(3) },
    ];
    expect(positionInLine(waitlistLine(entries), 'c')).toBe(3);
    const withStatus = (id: string, status: WaitlistEntry['status']): WaitlistEntry[] =>
      entries.map((entry) => (entry.id === id ? Object.assign({}, entry, { status }) : entry));
    expect(positionInLine(waitlistLine(withStatus('a', 'seated')), 'c')).toBe(2);
    expect(positionInLine(waitlistLine(withStatus('b', 'notified')), 'b')).toBeNull();
  });

  it('gives a free table to the first party in line it seats', () => {
    const line = waitlistLine<WaitlistEntry>([
      { id: 'a', status: 'waiting', partySize: 6, joinedAt: new Date(1) },
      { id: 'b', status: 'waiting', partySize: 2, joinedAt: new Date(2) },
      { id: 'c', status: 'waiting', partySize: 2, joinedAt: new Date(3) },
    ]);
    expect(nextWaitlistParty(line, null)?.id).toBe('a');
    expect(nextWaitlistParty(line, 4)?.id).toBe('b');
    expect(nextWaitlistParty(line, 1)).toBeNull();
  });

  it('lets nothing leave a closed status, and a notified party not go back to waiting', () => {
    for (const closed of ['seated', 'no_show', 'cancelled', 'removed'] as const) {
      for (const to of WAITLIST_STATUSES) expect(canTransitionWaitlist(closed, to)).toBe(false);
    }
    expect(canTransitionWaitlist('notified', 'waiting')).toBe(false);
    expect(canTransitionWaitlist('notified', 'no_show')).toBe(true);
    expect(canTransitionWaitlist('waiting', 'no_show')).toBe(false);
  });

  it('closes the claim window after the configured minutes', () => {
    expect(claimDeadline(NOW, 10)).toEqual(new Date(NOW.getTime() + 10 * MINUTE));
  });
});

describe('the fallback estimate', () => {
  it('uses the default pace with too little history, and the median gap with enough', () => {
    expect(measuredMinutesPerParty({ recentSeatings: [], now: NOW, rules: RULES })).toBe(10);
    const seatings = [60, 52, 44, 30].map((m) => new Date(NOW.getTime() - m * MINUTE));
    // Gaps 8, 8, 14 → median 8.
    expect(measuredMinutesPerParty({ recentSeatings: seatings, now: NOW, rules: RULES })).toBe(8);
    const stale = [300, 290, 280].map((m) => new Date(NOW.getTime() - m * MINUTE));
    expect(measuredMinutesPerParty({ recentSeatings: stale, now: NOW, rules: RULES })).toBe(10);
  });

  it('never quotes somebody further back less, and stays in five-minute steps under the ceiling', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 200 }),
        fc.array(fc.integer({ min: 0, max: 200 }), { maxLength: 20 }),
        (ahead, minutesAgo) => {
          const recentSeatings = minutesAgo.map((m) => new Date(NOW.getTime() - m * MINUTE));
          const input = { recentSeatings, now: NOW, rules: RULES };
          const here = heuristicWaitMinutes({ ...input, partiesAhead: ahead });
          const behind = heuristicWaitMinutes({ ...input, partiesAhead: ahead + 1 });
          expect(behind).toBeGreaterThanOrEqual(here);
          expect(here % 5 === 0 || here === RULES.maxMinutes).toBe(true);
          expect(here).toBeLessThanOrEqual(RULES.maxMinutes);
          expect(here).toBeGreaterThan(0);
        },
      ),
    );
  });

  it('quotes the front of the line one turn', () => {
    expect(
      heuristicWaitMinutes({ partiesAhead: 0, recentSeatings: [], now: NOW, rules: RULES }),
    ).toBe(10);
    expect(
      heuristicWaitMinutes({ partiesAhead: 2, recentSeatings: [], now: NOW, rules: RULES }),
    ).toBe(30);
  });
});

describe('the model’s answer', () => {
  it.each([
    ['{"minutes": 25}', 25],
    ['```json\n{"minutes": 24.6}\n```', 25],
    ['{"minutes": 0}', 0],
  ])('reads %s as %i', (text, minutes) => {
    expect(parseAiWaitEstimate(text, 240)).toBe(minutes);
  });

  it.each(['About 20 minutes', '{"minutes": -5}', '{"minutes": 500}', '{"wait": 20}', ''])(
    'refuses %j',
    (text) => {
      expect(parseAiWaitEstimate(text, 240)).toBeNull();
    },
  );
});
