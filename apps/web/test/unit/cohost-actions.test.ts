/**
 * The co-host forms' actions (TASK-171 · `EVT-14`): each is one call to
 * `/events/:eventId/cohosts…` with the session, the CSRF check first, and the
 * page's `Idempotency-Key` where the API asks for one; a refusal comes back
 * as the API's own sentence.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();
const assertCsrf = vi.fn();

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/server/session', () => ({ accessToken: async () => 'token' }));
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
const { answerCohostInvitation, handOverToCohost, inviteCohost, leaveCohosting, removeCohost } =
  await import('@/actions/cohost.actions');

const EVENT = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';
const ANA = '1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d';
const KEY = 'f0e1d2c3-b4a5-4968-8776-655443322110';

function form(entries: Record<string, string>): FormData {
  const data = new FormData();
  data.set('csrf', 'ok');
  data.set('eventId', EVENT);
  for (const [key, value] of Object.entries(entries)) data.set(key, value);
  return data;
}

beforeEach(() => {
  apiFetch.mockReset();
  apiFetch.mockResolvedValue(null);
  assertCsrf.mockReset();
});

describe('the co-host actions', () => {
  it('asks somebody with the page’s key', async () => {
    expect(await inviteCohost(undefined, form({ userId: ANA, idempotencyKey: KEY }))).toEqual({
      ok: true,
      data: null,
    });
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: `/events/${EVENT}/cohosts`,
        body: { userId: ANA },
        idempotencyKey: KEY,
        accessToken: 'token',
      }),
    );
  });

  it('refuses a form with no key, or no account, before calling anything', async () => {
    expect((await inviteCohost(undefined, form({ userId: ANA }))).ok).toBe(false);
    expect((await inviteCohost(undefined, form({ idempotencyKey: KEY }))).ok).toBe(false);
    expect((await handOverToCohost(undefined, form({ userId: ANA }))).ok).toBe(false);
    expect(
      (await answerCohostInvitation(undefined, form({ answer: 'maybe', idempotencyKey: KEY }))).ok,
    ).toBe(false);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('takes somebody off, hands over and leaves at their own paths', async () => {
    await removeCohost(undefined, form({ userId: ANA }));
    await handOverToCohost(undefined, form({ userId: ANA, idempotencyKey: KEY }));
    await leaveCohosting(undefined, form({}));
    expect(apiFetch.mock.calls.map(([request]) => [request.method, request.path])).toEqual([
      ['DELETE', `/events/${EVENT}/cohosts/${ANA}`],
      ['POST', `/events/${EVENT}/cohosts/${ANA}/creator`],
      ['DELETE', `/events/${EVENT}/cohosts/me`],
    ]);
  });

  it('sends an accept or a decline as the invitee', async () => {
    await answerCohostInvitation(undefined, form({ answer: 'accept', idempotencyKey: KEY }));
    await answerCohostInvitation(undefined, form({ answer: 'decline', idempotencyKey: `${KEY}x` }));
    expect(apiFetch.mock.calls.map(([request]) => request.path)).toEqual([
      `/events/${EVENT}/cohosts/me/accept`,
      `/events/${EVENT}/cohosts/me/decline`,
    ]);
  });

  it('gives the API’s sentence back on a refusal', async () => {
    apiFetch.mockRejectedValueOnce(
      new ApiError(403, {
        code: 'forbidden',
        message: 'You can ask friends, past guests and people in your groups to co-host.',
        fieldErrors: [],
        details: { reason: 'invitee_not_eligible' },
      }),
    );
    const result = await inviteCohost(undefined, form({ userId: ANA, idempotencyKey: KEY }));
    expect(result).toMatchObject({
      ok: false,
      message: 'You can ask friends, past guests and people in your groups to co-host.',
    });
  });

  it('checks the CSRF token first', async () => {
    const { CsrfError } = await import('@/lib/server/csrf');
    assertCsrf.mockRejectedValueOnce(new CsrfError('This form has expired. Reload the page.'));
    expect(await removeCohost(undefined, form({ userId: ANA }))).toMatchObject({
      ok: false,
      code: 'forbidden',
    });
    expect(apiFetch).not.toHaveBeenCalled();
  });
});
