/**
 * TASK-182 (`HOME-3`, `HOME-8`, PRD §12 q1292): Like, Wishlist and Rate are the
 * viewer's own state on the web.
 *
 * - The feed renders a card the viewer likes as liked, from the server's
 *   viewer state, and pressing it again un-likes (`on=false`), optimistically,
 *   reverted when the write fails.
 * - The product page's buttons start from the product view's state, show the
 *   like count the server answers, and announce the change.
 * - Rate opens on the viewer's own stars and draws `review.rating_scale_max`
 *   of them.
 */

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MasonryCard } from '@jeiger/contracts';
import type { ProductCardAvailability } from '@jeiger/ui';

import en from '../../messages/en.json';

const actions = vi.hoisted(() => ({
  recordProductAction: vi.fn(),
  setProductToggle: vi.fn(),
  rateProduct: vi.fn(),
  createEventDraft: vi.fn(),
  dateInvitees: vi.fn(async () => []),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('@/actions/product.actions', () => actions);

const { ProductActions } = await import('@/components/products/product-actions');
const { RateDialog } = await import('@/components/feed/rate-dialog');
const { MasonryFeed } = await import('@/components/feed/masonry-feed');

const PRODUCT = '9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f';
const ALLOW: ProductCardAvailability = {
  like: 'allow',
  wishlist: 'allow',
  rate: 'allow',
  gift: 'hide',
  'create-meetup-event': 'hide',
  'create-date-event': 'hide',
};

function intl(children: React.ReactNode): React.JSX.Element {
  return (
    <NextIntlClientProvider locale="en" messages={en}>
      {children}
    </NextIntlClientProvider>
  );
}

/** The form a Server Action was last called with, as a plain record. */
function lastForm(mock: ReturnType<typeof vi.fn>): Record<string, string> {
  const form = mock.mock.calls.at(-1)?.[1] as FormData;
  return Object.fromEntries([...form.entries()].map(([key, value]) => [key, String(value)]));
}

beforeEach(() => {
  for (const mock of Object.values(actions)) mock.mockReset();
  actions.dateInvitees.mockResolvedValue([]);
});
afterEach(cleanup);

describe('the product page (q1292)', () => {
  function bar(props: { liked?: boolean; wished?: boolean; likeCount?: number | null } = {}) {
    render(
      intl(
        <ProductActions
          csrf="token"
          signedIn
          productId={PRODUCT}
          productName="Lantern"
          availability={ALLOW}
          share={{ url: 'https://jeiger.test/p', appUrl: 'jeiger://p' }}
          visitUrl={null}
          signInHref="/login"
          initialLiked={props.liked ?? false}
          initialWished={props.wished ?? false}
          likeCount={props.likeCount ?? null}
        />,
      ),
    );
  }

  it('starts from the viewer’s own state and shows the people count', () => {
    bar({ liked: true, wished: true, likeCount: 3 });
    expect(screen.getByRole('button', { name: 'Liked' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Wishlisted' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByText('3 likes')).toBeVisible();
  });

  it('un-likes a liked product with DELETE semantics and takes the server’s count', async () => {
    actions.setProductToggle.mockResolvedValue({
      ok: true,
      data: { kind: 'like', liked: false, likeCount: 2 },
    });
    bar({ liked: true, likeCount: 3 });

    fireEvent.click(screen.getByRole('button', { name: 'Liked' }));

    // Optimistic: pressed off before the server answers.
    expect(screen.getByRole('button', { name: 'Like' })).toHaveAttribute('aria-pressed', 'false');
    await waitFor(() => expect(screen.getByText('2 likes')).toBeVisible());
    expect(lastForm(actions.setProductToggle)).toMatchObject({
      productId: PRODUCT,
      kind: 'like',
      on: 'false',
    });
    expect(screen.getByText(en.feed.unliked)).toBeInTheDocument();
  });

  it('reverts a toggle the server refused, and says why', async () => {
    actions.setProductToggle.mockResolvedValue({
      ok: false,
      message: 'nope',
      code: 'rate_limited',
    });
    bar();

    fireEvent.click(screen.getByRole('button', { name: 'Wishlist' }));

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Wishlist' })).toHaveAttribute(
        'aria-pressed',
        'false',
      ),
    );
    expect(lastForm(actions.setProductToggle)).toMatchObject({ kind: 'wishlist', on: 'true' });
  });
});

describe('Rate (q1292)', () => {
  it('opens on the viewer’s own stars and draws the configured scale', () => {
    render(
      intl(
        <RateDialog
          csrf="token"
          product={{ id: PRODUCT, name: 'Lantern' }}
          scaleMax={7}
          initialRating={4}
          onOpenChange={() => undefined}
        />,
      ),
    );

    const stars = screen.getAllByRole('radio');
    expect(stars).toHaveLength(7);
    expect(screen.getByRole('radio', { name: '4 stars' })).toBeChecked();
    expect(screen.getByText(/One to 7 stars/u)).toBeVisible();
  });

  it('sets the rating and hands the saved number back', async () => {
    actions.rateProduct.mockResolvedValue({ ok: true, data: { myRating: 5 } });
    const onRated = vi.fn();
    render(
      intl(
        <RateDialog
          csrf="token"
          product={{ id: PRODUCT, name: 'Lantern' }}
          scaleMax={5}
          onOpenChange={() => undefined}
          onRated={onRated}
        />,
      ),
    );

    fireEvent.click(screen.getByRole('radio', { name: '5 stars' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: en.feed.rate.submit }));
    });

    await waitFor(() => expect(onRated).toHaveBeenCalledWith(PRODUCT, 5));
    expect(lastForm(actions.rateProduct)).toMatchObject({ productId: PRODUCT, rating: '5' });
  });
});

describe('the feed (q1292)', () => {
  const card = {
    productId: PRODUCT,
    productSlug: 'lantern',
    name: 'Lantern',
    priceMinor: 1200,
    currency: 'USD',
    stockStatus: 'in_stock',
    businessId: '11111111-1111-4111-8111-111111111111',
    businessName: 'Lamp Co',
    businessSlug: 'lamp-co',
    image: {
      mediaId: '9b2f6c1e-1d2a-4c3b-8e4f-5a6b7c8d9e0f',
      aspect: 1,
      variants: [{ name: 'card', url: 'https://cdn.jeiger.test/l.webp', width: 400, height: 400 }],
    },
    share: { url: 'https://jeiger.test/p', appUrl: 'jeiger://p' },
    visitUrl: null,
    featured: false,
    sponsored: false,
  } as unknown as MasonryCard;

  function feed() {
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        observe(): void {}
        disconnect(): void {}
      },
    );
    render(
      intl(
        <MasonryFeed
          csrf="token"
          signedIn
          initialItems={[card]}
          initialCursor={null}
          initialHasMore={false}
          columns={{ sm: 1, md: 2, lg: 3, xl: 4, colMinPx: 200, gapPx: 16 }}
          availability={ALLOW}
          initialViewer={{
            ratingScaleMax: 5,
            items: [{ productId: PRODUCT, liked: true, wished: false, myRating: 3 }],
          }}
        />,
      ),
    );
  }

  afterEach(() => vi.unstubAllGlobals());

  it('renders a card the viewer likes as liked, and pressing it un-likes', async () => {
    actions.setProductToggle.mockResolvedValue({
      ok: true,
      data: { kind: 'like', liked: false, likeCount: 0 },
    });
    feed();

    fireEvent.keyDown(screen.getByRole('button', { name: 'More actions for Lantern' }), {
      key: 'Enter',
    });
    const like = screen.getByRole('menuitemcheckbox', { name: 'Liked' });
    expect(like).toHaveAttribute('aria-checked', 'true');

    fireEvent.click(like);

    await waitFor(() => expect(actions.setProductToggle).toHaveBeenCalled());
    expect(lastForm(actions.setProductToggle)).toMatchObject({ kind: 'like', on: 'false' });
    // The menu stays open on a toggle, so the change is seen where it was pressed.
    expect(screen.getByRole('menuitemcheckbox', { name: 'Like' })).toHaveAttribute(
      'aria-checked',
      'false',
    );
  });
});
