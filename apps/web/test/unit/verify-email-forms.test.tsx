/**
 * TASK-306 · typing the emailed code.
 *
 * - One field, however many boxes: a pasted "123 456" fills it and sends itself.
 * - A refusal is worded from its reason and empties the boxes.
 * - A new code can be asked for only when the wait is over, and each send starts
 *   the wait again.
 * - The page looks again when it is returned to, so confirming elsewhere frees it.
 */

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import en from '../../messages/en.json';

const refresh = vi.fn();
const router = { refresh };
const confirmMyEmailAction = vi.fn();
const resendMyVerificationAction = vi.fn();
const resendVerificationAction = vi.fn();
const confirmEmailSignedOutAction = vi.fn();

vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('@/actions/auth.actions', () => ({
  confirmMyEmailAction,
  resendMyVerificationAction,
  resendVerificationAction,
  confirmEmailSignedOutAction,
}));

const { VerifyEmailForm, VerifyEmailSignedOut } =
  await import('@/components/auth/verify-email-forms');

function draw(ui: React.JSX.Element): void {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      {ui}
    </NextIntlClientProvider>,
  );
}

const form = (cooldown = 60): React.JSX.Element => (
  <VerifyEmailForm csrf="csrf" codeLength={6} resendCooldownSeconds={cooldown} next="/events/new" />
);
const code = (): HTMLInputElement => screen.getByLabelText('Confirmation code');
const type = (value: string): boolean => fireEvent.change(code(), { target: { value } });

beforeEach(() => {
  vi.clearAllMocks();
  confirmMyEmailAction.mockResolvedValue({
    ok: false,
    message: 'x',
    fieldErrors: [],
    code: 'invalid',
  });
});
afterEach(cleanup);

describe('signed in', () => {
  it('sends a pasted code by itself, digits only, with where to go next', async () => {
    draw(form());
    type('123 456');
    await waitFor(() => expect(confirmMyEmailAction).toHaveBeenCalledTimes(1));
    const sent = confirmMyEmailAction.mock.calls[0]?.[1] as FormData;
    expect(sent.get('code')).toBe('123456');
    expect(sent.get('next')).toBe('/events/new');
  });

  it('waits for the last digit', () => {
    draw(form());
    type('12345');
    expect(confirmMyEmailAction).not.toHaveBeenCalled();
    expect(
      [...document.querySelectorAll('[data-slot="code-box"]')].map((box) => box.textContent),
    ).toEqual(['1', '2', '3', '4', '5', '']);
  });

  it('says what was wrong and empties the boxes for the next try', async () => {
    draw(form());
    type('000000');
    expect((await screen.findByRole('alert')).textContent).toMatch(/isn't right/u);
    expect(code().value).toBe('');
    expect(code().getAttribute('aria-invalid')).toBe('true');
  });

  it('offers a new code only once the wait is over, and then waits again', async () => {
    resendMyVerificationAction.mockResolvedValue({ ok: true, data: null });
    draw(form(1));
    expect(screen.queryByRole('button', { name: 'Send a new code' })).toBeNull();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Send a new code' }, { timeout: 3_000 }),
    );
    expect(await screen.findByText(/new code is on its way/u)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Send a new code' })).toBeNull();
  });

  it('looks again when the tab is returned to', () => {
    draw(form());
    expect(refresh).not.toHaveBeenCalled();
    act(() => {
      globalThis.dispatchEvent(new Event('focus'));
    });
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});

describe('signed out', () => {
  it('asks for the address, then the code for it, and never says why one failed', async () => {
    resendVerificationAction.mockResolvedValue({ ok: true, data: null });
    confirmEmailSignedOutAction.mockResolvedValue({
      ok: false,
      message: 'x',
      fieldErrors: [],
      code: 'invalid',
    });
    draw(<VerifyEmailSignedOut csrf="csrf" />);
    fireEvent.change(screen.getByLabelText('Email address'), {
      target: { value: 'ana@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send me a code' }));

    expect(await screen.findByText(/If ana@example\.com has an account/u)).toBeTruthy();
    type('000000');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm email' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/isn't right or has expired/u);
    const sent = confirmEmailSignedOutAction.mock.calls[0]?.[1] as FormData;
    expect(sent.get('email')).toBe('ana@example.com');
  });
});
