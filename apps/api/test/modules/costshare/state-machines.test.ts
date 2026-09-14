/**
 * P45's second acceptance criterion — **every state transition tested, allowed
 * and forbidden** (`CS-7`; PDD §8.1, §8.2, §18 "event/proposal/RPS state
 * machines (every transition)").
 *
 * The expected tables below are written out by hand from the PDD diagrams, not
 * derived from `EVENT_STATE_TRIGGER_RULES`: a test that read the table it tests
 * would pass whatever the table said. Every (state × trigger) pair is asserted.
 */

import { describe, expect, it } from 'vitest';
import {
  EVENT_PARTICIPANT_STATUSES,
  EVENT_STATE_TRIGGERS,
  EVENT_STATES,
  PARTICIPANT_TRIGGERS,
  type EventParticipantStatus,
  type EventState,
  type EventStateTrigger,
  type ParticipantTrigger,
} from '@jeiger/contracts';

import {
  nextEventState,
  triggerForAnswers,
} from '../../../src/modules/costshare/engine/event-state-machine.js';
import { nextParticipantState } from '../../../src/modules/costshare/engine/participant-state-machine.js';

/*
 * PDD §8.1:
 *
 *   Draft ──submit──▶ Sent ──first accept──▶ PartiallyAccepted ──all accepted / RPS resolved──▶ Confirmed
 *     │                 ├─ all reject ─────▶ Cancelled ◀── organizer cancel ───────────────────┘
 *     │                 └─ invite_expiry_hours ─▶ Expired
 */
const EVENT_ALLOWED: Readonly<
  Partial<Record<EventStateTrigger, Partial<Record<EventState, EventState>>>>
> = {
  send: { Draft: 'Sent' },
  first_accept: { Sent: 'PartiallyAccepted' },
  all_accepted: { Sent: 'Confirmed', PartiallyAccepted: 'Confirmed' },
  rps_resolved: { PartiallyAccepted: 'Confirmed' },
  all_rejected: { Sent: 'Cancelled' },
  organizer_cancel: { Sent: 'Cancelled', PartiallyAccepted: 'Cancelled', Confirmed: 'Cancelled' },
  invite_expired: { Sent: 'Expired', PartiallyAccepted: 'Expired' },
};

const eventPairs = EVENT_STATES.flatMap((state) =>
  EVENT_STATE_TRIGGERS.map((trigger) => ({
    state,
    trigger,
    expected: EVENT_ALLOWED[trigger]?.[state] ?? null,
  })),
);

describe('the event machine — every (state × trigger), PDD §8.1', () => {
  it.each(eventPairs.filter((pair) => pair.expected !== null))(
    'allows $trigger from $state → $expected',
    ({ state, trigger, expected }) => {
      expect(nextEventState(state, trigger)).toBe(expected);
    },
  );

  it.each(eventPairs.filter((pair) => pair.expected === null))(
    'forbids $trigger from $state',
    ({ state, trigger }) => {
      expect(nextEventState(state, trigger)).toBeNull();
    },
  );

  it('covers all 42 pairs, eleven of them allowed', () => {
    expect(eventPairs).toHaveLength(EVENT_STATES.length * EVENT_STATE_TRIGGERS.length);
    expect(eventPairs.filter((pair) => pair.expected !== null)).toHaveLength(11);
  });

  it('leaves Cancelled and Expired with no way out', () => {
    for (const trigger of EVENT_STATE_TRIGGERS) {
      expect(nextEventState('Cancelled', trigger)).toBeNull();
      expect(nextEventState('Expired', trigger)).toBeNull();
    }
  });
});

describe('what the answers amount to (triggerForAnswers)', () => {
  const cases: ReadonlyArray<{
    readonly state: EventState;
    readonly statuses: readonly EventParticipantStatus[];
    readonly deferred: boolean;
    readonly expected: EventStateTrigger | null;
  }> = [
    { state: 'Sent', statuses: ['Accepted'], deferred: false, expected: 'all_accepted' },
    { state: 'Sent', statuses: ['Rejected'], deferred: false, expected: 'all_rejected' },
    { state: 'Sent', statuses: ['Accepted', 'Invited'], deferred: false, expected: 'first_accept' },
    { state: 'Sent', statuses: ['Rejected', 'Invited'], deferred: false, expected: null },
    {
      state: 'Sent',
      statuses: ['Accepted', 'Rejected'],
      deferred: false,
      expected: 'first_accept',
    },
    {
      state: 'PartiallyAccepted',
      statuses: ['Accepted', 'Accepted'],
      deferred: false,
      expected: 'all_accepted',
    },
    {
      state: 'PartiallyAccepted',
      statuses: ['Accepted', 'Invited'],
      deferred: false,
      expected: null,
    },
    // q237: a mix with nobody left to answer does not confirm.
    {
      state: 'PartiallyAccepted',
      statuses: ['Accepted', 'Rejected'],
      deferred: false,
      expected: null,
    },
    { state: 'Sent', statuses: ['CounterProposed'], deferred: false, expected: null },
    // q236: an accepted RPS challenge waits for the game.
    { state: 'Sent', statuses: ['Accepted'], deferred: true, expected: 'first_accept' },
    { state: 'PartiallyAccepted', statuses: ['Accepted'], deferred: true, expected: null },
    { state: 'Sent', statuses: ['Rejected'], deferred: true, expected: 'all_rejected' },
    { state: 'Sent', statuses: [], deferred: false, expected: null },
  ];

  it.each(cases)(
    '$state with $statuses (deferred $deferred) → $expected',
    ({ state, statuses, deferred, expected }) => {
      expect(triggerForAnswers(state, statuses, deferred)).toBe(expected);
    },
  );
});

/*
 * PDD §8.2:
 *
 *   Invited ──approve──▶ Accepted
 *      │──reject───────▶ Rejected
 *      └──counter──────▶ CounterProposed ──organizer approve──▶ Accepted
 *                                        └─organizer reject──▶ Invited (round++) until max_rounds → Rejected
 */
const PARTICIPANT_ALLOWED: Readonly<
  Record<ParticipantTrigger, Partial<Record<EventParticipantStatus, EventParticipantStatus>>>
> = {
  approve: { Invited: 'Accepted' },
  reject: { Invited: 'Rejected' },
  counter: { Invited: 'CounterProposed' },
  organizer_approve: { CounterProposed: 'Accepted' },
  // Before the last round; the last round is asserted separately below.
  organizer_reject: { CounterProposed: 'Invited' },
  // P47 (ADR-055): not drawn in §8.2.
  terms_changed: { Accepted: 'Invited' },
  round_expired: { CounterProposed: 'Rejected' },
};

const participantPairs = EVENT_PARTICIPANT_STATUSES.flatMap((status) =>
  PARTICIPANT_TRIGGERS.map((trigger) => ({
    status,
    trigger,
    expected: PARTICIPANT_ALLOWED[trigger][status] ?? null,
  })),
);

describe('the participant machine — every (status × trigger), PDD §8.2', () => {
  const rounds = { round: 1, maxRounds: 3 };

  it.each(participantPairs.filter((pair) => pair.expected !== null))(
    'allows $trigger from $status → $expected',
    ({ status, trigger, expected }) => {
      expect(nextParticipantState(status, trigger, rounds)?.to).toBe(expected);
    },
  );

  it.each(participantPairs.filter((pair) => pair.expected === null))(
    'forbids $trigger from $status',
    ({ status, trigger }) => {
      expect(nextParticipantState(status, trigger, rounds)).toBeNull();
    },
  );

  it('opens the next round on an organizer rejection, and rejects the participant in the last', () => {
    expect(
      nextParticipantState('CounterProposed', 'organizer_reject', { round: 1, maxRounds: 3 }),
    ).toEqual({ to: 'Invited', round: 2 });
    expect(
      nextParticipantState('CounterProposed', 'organizer_reject', { round: 2, maxRounds: 3 }),
    ).toEqual({ to: 'Invited', round: 3 });
    expect(
      nextParticipantState('CounterProposed', 'organizer_reject', { round: 3, maxRounds: 3 }),
    ).toEqual({ to: 'Rejected', round: 3 });
    expect(
      nextParticipantState('CounterProposed', 'organizer_reject', { round: 1, maxRounds: 1 }),
    ).toEqual({ to: 'Rejected', round: 1 });
  });

  it('keeps the round on every other move', () => {
    expect(nextParticipantState('Invited', 'counter', { round: 2, maxRounds: 3 })).toEqual({
      to: 'CounterProposed',
      round: 2,
    });
    expect(
      nextParticipantState('CounterProposed', 'organizer_approve', { round: 2, maxRounds: 3 }),
    ).toEqual({ to: 'Accepted', round: 2 });
  });

  it('refuses a round outside 1..max and a max below one', () => {
    expect(() => nextParticipantState('Invited', 'approve', { round: 0, maxRounds: 3 })).toThrow(
      RangeError,
    );
    expect(() => nextParticipantState('Invited', 'approve', { round: 4, maxRounds: 3 })).toThrow(
      RangeError,
    );
    expect(() => nextParticipantState('Invited', 'approve', { round: 1, maxRounds: 0 })).toThrow(
      RangeError,
    );
  });
});
