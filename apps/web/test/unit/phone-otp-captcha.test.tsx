/**
 * The phone code's resend carries a CAPTCHA (`AUTH-2`, `AUTH-4`; TASK-111).
 *
 * `security.captcha_required_on` defaults to `['registration', 'otp_resend']`
 * and `POST /auth/phone/resend` is `@RequiresCaptcha('otp_resend')`, so once a
 * provider is deployed a resend without a token is refused with
 * `captcha_required`:
 *
 * - the resend form renders the widget's `captchaToken` field once a copy may
 *   be asked for (both the SMS and the voice button submit that form);
 * - `resendPhoneOtpAction` sends the token on, as `startPhoneOtpAction` does.
 *
 * The form runs the real actions against a mocked `apiFetch`, so the challenge
 * on screen is the one the start action parsed.
 */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OtpChallengeResponse } from '@jeiger/contracts';

import messages from '../../messages/en.json';

const apiFetch = vi.fn();

vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('next/script', () => ({ default: () => null }));
vi.mock('@/lib/server/session', () => ({
  clearSession: vi.fn(),
  writeSession: vi.fn(),
}));
vi.mock('@/lib/server/bff', () => ({ forwardedFromHeaders: async () => ({}) }));
vi.mock('@/lib/server/csrf', async () => {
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
  return { ...actual, apiFetch: (...args: unknown[]) => apiFetch(...args) };
});

const actions = await import('@/actions/auth.actions');
const { PhoneOtpForm } = await import('@/components/auth/phone-otp-form');

const CHALLENGE: OtpChallengeResponse = {
  challengeId: '6d0e7a1c-1b2c-4d3e-8f4a-5b6c7d8e9f01',
  expiresAt: '2026-10-29T12:10:00.000Z',
  attemptsRemaining: 5,
  resendsRemaining: 3,
  resendAvailableInSeconds: 0,
  channel: 'sms',
  voiceAvailable: true,
};

function form(entries: Record<string, string>): FormData {
  const data = new FormData();
  data.set('csrf', 'ok');
  for (const [key, value] of Object.entries(entries)) data.set(key, value);
  return data;
}

beforeEach(() => {
  apiFetch.mockReset();
  apiFetch.mockResolvedValue(CHALLENGE);
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe('resendPhoneOtpAction', () => {
  it('sends the CAPTCHA token with the resend', async () => {
    await actions.resendPhoneOtpAction(
      undefined,
      form({ challengeId: CHALLENGE.challengeId, channel: 'voice', captchaToken: 'solved' }),
    );

    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      method: 'POST',
      path: '/auth/phone/resend',
      body: { challengeId: CHALLENGE.challengeId, channel: 'voice', captchaToken: 'solved' },
    });
  });

  it('sends no token when the form had none (the `none` provider)', async () => {
    await actions.resendPhoneOtpAction(undefined, form({ challengeId: CHALLENGE.challengeId }));

    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      body: { challengeId: CHALLENGE.challengeId, channel: 'sms' },
    });
    expect(apiFetch.mock.calls[0]?.[0].body).not.toHaveProperty('captchaToken');
  });
});

describe('the resend form', () => {
  it('renders the CAPTCHA field once a copy may be asked for', async () => {
    vi.stubEnv('NEXT_PUBLIC_CAPTCHA_PROVIDER', 'turnstile');
    vi.stubEnv('NEXT_PUBLIC_CAPTCHA_SITE_KEY', 'site-key');

    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <PhoneOtpForm csrf="ok" />
      </NextIntlClientProvider>,
    );

    fireEvent.change(screen.getByLabelText('Phone number'), {
      target: { value: '+14155550132' },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send code' }));
    });

    const voice = await screen.findByRole('button', { name: 'Call me with the code instead' });
    const resend = voice.closest('form');
    expect(resend).not.toBeNull();
    expect(resend?.querySelector('input[name="captchaToken"]')).not.toBeNull();
  });
});

describe('the phone form', () => {
  it('says what will be texted, how often, STOP and HELP, and links the privacy policy (PRD §12 q1340)', () => {
    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <PhoneOtpForm csrf="ok" />
      </NextIntlClientProvider>,
    );

    const consent = screen.getByTestId('sms-consent');
    expect(consent).toHaveTextContent('message frequency varies');
    expect(consent).toHaveTextContent('Message and data rates may apply.');
    expect(consent).toHaveTextContent('Reply STOP to opt out, HELP for help.');
    expect(screen.getByRole('link', { name: 'privacy policy' })).toHaveAttribute(
      'href',
      '/legal/privacy',
    );
  });
});
