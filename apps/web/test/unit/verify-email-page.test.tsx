/**
 * `AUTH-3` · the page a verification link lands on.
 *
 * The heading reports the outcome. It used to say "Verify your email" above
 * "Your email is verified", which reads as a step still to be done (owner,
 * 2026-10-19, the first prod verification). A dead link offers a new one
 * rather than a bare "Continue". Both languages carry every string drawn.
 *
 * TASK-265: with no token, a signed-in visitor (registering signs you in) is
 * told to open the email and offered a one-press resend — never an address
 * box; only a signed-out visitor is asked for the address.
 */

import { cleanup, render, screen } from '@testing-library/react';
import { createTranslator } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';

import en from '../../messages/en.json';
import es from '../../messages/es.json';

const verifyEmailAction = vi.fn();
const hasSessionCookie = vi.fn(async () => false);

vi.mock('next-intl/server', () => ({
  getTranslations: async (namespace: string) =>
    createTranslator({ locale: 'en', messages: en, namespace: namespace as never }),
}));
vi.mock('@/actions/auth.actions', () => ({ verifyEmailAction }));
vi.mock('@/lib/server/csrf', () => ({ csrfToken: async () => 'csrf' }));
vi.mock('@/lib/server/session', () => ({ hasSessionCookie }));
vi.mock('@/components/auth/resend-verification', () => ({
  ResendVerification: ({ signedIn }: { signedIn: boolean }) => (
    <span data-testid="resend">{signedIn ? 'one-press' : 'address-box'}</span>
  ),
}));

const { default: VerifyEmailPage } = await import('@/app/(auth)/verify-email/page');

afterEach(() => {
  cleanup();
  verifyEmailAction.mockReset();
  hasSessionCookie.mockReset();
  hasSessionCookie.mockResolvedValue(false);
});

async function land(ok: boolean): Promise<void> {
  verifyEmailAction.mockResolvedValue(ok ? { ok: true, data: null } : { ok: false });
  render(await VerifyEmailPage({ searchParams: Promise.resolve({ token: 'a-token' }) }));
}

describe('verify-email outcome', () => {
  it('says the email is verified, and continues home', async () => {
    await land(true);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Email verified');
    expect(screen.queryByText('Confirm your email')).toBeNull();
    expect(screen.getByRole('link', { name: 'Continue' }).getAttribute('href')).toBe('/');
  });

  it('says the link has expired, and offers a new one', async () => {
    await land(false);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('This link has expired');
    expect(screen.getByRole('link', { name: 'Get a new link' }).getAttribute('href')).toBe(
      '/verify-email',
    );
  });

  it('keeps the request heading when there is no token', async () => {
    render(await VerifyEmailPage({ searchParams: Promise.resolve({}) }));
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Confirm your email');
    expect(verifyEmailAction).not.toHaveBeenCalled();
  });

  it('right after registering (signed in), says check your inbox and never asks for the address', async () => {
    hasSessionCookie.mockResolvedValue(true);
    render(await VerifyEmailPage({ searchParams: Promise.resolve({}) }));
    expect(screen.getByText(/We've emailed you a link/u)).toBeTruthy();
    expect(screen.getByTestId('resend').textContent).toBe('one-press');
  });

  it('signed out, asks for the address to send a new link to', async () => {
    render(await VerifyEmailPage({ searchParams: Promise.resolve({}) }));
    expect(screen.getByText(/Enter the email you signed up with/u)).toBeTruthy();
    expect(screen.getByTestId('resend').textContent).toBe('address-box');
  });

  it('has every outcome string in both languages', () => {
    for (const messages of [en, es]) {
      for (const key of [
        'verifiedTitle',
        'failedTitle',
        'requestNew',
        'checkInbox',
        'enterAddress',
      ] as const) {
        expect(messages.auth.verifyEmail[key]).toMatch(/\S/u);
      }
    }
  });
});
