/**
 * TASK-211 · `RPS-5`: `answerRpsPayment` — the press of a button in the "who
 * pays" pop-up, carried to the right route.
 *
 * - Yes / No go to `/rps/confirm` with `{ pay }`, a split to `/rps/split`,
 *   Cancel the date to `/rps/cancel`; each with its own idempotency key.
 * - A split needs a share of 50–100; anything else is refused before the API.
 * - A 409 (nothing waits on this person any more) lands back on the page,
 *   which then shows what is true; any other refusal stays in the dialog.
 * - It only ever returns to the event page or a play page.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const redirect = vi.fn((to: string) => {
  throw new Error(`NEXT_REDIRECT ${to}`);
});
vi.mock('next/navigation', () => ({ redirect: (to: string) => redirect(to) }));

const apiFetch = vi.fn();
vi.mock('@/lib/server/session', () => ({ accessToken: async () => 'token' }));
vi.mock('@/lib/server/bff', () => ({ forwardedFromHeaders: async () => ({}) }));
vi.mock('@/lib/server/csrf', () => {
  class CsrfError extends Error {}
  return {
    CSRF_FIELD: 'csrf',
    CsrfError,
    assertSameOrigin: async () => undefined,
    assertCsrf: async () => undefined,
  };
});
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return { ApiError: actual.ApiError, apiFetch: (...args: unknown[]) => apiFetch(...args) };
});

const { ApiError } = await import('@/lib/server/api-client');
const { answerRpsPayment } = await import('@/actions/rps-payment.actions');

const EVENT = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';
const GAME = '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f';
const VIEW = {
  eventId: EVENT,
  stage: 'none',
  kind: null,
  lost: null,
  loserPct: null,
  splitSteps: [],
  canCancel: false,
  expiresAt: null,
};

function form(entries: Record<string, string>): FormData {
  const data = new FormData();
  data.set('csrf', 'ok');
  data.set('eventId', EVENT);
  data.set('idempotencyKey', 'rps-payment:key-0001');
  data.set('returnTo', `/events/${EVENT}`);
  for (const [key, value] of Object.entries(entries)) data.set(key, value);
  return data;
}

async function redirectedTo(run: () => Promise<unknown>): Promise<string> {
  await expect(run()).rejects.toThrow(/NEXT_REDIRECT/u);
  return redirect.mock.calls.at(-1)?.[0] ?? '';
}

function conflict(): InstanceType<typeof ApiError> {
  return new ApiError(409, {
    code: 'conflict',
    message: 'There is nothing for you to answer about who pays for this date.',
  } as never);
}

beforeEach(() => {
  apiFetch.mockReset();
  redirect.mockClear();
});

describe('answerRpsPayment (TASK-211)', () => {
  it.each([
    ['yes', { pay: true }],
    ['no', { pay: false }],
  ])('%s → POST /rps/confirm', async (answer, body) => {
    apiFetch.mockResolvedValueOnce(VIEW);
    const to = await redirectedTo(async () => answerRpsPayment(undefined, form({ answer })));
    expect(to).toBe(`/events/${EVENT}`);
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      method: 'POST',
      path: `/events/${EVENT}/rps/confirm`,
      body,
      idempotencyKey: `rps-payment:key-0001:${answer}`,
    });
  });

  it('a split → POST /rps/split with the loser’s share', async () => {
    apiFetch.mockResolvedValueOnce(VIEW);
    await redirectedTo(async () =>
      answerRpsPayment(undefined, form({ answer: 'split', loserPct: '70' })),
    );
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      path: `/events/${EVENT}/rps/split`,
      body: { loserPct: 70 },
      idempotencyKey: 'rps-payment:key-0001:split:70',
    });
  });

  it('Cancel the date → POST /rps/cancel', async () => {
    apiFetch.mockResolvedValueOnce(VIEW);
    await redirectedTo(async () => answerRpsPayment(undefined, form({ answer: 'cancel' })));
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      path: `/events/${EVENT}/rps/cancel`,
      idempotencyKey: 'rps-payment:key-0001:cancel',
    });
  });

  it.each(['40', '101', 'x'])('refuses a split of %s before the API', async (loserPct) => {
    const outcome = await answerRpsPayment(undefined, form({ answer: 'split', loserPct }));
    expect(outcome.ok).toBe(false);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('refuses a split with no share', async () => {
    const outcome = await answerRpsPayment(undefined, form({ answer: 'split' }));
    expect(outcome.ok).toBe(false);
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('a 409 lands back on the page, which shows what is true now', async () => {
    apiFetch.mockRejectedValueOnce(conflict());
    const to = await redirectedTo(async () => answerRpsPayment(undefined, form({ answer: 'yes' })));
    expect(to).toBe(`/events/${EVENT}`);
  });

  it('any other refusal stays in the dialog', async () => {
    apiFetch.mockRejectedValueOnce(
      new ApiError(400, { code: 'bad_request', message: 'Choose a split.' } as never),
    );
    const outcome = await answerRpsPayment(undefined, form({ answer: 'split', loserPct: '60' }));
    expect(outcome).toMatchObject({ ok: false, message: 'Choose a split.' });
    expect(redirect).not.toHaveBeenCalled();
  });

  it('returns to a play page, and to nothing else', async () => {
    apiFetch.mockResolvedValue(VIEW);
    expect(
      await redirectedTo(async () =>
        answerRpsPayment(undefined, form({ answer: 'yes', returnTo: `/play/${GAME}` })),
      ),
    ).toBe(`/play/${GAME}`);
    expect(
      await redirectedTo(async () =>
        answerRpsPayment(undefined, form({ answer: 'yes', returnTo: 'https://example.com/x' })),
      ),
    ).toBe(`/events/${EVENT}`);
  });
});
