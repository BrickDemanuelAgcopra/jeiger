/**
 * The gift form keeps what was typed when sending is refused, and says plainly
 * when this deployment cannot take payments (TASK-146 · `HOME-5`, `PAY-3`;
 * PRD §12 q1238).
 *
 * React 19 resets a `<form action>` once its action settles, a refusal
 * included, so the recipient's address was emptied by every refusal; the form
 * now dispatches through `useKeptForm`. `payments_unavailable` (the API's 503
 * while Stripe keys are placeholders) reads "Gifting isn't available yet".
 */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import messages from '../../messages/en.json';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock('@stripe/stripe-js', () => ({ loadStripe: vi.fn(async () => null) }));

const sendGift = vi.fn();
vi.mock('@/actions/gift.actions', () => ({
  sendGift: (...args: unknown[]) => sendGift(...args),
}));

const { GiftCheckout } = await import('@/components/gifts/gift-checkout');

const QUOTE = {
  productId: '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f',
  productName: 'Cake',
  businessId: '7a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d',
  businessName: 'Bakery',
  currency: 'GBP',
  price: 2500,
  giftFee: 150,
  total: 2650,
  expiresInDays: 90,
} as const;

beforeEach(() => sendGift.mockReset());
afterEach(cleanup);

describe('the gift form when payments are unavailable (TASK-146)', () => {
  it('says gifting is not available yet and keeps the address', async () => {
    sendGift.mockResolvedValueOnce({
      ok: false,
      message: 'Gifting isn’t available yet. Try again later.',
      code: 'payments_unavailable',
      fieldErrors: [],
    });
    render(
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        <GiftCheckout
          csrf="token"
          quote={QUOTE}
          locale="en"
          publishableKey="pk_test_51abcdefghijklmnop"
          wishlist={null}
        />
      </NextIntlClientProvider>,
    );

    const email = screen.getByLabelText(messages.gifts.checkout.emailLabel);
    fireEvent.change(email, { target: { value: 'friend@example.test' } });
    fireEvent.submit(screen.getByTestId('gift-recipient-form'));

    await waitFor(() =>
      expect(screen.getByText(messages.gifts.checkout.refused.payments_unavailable)).toBeTruthy(),
    );
    expect(sendGift).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText(messages.gifts.checkout.emailLabel)).toHaveProperty(
      'value',
      'friend@example.test',
    );
  });
});
