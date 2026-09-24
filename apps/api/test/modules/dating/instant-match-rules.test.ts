/**
 * Instant Match's pure rules (P87c · `EVT-10`; ADR-108) — the window, the
 * event access rules, the refusal ordering and the code's shape.
 *
 * Two surfaces draw these: the holder's screen says when scanning opens and
 * the scanner's says "not yet" or "closed", both at the instants the API
 * refuses at. A second copy could only ever disagree, so the arithmetic is
 * swept here against the definition rather than against itself.
 */

import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  CREATABLE_EVENT_TYPES,
  DEFAULT_INSTANT_MATCH_RULES,
  INSTANT_MATCH_REFUSALS,
  RSVP_EVENT_TYPES,
  checkInWindow,
  instantMatchDecision,
  instantMatchEventEligible,
  instantMatchWindow,
  isWithinInstantMatchWindow,
  looksLikeDatingCode,
  type EventStatus,
  type EventType,
  type InstantMatchInput,
  type InstantMatchRules,
} from '@jeiger/contracts';

const MINUTE = 60_000;
const STARTS_AT = new Date('2026-10-02T19:00:00.000Z');
const RULES: InstantMatchRules = DEFAULT_INSTANT_MATCH_RULES;

function input(overrides: Partial<InstantMatchInput> = {}): InstantMatchInput {
  return {
    eventType: 'standard',
    eventStatus: 'published',
    startsAt: STARTS_AT,
    durationMin: 120,
    rules: RULES,
    scannerAttending: true,
    holderAttending: true,
    now: STARTS_AT,
    ...overrides,
  };
}

describe('the shipped rules', () => {
  it('admits exactly the kinds that have an attendee list', () => {
    // Not a hand-written list: a Date Event is two people who are already a
    // couple and a Meetup Event is an invited list, and neither takes an RSVP.
    expect(DEFAULT_INSTANT_MATCH_RULES.eventTypes).toEqual([...RSVP_EVENT_TYPES]);
    expect(DEFAULT_INSTANT_MATCH_RULES.eventTypes).not.toContain('date');
    expect(DEFAULT_INSTANT_MATCH_RULES.eventTypes).not.toContain('meetup');
  });

  it('never admits a kind an `events` row cannot hold', () => {
    for (const type of DEFAULT_INSTANT_MATCH_RULES.eventTypes) {
      expect(CREATABLE_EVENT_TYPES).toContain(type);
    }
  });
});

describe('instantMatchWindow', () => {
  it('is the same arithmetic as the door scanner, with this feature’s own offsets', () => {
    // The P56 rule made checkable: one calculation, two sets of numbers.
    expect(instantMatchWindow(STARTS_AT, 120, RULES)).toEqual(
      checkInWindow(STARTS_AT, 120, RULES.opensBeforeMinutes, RULES.closesAfterMinutes),
    );
  });

  it('measures the close from the end, not the start', () => {
    const short = instantMatchWindow(STARTS_AT, 60, RULES);
    const long = instantMatchWindow(STARTS_AT, 600, RULES);
    expect(long?.closesAt.getTime()).toBe((short?.closesAt.getTime() ?? 0) + 540 * MINUTE);
    expect(long?.opensAt).toEqual(short?.opensAt);
  });

  it('treats a missing duration as an event that ends when it starts', () => {
    expect(instantMatchWindow(STARTS_AT, null, RULES)?.closesAt).toEqual(
      new Date(STARTS_AT.getTime() + RULES.closesAfterMinutes * MINUTE),
    );
  });

  it('has no window at all around an event with no start', () => {
    expect(instantMatchWindow(null, 120, RULES)).toBeNull();
    expect(isWithinInstantMatchWindow(null, STARTS_AT)).toBe(false);
  });

  it('includes both ends', () => {
    const window = instantMatchWindow(STARTS_AT, 120, RULES);
    expect(isWithinInstantMatchWindow(window, window?.opensAt ?? STARTS_AT)).toBe(true);
    expect(isWithinInstantMatchWindow(window, window?.closesAt ?? STARTS_AT)).toBe(true);
    expect(isWithinInstantMatchWindow(window, new Date((window?.opensAt.getTime() ?? 0) - 1))).toBe(
      false,
    );
    expect(
      isWithinInstantMatchWindow(window, new Date((window?.closesAt.getTime() ?? 0) + 1)),
    ).toBe(false);
  });
});

describe('instantMatchEventEligible', () => {
  it('admits a published event of an admitted kind and nothing else', () => {
    const statuses: EventStatus[] = ['draft', 'published', 'cancelled', 'archived'];
    for (const type of CREATABLE_EVENT_TYPES) {
      for (const status of statuses) {
        expect(instantMatchEventEligible(type, status, RULES)).toBe(
          status === 'published' && RULES.eventTypes.includes(type),
        );
      }
    }
  });

  it('is narrowed, never widened, by an administrator', () => {
    const narrowed: InstantMatchRules = { ...RULES, eventTypes: ['community'] };
    expect(instantMatchEventEligible('community', 'published', narrowed)).toBe(true);
    expect(instantMatchEventEligible('standard', 'published', narrowed)).toBe(false);
  });
});

describe('instantMatchDecision', () => {
  it('matches when the event, the window and both people agree', () => {
    expect(instantMatchDecision(input())).toBe('match');
  });

  it('refuses a kind the rules do not admit, whatever else is true', () => {
    for (const type of ['date', 'meetup'] as EventType[]) {
      expect(instantMatchDecision(input({ eventType: type }))).toBe('event_not_eligible');
    }
  });

  it('refuses an event that is not published before it looks at the clock', () => {
    // A cancelled event outside its window is `event_not_eligible`, not `closed`:
    // the first thing wrong is the one a person can do something about.
    expect(
      instantMatchDecision(
        input({ eventStatus: 'cancelled', now: new Date(STARTS_AT.getTime() + 10 * 86_400_000) }),
      ),
    ).toBe('event_not_eligible');
  });

  it('answers `no_window` for an event with no start', () => {
    expect(instantMatchDecision(input({ startsAt: null }))).toBe('no_window');
  });

  it('answers `not_open` and `closed` on the right sides of the window', () => {
    const window = instantMatchWindow(STARTS_AT, 120, RULES);
    const opensAt = window?.opensAt.getTime() ?? 0;
    const closesAt = window?.closesAt.getTime() ?? 0;
    expect(instantMatchDecision(input({ now: new Date(opensAt - 1) }))).toBe('not_open');
    expect(instantMatchDecision(input({ now: new Date(opensAt) }))).toBe('match');
    expect(instantMatchDecision(input({ now: new Date(closesAt) }))).toBe('match');
    expect(instantMatchDecision(input({ now: new Date(closesAt + 1) }))).toBe('closed');
  });

  it('reports the scanner’s own absence before the holder’s', () => {
    // A fact about the person asking, answered first — so somebody with no
    // business at the event never learns whether a stranger was on its list.
    expect(instantMatchDecision(input({ scannerAttending: false, holderAttending: false }))).toBe(
      'scanner_not_attending',
    );
    expect(instantMatchDecision(input({ holderAttending: false }))).toBe('holder_not_attending');
  });

  it('skips the holder check while the holder is not known yet', () => {
    // The pre-lookup call: a closed window and a scanner who is not on the
    // list are answered without a query, and the same ordering asks again.
    expect(instantMatchDecision(input({ holderAttending: undefined }))).toBe('match');
    expect(
      instantMatchDecision(input({ holderAttending: undefined, scannerAttending: false })),
    ).toBe('scanner_not_attending');
  });

  it('only ever answers a catalogued refusal', () => {
    const answers = new Set<string>();
    for (const eventType of CREATABLE_EVENT_TYPES) {
      for (const eventStatus of ['draft', 'published', 'cancelled'] as EventStatus[]) {
        for (const startsAt of [null, STARTS_AT]) {
          for (const offset of [-10 * 86_400_000, 0, 10 * 86_400_000]) {
            for (const scannerAttending of [true, false]) {
              for (const holderAttending of [true, false, undefined]) {
                answers.add(
                  instantMatchDecision(
                    input({
                      eventType,
                      eventStatus,
                      startsAt,
                      now: new Date(STARTS_AT.getTime() + offset),
                      scannerAttending,
                      holderAttending,
                    }),
                  ),
                );
              }
            }
          }
        }
      }
    }
    for (const answer of answers) {
      expect(answer === 'match' || INSTANT_MATCH_REFUSALS.includes(answer as never)).toBe(true);
    }
    // Every catalogued refusal is reachable — a value nothing can answer is a
    // sentence every client has to render for nothing.
    for (const refusal of INSTANT_MATCH_REFUSALS) expect(answers).toContain(refusal);
  });
});

describe('looksLikeDatingCode', () => {
  it('accepts what the minter mints', () => {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      expect(looksLikeDatingCode(randomBytes(32).toString('base64url'))).toBe(true);
    }
  });

  it('refuses everything else before a lookup happens', () => {
    for (const value of [
      '',
      'not-a-code',
      randomBytes(31).toString('base64url'),
      randomBytes(33).toString('base64url'),
      `${randomBytes(32).toString('base64url')}=`,
      randomBytes(32).toString('base64'),
      '00000000-0000-4000-8000-000000000001',
      null,
      undefined,
      42,
    ]) {
      expect(looksLikeDatingCode(value)).toBe(false);
    }
  });
});
