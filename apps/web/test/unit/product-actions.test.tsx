/**
 * TASK-144a (`HOME-3`, `HOME-8`) — the product page's action bar draws no
 * "Sign in" mark signed out, as the card's menu does since TASK-144.
 *
 * - Signed out, Like, Wishlist and Rate read their bare names, and a press
 *   still goes to sign-in with this page as `next`.
 * - Signed in, an `upgrade` entry still carries the plan's "Upgrade" mark.
 */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ProductCardAvailability } from '@jeiger/ui';

import en from '../../messages/en.json';

const push = vi.fn();

vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
vi.mock('@/actions/product.actions', () => ({
  recordProductAction: vi.fn(),
  createEventDraft: vi.fn(),
  dateInvitees: vi.fn(),
}));

const { ProductActions } = await import('@/components/products/product-actions');

const PRODUCT = '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f';
const SIGN_IN = `/login?next=${encodeURIComponent(`/products/${PRODUCT}`)}`;
const UPGRADE: ProductCardAvailability = {
  like: 'upgrade',
  wishlist: 'upgrade',
  rate: 'upgrade',
  gift: 'hide',
  'create-meetup-event': 'hide',
  'create-date-event': 'hide',
};

function renderBar(signedIn: boolean): void {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <ProductActions
        csrf="token"
        signedIn={signedIn}
        productId={PRODUCT}
        productName="Lantern"
        availability={UPGRADE}
        share={{ url: 'https://jeiger.test/p', appUrl: 'jeiger://p' }}
        visitUrl={null}
        signInHref={SIGN_IN}
      />
    </NextIntlClientProvider>,
  );
}

beforeEach(() => push.mockReset());
afterEach(cleanup);

describe('the product page action bar (TASK-144a)', () => {
  it('signed out, draws Like, Wishlist and Rate with no mark', () => {
    renderBar(false);
    for (const name of ['Like', 'Wishlist', 'Rate']) {
      const button = screen.getByRole('button', { name });
      expect(button).toHaveTextContent(new RegExp(`^${name}$`, 'u'));
    }
    expect(screen.queryByText('Sign in')).toBeNull();
  });

  it('signed out, a press still goes to sign-in with this page as next', () => {
    renderBar(false);
    fireEvent.click(screen.getByRole('button', { name: 'Like' }));
    expect(push).toHaveBeenCalledWith(SIGN_IN);
  });

  it('signed in, an upgrade entry still carries the Upgrade mark', () => {
    renderBar(true);
    expect(screen.getByRole('button', { name: /^Like\s*Upgrade$/u })).toBeVisible();
    expect(push).not.toHaveBeenCalled();
  });
});
