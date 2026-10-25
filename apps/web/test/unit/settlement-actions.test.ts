/**
 * P77's pay action at its seams (`actions/settlement.actions.ts`).
 *
 * - The **link** door posts the token in the body to `/pay/:chargeId/intent`
 *   and sends **no session** — the link is the identity (P53).
 * - The **app** door posts to `/me/settlements/charges/:chargeId/intent` with
 *   the session, and refuses without one.
 * - The form's `Idempotency-Key` reaches the API; nothing is sent without it,
 *   without the CSRF check, or with a token that is not the minted shape.
 * - A refusal keeps the API's reason (`already_paid`) as `code`.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();
const assertCsrf = vi.fn();
let session: string | undefined = 'session-token';

vi.mock('@/lib/server/session', () => ({ accessToken: async () => session }));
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
const { openSharePayment } = await import('@/actions/settlement.actions');
const { CsrfError } = await import('@/lib/server/csrf');

const CHARGE = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';
const TX = '7a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d';
const KEY = 'b4f6a1c2-0d3e-4f5a-9b8c-7d6e5f4a3b2c';
const TOKEN = 'a'.repeat(43);

const INTENT = {
  chargeId: CHARGE,
  transactionId: TX,
  currency: 'GBP',
  amount: 2700,
  status: 'requires_payment',
  clientSecret: 'pi_1_secret_x',
};

function form(entries: Record<string, string>): FormData {
  const data = new FormData();
  data.set('csrf', 'ok');
  for (const [key, value] of Object.entries(entries)) data.set(key, value);
  return data;
}

beforeEach(() => {
  apiFetch.mockReset();
  assertCsrf.mockReset();
  session = 'session-token';
});

describe('openSharePayment', () => {
  it('pays through the link with the token in the body and no session', async () => {
    apiFetch.mockResolvedValueOnce(INTENT);
    const result = await openSharePayment(
      undefined,
      form({ mode: 'link', chargeId: CHARGE, token: TOKEN, idempotencyKey: KEY }),
    );
    expect(result).toEqual({ ok: true, data: INTENT });
    const request = apiFetch.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(request).toMatchObject({
      method: 'POST',
      path: `/pay/${CHARGE}/intent`,
      body: { token: TOKEN },
      idempotencyKey: KEY,
    });
    expect(request['accessToken']).toBeUndefined();
  });

  it('pays in the app with the session, and refuses without one', async () => {
    apiFetch.mockResolvedValueOnce(INTENT);
    await openSharePayment(undefined, form({ mode: 'app', chargeId: CHARGE, idempotencyKey: KEY }));
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      path: `/me/settlements/charges/${CHARGE}/intent`,
      accessToken: 'session-token',
      idempotencyKey: KEY,
    });

    session = undefined;
    const refused = await openSharePayment(
      undefined,
      form({ mode: 'app', chargeId: CHARGE, idempotencyKey: KEY }),
    );
    expect(refused).toMatchObject({ ok: false, code: 'unauthenticated' });
    expect(apiFetch).toHaveBeenCalledTimes(1);
  });

  it('sends nothing without a key, with a malformed token, or past a failed CSRF check', async () => {
    expect(
      await openSharePayment(undefined, form({ mode: 'link', chargeId: CHARGE, token: TOKEN })),
    ).toMatchObject({ ok: false });
    expect(
      await openSharePayment(
        undefined,
        form({ mode: 'link', chargeId: CHARGE, token: 'short', idempotencyKey: KEY }),
      ),
    ).toMatchObject({ ok: false, code: 'not_found' });
    assertCsrf.mockRejectedValueOnce(new CsrfError('Reload the page.'));
    expect(
      await openSharePayment(
        undefined,
        form({ mode: 'link', chargeId: CHARGE, token: TOKEN, idempotencyKey: KEY }),
      ),
    ).toMatchObject({ ok: false, code: 'forbidden' });
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('keeps the API’s reason as the code', async () => {
    apiFetch.mockRejectedValueOnce(
      new ApiError(409, {
        // The API's envelope: the status word as `code`, the refusal as `details.reason`.
        code: 'conflict',
        message: 'This share has already been paid.',
        fieldErrors: [],
        details: { reason: 'already_paid' },
      } as never),
    );
    const result = await openSharePayment(
      undefined,
      form({ mode: 'link', chargeId: CHARGE, token: TOKEN, idempotencyKey: KEY }),
    );
    expect(result).toMatchObject({ ok: false, code: 'already_paid' });
  });

  it('words a 503 as payments not available, not as an unexpected error (TASK-156)', async () => {
    apiFetch.mockRejectedValueOnce(
      new ApiError(503, {
        // What the exception filter leaves of a 5xx: no reason, a generic message.
        code: 'service_unavailable',
        message: 'An unexpected error occurred.',
        fieldErrors: [],
      } as never),
    );
    const result = await openSharePayment(
      undefined,
      form({ mode: 'link', chargeId: CHARGE, token: TOKEN, idempotencyKey: KEY }),
    );
    expect(result).toMatchObject({
      ok: false,
      code: 'not_configured',
      message: 'Card payments are not available on this site yet.',
    });
  });
});
