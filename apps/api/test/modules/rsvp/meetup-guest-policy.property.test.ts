/**
 * The Meetup guest policy (TASK-173 · `RSVP-6`, `RSVP-8`; PDD §8.13):
 * property-tested over random sequences of answers and host decisions, and
 * the approval × waitlist combinations walked as a matrix.
 *
 * Properties, for every sequence:
 *
 *  1. **Never over capacity** unless the hosts `admit`ted somebody.
 *  2. **FIFO**: a promotion takes the head of the waitlist; nobody behind a
 *     waiting guest is placed while that guest still waits and fits.
 *  3. **No eviction**: a guest holding a place loses it only by their own
 *     answer or a host's decline.
 *  4. **Approval**: `pending_approval` exists only while the hosts approve.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  applyAnswer,
  applyDecision,
  holdsPlace,
  placesTaken,
  settle,
  waitlistOrder,
  type PolicyGuest,
  type PolicySettings,
} from '../../../src/modules/rsvp/meetup/meetup-guest-policy.js';

type Op =
  | { kind: 'answer'; guest: number; answer: 'going' | 'maybe' | 'declined'; plusOnes: number }
  | { kind: 'decide'; guest: number; decision: 'approve' | 'decline' };

const opArbitrary = (guests: number): fc.Arbitrary<Op> =>
  fc.oneof(
    {
      weight: 4,
      arbitrary: fc.record({
        kind: fc.constant('answer' as const),
        guest: fc.integer({ min: 0, max: guests - 1 }),
        answer: fc.constantFrom(
          'going' as const,
          'going' as const,
          'maybe' as const,
          'declined' as const,
        ),
        plusOnes: fc.integer({ min: 0, max: 2 }),
      }),
    },
    {
      weight: 1,
      arbitrary: fc.record({
        kind: fc.constant('decide' as const),
        guest: fc.integer({ min: 0, max: guests - 1 }),
        decision: fc.constantFrom('approve' as const, 'decline' as const),
      }),
    },
  );

function newcomer(index: number): PolicyGuest {
  return {
    id: `g${String(index).padStart(2, '0')}`,
    status: 'invited',
    plusOnes: 0,
    firstRsvpAt: index,
    approved: false,
  };
}

describe('the Meetup guest policy, property-tested', () => {
  it('keeps every invariant over random sequences', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 8 }),
        fc.boolean(),
        fc.integer({ min: 0, max: 3 }),
        fc.array(opArbitrary(10), { minLength: 1, maxLength: 60 }),
        (capacity, approvalRequired, participantsTaking, ops) => {
          fc.pre(participantsTaking <= capacity);
          const settings: PolicySettings = { capacity, approvalRequired };
          let guests: PolicyGuest[] = Array.from({ length: 10 }, (_, index) => newcomer(index));

          for (const op of ops) {
            const id = guests[op.guest]?.id ?? '';
            const before = guests;
            const result =
              op.kind === 'answer'
                ? applyAnswer(guests, settings, participantsTaking, {
                    guestId: id,
                    answer: op.answer,
                    plusOnes: op.plusOnes,
                  })
                : applyDecision(guests, settings, participantsTaking, {
                    guestId: id,
                    decision: op.decision,
                  });
            if (typeof result === 'string') continue;
            guests = [...result.guests];

            // 1. Never over capacity (no `admit` in these sequences).
            expect(placesTaken(guests, participantsTaking)).toBeLessThanOrEqual(capacity);

            // 3. No eviction: somebody else's place is never taken away.
            for (const was of before) {
              if (was.id === id || !holdsPlace(was.status)) continue;
              const now = guests.find((guest) => guest.id === was.id);
              expect(holdsPlace(now?.status ?? 'declined'), `${was.id} evicted`).toBe(true);
            }

            // 2. FIFO: everybody promoted by this step came off the head of the queue.
            const queueBefore = waitlistOrder(before).filter((guest) => guest.id !== id);
            const promoted = queueBefore.filter((guest) =>
              holdsPlace(guests.find((now) => now.id === guest.id)?.status ?? 'waitlist'),
            );
            expect(promoted.map((guest) => guest.id)).toEqual(
              queueBefore.slice(0, promoted.length).map((guest) => guest.id),
            );

            // 4. Pending only while the hosts approve.
            if (!approvalRequired) {
              expect(guests.some((guest) => guest.status === 'pending_approval')).toBe(false);
            }
          }
        },
      ),
      { numRuns: 400 },
    );
  });
});

const full = (approvalRequired: boolean): { guests: PolicyGuest[]; settings: PolicySettings } => ({
  settings: { capacity: 1, approvalRequired },
  guests: [
    {
      id: 'in',
      status: approvalRequired ? 'approved' : 'going',
      plusOnes: 0,
      firstRsvpAt: 1,
      approved: approvalRequired,
    },
    { id: 'new', status: 'invited', plusOnes: 0, firstRsvpAt: 2, approved: false },
  ],
});
const roomy = (approvalRequired: boolean, approved = false) => ({
  settings: { capacity: 5, approvalRequired },
  guests: [{ id: 'new', status: 'invited' as const, plusOnes: 0, firstRsvpAt: 2, approved }],
});

function statusAfterGoing(guests: PolicyGuest[], settings: PolicySettings, id = 'new') {
  const result = applyAnswer(guests, settings, 0, { guestId: id, answer: 'going', plusOnes: 0 });
  if (typeof result === 'string') return result;
  return result.guests.find((guest) => guest.id === id)?.status;
}

describe('approval × waitlist, as a matrix', () => {
  it.each([
    ['approval off, room', 'going', roomy(false)],
    ['approval off, full', 'waitlist', full(false)],
    ['approval on, room, never approved', 'pending_approval', roomy(true)],
    ['approval on, room, approved before', 'approved', roomy(true, true)],
    ['approval on, full', 'waitlist', full(true)],
  ] as const)('Going with %s → %s', (_name, expected, world) => {
    expect(statusAfterGoing([...world.guests], world.settings)).toBe(expected);
  });

  it('promotes the waitlist head into pending approval, holding the place', () => {
    const { guests, settings } = full(true);
    const waiting = applyAnswer(guests, settings, 0, {
      guestId: 'new',
      answer: 'going',
      plusOnes: 0,
    });
    if (typeof waiting === 'string') throw new Error(waiting);
    const freed = applyAnswer(waiting.guests, settings, 0, {
      guestId: 'in',
      answer: 'declined',
      plusOnes: 0,
    });
    if (typeof freed === 'string') throw new Error(freed);
    expect(freed.guests.find((guest) => guest.id === 'new')?.status).toBe('pending_approval');
    expect(placesTaken(freed.guests, 0)).toBe(1);
    expect(freed.changed).toEqual(['in', 'new']);
  });

  it('frees the place when the hosts decline a pending guest, and promotes the next', () => {
    const settings = { capacity: 1, approvalRequired: true };
    const guests: PolicyGuest[] = [
      { id: 'pending', status: 'pending_approval', plusOnes: 0, firstRsvpAt: 1, approved: false },
      { id: 'next', status: 'waitlist', plusOnes: 0, firstRsvpAt: 2, approved: true },
    ];
    const result = applyDecision(guests, settings, 0, { guestId: 'pending', decision: 'decline' });
    if (typeof result === 'string') throw new Error(result);
    expect(result.guests.map((guest) => [guest.id, guest.status])).toEqual([
      ['pending', 'declined'],
      ['next', 'approved'],
    ]);
  });

  it('lets the hosts admit over capacity, and only approve somebody pending', () => {
    const { guests, settings } = full(false);
    const admitted = applyDecision(guests, settings, 0, { guestId: 'new', decision: 'admit' });
    if (typeof admitted === 'string') throw new Error(admitted);
    expect(placesTaken(admitted.guests, 0)).toBe(2);
    expect(applyDecision(guests, settings, 0, { guestId: 'in', decision: 'approve' })).toBe(
      'not_pending',
    );
  });

  it('refuses more +1s than the room left, and never demotes the guest', () => {
    const settings = { capacity: 2, approvalRequired: false };
    const guests: PolicyGuest[] = [
      { id: 'a', status: 'going', plusOnes: 0, firstRsvpAt: 1, approved: false },
      { id: 'b', status: 'going', plusOnes: 0, firstRsvpAt: 2, approved: false },
    ];
    expect(applyAnswer(guests, settings, 0, { guestId: 'a', answer: 'going', plusOnes: 1 })).toBe(
      'no_room_for_plus_ones',
    );
  });

  it('keeps strict FIFO: a head that does not fit blocks those behind it', () => {
    const settings = { capacity: 2, approvalRequired: false };
    const guests: PolicyGuest[] = [
      { id: 'in', status: 'going', plusOnes: 1, firstRsvpAt: 1, approved: false },
      { id: 'big', status: 'waitlist', plusOnes: 2, firstRsvpAt: 2, approved: false },
      { id: 'small', status: 'waitlist', plusOnes: 0, firstRsvpAt: 3, approved: false },
    ];
    const result = applyAnswer(guests, settings, 0, {
      guestId: 'in',
      answer: 'maybe',
      plusOnes: 0,
    });
    if (typeof result === 'string') throw new Error(result);
    // Two places free; `big` needs three, so it waits — and `small` waits behind it.
    expect(result.guests.find((guest) => guest.id === 'small')?.status).toBe('waitlist');
  });

  it('promotes what now fits when capacity is raised, and never evicts when it is lowered', () => {
    const guests: PolicyGuest[] = [
      { id: 'a', status: 'going', plusOnes: 0, firstRsvpAt: 1, approved: false },
      { id: 'b', status: 'waitlist', plusOnes: 0, firstRsvpAt: 2, approved: false },
    ];
    const raised = settle(guests, { capacity: 2, approvalRequired: false }, 0);
    expect(raised.changed).toEqual(['b']);
    const lowered = settle(raised.guests, { capacity: 1, approvalRequired: false }, 0);
    expect(lowered.changed).toEqual([]);
    expect(lowered.guests.every((guest) => guest.status === 'going')).toBe(true);
  });

  it('counts accepted cost-share participants against capacity', () => {
    const result = applyAnswer(
      [{ id: 'new', status: 'invited', plusOnes: 0, firstRsvpAt: 1, approved: false }],
      { capacity: 2, approvalRequired: false },
      2,
      { guestId: 'new', answer: 'going', plusOnes: 0 },
    );
    if (typeof result === 'string') throw new Error(result);
    expect(result.guests[0]?.status).toBe('waitlist');
  });
});

describe('a party with its waitlist off (TASK-260, q1486)', () => {
  const off: PolicySettings = { capacity: 2, approvalRequired: false, waitlistEnabled: false };

  it('refuses Going once every place is taken, instead of queueing', () => {
    let guests: PolicyGuest[] = [newcomer(0), newcomer(1), newcomer(2)];
    for (const id of ['g00', 'g01']) {
      const placed = applyAnswer(guests, off, 0, { guestId: id, answer: 'going', plusOnes: 0 });
      if (typeof placed === 'string') throw new Error(placed);
      guests = [...placed.guests];
    }
    expect(applyAnswer(guests, off, 0, { guestId: 'g02', answer: 'going', plusOnes: 0 })).toBe(
      'full',
    );
  });

  it('still takes Maybe and a Going that fits', () => {
    const guests = [newcomer(0)];
    const going = applyAnswer(guests, off, 0, { guestId: 'g00', answer: 'going', plusOnes: 1 });
    expect(typeof going === 'string' ? going : going.guests[0]?.status).toBe('going');
    const maybe = applyAnswer(guests, off, 2, { guestId: 'g00', answer: 'maybe', plusOnes: 0 });
    expect(typeof maybe === 'string' ? maybe : maybe.guests[0]?.status).toBe('maybe');
  });

  it('queues as before when the waitlist is on or unsaid', () => {
    const oneGuest = [newcomer(0)];
    for (const settings of [
      { capacity: 1, approvalRequired: false, waitlistEnabled: true },
      { capacity: 1, approvalRequired: false },
    ] satisfies PolicySettings[]) {
      const queued = applyAnswer(oneGuest, settings, 1, {
        guestId: 'g00',
        answer: 'going',
        plusOnes: 0,
      });
      expect(typeof queued === 'string' ? queued : queued.guests[0]?.status).toBe('waitlist');
    }
  });
});
