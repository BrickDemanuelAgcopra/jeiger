/**
 * TASK-304 · the product page laid out as a Pinterest Pin (owner, 2026-12-26):
 * the photograph, the icon row, a short description with the rest behind a
 * dropdown, and related products and businesses below.
 */

import { Share } from 'react-native';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '@jeiger/ui-native';

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('expo-router', () => ({
  router: { push: jest.fn() },
  useLocalSearchParams: () => ({ productId: 'p-1' }),
  useFocusEffect: (effect: () => void | (() => void)) => {
    const React = jest.requireActual<typeof import('react')>('react');
    React.useEffect(() => effect(), [effect]);
  },
}));
jest.mock('expo-web-browser', () => ({ openBrowserAsync: jest.fn(async () => undefined) }));
jest.mock('expo-haptics', () => ({ selectionAsync: jest.fn(async () => undefined) }));
jest.mock('@/lib/use-analytics-view', () => ({ useAnalyticsView: () => undefined }));
jest.mock('@/lib/can', () => ({ canAll: jest.fn(async () => ({})) }));
jest.mock('@/lib/api/ads', () => ({ reportAdClick: jest.fn() }));
jest.mock('@/lib/api/media', () => ({ mediaItem: jest.fn() }));
jest.mock('@/lib/api/discovery', () => ({
  product: jest.fn(),
  business: jest.fn(),
  productSearch: jest.fn(),
}));
jest.mock('@/lib/api/product-comments', () => ({ productComments: jest.fn() }));
jest.mock('@/lib/api/feed', () => ({
  ...jest.requireActual<typeof import('@/lib/api/feed')>('@/lib/api/feed'),
  masonryPage: jest.fn(),
  recordProductAction: jest.fn(async () => undefined),
}));

import { router } from 'expo-router';
import { fillsFrame } from '@/components/products/PhotoHero';
import { business, product, productSearch } from '@/lib/api/discovery';
import { masonryPage, recordProductAction } from '@/lib/api/feed';
import { mediaItem } from '@/lib/api/media';
import { productComments } from '@/lib/api/product-comments';
import ProductScreen from '../app/products/[productId]';

const LONG = `${'A faded indigo chore coat with worn brass buttons. '.repeat(4)}Made in 1974.`;

const media = (id: string) => ({
  id,
  sensitive: false,
  variants: {
    thumb: { url: `https://cdn.test/${id}/thumb.webp`, width: 320, height: 400 },
    large: { url: `https://cdn.test/${id}/large.webp`, width: 1856, height: 2320 },
  },
});

const card = (id: string, shop: string) => ({
  productId: id,
  name: `Product ${id}`,
  priceMinor: 1000,
  currency: 'USD',
  businessId: shop,
  businessName: `Shop ${shop}`,
  businessSlug: `shop-${shop}`,
  image: { aspect: 1.2, variants: [{ url: `https://cdn.test/${id}.webp`, width: 640 }] },
  share: { url: `https://jeiger.com/products/${id}` },
  visitUrl: null,
  featured: false,
  sponsored: false,
});
const ladder = { sm: 2, md: 3, lg: 4, xl: 5, colMinPx: 220, gapPx: 16 };

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(product).mockResolvedValue({
    id: 'p-1',
    businessId: 'b-1',
    name: 'Denim chore coat',
    description: LONG,
    priceMinor: 12_000,
    currency: 'USD',
    categoryId: 'c-1',
    tags: ['denim'],
    images: ['m-1', 'm-2'],
    stockStatus: 'in_stock',
    url: null,
    featured: false,
    likeCount: 0,
  } as never);
  jest.mocked(business).mockResolvedValue({
    slug: 'second-reel',
    name: 'Second Reel Vintage',
    website: null,
    logoMediaId: null,
  } as never);
  jest.mocked(productSearch).mockResolvedValue({ items: [], hasMore: false } as never);
  jest.mocked(mediaItem).mockImplementation(async (id) => media(id) as never);
  jest.mocked(productComments).mockResolvedValue({ total: 0, open: false, items: [] } as never);
  // Its own category answers the product itself and one more; the whole feed, a third.
  jest.mocked(masonryPage).mockImplementation(
    async (request) =>
      ({
        items:
          request?.categoryId === 'c-1'
            ? [card('p-1', 'b-1'), card('p-2', 'b-2')]
            : [card('p-2', 'b-2'), card('p-3', 'b-3')],
        columns: ladder,
        hasMore: false,
        nextCursor: null,
      }) as never,
  );
});

async function draw(): Promise<void> {
  await render(
    <ThemeProvider>
      <ProductScreen />
    </ThemeProvider>,
  );
  await waitFor(() => expect(screen.getByTestId('product-photo-0')).toBeOnTheScreen());
}

describe('the product page (TASK-304)', () => {
  it('draws every photograph the product has', async () => {
    await draw();
    expect(mediaItem).toHaveBeenCalledWith('m-1');
    expect(screen.getByTestId('product-photo-1')).toBeOnTheScreen();
  });

  it('says so when there is no photograph, rather than leaving a hole', async () => {
    jest.mocked(mediaItem).mockRejectedValue(new Error('gone'));
    await render(
      <ThemeProvider>
        <ProductScreen />
      </ThemeProvider>,
    );
    await waitFor(() => expect(screen.getByTestId('product-hero-empty')).toBeOnTheScreen());
  });

  it('puts Like, Comment, Share and the meatball under it', async () => {
    await draw();
    for (const name of ['Like', 'Comments', 'Share', 'More actions']) {
      expect(screen.getByRole('button', { name })).toBeOnTheScreen();
    }
  });

  it('shows two lines of the description until its dropdown is opened', async () => {
    await draw();
    expect(screen.getByTestId('product-description').props.numberOfLines).toBe(2);
    expect(screen.queryByTestId('product-tags')).toBeNull();
    await fireEvent.press(screen.getByTestId('product-description-toggle'));
    expect(screen.getByTestId('product-description').props.numberOfLines).toBeUndefined();
    expect(screen.getByTestId('product-tags')).toBeOnTheScreen();
  });

  it('opens the phone’s share sheet, and counts it', async () => {
    const sheet = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' });
    await draw();
    await fireEvent.press(screen.getByTestId('product-share'));
    await waitFor(() => expect(recordProductAction).toHaveBeenCalledWith('p-1', { type: 'share' }));
    expect(sheet.mock.calls[0]?.[0]).toMatchObject({
      message: expect.stringContaining('/products/p-1'),
    });
    sheet.mockRestore();
  });

  it('counts no share the person backed out of', async () => {
    const sheet = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'dismissedAction' });
    await draw();
    await fireEvent.press(screen.getByTestId('product-share'));
    expect(recordProductAction).not.toHaveBeenCalled();
    sheet.mockRestore();
  });

  it('says comments are not open while the flag is off', async () => {
    await draw();
    await fireEvent.press(screen.getByTestId('product-comment'));
    await waitFor(() => expect(screen.getByTestId('product-comments-closed')).toBeOnTheScreen());
  });

  it('shows related products and businesses, and never the product itself', async () => {
    await draw();
    await waitFor(() => expect(screen.getByText('Product p-2')).toBeOnTheScreen());
    expect(screen.queryByText('Product p-1')).toBeNull();
    await fireEvent.press(screen.getByTestId('related-business-shop-b-2'));
    expect(router.push).toHaveBeenCalledWith({
      pathname: '/biz/[slug]',
      params: { slug: 'shop-b-2' },
    });
  });
});

describe('fillsFrame', () => {
  const frame = 1.7; // three quarters of a phone's height over its width
  it('crops a portrait photograph and fits a landscape one', () => {
    expect(fillsFrame(1.25, frame)).toBe(true);
    expect(fillsFrame(1, frame)).toBe(true);
    expect(fillsFrame(0.66, frame)).toBe(false);
  });
});
