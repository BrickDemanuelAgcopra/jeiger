/**
 * The sign-up form carries the address it submitted into the inline sign-in
 * (TASK-198c, `AUTH-1`, PRD §12 q1305).
 *
 * The address is set on the control without a change event, the way a value
 * typed or autofilled before hydration arrives: Linux WebKit under load on main
 * filled the field before React was listening, the submit still sent the
 * address, and the inline sign-in came up empty (runs 40520872259, 40644408856,
 * 40647159692).
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';

const signUp = vi.fn();

vi.mock('@/actions/sign-up.actions', () => ({
  signUpAction: (...args: unknown[]) => signUp(...args),
}));
vi.mock('@/actions/session.actions', () => ({
  signInAction: vi.fn(async () => undefined),
  verifyMfaAction: vi.fn(async () => undefined),
}));
vi.mock('@/components/auth/captcha-field', () => ({ CaptchaField: () => null }));

import messages from '../../messages/en.json';
import { SignUpForm } from '@/components/auth/sign-up-form';
import { EMAIL_TAKEN } from '@/lib/sign-up';

const ADDRESS = 'taken@example.test';

describe('SignUpForm', () => {
  it('fills the inline sign-in with the address it submitted, even one no change event reported', async () => {
    signUp.mockResolvedValueOnce({
      ok: false,
      message: 'You already have a JEIGER account with this email. Sign in with that account.',
      fieldErrors: [],
      code: EMAIL_TAKEN,
    });
    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <SignUpForm csrfField={null} />
      </NextIntlClientProvider>,
    );

    const email = screen.getByLabelText('Email address') as HTMLInputElement;
    email.value = ADDRESS;
    fireEvent.submit(screen.getByTestId('sign-up-form'));

    const inline = await screen.findByTestId('sign-in-instead');
    expect(signUp).toHaveBeenCalledTimes(1);
    const sent = signUp.mock.calls[0]?.[1] as FormData;
    expect(sent.get('email')).toBe(ADDRESS);
    await waitFor(() => {
      const prefilled = inline.querySelector<HTMLInputElement>('input[name="email"]');
      expect(prefilled?.value).toBe(ADDRESS);
    });
  });
});
