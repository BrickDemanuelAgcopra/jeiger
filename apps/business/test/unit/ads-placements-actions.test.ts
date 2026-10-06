/**
 * Network reach and email placement writes (TASK-106q), with the guard and the
 * API stubbed: the permission each asks (marketing, what every route asks),
 * the method and body each sends, where it lands, how a refusal keeps the
 * module's reason, and that nothing is sent for an id or a box it cannot read.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();
const authorise = vi.fn(async () => ({ ok: true, auth: { token: 'token' } }));
const redirect = vi.fn((to: string) => {
  throw new Error(`NEXT_REDIRECT ${to}`);
});

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect }));
vi.mock('@/lib/server/bff', () => ({ forwardedFromHeaders: async () => ({}) }));
vi.mock('@/actions/guard', () => ({ authorise }));
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return { ...actual, apiFetch };
});

const actions = await import('@/actions/ads-placements.actions');
const { ApiError } = await import('@/lib/server/api-client');

const BUSINESS = '00000000-0000-4000-8000-000000000001';
const CAMPAIGN = '00000000-0000-4000-8000-000000000002';
const SLOT = '00000000-0000-4000-8000-000000000003';
const BOOKING = '00000000-0000-4000-8000-000000000004';
const MARKETING = 'permission.marketing.manage';

function formOf(fields: Record<string, string>): FormData {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  return form;
}

function refusal(status: number, code: string, reason?: string): InstanceType<typeof ApiError> {
  return new ApiError(status, {
    code,
    message: 'The API’s own sentence.',
    fieldErrors: [],
    ...(reason === undefined ? {} : { details: { reason } }),
  } as never);
}

const reach = {
  campaignId: CAMPAIGN,
  available: true,
  optedIn: true,
  optedInAt: '2026-10-05T10:00:00.000Z',
  withdrawnAt: null,
  currency: 'GBP',
  networks: [],
  days: [],
};

const booking = {
  id: BOOKING,
  slotId: SLOT,
  campaignId: CAMPAIGN,
  businessId: BUSINESS,
  status: 'in_review',
  startsOn: '2026-10-12',
  endsOn: '2026-10-25',
  maxSends: 25_000,
  sends: 0,
  clicks: 0,
  currency: 'GBP',
  pricePerThousandMinor: 400,
  chargeSoFarMinor: 0,
  maxChargeMinor: 10_000,
  decisionNote: null,
  createdAt: '2026-10-05T10:00:00.000Z',
  decidedAt: null,
  cancelledAt: null,
};

beforeEach(() => {
  apiFetch.mockReset();
  authorise.mockClear();
  redirect.mockClear();
});

describe('network reach', () => {
  it('opts in with a PUT on marketing and lands on the campaign with ?done=reach_on', async () => {
    apiFetch.mockResolvedValueOnce(reach);
    await expect(
      actions.setNetworkReach(
        undefined,
        formOf({ businessId: BUSINESS, campaignId: CAMPAIGN, move: 'opt_in' }),
      ),
    ).rejects.toThrow(`NEXT_REDIRECT /b/${BUSINESS}/ads/${CAMPAIGN}?done=reach_on`);
    expect(authorise).toHaveBeenCalledWith(expect.any(FormData), BUSINESS, MARKETING);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'PUT',
        path: `/businesses/${BUSINESS}/ads/campaigns/${CAMPAIGN}/network-reach`,
        accessToken: 'token',
      }),
    );
  });

  it('withdraws with a DELETE and lands with ?done=reach_off', async () => {
    apiFetch.mockResolvedValueOnce({ ...reach, optedIn: false });
    await expect(
      actions.setNetworkReach(
        undefined,
        formOf({ businessId: BUSINESS, campaignId: CAMPAIGN, move: 'withdraw' }),
      ),
    ).rejects.toThrow(`NEXT_REDIRECT /b/${BUSINESS}/ads/${CAMPAIGN}?done=reach_off`);
    expect(apiFetch).toHaveBeenCalledWith(expect.objectContaining({ method: 'DELETE' }));
  });

  it('keeps the module’s reason, and the gate’s step, as the code', async () => {
    const form = formOf({ businessId: BUSINESS, campaignId: CAMPAIGN, move: 'opt_in' });
    apiFetch.mockRejectedValueOnce(refusal(404, 'not_found', 'syndication_unavailable'));
    expect(await actions.setNetworkReach(undefined, form)).toMatchObject({
      ok: false,
      code: 'syndication_unavailable',
    });
    apiFetch.mockRejectedValueOnce(refusal(403, 'forbidden', 'plan'));
    expect(await actions.setNetworkReach(undefined, form)).toMatchObject({ code: 'plan' });
    expect(redirect).not.toHaveBeenCalled();
  });

  it('sends nothing for an unreadable id or move', async () => {
    for (const fields of [
      { businessId: 'x', campaignId: CAMPAIGN, move: 'opt_in' },
      { businessId: BUSINESS, campaignId: 'x', move: 'opt_in' },
      { businessId: BUSINESS, campaignId: CAMPAIGN, move: 'pause' },
    ]) {
      expect(await actions.setNetworkReach(undefined, formOf(fields))).toMatchObject({ ok: false });
    }
    expect(authorise).not.toHaveBeenCalled();
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe('email bookings', () => {
  const request = {
    businessId: BUSINESS,
    slotId: SLOT,
    campaignId: CAMPAIGN,
    startsOn: '2026-10-12',
    endsOn: '2026-10-25',
    maxSends: '25,000',
  };

  it('posts the request on marketing and lands on the booking with ?done=email_requested', async () => {
    apiFetch.mockResolvedValueOnce(booking);
    await expect(actions.requestEmailBooking(undefined, formOf(request))).rejects.toThrow(
      `NEXT_REDIRECT /b/${BUSINESS}/ads/email/${BOOKING}?done=email_requested`,
    );
    expect(authorise).toHaveBeenCalledWith(expect.any(FormData), BUSINESS, MARKETING);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: `/businesses/${BUSINESS}/ads/email/bookings`,
        body: {
          slotId: SLOT,
          campaignId: CAMPAIGN,
          startsOn: '2026-10-12',
          endsOn: '2026-10-25',
          maxSends: 25_000,
        },
      }),
    );
  });

  it('refuses a box before the API is asked, naming it', async () => {
    const parsed = await actions.requestEmailBooking(
      undefined,
      formOf({ ...request, maxSends: '12' }),
    );
    expect(parsed).toMatchObject({ ok: false, fieldErrors: [{ path: 'maxSends' }] });
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('keeps every refusal the service names as its code', async () => {
    for (const reason of [
      'email_ads_unavailable',
      'campaign_not_eligible',
      'slot_closed',
      'booking_out_of_range',
      'no_billing',
      'not_priced',
      'currency_mismatch',
    ]) {
      apiFetch.mockRejectedValueOnce(refusal(400, 'bad_request', reason));
      expect(await actions.requestEmailBooking(undefined, formOf(request)), reason).toMatchObject({
        ok: false,
        code: reason,
      });
    }
    expect(redirect).not.toHaveBeenCalled();
  });

  it('cancels on marketing and lands on the booking with ?done=email_cancelled', async () => {
    apiFetch.mockResolvedValueOnce({ ...booking, status: 'cancelled' });
    await expect(
      actions.cancelEmailBooking(undefined, formOf({ businessId: BUSINESS, bookingId: BOOKING })),
    ).rejects.toThrow(`NEXT_REDIRECT /b/${BUSINESS}/ads/email/${BOOKING}?done=email_cancelled`);
    expect(authorise).toHaveBeenCalledWith(expect.any(FormData), BUSINESS, MARKETING);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: `/businesses/${BUSINESS}/ads/email/bookings/${BOOKING}/cancel`,
        body: {},
      }),
    );
  });

  it('keeps a cancel refused as moved on, and sends nothing for an unreadable id', async () => {
    apiFetch.mockRejectedValueOnce(refusal(409, 'conflict', 'invalid_transition'));
    expect(
      await actions.cancelEmailBooking(
        undefined,
        formOf({ businessId: BUSINESS, bookingId: BOOKING }),
      ),
    ).toMatchObject({ ok: false, code: 'invalid_transition' });
    apiFetch.mockReset();
    expect(
      await actions.cancelEmailBooking(undefined, formOf({ businessId: BUSINESS, bookingId: 'x' })),
    ).toMatchObject({ ok: false, code: 'not_found' });
    expect(apiFetch).not.toHaveBeenCalled();
  });
});
