/**
 * `BIZ-2` · TASK-254b · the business contact-address link.
 *
 * Opening the link must spend nothing: a mail scanner that opens links ahead
 * of the reader confirmed addresses nobody clicked when the page redeemed on
 * render. The page draws a Confirm form carrying the token; only the press
 * (`confirmBusinessContactAction`, CSRF + same-origin) redeems it, and the
 * outcome is read back from a closed `?result=` list, never from a token.
 */

import { cleanup, render, screen } from '@testing-library/react';
import { createTranslator } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CSRF_FIELD } from '@/lib/csrf-field';

import en from '../../messages/en.json';
import es from '../../messages/es.json';

const apiFetch = vi.fn();
const assertCsrf = vi.fn();
const redirect = vi.fn((url: string) => {
  throw new Error(`redirect:${url}`);
});

class CsrfError extends Error {}

vi.mock('next-intl/server', () => ({
  getTranslations: async (namespace: string) =>
    createTranslator({ locale: 'en', messages: en, namespace: namespace as never }),
}));
vi.mock('@/lib/server/csrf', () => ({
  csrfToken: async () => 'csrf',
  assertCsrf,
  assertSameOrigin: async () => undefined,
  CSRF_FIELD: 'csrf',
  CsrfError,
}));
vi.mock('@/lib/server/api-client', () => ({
  apiFetch,
  ApiError: class extends Error {
    constructor(readonly status: number) {
      super(String(status));
    }
  },
}));
vi.mock('@/lib/server/bff', () => ({ forwardedFromHeaders: async () => ({}) }));
vi.mock('@/lib/server/session', () => ({ accessToken: async () => undefined }));
vi.mock('next/navigation', () => ({ redirect }));

const { default: BusinessVerifyPage } = await import('@/app/(auth)/businesses/verify/page');
const actions = await import('@/actions/business.actions');

beforeEach(() => {
  apiFetch.mockReset();
  assertCsrf.mockReset();
  redirect.mockClear();
});
afterEach(cleanup);

async function land(params: Record<string, string>): Promise<void> {
  render(await BusinessVerifyPage({ searchParams: Promise.resolve(params) }));
}

const TOKEN = 'a-long-enough-token';

describe('the business verify page', () => {
  it('asks before confirming, and opening the link calls nothing', async () => {
    await land({ token: TOKEN });

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      'Confirm your business address',
    );
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeTruthy();
    const form = screen.getByRole('button', { name: 'Confirm' }).closest('form');
    const data = new FormData(form as HTMLFormElement);
    expect(data.get('token')).toBe(TOKEN);
    // `CsrfField` names the field from `@/lib/csrf-field`, which is not mocked.
    expect(data.get(CSRF_FIELD)).toBe('csrf');
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('says confirmed on ?result=confirmed, with no form', async () => {
    await land({ result: 'confirmed' });
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Address confirmed');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('says expired with no token, and for a result outside the list', async () => {
    await land({});
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('This link has expired');
    cleanup();
    await land({ result: 'confirmed"><script>', token: TOKEN });
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeTruthy();
  });

  it('has every string it draws in both languages', () => {
    for (const messages of [en, es]) {
      for (const key of [
        'askTitle',
        'ask',
        'confirm',
        'retry',
        'confirmedTitle',
        'confirmed',
        'failedTitle',
        'failed',
      ] as const) {
        expect(messages.auth.businessVerify[key]).toMatch(/\S/u);
      }
    }
  });
});

describe('confirmBusinessContactAction', () => {
  function form(token: string): FormData {
    const data = new FormData();
    data.set('csrf', 'csrf');
    data.set('token', token);
    return data;
  }

  it('redeems the token on the press and lands on a page with no token', async () => {
    apiFetch.mockResolvedValue(undefined);
    await expect(actions.confirmBusinessContactAction(form(TOKEN))).rejects.toThrow(
      'redirect:/businesses/verify?result=confirmed',
    );
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: '/businesses/submissions/verify',
        body: { token: TOKEN },
      }),
    );
  });

  it('lands on expired only when the API refuses the token', async () => {
    const { ApiError } = await import('@/lib/server/api-client');
    apiFetch.mockRejectedValue(
      new ApiError(410, { code: 'gone', message: 'gone', fieldErrors: [] }),
    );
    await expect(actions.confirmBusinessContactAction(form(TOKEN))).rejects.toThrow(
      'redirect:/businesses/verify?result=expired',
    );
  });

  it('asks for another press, not a new link, when the API fails for any other reason', async () => {
    const { ApiError } = await import('@/lib/server/api-client');
    for (const failure of [
      new ApiError(503, { code: 'service_unavailable', message: 'down', fieldErrors: [] }),
      new Error('timeout'),
    ]) {
      apiFetch.mockRejectedValue(failure);
      await expect(actions.confirmBusinessContactAction(form(TOKEN))).rejects.toThrow(
        'redirect:/businesses/verify?result=retry',
      );
    }
  });

  it('spends nothing when the CSRF check fails', async () => {
    assertCsrf.mockRejectedValue(new CsrfError());
    await expect(actions.confirmBusinessContactAction(form(TOKEN))).rejects.toThrow(
      'redirect:/businesses/verify?result=retry',
    );
    expect(apiFetch).not.toHaveBeenCalled();
  });
});
