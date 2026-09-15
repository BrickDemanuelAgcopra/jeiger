/**
 * P53's Server Actions at their seams (`actions/invitation.actions.ts`): what
 * reaches the API and what comes back to the form.
 *
 * - **By link:** no session is sent, the token and participant id travel in the
 *   body with the form's `Idempotency-Key`, a counter time is converted in the
 *   event's zone, and success lands on `/i/:id/answered` — with no token in it.
 *   A structured 400 keeps its fields; a spent link and an expired one are
 *   named. CSRF still applies.
 * - **In-app:** the session's token, the same body without the binding.
 * - **Organizer:** approve/reject post to the round with the kind for the
 *   `@Requires` selector and redirect with the outcome; re-send stays put.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();
const assertCsrf = vi.fn();
const accessToken = vi.fn(async (): Promise<string | undefined> => 'session-token');

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const redirect = vi.fn((to: string) => {
  throw new Error(`NEXT_REDIRECT ${to}`);
});
vi.mock('next/navigation', () => ({ redirect: (to: string) => redirect(to) }));
vi.mock('@/lib/server/session', () => ({ accessToken: () => accessToken() }));
vi.mock('@/lib/server/bff', () => ({ forwardedFromHeaders: async () => ({}) }));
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
const { CsrfError } = await import('@/lib/server/csrf');
const { answerInvitationByLink, answerMyInvitation, decideProposal, resendInvitation } =
  await import('@/actions/invitation.actions');

const EVENT = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';
const PARTICIPANT = '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f';
const ROUND = '1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d';
const TOKEN = 'A'.repeat(43);
const KEY = '0f6e0c1e-2f59-4a07-9b53-7d0f3d7c0a11';

function form(entries: Record<string, string>): FormData {
  const data = new FormData();
  data.set('csrf', 'ok');
  data.set('eventId', EVENT);
  data.set('idempotencyKey', KEY);
  for (const [key, value] of Object.entries(entries)) data.set(key, value);
  return data;
}

const linkForm = (entries: Record<string, string>): FormData =>
  form({ participantId: PARTICIPANT, token: TOKEN, timezone: 'Europe/London', ...entries });

const answerResult = (state: string, participantStatus: string, roundId: string | null = null) => ({
  eventId: EVENT,
  participantId: PARTICIPANT,
  participantStatus,
  state,
  roundId,
});

async function redirectedTo(run: () => Promise<unknown>): Promise<string> {
  await expect(run()).rejects.toThrow(/NEXT_REDIRECT/u);
  return redirect.mock.calls.at(-1)?.[0] ?? '';
}

beforeEach(() => {
  apiFetch.mockReset();
  assertCsrf.mockReset();
  redirect.mockClear();
  accessToken.mockResolvedValue('session-token');
});

describe('answerInvitationByLink', () => {
  it('posts the counter bound to token and participant, without a session, and lands tokenless', async () => {
    apiFetch.mockResolvedValue(answerResult('Sent', 'CounterProposed', ROUND));
    const to = await redirectedTo(async () =>
      answerInvitationByLink(
        undefined,
        linkForm({ action: 'counter', date: '2026-10-03', time: '20:00', pct: '' }),
      ),
    );

    expect(apiFetch).toHaveBeenCalledTimes(1);
    const request = apiFetch.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(request).toMatchObject({
      method: 'POST',
      path: `/i/${EVENT}/respond`,
      idempotencyKey: KEY,
      body: {
        action: 'counter',
        startsAt: '2026-10-03T19:00:00.000Z',
        participantId: PARTICIPANT,
        token: TOKEN,
      },
    });
    expect(request['accessToken']).toBeUndefined();
    expect(to).toBe(`/i/${EVENT}/answered?answer=counter&state=Sent`);
    expect(to).not.toContain(TOKEN);
  });

  it('refuses a counter with nothing in it before the API is asked', async () => {
    const result = await answerInvitationByLink(undefined, linkForm({ action: 'counter' }));
    expect(apiFetch).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      ok: false,
      fieldErrors: [{ path: 'counter', code: 'empty_proposal' }],
    });
  });

  it('keeps the API field errors on their fields', async () => {
    apiFetch.mockRejectedValue(
      new ApiError(400, {
        code: 'validation_failed',
        message: 'Choose one of 10, 20, 30.',
        fieldErrors: [],
        details: {
          reason: 'invalid',
          errors: [{ field: 'pct', code: 'not_in_steps', message: 'Choose one of 10, 20, 30.' }],
        },
      }),
    );
    const result = await answerInvitationByLink(
      undefined,
      linkForm({ action: 'counter', pct: '35' }),
    );
    expect(result).toMatchObject({
      ok: false,
      code: 'counter_invalid',
      fieldErrors: [{ path: 'pct', code: 'not_in_steps' }],
    });
  });

  it('names a spent link and an expired invitation', async () => {
    apiFetch.mockRejectedValueOnce(
      new ApiError(409, {
        code: 'conflict',
        message: 'used',
        fieldErrors: [],
        details: { reason: 'invitation_used' },
      }),
    );
    expect(await answerInvitationByLink(undefined, linkForm({ action: 'approve' }))).toMatchObject({
      ok: false,
      code: 'invitation_used',
    });
    apiFetch.mockRejectedValueOnce(
      new ApiError(410, {
        code: 'internal_error',
        message: 'gone',
        fieldErrors: [],
        details: { reason: 'invitation_expired' },
      }),
    );
    expect(await answerInvitationByLink(undefined, linkForm({ action: 'reject' }))).toMatchObject({
      ok: false,
      code: 'invitation_expired',
    });
  });

  it('refuses a malformed token or key, and a failed CSRF check, without calling the API', async () => {
    expect(
      await answerInvitationByLink(undefined, linkForm({ action: 'approve', token: 'short' })),
    ).toMatchObject({ ok: false });
    expect(
      await answerInvitationByLink(undefined, linkForm({ action: 'approve', idempotencyKey: 'x' })),
    ).toMatchObject({ ok: false });
    assertCsrf.mockRejectedValue(new CsrfError('no'));
    expect(await answerInvitationByLink(undefined, linkForm({ action: 'approve' }))).toMatchObject({
      ok: false,
      code: 'forbidden',
    });
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe('answerMyInvitation', () => {
  it('answers with the session and no binding, then returns to the in-app page', async () => {
    apiFetch.mockResolvedValue(answerResult('PartiallyAccepted', 'Accepted'));
    const to = await redirectedTo(async () =>
      answerMyInvitation(undefined, form({ action: 'approve', token: TOKEN })),
    );
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      method: 'POST',
      path: `/events/${EVENT}/invitation/respond`,
      body: { action: 'approve' },
      accessToken: 'session-token',
      idempotencyKey: KEY,
    });
    expect(to).toBe(`/events/${EVENT}/invitation?answered=approve`);
  });

  it('asks a visitor with no session to sign in', async () => {
    accessToken.mockResolvedValue(undefined);
    expect(await answerMyInvitation(undefined, form({ action: 'approve' }))).toMatchObject({
      ok: false,
      code: 'unauthenticated',
    });
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe('decideProposal', () => {
  const decision = (participantStatus: string, state: string) => ({
    eventId: EVENT,
    roundId: ROUND,
    roundStatus: 'rejected',
    participantId: PARTICIPANT,
    participantStatus,
    state,
    reinvitedParticipantIds: [],
    inviteExpiresAt: null,
  });

  it('rejects into a new round and says so', async () => {
    apiFetch.mockResolvedValue(decision('Invited', 'Sent'));
    const to = await redirectedTo(async () =>
      decideProposal(undefined, form({ roundId: ROUND, decision: 'reject', eventType: 'date' })),
    );
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      method: 'POST',
      path: `/events/${EVENT}/proposals/${ROUND}/reject`,
      body: { eventType: 'date' },
      idempotencyKey: KEY,
    });
    expect(to).toBe(`/events/${EVENT}/responses?decided=rejected_new_round`);
  });

  it('approves, and names a final rejection', async () => {
    apiFetch.mockResolvedValueOnce({
      ...decision('Accepted', 'Confirmed'),
      roundStatus: 'approved',
    });
    expect(
      await redirectedTo(async () =>
        decideProposal(undefined, form({ roundId: ROUND, decision: 'approve', eventType: 'date' })),
      ),
    ).toBe(`/events/${EVENT}/responses?decided=approved`);

    apiFetch.mockResolvedValueOnce(decision('Rejected', 'Cancelled'));
    expect(
      await redirectedTo(async () =>
        decideProposal(undefined, form({ roundId: ROUND, decision: 'reject', eventType: 'date' })),
      ),
    ).toBe(`/events/${EVENT}/responses?decided=rejected_final`);
  });

  it('refuses a decision it cannot read, and names a can() denial', async () => {
    expect(
      await decideProposal(
        undefined,
        form({ roundId: ROUND, decision: 'maybe', eventType: 'date' }),
      ),
    ).toMatchObject({ ok: false });
    apiFetch.mockRejectedValue(
      new ApiError(403, {
        code: 'forbidden',
        message: 'Your plan does not include this.',
        fieldErrors: [],
        details: { reason: 'plan' },
      }),
    );
    expect(
      await decideProposal(
        undefined,
        form({ roundId: ROUND, decision: 'approve', eventType: 'date' }),
      ),
    ).toMatchObject({ ok: false, code: 'denied:plan' });
  });
});

describe('resendInvitation', () => {
  it('posts the re-send with the kind and key, and stays on the console', async () => {
    apiFetch.mockResolvedValue({
      eventId: EVENT,
      participantId: PARTICIPANT,
      inviteExpiresAt: null,
    });
    const result = await resendInvitation(
      undefined,
      form({ participantId: PARTICIPANT, eventType: 'meetup' }),
    );
    expect(result).toEqual({ ok: true, data: null });
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      method: 'POST',
      path: `/events/${EVENT}/participants/${PARTICIPANT}/resend`,
      body: { eventType: 'meetup' },
      idempotencyKey: KEY,
      accessToken: 'session-token',
    });
    expect(redirect).not.toHaveBeenCalled();
  });

  it('says the invitations expired on a 410', async () => {
    apiFetch.mockRejectedValue(
      new ApiError(410, { code: 'internal_error', message: 'gone', fieldErrors: [] }),
    );
    expect(
      await resendInvitation(undefined, form({ participantId: PARTICIPANT, eventType: 'meetup' })),
    ).toMatchObject({ ok: false, code: 'invitation_expired' });
  });
});
