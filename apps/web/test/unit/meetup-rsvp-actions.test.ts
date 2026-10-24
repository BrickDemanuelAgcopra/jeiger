/**
 * A Meetup's RSVP actions (TASK-173 · `RSVP-6`–`RSVP-9`; PRD §12 q1275):
 * each is one call to `/events/:eventId/guests…`, the CSRF check first. The
 * visitor's guest pass goes into the cookie and never back to the page; the
 * deadline is read on the event's own clock; a refusal lands on the field the
 * API names.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();
const assertCsrf = vi.fn();
const keepGuestPass = vi.fn();
const guestPassFor = vi.fn();
let token: string | undefined = 'token';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/server/session', () => ({ accessToken: async () => token }));
vi.mock('@/lib/server/bff', () => ({ forwardedFromHeaders: async () => ({}) }));
vi.mock('@/lib/server/meetup-guests', () => ({
  keepGuestPass: (...args: unknown[]) => keepGuestPass(...args),
  guestPassFor: () => guestPassFor(),
}));
vi.mock('@/lib/server/csrf', async () => {
  class CsrfError extends Error {}
  return {
    CSRF_FIELD: 'csrf',
    CsrfError,
    assertSameOrigin: async () => undefined,
    assertCsrf: (...args: unknown[]) => assertCsrf(...args),
  };
});
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return { ApiError: actual.ApiError, apiFetch: (...args: unknown[]) => apiFetch(...args) };
});

const { ApiError } = await import('@/lib/server/api-client');
const {
  answerMeetup,
  answerMeetupWithPass,
  decideMeetupGuest,
  requestMeetupCode,
  saveMeetupRsvpSettings,
  verifyMeetupCode,
} = await import('@/actions/meetup-rsvp.actions');

const EVENT = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';
const GUEST = '1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d';
const MINE = {
  guestId: GUEST,
  status: 'going',
  plusOnes: 0,
  plusOneNames: [],
  waitlistPosition: null,
} as const;

function form(entries: Record<string, string | readonly string[]>): FormData {
  const data = new FormData();
  data.set('csrf', 'ok');
  data.set('eventId', EVENT);
  for (const [key, value] of Object.entries(entries)) {
    if (typeof value === 'string') data.set(key, value);
    else for (const item of value) data.append(key, item);
  }
  return data;
}

beforeEach(() => {
  apiFetch.mockReset();
  apiFetch.mockResolvedValue(MINE);
  assertCsrf.mockReset();
  keepGuestPass.mockReset();
  guestPassFor.mockReset();
  token = 'token';
});

describe('answering as a signed-in person', () => {
  it('sends the answer, the +1s and their names', async () => {
    const result = await answerMeetup(
      undefined,
      form({ answer: 'going', plusOnes: '1', plusOneName: ['Kai'] }),
    );
    expect(result).toEqual({ ok: true, data: MINE });
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: `/events/${EVENT}/guests/me`,
        body: { answer: 'going', plusOnes: 1, plusOneNames: ['Kai'], answers: [] },
        accessToken: 'token',
      }),
    );
  });

  it('brings nobody to a Can’t go', async () => {
    await answerMeetup(
      undefined,
      form({ answer: 'declined', plusOnes: '1', plusOneName: ['Kai'] }),
    );
    expect(apiFetch.mock.calls[0]?.[0].body).toEqual({
      answer: 'declined',
      plusOnes: 0,
      plusOneNames: [],
      answers: [],
    });
  });

  it('asks a signed-out person to sign in, and calls nothing', async () => {
    token = undefined;
    expect(await answerMeetup(undefined, form({ answer: 'going' }))).toMatchObject({
      ok: false,
      code: 'unauthenticated',
    });
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe('answering without an account', () => {
  it('asks for a code with no session, and says how long to wait when throttled', async () => {
    apiFetch.mockResolvedValueOnce({ sent: true });
    const who = { name: 'Vee', email: 'vee@example.com' };
    expect(await requestMeetupCode(undefined, form(who))).toEqual({ ok: true, data: who });
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      method: 'POST',
      path: `/events/${EVENT}/guests/email-code`,
      body: who,
    });
    expect(apiFetch.mock.calls[0]?.[0].accessToken).toBeUndefined();

    apiFetch.mockResolvedValueOnce({ retryAfterSeconds: 42 });
    expect(await requestMeetupCode(undefined, form(who))).toMatchObject({
      ok: false,
      code: 'throttled',
      message: 'Please wait 42 seconds before asking again.',
    });
  });

  it('refuses a code that is not six digits on its field, before calling anything', async () => {
    const result = await verifyMeetupCode(
      undefined,
      form({ name: 'Vee', email: 'vee@example.com', code: '12ab', answer: 'going' }),
    );
    expect(result).toMatchObject({
      ok: false,
      fieldErrors: [expect.objectContaining({ path: 'code' })],
    });
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('keeps the pass in the cookie and gives the page only the guest', async () => {
    const pass = 'p'.repeat(43);
    apiFetch.mockResolvedValueOnce({ guest: MINE, pass, expiresAt: '2026-12-01T00:00:00.000Z' });
    const result = await verifyMeetupCode(
      undefined,
      form({ name: 'Vee', email: 'vee@example.com', code: '123456', answer: 'going' }),
    );
    expect(result).toEqual({ ok: true, data: MINE });
    expect(JSON.stringify(result)).not.toContain(pass);
    expect(keepGuestPass).toHaveBeenCalledWith(EVENT, pass, '2026-12-01T00:00:00.000Z');
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      path: `/events/${EVENT}/guests/email-code/verify`,
      body: { name: 'Vee', email: 'vee@example.com', code: '123456' },
    });
  });

  it('changes an answer with the cookie’s pass, and asks for the email again without one', async () => {
    guestPassFor.mockResolvedValueOnce(undefined);
    expect(await answerMeetupWithPass(undefined, form({ answer: 'maybe' }))).toMatchObject({
      ok: false,
      code: 'not_found',
    });
    expect(apiFetch).not.toHaveBeenCalled();

    guestPassFor.mockResolvedValueOnce('the-pass');
    await answerMeetupWithPass(undefined, form({ answer: 'maybe' }));
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      path: `/events/${EVENT}/guests/pass`,
      guestPass: 'the-pass',
    });
  });
});

describe('the hosts', () => {
  it('approves, declines and admits at the guest’s own path', async () => {
    for (const decision of ['approve', 'decline', 'admit']) {
      await decideMeetupGuest(undefined, form({ guestId: GUEST, decision }));
    }
    expect(apiFetch.mock.calls.map(([request]) => [request.method, request.path])).toEqual([
      ['POST', `/events/${EVENT}/guests/${GUEST}/approve`],
      ['POST', `/events/${EVENT}/guests/${GUEST}/decline`],
      ['POST', `/events/${EVENT}/guests/${GUEST}/admit`],
    ]);
    expect((await decideMeetupGuest(undefined, form({ guestId: GUEST, decision: 'ban' }))).ok).toBe(
      false,
    );
  });

  it('reads the deadline on the event’s clock and sends every option', async () => {
    apiFetch.mockResolvedValueOnce(null);
    const result = await saveMeetupRsvpSettings(
      undefined,
      form({
        capacity: '',
        maxGuests: '2',
        closesAtLocal: '2026-11-03T19:00',
        timezone: 'America/Toronto',
        questions: '[]',
        approvalRequired: 'on',
        shareLinkRsvp: 'on',
        remindersEnabled: 'on',
        guestUploads: 'on',
      }),
    );
    expect(result).toEqual({ ok: true, data: null });
    const request = apiFetch.mock.calls[0]?.[0];
    expect(request).toMatchObject({ method: 'PUT', path: `/events/${EVENT}/guests/settings` });
    // 7 pm in Toronto, after the clocks went back: midnight UTC.
    expect(Date.parse(request.body.closesAt)).toBe(Date.parse('2026-11-04T00:00:00Z'));
    expect(request.body).toMatchObject({
      capacity: null,
      maxGuests: 2,
      options: {
        allowMaybe: false,
        approvalRequired: true,
        plusOneNamesRequired: false,
        shareLinkRsvp: true,
        hideGuestList: false,
        hideGuestCount: false,
        remindersEnabled: true,
        guestUploads: true,
      },
    });
  });

  it('puts the API’s refusal on the field it names', async () => {
    apiFetch.mockRejectedValueOnce(
      new ApiError(422, {
        code: 'validation_failed',
        message: 'RSVPs must close before the event starts.',
        fieldErrors: [],
        details: { field: 'closesAt' },
      }),
    );
    const result = await saveMeetupRsvpSettings(
      undefined,
      form({
        maxGuests: '0',
        closesAtLocal: '2026-11-03T22:00',
        timezone: 'America/Toronto',
      }),
    );
    expect(result).toMatchObject({
      ok: false,
      message: 'RSVPs must close before the event starts.',
      fieldErrors: [{ path: 'closesAt', message: 'RSVPs must close before the event starts.' }],
    });
  });

  it('checks the CSRF token first', async () => {
    const { CsrfError } = await import('@/lib/server/csrf');
    assertCsrf.mockRejectedValueOnce(new CsrfError('This form has expired. Reload the page.'));
    expect(
      await decideMeetupGuest(undefined, form({ guestId: GUEST, decision: 'approve' })),
    ).toMatchObject({ ok: false, code: 'forbidden' });
    expect(apiFetch).not.toHaveBeenCalled();
  });
});
