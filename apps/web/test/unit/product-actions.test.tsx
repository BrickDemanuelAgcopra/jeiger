/**
 * TASK-144a (`HOME-3`, `HOME-8`) — the product page's action bar draws no
 * "Sign in" mark signed out, as the card's menu does since TASK-144.
 *
 * - Signed out, Like, Wishlist, Rate and Gift this (q1301, TASK-191) read their
 *   bare names, and a press still goes to sign-in with this page as `next`.
 * - Signed in, an `upgrade` entry still carries the plan's "Upgrade" mark.
 * - TASK-200 (PRD §12 q1254): Create Event is drawn for everyone. Signed out a
 *   child signs in to come back to this product's create flow; signed in, a
 *   child `can()` refused outright is disabled with its reason; `resume`
 *   creates nothing on arrival — it draws a one-press prompt, and only the
 *   press calls `createEventDraft` (a draft spends quota; a GET must not).
 */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CreateEventAction, ProductCardAvailability } from '@jeiger/ui';

import en from '../../messages/en.json';

const push = vi.fn();
const replace = vi.fn();

vi.mock('next/navigation', () => ({ useRouter: () => ({ push, replace }) }));
vi.mock('@/actions/product.actions', () => ({
  recordProductAction: vi.fn(),
  createEventDraft: vi.fn(),
  dateInvitees: vi.fn(),
}));

const { ProductActions } = await import('@/components/products/product-actions');
const { createEventDraft } = await import('@/actions/product.actions');

const PRODUCT = '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f';
const SIGN_IN = `/login?next=${encodeURIComponent(`/products/${PRODUCT}`)}`;
const UPGRADE: ProductCardAvailability = {
  like: 'upgrade',
  wishlist: 'upgrade',
  rate: 'upgrade',
  gift: 'upgrade',
  'create-meetup-event': 'upgrade',
  'create-date-event': 'upgrade',
};
const DATE_MODE = 'Turn on Date Mode to set up a date';

function renderBar(
  signedIn: boolean,
  extra: {
    giftUnavailable?: string;
    availability?: ProductCardAvailability;
    createUnavailable?: Partial<Record<CreateEventAction, string>>;
    resume?: CreateEventAction;
  } = {},
): void {
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <ProductActions
        csrf="token"
        signedIn={signedIn}
        productId={PRODUCT}
        productName="Lantern"
        availability={extra.availability ?? UPGRADE}
        share={{ url: 'https://jeiger.test/p', appUrl: 'jeiger://p' }}
        visitUrl={null}
        signInHref={SIGN_IN}
        {...(extra.giftUnavailable === undefined ? {} : { giftUnavailable: extra.giftUnavailable })}
        {...(extra.createUnavailable === undefined
          ? {}
          : { createUnavailable: extra.createUnavailable })}
        {...(extra.resume === undefined ? {} : { resume: extra.resume })}
      />
    </NextIntlClientProvider>,
  );
}

beforeEach(() => {
  push.mockReset();
  replace.mockReset();
  vi.mocked(createEventDraft).mockReset();
});

/** Open Create Event and wait for its two children. */
async function openCreateEvent(): Promise<void> {
  await userEvent.setup().click(screen.getByRole('button', { name: /^Create Event/u }));
  await screen.findAllByRole('menuitem', { name: /^(Create Meetup Event|Set Up a Date)/u });
}
afterEach(cleanup);

describe('the product page action bar (TASK-144a)', () => {
  it('signed out, draws Like, Wishlist, Rate and Gift this with no mark', () => {
    renderBar(false);
    for (const name of ['Like', 'Wishlist', 'Rate', 'Gift this']) {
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

  it('signed out, Gift this goes to sign-in, never to the checkout (q1301)', () => {
    renderBar(false);
    fireEvent.click(screen.getByRole('button', { name: 'Gift this' }));
    expect(push).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith(SIGN_IN);
  });

  it('signed in, an upgrade entry still carries the Upgrade mark', () => {
    renderBar(true);
    expect(screen.getByRole('button', { name: /^Like\s*Upgrade$/u })).toBeVisible();
    expect(push).not.toHaveBeenCalled();
  });

  // TASK-193 (PRD §12 q1302, q1304): only a known "cannot be paid" disables it.
  it('signed in, with no reason given, Gift this is drawn as before', () => {
    renderBar(true);
    const gift = screen.getByRole('button', { name: /^Gift this/u });
    expect(gift).not.toHaveAttribute('aria-disabled');
  });

  it('with a reason, Gift this is aria-disabled, described by it, and goes nowhere', () => {
    renderBar(true, { giftUnavailable: 'This shop isn’t set up for gifts yet' });
    const gift = screen.getByRole('button', { name: /^Gift this$/u });
    expect(gift).toHaveAttribute('aria-disabled', 'true');
    expect(gift).toHaveAccessibleDescription('This shop isn’t set up for gifts yet');

    fireEvent.click(gift);
    expect(push).not.toHaveBeenCalled();
  });
});

describe('Create Event for everyone (TASK-200, q1254)', () => {
  it('signed out, offers both children unmarked', async () => {
    renderBar(false);
    await openCreateEvent();
    for (const name of ['Create Meetup Event', 'Set Up a Date']) {
      const child = screen.getByRole('menuitem', { name });
      expect(child).toHaveTextContent(new RegExp(`^${name}$`, 'u'));
      expect(child).not.toHaveAttribute('aria-disabled');
    }
  });

  it('signed out, Set Up a Date signs in to come back to this product’s date flow', async () => {
    renderBar(false);
    await openCreateEvent();
    await userEvent.setup().click(screen.getByRole('menuitem', { name: 'Set Up a Date' }));
    expect(push).toHaveBeenCalledWith(
      `/login?next=${encodeURIComponent(`/products/${PRODUCT}?create=date`)}`,
    );
  });

  it('signed in, a child refused outright is disabled with its reason and goes nowhere', async () => {
    renderBar(true, {
      availability: { 'create-meetup-event': 'allow', 'create-date-event': 'hide' },
      createUnavailable: { 'create-date-event': DATE_MODE },
    });
    await openCreateEvent();
    const date = screen.getByRole('menuitem', { name: /^Set Up a Date/u });
    expect(date).toHaveAttribute('aria-disabled', 'true');
    expect(date).toHaveAccessibleName(new RegExp(DATE_MODE, 'u'));

    await userEvent.setup().click(date);
    expect(push).not.toHaveBeenCalled();
  });

  it('back from sign-in, asks first: no draft until the press, then exactly one', async () => {
    vi.mocked(createEventDraft).mockResolvedValue({
      ok: true,
      data: { id: 'draft-1' },
    } as Awaited<ReturnType<typeof createEventDraft>>);
    renderBar(true, {
      availability: { 'create-meetup-event': 'allow', 'create-date-event': 'hide' },
      resume: 'create-meetup-event',
    });

    // Arriving drops the parameter and creates nothing.
    expect(replace).toHaveBeenCalledWith(`/products/${PRODUCT}`);
    expect(screen.getByText('Create a Meetup Event for Lantern?')).toBeInTheDocument();
    expect(createEventDraft).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();

    await userEvent.setup().click(screen.getByRole('button', { name: 'Continue' }));
    expect(createEventDraft).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(push).toHaveBeenCalledWith('/events/new?draft=draft-1'));
    expect(screen.queryByText('Create a Meetup Event for Lantern?')).toBeNull();
  });

  it('back from sign-in to a refused child: the press says why, and creates nothing', async () => {
    renderBar(true, {
      availability: { 'create-meetup-event': 'allow', 'create-date-event': 'hide' },
      createUnavailable: { 'create-date-event': DATE_MODE },
      resume: 'create-date-event',
    });
    expect(screen.getByText('Set up a date with Lantern?')).toBeInTheDocument();

    await userEvent.setup().click(screen.getByRole('button', { name: 'Continue' }));
    expect(screen.getByText(DATE_MODE)).toBeInTheDocument();
    expect(createEventDraft).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });

  it('"Not now" puts the prompt away without creating anything', async () => {
    renderBar(true, {
      availability: { 'create-meetup-event': 'allow' },
      resume: 'create-meetup-event',
    });
    await userEvent.setup().click(screen.getByRole('button', { name: 'Not now' }));
    expect(screen.queryByText('Create a Meetup Event for Lantern?')).toBeNull();
    expect(createEventDraft).not.toHaveBeenCalled();
  });
});
