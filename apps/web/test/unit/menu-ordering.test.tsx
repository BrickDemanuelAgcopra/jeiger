/**
 * P98c · `RST-3`: the guest's Order tap and the action row's Order button.
 *
 * - `orderFrom` posts exactly `{ linkId, surface: 'business_page' }`, **sends
 *   no session** (the tap records a surface, never a person — q887), and hands
 *   the client only a URL the contracts schema accepts (`https:`): a provider
 *   answer this app does not recognise is a refusal, never a redirect.
 * - A refusal keeps the API's sentence; a 5xx, whose message the filter strips,
 *   says nothing was ordered. Nothing is sent without the CSRF check.
 * - `OrderOptions` draws one button per link, names the provider only where a
 *   mode repeats, and sends the browser to the answered URL.
 *
 * The action row's Order link is `business-reserve-buttons.test.tsx`'s.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import messages from '../../messages/en.json';
import { CSRF_FIELD } from '@/lib/csrf-field';

const apiFetch = vi.fn();
const assertCsrf = vi.fn();
const accessToken = vi.fn(async () => 'token');

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
const assign = vi.fn();
vi.mock('@/lib/leave-for', () => ({ leaveFor: (url: string) => assign(url) }));
vi.mock('@/lib/server/session', () => ({ accessToken: () => accessToken() }));
vi.mock('@/lib/server/bff', () => ({ forwardedFromHeaders: async () => ({}) }));
vi.mock('@/lib/server/csrf', async () => {
  class CsrfError extends Error {}
  const { CSRF_FIELD: field } = await import('@/lib/csrf-field');
  return {
    CSRF_FIELD: field,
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
const { orderFrom } = await import('@/actions/ordering.actions');
const { OrderOptions } = await import('@/components/business/order-options');

const BUSINESS = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';
const LINK = '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f';
const REFERRAL = '7a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d';

function form(entries: Record<string, string>): FormData {
  const data = new FormData();
  data.set(CSRF_FIELD, 'ok');
  for (const [key, value] of Object.entries(entries)) data.set(key, value);
  return data;
}

function apiError(status: number, message: string, code: string): InstanceType<typeof ApiError> {
  return new ApiError(status, { statusCode: status, code, message, requestId: 'r' } as never);
}

beforeEach(() => {
  apiFetch.mockReset();
  assertCsrf.mockReset();
  accessToken.mockClear();
});

describe('orderFrom', () => {
  it('posts the link and the surface, with no session, and answers the https URL', async () => {
    apiFetch.mockResolvedValueOnce({ referralId: REFERRAL, url: 'https://order.example/ramen' });

    const result = await orderFrom(undefined, form({ businessId: BUSINESS, linkId: LINK }));

    expect(result).toEqual({
      ok: true,
      data: { referralId: REFERRAL, url: 'https://order.example/ramen' },
    });
    expect(apiFetch).toHaveBeenCalledTimes(1);
    const [request] = apiFetch.mock.calls[0] as [Record<string, unknown>];
    expect(request).toMatchObject({
      method: 'POST',
      path: `/restaurants/${BUSINESS}/ordering/referrals`,
      body: { linkId: LINK, surface: 'business_page' },
    });
    // Never who tapped (q887): no bearer, and the session is not even read.
    expect(request).not.toHaveProperty('accessToken');
    expect(accessToken).not.toHaveBeenCalled();
  });

  it('refuses an answer that is not an https URL rather than sending the guest there', async () => {
    apiFetch.mockResolvedValueOnce({ referralId: REFERRAL, url: 'javascript:alert(1)' });
    const result = await orderFrom(undefined, form({ businessId: BUSINESS, linkId: LINK }));
    expect(result.ok).toBe(false);

    apiFetch.mockResolvedValueOnce({ referralId: REFERRAL, url: 'http://order.example/' });
    expect((await orderFrom(undefined, form({ businessId: BUSINESS, linkId: LINK }))).ok).toBe(
      false,
    );
  });

  it('refuses ids that are not ids before calling anybody', async () => {
    const result = await orderFrom(undefined, form({ businessId: 'nori', linkId: LINK }));
    expect(result.ok).toBe(false);
    expect((await orderFrom(undefined, form({ businessId: BUSINESS, linkId: 'x' }))).ok).toBe(
      false,
    );
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('keeps the API’s sentence for a stopped link, and says nothing was ordered on a 5xx', async () => {
    apiFetch.mockRejectedValueOnce(
      apiError(409, 'That ordering link is not available.', 'link_inactive'),
    );
    const stopped = await orderFrom(undefined, form({ businessId: BUSINESS, linkId: LINK }));
    expect(stopped).toMatchObject({ ok: false, message: 'That ordering link is not available.' });

    apiFetch.mockRejectedValueOnce(apiError(500, 'Internal server error', 'internal'));
    const broken = await orderFrom(undefined, form({ businessId: BUSINESS, linkId: LINK }));
    expect(broken).toMatchObject({
      ok: false,
      message: expect.stringMatching(/Nothing was ordered/u),
    });
  });

  it('sends nothing without the CSRF check', async () => {
    const { CsrfError } = await import('@/lib/server/csrf');
    assertCsrf.mockRejectedValueOnce(new CsrfError('Refresh the page and try again.'));

    const result = await orderFrom(undefined, form({ businessId: BUSINESS, linkId: LINK }));

    expect(result).toMatchObject({ ok: false, code: 'forbidden' });
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe('OrderOptions', () => {
  it('draws one button per link, naming a provider only where a mode repeats', () => {
    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <OrderOptions
          csrf="csrf"
          businessId={BUSINESS}
          options={[
            { linkId: LINK, provider: 'direct', mode: 'takeout' },
            { linkId: REFERRAL, provider: 'direct', mode: 'delivery' },
            { linkId: BUSINESS, provider: 'rapido', mode: 'delivery' },
          ]}
        />
      </NextIntlClientProvider>,
    );

    expect(screen.getByRole('button', { name: 'Order takeout' })).toBeVisible();
    // Two delivery links: the restaurant's own page is never named, the other is.
    expect(screen.getByRole('button', { name: 'Order delivery' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Order delivery with rapido' })).toBeVisible();
  });

  it('sends the browser to the answered URL, and shows a refusal in place', async () => {
    try {
      render(
        <NextIntlClientProvider locale="en" messages={messages}>
          <OrderOptions
            csrf="csrf"
            businessId={BUSINESS}
            options={[{ linkId: LINK, provider: 'direct', mode: 'catering' }]}
          />
        </NextIntlClientProvider>,
      );

      apiFetch.mockRejectedValueOnce(
        apiError(409, 'That ordering link is not available.', 'link_inactive'),
      );
      fireEvent.click(screen.getByRole('button', { name: 'Order catering' }));
      await waitFor(() =>
        expect(screen.getByText('That ordering link is not available.')).toBeVisible(),
      );
      expect(assign).not.toHaveBeenCalled();
      // The refusal is set after the action's await, so it can commit before the
      // transition ends: a click on the still-disabled button is dropped (TASK-164).
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Order catering' })).toBeEnabled(),
      );

      apiFetch.mockResolvedValueOnce({
        referralId: REFERRAL,
        url: 'https://order.example/catering',
      });
      fireEvent.click(screen.getByRole('button', { name: 'Order catering' }));
      await waitFor(() => expect(assign).toHaveBeenCalledWith('https://order.example/catering'));

      // The component's form reached the real action: CSRF under its own name.
      expect(assertCsrf).toHaveBeenLastCalledWith('csrf');
      expect(apiFetch).toHaveBeenLastCalledWith(
        expect.objectContaining({ body: { linkId: LINK, surface: 'business_page' } }),
      );
    } finally {
      assign.mockClear();
    }
  });
});
