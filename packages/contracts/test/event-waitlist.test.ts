/**
 * `RSVP-2`'s pure rules (P86a · ADR-103).
 *
 * The queue's order is the thing three surfaces read — the service that decides
 * who is offered a freed place, the organizer's console that draws the line and
 * the waiting person's own position — so it is property-tested rather than
 * spot-checked: a comparator that is not a total order sorts differently in two
 * engines, and "who is next" would then depend on where it was asked.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  ACTIVE_EVENT_WAITLIST_STATUSES,
  EVENT_WAITLIST_STATUSES,
  EventWaitlistJoinSchema,
  EventWaitlistReorderSchema,
  canTransitionEventWaitlist,
  claimWindowCloses,
  effectiveJoinedAt,
  eventWaitlistAttendeeActions,
  eventWaitlistLine,
  eventWaitlistOfferIsLive,
  eventWaitlistOrganizerActions,
  eventWaitlistPositionOf,
  isActiveEventWaitlistStatus,
  nextEventWaitlistOffers,
  type EventWaitlistEntry,
  type EventWaitlistStatus,
} from '../src/event-waitlist.js';

const BASE = Date.parse('2026-09-23T10:00:00.000Z');

function entry(overrides: Partial<EventWaitlistEntry> & { id: string }): EventWaitlistEntry {
  return {
    status: 'waiting',
    headcount: 1,
    joinedAt: new Date(BASE),
    positionOverride: null,
    priority: false,
    ...overrides,
  };
}

const arbitraryEntry = fc.record({
  id: fc.uuid(),
  status: fc.constantFrom(...EVENT_WAITLIST_STATUSES),
  headcount: fc.integer({ min: 1, max: 6 }),
  joinedAt: fc.integer({ min: 0, max: 5_000 }).map((offset) => new Date(BASE + offset * 1_000)),
  positionOverride: fc.option(fc.integer({ min: 1, max: 20 }), { nil: null }),
  priority: fc.boolean(),
});

const arbitraryEntries = fc
  .uniqueArray(arbitraryEntry, { maxLength: 12, selector: (value) => value.id })
  .map((entries) => entries as EventWaitlistEntry[]);

describe('statuses', () => {
  it('treats exactly waiting and offered as still in the queue', () => {
    expect([...ACTIVE_EVENT_WAITLIST_STATUSES]).toEqual(['waiting', 'offered']);
    for (const status of EVENT_WAITLIST_STATUSES) {
      expect(isActiveEventWaitlistStatus(status)).toBe(
        status === 'waiting' || status === 'offered',
      );
    }
  });

  it('lets an offer be pulled back to waiting and never revives a terminal entry', () => {
    expect(canTransitionEventWaitlist('offered', 'waiting')).toBe(true);
    for (const terminal of ['claimed', 'expired', 'cancelled', 'removed'] as const) {
      for (const to of EVENT_WAITLIST_STATUSES) {
        expect(canTransitionEventWaitlist(terminal, to), `${terminal} → ${to}`).toBe(false);
      }
    }
  });

  it('never lets a waiting entry jump straight to claimed', () => {
    // Claiming is answering Yes *while holding an offer*: a queue entry that
    // could become `claimed` without ever being offered would be a place given
    // to somebody the promotion pass never chose.
    expect(canTransitionEventWaitlist('waiting', 'claimed')).toBe(false);
  });
});

describe('effectiveJoinedAt', () => {
  it('moves a priority holder earlier by the weighting and leaves everybody else alone', () => {
    const plain = entry({ id: 'a' });
    const premium = entry({ id: 'b', priority: true });
    expect(effectiveJoinedAt(plain, 60)).toBe(BASE);
    expect(effectiveJoinedAt(premium, 60)).toBe(BASE - 60 * 60_000);
  });

  it('is the identity at the shipped weighting of zero', () => {
    fc.assert(
      fc.property(arbitraryEntry, (value) => {
        expect(effectiveJoinedAt(value, 0)).toBe(value.joinedAt.getTime());
      }),
    );
  });

  it('refuses to let a negative weighting push anybody later', () => {
    expect(effectiveJoinedAt(entry({ id: 'a', priority: true }), -600)).toBe(BASE);
  });
});

describe('eventWaitlistLine', () => {
  it('holds only the people still in the queue', () => {
    fc.assert(
      fc.property(arbitraryEntries, fc.integer({ min: 0, max: 600 }), (entries, bonus) => {
        const line = eventWaitlistLine(entries, bonus);
        expect(line.every((value) => isActiveEventWaitlistStatus(value.status))).toBe(true);
        expect(line.length).toBe(
          entries.filter((v) => isActiveEventWaitlistStatus(v.status)).length,
        );
      }),
    );
  });

  it('is a total order: the same entries in any arrangement give the same line', () => {
    fc.assert(
      fc.property(
        arbitraryEntries,
        fc.integer({ min: 0, max: 600 }),
        fc.array(fc.integer({ min: 0, max: 11 }), { maxLength: 12 }),
        (entries, bonus, rotations) => {
          const shuffled = [...entries];
          for (const at of rotations) {
            const index = at % Math.max(1, shuffled.length);
            shuffled.push(...shuffled.splice(index, 1));
          }
          expect(eventWaitlistLine(shuffled, bonus).map((v) => v.id)).toEqual(
            eventWaitlistLine(entries, bonus).map((v) => v.id),
          );
        },
      ),
    );
  });

  it('puts every organizer override ahead of everybody without one', () => {
    fc.assert(
      fc.property(arbitraryEntries, fc.integer({ min: 0, max: 600 }), (entries, bonus) => {
        const line = eventWaitlistLine(entries, bonus);
        const lastOverride = line.findLastIndex((v) => v.positionOverride !== null);
        const firstPlain = line.findIndex((v) => v.positionOverride === null);
        if (lastOverride !== -1 && firstPlain !== -1) expect(lastOverride).toBeLessThan(firstPlain);
      }),
    );
  });

  it('never moves a priority holder later when the weighting is raised', () => {
    fc.assert(
      fc.property(
        arbitraryEntries,
        fc.integer({ min: 0, max: 300 }),
        fc.integer({ min: 0, max: 300 }),
        (entries, low, extra) => {
          const before = eventWaitlistLine(entries, low);
          const after = eventWaitlistLine(entries, low + extra);
          for (const value of before.filter((v) => v.priority)) {
            const wasAt = before.findIndex((v) => v.id === value.id);
            const isAt = after.findIndex((v) => v.id === value.id);
            expect(isAt).toBeLessThanOrEqual(wasAt);
          }
        },
      ),
    );
  });

  it('is first come, first served at the shipped weighting of zero', () => {
    const line = eventWaitlistLine(
      [
        entry({ id: 'b', joinedAt: new Date(BASE + 2_000), priority: true }),
        entry({ id: 'a', joinedAt: new Date(BASE + 1_000) }),
      ],
      0,
    );
    expect(line.map((v) => v.id)).toEqual(['a', 'b']);
  });

  it('puts the priority holder first once an administrator prices the perk', () => {
    const line = eventWaitlistLine(
      [
        entry({ id: 'b', joinedAt: new Date(BASE + 2_000), priority: true }),
        entry({ id: 'a', joinedAt: new Date(BASE + 1_000) }),
      ],
      60,
    );
    expect(line.map((v) => v.id)).toEqual(['b', 'a']);
  });

  it('breaks a dead heat by id so two engines agree', () => {
    const line = eventWaitlistLine([entry({ id: 'zz' }), entry({ id: 'aa' })], 0);
    expect(line.map((v) => v.id)).toEqual(['aa', 'zz']);
  });
});

describe('eventWaitlistPositionOf', () => {
  it('counts from one and answers null for somebody who is not in it', () => {
    const line = eventWaitlistLine([entry({ id: 'a' }), entry({ id: 'b' })], 0);
    expect(eventWaitlistPositionOf(line, 'a')).toBe(1);
    expect(eventWaitlistPositionOf(line, 'b')).toBe(2);
    expect(eventWaitlistPositionOf(line, 'c')).toBeNull();
  });
});

describe('nextEventWaitlistOffers', () => {
  it('never offers more places than are free', () => {
    fc.assert(
      fc.property(
        arbitraryEntries,
        fc.integer({ min: 0, max: 20 }),
        fc.integer({ min: 0, max: 600 }),
        (entries, places, bonus) => {
          const offers = nextEventWaitlistOffers(eventWaitlistLine(entries, bonus), places);
          const taken = offers.reduce((total, value) => total + value.headcount, 0);
          expect(taken).toBeLessThanOrEqual(places);
        },
      ),
    );
  });

  it('offers in the line’s own order and never twice to the same entry', () => {
    fc.assert(
      fc.property(
        arbitraryEntries,
        fc.integer({ min: 0, max: 20 }),
        fc.integer({ min: 0, max: 600 }),
        (entries, places, bonus) => {
          const line = eventWaitlistLine(entries, bonus);
          const offers = nextEventWaitlistOffers(line, places);
          expect(new Set(offers.map((v) => v.id)).size).toBe(offers.length);
          const positions = offers.map((v) => line.findIndex((l) => l.id === v.id));
          expect(positions).toEqual(positions.toSorted((a, b) => a - b));
        },
      ),
    );
  });

  it('passes over an entry already holding an offer without spending a place', () => {
    const line = eventWaitlistLine(
      [
        entry({ id: 'a', status: 'offered', joinedAt: new Date(BASE) }),
        entry({ id: 'b', joinedAt: new Date(BASE + 1_000) }),
      ],
      0,
    );
    expect(nextEventWaitlistOffers(line, 1).map((v) => v.id)).toEqual(['b']);
  });

  it('skips a party that does not fit rather than splitting it, and keeps walking', () => {
    // A party of four must not block the single place the next person would
    // take, and cutting a party in half is not something anybody asked for.
    const line = eventWaitlistLine(
      [
        entry({ id: 'a', headcount: 4, joinedAt: new Date(BASE) }),
        entry({ id: 'b', headcount: 1, joinedAt: new Date(BASE + 1_000) }),
      ],
      0,
    );
    expect(nextEventWaitlistOffers(line, 1).map((v) => v.id)).toEqual(['b']);
  });

  it('offers nobody when no place is free', () => {
    const line = eventWaitlistLine([entry({ id: 'a' })], 0);
    expect(nextEventWaitlistOffers(line, 0)).toEqual([]);
  });
});

describe('claimWindowCloses', () => {
  it('is the offer instant plus the window', () => {
    expect(claimWindowCloses(new Date(BASE), 1_440).toISOString()).toBe(
      new Date(BASE + 1_440 * 60_000).toISOString(),
    );
  });
});

describe('wire shapes', () => {
  it('defaults a join to no guests and refuses an unknown field', () => {
    expect(EventWaitlistJoinSchema.parse({})).toEqual({ guests: 0 });
    expect(EventWaitlistJoinSchema.safeParse({ guests: 1, priority: true }).success).toBe(false);
  });

  it('lets an organizer clear an override but not set a zeroth place', () => {
    expect(EventWaitlistReorderSchema.parse({ position: null })).toEqual({ position: null });
    expect(EventWaitlistReorderSchema.safeParse({ position: 0 }).success).toBe(false);
  });
});

describe('the statuses a client has to render', () => {
  it('is the six the table may hold and no more', () => {
    const statuses: readonly EventWaitlistStatus[] = EVENT_WAITLIST_STATUSES;
    expect([...statuses]).toEqual([
      'waiting',
      'offered',
      'claimed',
      'expired',
      'cancelled',
      'removed',
    ]);
  });
});

describe('what a surface may offer (P86c)', () => {
  const now = new Date(BASE);
  const ahead = new Date(BASE + 60_000).toISOString();
  const behind = new Date(BASE - 1).toISOString();

  it('holds an offer by the instant, not by the status', () => {
    // The row honestly says `offered` after the window has closed, because the
    // job that resolves it is bookkeeping (ADR-103 §2). So every surface asks
    // `claim_expires_at` against its own `now`.
    expect(eventWaitlistOfferIsLive({ status: 'offered', claimExpiresAt: ahead }, now)).toBe(true);
    expect(eventWaitlistOfferIsLive({ status: 'offered', claimExpiresAt: behind }, now)).toBe(
      false,
    );
    expect(eventWaitlistOfferIsLive({ status: 'offered', claimExpiresAt: null }, now)).toBe(false);
    expect(eventWaitlistOfferIsLive({ status: 'waiting', claimExpiresAt: ahead }, now)).toBe(false);
  });

  it('offers Claim only on a live offer, and says so when the window has gone', () => {
    expect(eventWaitlistAttendeeActions({ status: 'offered', claimExpiresAt: ahead }, now)).toEqual(
      { canClaim: true, canLeave: true, offerLapsed: false },
    );
    expect(
      eventWaitlistAttendeeActions({ status: 'offered', claimExpiresAt: behind }, now),
    ).toEqual({ canClaim: false, canLeave: true, offerLapsed: true });
  });

  it('offers Leave while waiting and nothing at all once the entry is terminal', () => {
    expect(
      eventWaitlistAttendeeActions({ status: 'waiting', claimExpiresAt: null }, now).canLeave,
    ).toBe(true);
    for (const status of ['claimed', 'expired', 'cancelled', 'removed'] as const) {
      expect(eventWaitlistAttendeeActions({ status, claimExpiresAt: null }, now)).toEqual({
        canClaim: false,
        canLeave: false,
        offerLapsed: false,
      });
    }
  });

  it('derives the organizer’s row from the same transition table the service asks', () => {
    // A hand-written list agrees today and drifts on the next transition, which
    // is the P81b rule; so each flag is a question about `EVENT_WAITLIST_TRANSITIONS`.
    for (const status of EVENT_WAITLIST_STATUSES) {
      const actions = eventWaitlistOrganizerActions(status);
      expect(actions.canOffer).toBe(canTransitionEventWaitlist(status, 'offered'));
      expect(actions.canRemove).toBe(canTransitionEventWaitlist(status, 'removed'));
      expect(actions.canReorder).toBe(isActiveEventWaitlistStatus(status));
    }
  });

  it('never draws a control on a terminal entry', () => {
    for (const status of ['claimed', 'expired', 'cancelled', 'removed'] as const) {
      expect(eventWaitlistOrganizerActions(status)).toEqual({
        canOffer: false,
        canReorder: false,
        canRemove: false,
      });
    }
  });

  it('lets an organizer pull an offer back by reordering, which is what the table says', () => {
    expect(eventWaitlistOrganizerActions('offered').canReorder).toBe(true);
    expect(eventWaitlistOrganizerActions('offered').canOffer).toBe(false);
  });
});
