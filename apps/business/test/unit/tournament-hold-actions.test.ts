/**
 * The course's two decisions on a tournament's request (TASK-247c, q1417), with
 * the guard and the API stubbed: the permission each asks, the route and body
 * each sends, the closed-list landing on success, a refusal kept as the module's
 * code, and a note the schema refuses sending nothing.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();
const authorise = vi.fn(async () => ({ ok: true, auth: { token: 'token' } }));
const redirect = vi.fn((to: string) => {
  throw new Error(`NEXT_REDIRECT ${to}`);
});
const revalidatePath = vi.fn();

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath }));
vi.mock('next/navigation', () => ({ redirect }));
vi.mock('@/lib/server/bff', () => ({ forwardedFromHeaders: async () => ({}) }));
vi.mock('@/actions/guard', () => ({ authorise }));
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return { ...actual, apiFetch };
});

const actions = await import('@/actions/tournament-hold.actions');
const { ApiError } = await import('@/lib/server/api-client');

const BUSINESS = '00000000-0000-4000-8000-000000000001';
const BOOKING = '00000000-0000-4000-8000-000000000002';
const THREAD = '00000000-0000-4000-8000-000000000003';
const API = `/businesses/${BUSINESS}/tournament-holds/${BOOKING}`;

function formOf(entries: readonly (readonly [string, string])[]): FormData {
  const form = new FormData();
  for (const [name, value] of entries) form.append(name, value);
  return form;
}

const at: readonly (readonly [string, string])[] = [
  ['businessId', BUSINESS],
  ['bookingId', BOOKING],
];

function refusal(status: number, reason: string): InstanceType<typeof ApiError> {
  return new ApiError(status, {
    code: 'conflict',
    message: 'The API’s own sentence.',
    fieldErrors: [],
    details: { reason },
  } as never);
}

beforeEach(() => {
  apiFetch.mockReset();
  authorise.mockClear();
  redirect.mockClear();
  revalidatePath.mockClear();
});

describe('accept', () => {
  it('asks the reservation permission, posts no note, and lands on the console', async () => {
    apiFetch.mockResolvedValueOnce({});
    await expect(
      actions.acceptTournamentHoldAction(undefined, formOf([...at, ['origin', 'console']])),
    ).rejects.toThrow(`NEXT_REDIRECT /b/${BUSINESS}/bookings/tournaments?done=accepted`);
    expect(authorise).toHaveBeenCalledWith(
      expect.any(FormData),
      BUSINESS,
      'permission.reservation.manage',
    );
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: `${API}/accept`,
        body: {},
        accessToken: 'token',
      }),
    );
    expect(revalidatePath).toHaveBeenCalledWith(`/b/${BUSINESS}/bookings/tournaments`);
  });

  it('keeps the module’s reason as the code, and lands nowhere', async () => {
    apiFetch.mockRejectedValueOnce(refusal(409, 'unit_taken'));
    expect(await actions.acceptTournamentHoldAction(undefined, formOf(at))).toMatchObject({
      ok: false,
      code: 'unit_taken',
    });
    expect(redirect).not.toHaveBeenCalled();
  });

  it('does not write when the guard refuses', async () => {
    authorise.mockResolvedValueOnce({
      ok: false,
      message: 'You do not hold permission.reservation.manage here.',
      fieldErrors: [],
    } as never);
    expect(await actions.acceptTournamentHoldAction(undefined, formOf(at))).toMatchObject({
      ok: false,
    });
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe('decline', () => {
  it('sends the trimmed note and lands on the thread it came from', async () => {
    apiFetch.mockResolvedValueOnce({});
    await expect(
      actions.declineTournamentHoldAction(
        undefined,
        formOf([
          ...at,
          ['origin', 'thread'],
          ['conversationId', THREAD],
          ['notes', '  Club championship that day. '],
        ]),
      ),
    ).rejects.toThrow(`NEXT_REDIRECT /b/${BUSINESS}/inbox/${THREAD}?done=declined`);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        path: `${API}/decline`,
        body: { notes: 'Club championship that day.' },
      }),
    );
  });

  it('sends nothing for a note longer than the API takes', async () => {
    const result = await actions.declineTournamentHoldAction(
      undefined,
      formOf([...at, ['notes', 'x'.repeat(1001)]]),
    );
    expect(result).toMatchObject({ ok: false });
    expect(authorise).not.toHaveBeenCalled();
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('keeps the API’s own sentence for a refusal it does not word', async () => {
    apiFetch.mockRejectedValueOnce(refusal(409, 'capacity'));
    const result = await actions.declineTournamentHoldAction(undefined, formOf(at));
    expect(result.ok).toBe(false);
    expect(result).not.toMatchObject({ code: 'capacity' });
  });
});
