/**
 * `AUTH-3`, TASK-306 · the page an address is confirmed on.
 *
 * - Signed in (registering signs you in) it names the address and asks only for
 *   the code; it never asks for the address again (TASK-265).
 * - A confirmed account is sent on, whichever device confirmed it: that is what
 *   frees a laptop left waiting while a phone did it.
 * - Signed out it asks for the address.
 * - A link mailed before codes replaced links still reports its outcome, and a
 *   dead one offers a code.
 */

import { cleanup, render, screen } from '@testing-library/react';
import { createTranslator } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';

import en from '../../messages/en.json';
import es from '../../messages/es.json';

const verifyEmailAction = vi.fn();
const emailVerificationStatus = vi.fn();
const redirect = vi.fn((to: string) => {
  throw new Error(`redirect:${to}`);
});

vi.mock('next-intl/server', () => ({
  getTranslations: async (namespace: string) =>
    createTranslator({ locale: 'en', messages: en, namespace: namespace as never }),
}));
vi.mock('next/navigation', () => ({ redirect }));
vi.mock('@/actions/auth.actions', () => ({ verifyEmailAction }));
vi.mock('@/lib/server/csrf', () => ({ csrfToken: async () => 'csrf' }));
vi.mock('@/lib/server/account', () => ({ emailVerificationStatus }));
vi.mock('@/components/session/session-refresher', () => ({ SessionRefresher: () => null }));
vi.mock('@/components/auth/verify-email-forms', () => ({
  VerifyEmailForm: ({ codeLength, next }: { codeLength: number; next?: string }) => (
    <span data-testid="form">{`${codeLength} ${next ?? 'profile'}`}</span>
  ),
  VerifyEmailSignedOut: () => <span data-testid="form">address</span>,
}));

const { default: VerifyEmailPage } = await import('@/app/(auth)/verify-email/page');

const WAITING = {
  email: 'ana@example.com',
  verified: false,
  codeLength: 6,
  resendCooldownSeconds: 60,
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

async function open(
  status: typeof WAITING | null | Record<string, unknown>,
  params: Record<string, string> = {},
): Promise<void> {
  emailVerificationStatus.mockResolvedValue(status);
  render(await VerifyEmailPage({ searchParams: Promise.resolve(params) }));
}

describe('confirming with a code', () => {
  it('names the address it was sent to, and asks only for the code', async () => {
    await open(WAITING);
    expect(screen.getByText(/6-digit code to ana@example\.com/u)).toBeTruthy();
    expect(screen.getByTestId('form').textContent).toBe('6 profile');
    expect(verifyEmailAction).not.toHaveBeenCalled();
  });

  it('keeps the page they registered from, and only a path of this site', async () => {
    await open(WAITING, { next: '/events/new' });
    expect(screen.getByTestId('form').textContent).toBe('6 /events/new');
    cleanup();
    await open(WAITING, { next: '//evil.test' });
    expect(screen.getByTestId('form').textContent).toBe('6 profile');
  });

  it('sends a confirmed account on, to where it was going or to its profile', async () => {
    await expect(open({ ...WAITING, verified: true })).rejects.toThrow('redirect:/profile');
    await expect(open({ ...WAITING, verified: true }, { next: '/events/new' })).rejects.toThrow(
      'redirect:/events/new',
    );
  });

  it('has nothing to ask an account with no address', async () => {
    await expect(open({ ...WAITING, email: null })).rejects.toThrow('redirect:/profile');
  });

  it('asks for the address when signed out', async () => {
    await open(null);
    expect(screen.getByTestId('form').textContent).toBe('address');
  });
});

describe('a link mailed before codes', () => {
  async function land(ok: boolean): Promise<void> {
    verifyEmailAction.mockResolvedValue(ok ? { ok: true, data: null } : { ok: false });
    await open(null, { token: 'a-token' });
  }

  it('says the email is verified, and continues home', async () => {
    await land(true);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Email verified');
    expect(screen.getByRole('link', { name: 'Continue' }).getAttribute('href')).toBe('/');
  });

  it('says the link has expired, and offers a code', async () => {
    await land(false);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('This link has expired');
    expect(screen.getByRole('link', { name: 'Get a code' }).getAttribute('href')).toBe(
      '/verify-email',
    );
  });
});

it('has the same strings in both languages', () => {
  const keys = (value: object): string[] =>
    Object.entries(value).flatMap(([key, inner]) =>
      typeof inner === 'object' && inner !== null ? keys(inner).map((k) => `${key}.${k}`) : [key],
    );
  expect(keys(es.auth.verifyEmail).toSorted()).toEqual(keys(en.auth.verifyEmail).toSorted());
});
