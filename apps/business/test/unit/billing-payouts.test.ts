/**
 * A listing's payout onboarding (P68's Billing screen; PRD §12 q1051).
 *
 * `StartConnectOnboardingDto` requires `country`, and the action used to post
 * no body at all — so the press could only ever answer 400. These pin that the
 * country now travels, upper-cased, and that nothing is posted without one.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/server/bff', () => ({ forwardedFromHeaders: async () => ({}) }));
vi.mock('@/actions/guard', () => ({
  authorise: async () => ({ ok: true, auth: { token: 'token' } }),
  authoriseAccount: async () => ({ ok: true, token: 'token' }),
}));
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return { ...actual, apiFetch };
});

const { startPayoutOnboardingAction } = await import('@/actions/billing.actions');

const BUSINESS = '00000000-0000-4000-8000-000000000001';

function formOf(fields: Record<string, string>): FormData {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  return form;
}

beforeEach(() => {
  apiFetch.mockReset();
});

describe('a listing’s payout onboarding', () => {
  it('posts the country, upper-cased, to the listing’s onboarding route', async () => {
    apiFetch.mockResolvedValueOnce({ onboardingUrl: 'https://connect.stripe.com/x' });
    const result = await startPayoutOnboardingAction(
      undefined,
      formOf({ businessId: BUSINESS, country: ' gb ' }),
    );
    expect(result).toEqual({ ok: true, data: { onboardingUrl: 'https://connect.stripe.com/x' } });
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: `/businesses/${BUSINESS}/payouts/onboarding`,
        body: { country: 'GB' },
      }),
    );
  });

  it('words the deliberate 503 by its status, and leaves a 4xx its own sentence', async () => {
    const { ApiError } = await import('@/lib/server/api-client');
    apiFetch.mockRejectedValueOnce(
      new ApiError(503, {
        code: 'service_unavailable',
        message: 'An unexpected error occurred.',
        fieldErrors: [],
      } as never),
    );
    expect(
      await startPayoutOnboardingAction(undefined, formOf({ businessId: BUSINESS, country: 'GB' })),
    ).toMatchObject({
      ok: false,
      message: 'Payouts can’t be set up on this deployment right now.',
    });

    apiFetch.mockRejectedValueOnce(
      new ApiError(400, {
        code: 'bad_request',
        message: 'Payout accounts cannot be opened in GB.',
        fieldErrors: [],
      } as never),
    );
    expect(
      await startPayoutOnboardingAction(undefined, formOf({ businessId: BUSINESS, country: 'GB' })),
    ).toMatchObject({ ok: false, message: 'Payout accounts cannot be opened in GB.' });
  });

  it('refuses a missing or malformed country without calling the API', async () => {
    for (const country of [undefined, '', 'GBR', 'G1']) {
      const fields: Record<string, string> = { businessId: BUSINESS };
      if (country !== undefined) fields['country'] = country;
      const result = await startPayoutOnboardingAction(undefined, formOf(fields));
      expect(result.ok, String(country)).toBe(false);
    }
    expect(apiFetch).not.toHaveBeenCalled();
  });
});
