/**
 * `BIZ-5`'s Reserve and Join Waitlist buttons, now that there is somewhere for
 * them to go (P81b · `RST-1`).
 *
 * `resolveBusinessActions` decides **whether** they render — the `reservations`
 * and `waitlist` taxonomy attributes, with the restaurant's own switch as a
 * second gate the page asks (PRD §12 q542) — and that is tested in
 * `@jeiger/contracts`. What is tested here is the half that was missing until
 * this task: before P81b both fell through to a "not available yet" toast, and
 * a button that opens nothing is the thing the action table's comment says is
 * worse than no button at all.
 *
 * So this renders the row and reads the links. A source grep would pass on a
 * template literal nobody ever reached.
 */

import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import {
  BUSINESS_ACTIONS,
  type BusinessAction,
  type BusinessActionOutcome,
} from '@jeiger/contracts';

import messages from '../../messages/en.json';

// The row mounts `MessageDialog` unconditionally, which asks for the router.
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock('@/actions/collection.actions', () => ({ addCollectionItem: vi.fn() }));

const { BusinessActions } = await import('@/components/business/business-actions');

const BUSINESS = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';
const SLUG = 'the-old-hall';

/** Everything hidden but the actions a case is about. */
function outcomes(
  shown: Partial<Record<BusinessAction, BusinessActionOutcome>>,
): Readonly<Record<BusinessAction, BusinessActionOutcome>> {
  return Object.fromEntries(
    BUSINESS_ACTIONS.map((action) => [action, shown[action] ?? 'hide']),
  ) as Record<BusinessAction, BusinessActionOutcome>;
}

function draw(shown: Partial<Record<BusinessAction, BusinessActionOutcome>>): void {
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <BusinessActions
        csrf="csrf-token"
        businessId={BUSINESS}
        businessSlug={SLUG}
        businessName="The Old Hall"
        outcomes={outcomes(shown)}
        shareUrl={`https://jeiger.test/biz/${SLUG}`}
        returnTo={`/biz/${SLUG}`}
        saved={false}
      />
    </NextIntlClientProvider>,
  );
}

describe('Reserve', () => {
  it('links to the restaurant’s Reserve page', () => {
    draw({ reserve: 'allow' });
    expect(screen.getByRole('link', { name: /reserve/iu })).toHaveAttribute(
      'href',
      `/biz/${SLUG}/reserve`,
    );
  });

  it('sends a signed-out visitor to sign in and back', () => {
    // `signin` is not a denial: the capability exists and there is simply no
    // account yet, so the button stays and carries a return path.
    draw({ reserve: 'signin' });
    expect(screen.getByRole('link', { name: /reserve/iu })).toHaveAttribute(
      'href',
      `/login?next=${encodeURIComponent(`/biz/${SLUG}`)}`,
    );
  });

  it('is absent when the listing does not declare the attribute', () => {
    draw({});
    expect(screen.queryByRole('link', { name: /reserve/iu })).toBeNull();
    expect(screen.queryByRole('button', { name: /reserve/iu })).toBeNull();
  });
});

describe('Join waitlist', () => {
  it('links to the restaurant’s Join Waitlist page', () => {
    draw({ join_waitlist: 'allow' });
    expect(screen.getByRole('link', { name: /join waitlist/iu })).toHaveAttribute(
      'href',
      `/biz/${SLUG}/waitlist`,
    );
  });

  it('is absent when the listing does not declare the attribute', () => {
    draw({});
    expect(screen.queryByRole('link', { name: /join waitlist/iu })).toBeNull();
  });
});

describe('Request a quote and Book (TASK-094c)', () => {
  it('link to the business’s Request a Quote and Book pages', () => {
    draw({ request_quote: 'allow', book: 'allow' });
    expect(screen.getByRole('link', { name: /request a quote/iu })).toHaveAttribute(
      'href',
      `/biz/${SLUG}/quote`,
    );
    expect(screen.getByRole('link', { name: /^book$/iu })).toHaveAttribute(
      'href',
      `/biz/${SLUG}/book`,
    );
  });

  it('are absent when the listing does not declare the attribute (PRD §12 q530)', () => {
    draw({});
    expect(screen.queryByRole('link', { name: /request a quote/iu })).toBeNull();
    expect(screen.queryByRole('link', { name: /^book$/iu })).toBeNull();
  });
});

describe('Order (P98c)', () => {
  it('links to the Menu tab’s Order panel, where each ordering link is its own button', () => {
    /*
     * Until P98c Order was drawn as a button whose toast said JEIGER could not
     * do it yet; wiring it was to be a deliberate edit here, and this is it. It
     * is keyed on the restaurant's ordering links now (PRD §12 q887), and the
     * referral is recorded on the panel, once the guest has chosen a mode.
     */
    draw({ order: 'allow' });
    expect(screen.getByRole('link', { name: /^order$/iu })).toHaveAttribute(
      'href',
      `/biz/${SLUG}/menu#order`,
    );
    expect(screen.queryByRole('button', { name: /^order$/iu })).toBeNull();
  });
});
