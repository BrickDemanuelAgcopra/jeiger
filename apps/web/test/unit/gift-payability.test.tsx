/**
 * TASK-193 · `HOME-3` · PRD §12 q1302, q1304 — the masonry card's Gift this,
 * from the page's `payableBusinessIds` to what the menu draws.
 *
 * q1304's rule (prod operator, 2026-10-25): an ABSENT set means unknown, and
 * unknown behaves exactly as before — Gift this enabled, the checkout answering
 * 409 `business_not_payable` in its own words. Only a PRESENT set that omits a
 * shop draws the disabled state. Otherwise switching `gift_payable_shops` off
 * would undo q1300's "Gift this live for everyone".
 */

import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { unpayableBusinessIds, type MasonryPage } from '@jeiger/contracts';

import messages from '../../messages/en.json';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock('@/actions/product.actions', () => ({
  createEventDraft: vi.fn(),
  dateInvitees: vi.fn(async () => []),
  recordProductAction: vi.fn(),
}));

const { MasonryFeed } = await import('@/components/feed/masonry-feed');

const SHOP = '1b4e28ba-2fa1-41d2-883f-0016d3cca427';
const OTHER_SHOP = '2c5f39cb-3fb2-42e3-994f-0127d4ddb538';
const UNAVAILABLE = 'This shop isn’t set up for gifts yet';

const card = {
  productId: '6ec0bd7f-11c0-43da-975e-2a8ad9ebae0b',
  productSlug: 'croissant',
  name: 'Croissant',
  priceMinor: 250,
  currency: 'GBP',
  stockStatus: 'in_stock',
  businessId: SHOP,
  businessName: 'Corner Bakery',
  businessSlug: 'corner-bakery',
  image: {
    mediaId: '9b2f6c1e-1d2a-4c3b-8e4f-5a6b7c8d9e0f',
    aspect: 1,
    variants: [{ name: 'card', url: 'https://cdn.jeiger.test/c.webp', width: 400, height: 400 }],
  },
  share: { url: 'https://jeiger.test/p', appUrl: 'jeiger://p' },
  visitUrl: null,
  featured: false,
  sponsored: false,
} as const;

/** The feed for a page whose `payableBusinessIds` is `payable` (undefined = absent). */
function feedFor(payable: readonly string[] | undefined): void {
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe(): void {}
      disconnect(): void {}
    },
  );
  const page = {
    items: [card],
    ...(payable === undefined ? {} : { payableBusinessIds: [...payable] }),
  } as unknown as Pick<MasonryPage, 'items' | 'payableBusinessIds'>;
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <MasonryFeed
        csrf="token"
        signedIn
        initialItems={page.items}
        initialCursor={null}
        initialHasMore={false}
        columns={{ sm: 1, md: 2, lg: 3, xl: 4, colMinPx: 200, gapPx: 16 }}
        availability={{ gift: 'allow' }}
        initialUnpayable={unpayableBusinessIds(page)}
      />
    </NextIntlClientProvider>,
  );
}

async function giftEntry(): Promise<HTMLElement> {
  await userEvent
    .setup()
    .click(screen.getByRole('button', { name: /more actions for croissant/iu }));
  return screen.getByRole('menuitem', { name: /^Gift this/u });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Gift this and the page’s payable shops (q1302, q1304)', () => {
  it('absent: enabled, exactly as before the field existed', async () => {
    feedFor(undefined);
    const entry = await giftEntry();

    expect(entry).not.toHaveAttribute('aria-disabled');
    expect(entry).toHaveAccessibleName('Gift this');
    expect(screen.queryByText(UNAVAILABLE)).toBeNull();
  });

  it('present and listing the shop: enabled', async () => {
    feedFor([OTHER_SHOP, SHOP]);
    const entry = await giftEntry();

    expect(entry).not.toHaveAttribute('aria-disabled');
    expect(entry).toHaveAccessibleName('Gift this');
  });

  it('present and leaving the shop out: aria-disabled, with the sentence', async () => {
    feedFor([OTHER_SHOP]);
    const entry = await giftEntry();

    expect(entry).toHaveAttribute('aria-disabled', 'true');
    expect(entry).toHaveAccessibleName(/^Gift this\s*This shop isn’t set up for gifts yet$/u);
  });

  it('present and empty: nobody payable, so disabled too', async () => {
    feedFor([]);
    const entry = await giftEntry();

    expect(entry).toHaveAttribute('aria-disabled', 'true');
  });
});
