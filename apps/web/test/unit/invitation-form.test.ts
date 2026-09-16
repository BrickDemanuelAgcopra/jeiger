/**
 * `lib/invitation-form.ts` — what is still web's own after P56.
 *
 * The rules moved to `@jeiger/contracts` when `apps/mobile` grew the same
 * invitation form and response console;
 * `packages/contracts/test/invitation-form.test.ts` owns them now.
 *
 * Left here: the four route helpers — and the one property that matters about
 * them, that **no path this app builds carries a token** — plus a check that
 * every name the pages and Server Actions import is still re-exported and is
 * still the function they think it is.
 */

import { describe, expect, it } from 'vitest';

import {
  answeredHref,
  canResend,
  counterFieldErrors,
  counterTakesPct,
  invitationLinkHref,
  isEventState,
  isInvitationAction,
  myInvitationHref,
  readInvitationAnswer,
  responsesHref,
  timeLeft,
  timeLeftUnit,
} from '@/lib/invitation-form';

const EVENT = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';

describe('paths', () => {
  it('builds no path that carries a token', () => {
    const paths = [
      invitationLinkHref(EVENT),
      answeredHref(EVENT, 'counter', 'Sent'),
      myInvitationHref(EVENT),
      responsesHref(EVENT),
    ];
    expect(paths).toEqual([
      `/i/${EVENT}`,
      `/i/${EVENT}/answered?answer=counter&state=Sent`,
      `/events/${EVENT}/invitation`,
      `/events/${EVENT}/responses`,
    ]);
    for (const path of paths) expect(path).not.toMatch(/[?&]t=/u);
  });
});

describe('the re-exported surface the pages use', () => {
  it('still reads a counter in the event zone and refuses an empty one', () => {
    expect(
      readInvitationAnswer(
        { action: 'counter', date: '2026-10-03', time: '19:00' },
        'Europe/London',
      ),
    ).toEqual({ ok: true, answer: { action: 'counter', startsAt: '2026-10-03T18:00:00.000Z' } });
    const empty = readInvitationAnswer({ action: 'counter' }, 'UTC');
    expect(empty.ok ? undefined : empty.fieldErrors[0]?.code).toBe('empty_proposal');
  });

  it('still places the API refusal, and still follows the server form', () => {
    expect(
      counterFieldErrors({ errors: [{ field: 'pct', code: 'not_in_steps', message: 'x' }] }),
    ).toEqual([{ path: 'pct', code: 'not_in_steps', message: 'x' }]);
    expect(
      counterTakesPct({
        actions: ['approve', 'reject', 'counter'],
        counter: { pctSteps: null, startsAt: true, venueId: true },
      }),
    ).toBe(false);
  });

  it('still recognises only catalogued actions and states', () => {
    expect(isInvitationAction('counter')).toBe(true);
    expect(isInvitationAction('accept')).toBe(false);
    expect(isEventState('PartiallyAccepted')).toBe(true);
    expect(isEventState('partially_accepted')).toBe(false);
  });

  it('still measures the window and decides when Re-send is drawn', () => {
    const at = Date.parse('2026-09-20T12:00:00.000Z');
    expect(timeLeftUnit(timeLeft('2026-09-22T16:30:15.000Z', at))).toBe('days');
    expect(canResend('Invited', 'Sent', '2026-09-23T12:00:00.000Z', at)).toBe(true);
    expect(canResend('Accepted', 'Sent', '2026-09-23T12:00:00.000Z', at)).toBe(false);
  });
});
