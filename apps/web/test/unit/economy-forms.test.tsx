/**
 * P102c · the economy's forms: the idempotency key belongs to the decision
 * (P56) — a retry of the same item and recipient reuses it, a different
 * recipient is a new decision — and a refused gift keeps who it was for.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';

import en from '../../messages/en.json';

const giftItem = vi.fn();
const buyItem = vi.fn();

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock('@/actions/virtual-goods.actions', () => ({
  buyItem: (...args: unknown[]) => buyItem(...args),
  giftItem: (...args: unknown[]) => giftItem(...args),
  equipItem: vi.fn(),
  buyCoinPack: vi.fn(),
}));

const { BuyItemForm, GiftItemForm } = await import('@/components/virtual-goods/economy-forms');

const ITEM = '0f8fad5b-d9cb-469f-a165-70867728950e';
const ADA = '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f';
const BEN = '7a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d';
const refused = { ok: false, message: 'This friend can’t receive this gift.', fieldErrors: [] };

afterEach(() => {
  cleanup();
  giftItem.mockReset();
  buyItem.mockReset();
});

const keyOf = (call: unknown[]): unknown => (call[1] as FormData).get('idempotencyKey');

describe('GiftItemForm', () => {
  it('reuses the key for the same friend, mints a new one for another, and keeps the choice', async () => {
    giftItem.mockResolvedValue(refused);
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <GiftItemForm
          itemId={ITEM}
          csrf="csrf"
          label="Send Crown for 900 coins"
          recipients={[
            { userId: ADA, name: 'Ada' },
            { userId: BEN, name: 'Ben' },
          ]}
        />
      </NextIntlClientProvider>,
    );
    const send = screen.getByTestId('gift-send');
    fireEvent.click(send);
    await screen.findByRole('alert');
    fireEvent.click(send);
    await waitFor(() => expect(giftItem).toHaveBeenCalledTimes(2));
    expect(keyOf(giftItem.mock.calls[0]!)).toBe(keyOf(giftItem.mock.calls[1]!));
    expect((giftItem.mock.calls[1]![1] as FormData).get('recipientUserId')).toBe(ADA);

    // Choose Ben: the Select is a Radix control, so drive its hidden native select.
    const native = document.querySelector('select[name="recipientUserId"]') as HTMLSelectElement;
    fireEvent.change(native, { target: { value: BEN } });
    fireEvent.click(send);
    await waitFor(() => expect(giftItem).toHaveBeenCalledTimes(3));
    expect((giftItem.mock.calls[2]![1] as FormData).get('recipientUserId')).toBe(BEN);
    expect(keyOf(giftItem.mock.calls[2]!)).not.toBe(keyOf(giftItem.mock.calls[0]!));
    // A refusal is shown and the form is still there to retry.
    expect(screen.getByRole('alert')).toHaveTextContent('This friend can’t receive this gift.');
  });
});

describe('BuyItemForm', () => {
  it('sends the item with a key, and a retry of the same item is the same purchase', async () => {
    buyItem.mockResolvedValue({
      ok: false,
      message: 'You don’t have enough coins.',
      fieldErrors: [],
    });
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <BuyItemForm itemId={ITEM} csrf="csrf" label="Buy Crown for 900 coins" />
      </NextIntlClientProvider>,
    );
    const buy = screen.getByRole('button', { name: 'Buy Crown for 900 coins' });
    fireEvent.click(buy);
    await screen.findByRole('alert');
    fireEvent.click(buy);
    await waitFor(() => expect(buyItem).toHaveBeenCalledTimes(2));
    const first = buyItem.mock.calls[0]![1] as FormData;
    expect(first.get('itemId')).toBe(ITEM);
    expect(first.get('_csrf')).toBe('csrf');
    expect(keyOf(buyItem.mock.calls[0]!)).toBe(keyOf(buyItem.mock.calls[1]!));
  });
});

describe('the shop’s forms module', () => {
  it('imports nothing from Stripe, so the shop and inventory never load Stripe.js', () => {
    const source = readFileSync(
      join(import.meta.dirname, '../../src/components/virtual-goods/economy-forms.tsx'),
      'utf8',
    );
    expect(source).not.toMatch(/from '@stripe\//u);
    expect(source).not.toMatch(/lib\/client\/stripe/u);
  });
});
