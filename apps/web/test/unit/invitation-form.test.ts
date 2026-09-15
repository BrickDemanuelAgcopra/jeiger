/**
 * P53's pure rules for the invitation form and the response console
 * (`lib/invitation-form.ts`).
 *
 * - An answer is read into `InvitationAnswer`: approve and reject carry nothing
 *   else; a counter carries only the fields that were filled, its time is the
 *   wall clock **in the event's zone**, half a time is refused on `startsAt`,
 *   and an empty counter is refused on `counter`.
 * - The API's structured 400 lands on the fields it names.
 * - The countdown's arithmetic and unit choice; when Re-send is drawn.
 */

import { describe, expect, it } from 'vitest';

import {
  answeredHref,
  canResend,
  counterFieldErrors,
  counterTakesPct,
  isEventState,
  isInvitationAction,
  myInvitationHref,
  readInvitationAnswer,
  responsesHref,
  timeLeft,
  timeLeftUnit,
} from '@/lib/invitation-form';

const EVENT = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';
const VENUE = '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f';

describe('readInvitationAnswer', () => {
  it('reads approve and reject with nothing else, whatever else was typed', () => {
    expect(readInvitationAnswer({ action: 'approve', pct: '30' }, 'Europe/London')).toEqual({
      ok: true,
      answer: { action: 'approve' },
    });
    expect(readInvitationAnswer({ action: 'reject' }, 'UTC')).toEqual({
      ok: true,
      answer: { action: 'reject' },
    });
  });

  it('refuses an action that is not one of the three', () => {
    const read = readInvitationAnswer({ action: 'accept' }, 'UTC');
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.fieldErrors[0]?.path).toBe('action');
  });

  it('reads a counter time as the wall clock in the event zone, across DST', () => {
    // 19:00 in London on 3 October is BST (UTC+1); on 3 November it is GMT.
    expect(
      readInvitationAnswer(
        { action: 'counter', date: '2026-10-03', time: '19:00' },
        'Europe/London',
      ),
    ).toEqual({ ok: true, answer: { action: 'counter', startsAt: '2026-10-03T18:00:00.000Z' } });
    expect(
      readInvitationAnswer(
        { action: 'counter', date: '2026-11-03', time: '19:00' },
        'Europe/London',
      ),
    ).toEqual({ ok: true, answer: { action: 'counter', startsAt: '2026-11-03T19:00:00.000Z' } });
  });

  it('carries only the filled fields, and all three together', () => {
    expect(readInvitationAnswer({ action: 'counter', pct: '30', time: '' }, 'UTC')).toEqual({
      ok: true,
      answer: { action: 'counter', pct: 30 },
    });
    expect(
      readInvitationAnswer(
        { action: 'counter', pct: '40', date: '2026-10-03', time: '19:30', venueId: VENUE },
        'UTC',
      ),
    ).toEqual({
      ok: true,
      answer: { action: 'counter', pct: 40, startsAt: '2026-10-03T19:30:00.000Z', venueId: VENUE },
    });
  });

  it('refuses half a time on startsAt, and a share that is not a whole percentage', () => {
    const half = readInvitationAnswer({ action: 'counter', date: '2026-10-03' }, 'UTC');
    expect(half.ok ? [] : half.fieldErrors.map((error) => error.path)).toEqual(['startsAt']);
    const share = readInvitationAnswer({ action: 'counter', pct: '33.5' }, 'UTC');
    expect(share.ok ? [] : share.fieldErrors.map((error) => error.path)).toEqual(['pct']);
  });

  it('refuses an empty counter-proposal on counter, and a malformed venue on venueId', () => {
    const empty = readInvitationAnswer({ action: 'counter', pct: ' ', venueId: '' }, 'UTC');
    expect(empty.ok ? undefined : empty.fieldErrors[0]).toMatchObject({
      path: 'counter',
      code: 'empty_proposal',
    });
    const venue = readInvitationAnswer({ action: 'counter', venueId: 'not-an-id' }, 'UTC');
    expect(venue.ok ? undefined : venue.fieldErrors[0]?.path).toBe('venueId');
  });
});

describe('counterFieldErrors', () => {
  it('places the API refusal on the field it names', () => {
    expect(
      counterFieldErrors({
        reason: 'invalid',
        errors: [
          { field: 'pct', code: 'not_in_steps', message: 'Choose one of 10, 20.' },
          {
            field: 'startsAt',
            code: 'not_in_future',
            message: 'Propose a time that has not passed.',
          },
        ],
      }),
    ).toEqual([
      { path: 'pct', code: 'not_in_steps', message: 'Choose one of 10, 20.' },
      { path: 'startsAt', code: 'not_in_future', message: 'Propose a time that has not passed.' },
    ]);
  });

  it('answers undefined for anything else', () => {
    expect(counterFieldErrors(undefined)).toBeUndefined();
    expect(counterFieldErrors({ reason: 'invalid' })).toBeUndefined();
    expect(counterFieldErrors({ errors: [{ field: 'pct' }] })).toBeUndefined();
  });
});

describe('counterTakesPct', () => {
  it('follows the server form: no steps (RPS) or no counter action means no share control', () => {
    const counter = { pctSteps: [10, 20], startsAt: true, venueId: true };
    expect(counterTakesPct({ actions: ['approve', 'reject', 'counter'], counter })).toBe(true);
    expect(counterTakesPct({ actions: ['approve', 'reject'], counter })).toBe(false);
    expect(
      counterTakesPct({
        actions: ['approve', 'reject', 'counter'],
        counter: { ...counter, pctSteps: null },
      }),
    ).toBe(false);
  });
});

describe('paths and closed lists', () => {
  it('builds no path that carries a token', () => {
    expect(answeredHref(EVENT, 'counter', 'Sent')).toBe(
      `/i/${EVENT}/answered?answer=counter&state=Sent`,
    );
    expect(myInvitationHref(EVENT)).toBe(`/events/${EVENT}/invitation`);
    expect(responsesHref(EVENT)).toBe(`/events/${EVENT}/responses`);
  });

  it('recognises only catalogued actions and states', () => {
    expect(isInvitationAction('counter')).toBe(true);
    expect(isInvitationAction('accept')).toBe(false);
    expect(isEventState('PartiallyAccepted')).toBe(true);
    expect(isEventState('partially_accepted')).toBe(false);
    expect(isEventState(['Sent'])).toBe(false);
  });
});

describe('timeLeft', () => {
  const at = Date.parse('2026-09-20T12:00:00.000Z');

  it('splits the remainder into whole units and never goes negative', () => {
    expect(timeLeft('2026-09-22T16:30:15.000Z', at)).toEqual({
      expired: false,
      days: 2,
      hours: 4,
      minutes: 30,
      seconds: 15,
    });
    expect(timeLeft('2026-09-20T11:00:00.000Z', at)).toMatchObject({ expired: true, days: 0 });
    expect(timeLeft('not a date', at).expired).toBe(true);
  });

  it('reads in the two largest units', () => {
    expect(timeLeftUnit(timeLeft('2026-09-22T16:30:15.000Z', at))).toBe('days');
    expect(timeLeftUnit(timeLeft('2026-09-20T16:30:00.000Z', at))).toBe('hours');
    expect(timeLeftUnit(timeLeft('2026-09-20T12:05:00.000Z', at))).toBe('minutes');
    expect(timeLeftUnit(timeLeft('2026-09-20T12:00:00.000Z', at))).toBe('expired');
  });
});

describe('canResend (q312)', () => {
  const at = Date.parse('2026-09-20T12:00:00.000Z');
  const later = '2026-09-23T12:00:00.000Z';

  it('draws the button only for somebody Invited on an event taking answers', () => {
    expect(canResend('Invited', 'Sent', later, at)).toBe(true);
    expect(canResend('Invited', 'PartiallyAccepted', null, at)).toBe(true);
    expect(canResend('CounterProposed', 'Sent', later, at)).toBe(false);
    expect(canResend('Accepted', 'Sent', later, at)).toBe(false);
    expect(canResend('Invited', 'Confirmed', later, at)).toBe(false);
    expect(canResend('Invited', 'Draft', later, at)).toBe(false);
    expect(canResend('Invited', 'Sent', '2026-09-20T11:59:59.000Z', at)).toBe(false);
  });
});
