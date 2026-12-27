/**
 * TASK-182 · the phone's product screen: Like, Wishlist and Rate are the
 * viewer's own state (`HOME-3`, PRD §12 q1292).
 *
 * - The buttons start from the product view (`liked`, `wished`, `myRating`)
 *   and the like count is the server's people count.
 * - A press is optimistic, calls `PUT` to turn on and `DELETE` to take back,
 *   ticks a haptic, and is reverted when the write fails — with the notice
 *   saying why, not a success.
 * - Rate opens a rating sheet with the served scale, on the viewer's own stars,
 *   and saves through `PUT /products/:id/rating`; `?rate=1` opens it at once.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '@jeiger/ui-native';

jest.mock('react-native-worklets', () => require('react-native-worklets/src/mock'));
jest.mock('react-native-reanimated', () => require('react-native-reanimated/mock'));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
}));

const mockParams: Record<string, string> = {};
jest.mock('expo-router', () => ({
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() },
  useLocalSearchParams: () => mockParams,
  useFocusEffect: (effect: () => void | (() => void)) => {
    const React = jest.requireActual<typeof import('react')>('react');
    React.useEffect(() => effect(), [effect]);
  },
}));
jest.mock('expo-web-browser', () => ({ openBrowserAsync: jest.fn(async () => undefined) }));
const mockHaptics = { selectionAsync: jest.fn(async () => undefined) };
jest.mock('expo-haptics', () => ({
  selectionAsync: (...args: unknown[]) => mockHaptics.selectionAsync(...(args as [])),
}));
jest.mock('@/lib/use-analytics-view', () => ({ useAnalyticsView: () => undefined }));
// The screen reads every gate with one `canAll` (since TASK-200's q1254 refusals).
jest.mock('@/lib/can', () => ({ canAll: jest.fn(async () => ({})) }));

const mockDiscovery = { product: jest.fn(), business: jest.fn(), productSearch: jest.fn() };
jest.mock('@/lib/api/discovery', () => ({
  product: (...args: unknown[]) => mockDiscovery.product(...args),
  business: (...args: unknown[]) => mockDiscovery.business(...args),
  productSearch: (...args: unknown[]) => mockDiscovery.productSearch(...args),
}));
const mockFeed = {
  setProductLike: jest.fn(),
  setProductWishlist: jest.fn(),
  rateProduct: jest.fn(),
  recordProductAction: jest.fn(async (..._args: unknown[]) => undefined),
  createEventDraft: jest.fn(),
};
// TASK-304: what the page draws around the product; `task-304-product-page.test.tsx` asserts it.
jest.mock('@/lib/api/product-comments', () => ({
  productComments: jest.fn(async () => ({ total: 0 })),
}));
jest.mock('@/lib/api/ads', () => ({ reportAdClick: jest.fn() }));
jest.mock('@/lib/api/feed', () => ({
  FEED_DISABLED: 'disabled',
  masonryPage: jest.fn(async () => 'disabled'),
  setProductLike: (...args: unknown[]) => mockFeed.setProductLike(...args),
  setProductWishlist: (...args: unknown[]) => mockFeed.setProductWishlist(...args),
  rateProduct: (...args: unknown[]) => mockFeed.rateProduct(...args),
  recordProductAction: (...args: unknown[]) => mockFeed.recordProductAction(...args),
  createEventDraft: (...args: unknown[]) => mockFeed.createEventDraft(...args),
  // TASK-200's refusal reasons are a pure rule the screen calls on every read:
  // without it here the read throws and the screen draws its error state.
  cardCreateEventReasons:
    jest.requireActual<typeof import('@/lib/api/feed')>('@/lib/api/feed').cardCreateEventReasons,
}));

import { ApiError } from '@/lib/api/client';
import ProductScreen from '../app/products/[productId]';

const PRODUCT = '0b6c0000-0000-4000-8000-0000000000aa';

function view(overrides: Record<string, unknown> = {}) {
  return {
    id: PRODUCT,
    businessId: '0b6c0000-0000-4000-8000-0000000000bb',
    slug: 'lantern',
    name: 'Lantern',
    description: null,
    priceMinor: 1200,
    currency: 'USD',
    categoryId: null,
    tags: [],
    images: [],
    stockStatus: 'in_stock',
    url: null,
    featured: false,
    status: 'active',
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
    likeCount: 3,
    wishlistCount: 1,
    ratingScaleMax: 7,
    liked: true,
    wished: false,
    myRating: 4,
    ...overrides,
  };
}

async function draw(): Promise<void> {
  await render(
    <ThemeProvider>
      <ProductScreen />
    </ThemeProvider>,
  );
  await waitFor(() => expect(screen.getByTestId('product-like')).toBeOnTheScreen());
}

beforeEach(() => {
  jest.clearAllMocks();
  for (const key of Object.keys(mockParams)) delete mockParams[key];
  mockParams['productId'] = PRODUCT;
  mockDiscovery.product.mockResolvedValue(view());
  mockDiscovery.business.mockRejectedValue(new Error('not read here'));
  mockDiscovery.productSearch.mockResolvedValue({ items: [], hasMore: false });
});

/** Rate, Gift this, Create Event and Visit Site are in the meatball's sheet (TASK-304). */
const openMore = async (): Promise<void> => {
  await fireEvent.press(screen.getByTestId('product-more'));
};
/** The rest of the description, with the specifications, is behind its dropdown (TASK-304). */
const openDetails = async (): Promise<void> => {
  await fireEvent.press(screen.getByTestId('product-description-toggle'));
};

describe('the product screen’s Like and Wishlist (q1292)', () => {
  it('starts from the viewer’s own state and the people count', async () => {
    await draw();
    expect(screen.getByRole('button', { name: 'Liked' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Save to wishlist' })).toBeOnTheScreen();
    expect(screen.getByTestId('product-like-count')).toHaveTextContent('3');
  });

  it('un-likes with DELETE, ticks, and takes the server’s count', async () => {
    mockFeed.setProductLike.mockResolvedValue({ liked: false, likeCount: 2 });
    await draw();

    await fireEvent.press(screen.getByTestId('product-like'));

    expect(mockFeed.setProductLike).toHaveBeenCalledWith(PRODUCT, false);
    expect(mockHaptics.selectionAsync).toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.getByTestId('product-notice')).toHaveTextContent('Like removed.'),
    );
    expect(screen.getByTestId('product-like-count')).toHaveTextContent('2');
    expect(screen.getByRole('button', { name: 'Like' })).toBeOnTheScreen();
  });

  it('wishes with PUT and says so', async () => {
    mockFeed.setProductWishlist.mockResolvedValue({ wished: true, wishlistCount: 2 });
    await draw();

    await fireEvent.press(screen.getByTestId('product-wishlist'));

    expect(mockFeed.setProductWishlist).toHaveBeenCalledWith(PRODUCT, true);
    await waitFor(() =>
      expect(screen.getByTestId('product-notice')).toHaveTextContent('Saved to your wishlist.'),
    );
    expect(screen.getByRole('button', { name: 'In your wishlist' })).toBeOnTheScreen();
  });

  it('reverts a refused toggle and shows the refusal, not a success', async () => {
    mockFeed.setProductWishlist.mockRejectedValue(
      new ApiError(403, {
        code: 'forbidden',
        message: 'That collection is full.',
        fieldErrors: [],
      }),
    );
    await draw();

    await fireEvent.press(screen.getByTestId('product-wishlist'));

    await waitFor(() =>
      expect(screen.getByTestId('product-notice')).toHaveTextContent('That collection is full.'),
    );
    expect(screen.getByRole('button', { name: 'Save to wishlist' })).toBeOnTheScreen();
  });
});

describe('the product screen’s Rate (q1292)', () => {
  it('opens a sheet with the served scale, on the viewer’s own stars, and saves', async () => {
    mockFeed.rateProduct.mockResolvedValue({ myRating: 6 });
    await draw();

    await openMore();
    await fireEvent.press(screen.getByTestId('product-rate'));
    expect(screen.getByTestId('rating-sheet')).toBeOnTheScreen();
    expect(screen.getAllByRole('radio')).toHaveLength(7);
    expect(screen.getByRole('radio', { name: '4 stars' })).toBeChecked();

    await fireEvent.press(screen.getByTestId('rating-star-6'));
    await fireEvent.press(screen.getByTestId('rating-save'));

    expect(mockFeed.rateProduct).toHaveBeenCalledWith(PRODUCT, 6);
    await waitFor(() =>
      expect(screen.getByTestId('product-notice')).toHaveTextContent(
        'Thanks — your rating was saved.',
      ),
    );
    await openMore();
    expect(screen.getByRole('button', { name: 'Your rating: 6' })).toBeOnTheScreen();
  });

  it('opens the sheet at once when the feed’s Rate sent the person here', async () => {
    mockParams['rate'] = '1';
    await draw();
    await waitFor(() => expect(screen.getByTestId('rating-sheet')).toBeOnTheScreen());
  });
});

describe('the product screen’s Specifications (TASK-292)', () => {
  it('lists the answered fields in field order, a quantity with its unit', async () => {
    mockDiscovery.product.mockResolvedValue(
      view({
        productTypeId: '0b6c0000-0000-4000-8000-0000000000cc',
        specs: [
          { key: 'brand', label: 'Brand', input: 'text', value: '555', valueLabels: [] },
          {
            key: 'net_weight',
            label: 'Net weight',
            input: 'quantity',
            value: { amount: 155, unit: 'g' },
            valueLabels: [],
          },
          {
            key: 'claims',
            label: 'Dietary claims',
            input: 'multi_select',
            value: ['halal'],
            valueLabels: ['Halal'],
          },
        ],
      }),
    );
    await draw();
    expect(screen.queryByText('Specifications')).toBeNull();
    await openDetails();
    expect(screen.getByText('Specifications')).toBeOnTheScreen();
    expect(screen.getByTestId('product-spec-brand')).toHaveTextContent('Brand555');
    expect(screen.getByTestId('product-spec-net_weight')).toHaveTextContent('Net weight155 g');
    expect(screen.getByTestId('product-spec-claims')).toHaveTextContent('Dietary claimsHalal');
  });

  it('draws no block for a product with no specifications', async () => {
    await draw();
    expect(screen.queryByTestId('product-specifications')).toBeNull();
  });
});

describe('the product screen’s unit price (TASK-293)', () => {
  it('shows the sardines’ price per 100 g under the price', async () => {
    mockDiscovery.product.mockResolvedValue(
      view({
        priceMinor: 3750,
        currency: 'PHP',
        unitPricing: { measure: { value: 155, unit: 'g' }, base: { value: 100, unit: 'g' } },
      }),
    );
    await draw();
    expect(screen.getByTestId('product-unit-price')).toHaveTextContent(/24\.19 \/ 100 g$/u);
  });

  it('shows a kilo price without the 1', async () => {
    mockDiscovery.product.mockResolvedValue(
      view({
        priceMinor: 12_000,
        currency: 'PHP',
        unitPricing: { measure: { value: 1, unit: 'kg' }, base: { value: 1, unit: 'kg' } },
      }),
    );
    await draw();
    expect(screen.getByTestId('product-unit-price')).toHaveTextContent(/120\.00 \/ kg$/u);
  });

  it('shows none for a product that states none', async () => {
    await draw();
    expect(screen.queryByTestId('product-unit-price')).toBeNull();
  });
});

describe('the product screen of a service (TASK-296)', () => {
  const haircut = {
    durationMinutes: 45,
    durationMaxMinutes: null,
    priceType: 'starts_at',
    priceMaxMinor: null,
  };

  it('shows "45 min · from ₱250", the booking words, and Book to the listing’s appointments', async () => {
    const { router } = jest.requireMock<{ router: { push: jest.Mock } }>('expo-router');
    mockDiscovery.product.mockResolvedValue(
      view({
        priceMinor: 25_000,
        currency: 'PHP',
        stockStatus: 'in_stock',
        serviceTerms: haircut,
        booking: { takesAppointments: true, businessSlug: 'joes-barbers' },
      }),
    );
    await draw();
    expect(screen.getByTestId('product-service-terms')).toHaveTextContent(/^45 min · from .*250$/u);
    expect(screen.getByText('Open')).toBeOnTheScreen();
    expect(screen.queryByText('In stock')).toBeNull();
    fireEvent.press(screen.getByTestId('product-book'));
    expect(router.push).toHaveBeenCalledWith('/biz/joes-barbers/book');
  });

  it('draws no Book when the listing takes no appointments, and none for goods', async () => {
    mockDiscovery.product.mockResolvedValue(
      view({
        serviceTerms: haircut,
        booking: { takesAppointments: false, businessSlug: 'joes-barbers' },
      }),
    );
    await draw();
    expect(screen.queryByTestId('product-book')).toBeNull();
  });

  it('keeps the plain price and no Book for goods', async () => {
    await draw();
    expect(screen.getByTestId('product-price')).toBeOnTheScreen();
    expect(screen.queryByTestId('product-service-terms')).toBeNull();
    expect(screen.queryByTestId('product-book')).toBeNull();
  });
});

/** TASK-294: a dress in Navy and Black × M and L. */
const axes = [
  {
    name: 'Color Family',
    options: [
      { value: 'Navy', imageId: null },
      { value: 'Black', imageId: null },
    ],
  },
  {
    name: 'Size',
    options: [
      { value: 'M', imageId: null },
      { value: 'L', imageId: null },
    ],
  },
];
const variant = (id: string, options: string[], priceMinor: number, stockStatus: string) => ({
  id: `0b6c0000-0000-4000-8000-00000000${id}`,
  options,
  sku: null,
  priceMinor,
  stockStatus,
  imageId: null,
});
const dressVariants = [
  variant('0001', ['Navy', 'M'], 100_000, 'out_of_stock'),
  variant('0002', ['Navy', 'L'], 110_000, 'in_stock'),
  variant('0003', ['Black', 'M'], 120_000, 'in_stock'),
  variant('0004', ['Black', 'L'], 130_000, 'discontinued'),
];
describe('the product screen’s variants (TASK-294)', () => {
  const dress = (variants = dressVariants) =>
    view({ priceMinor: 100_000, variantAxes: axes, variants });

  it('opens on the first combination that can be bought, at its own price', async () => {
    mockDiscovery.product.mockResolvedValue(dress());
    await draw();
    expect(screen.getByTestId('product-variants')).toBeOnTheScreen();
    expect(screen.getByText('Color Family: Navy')).toBeOnTheScreen();
    expect(screen.getByText('Size: L')).toBeOnTheScreen();
    expect(screen.getByText(/1,100\.00/u)).toBeOnTheScreen();
  });

  it('moves to a combination that can be bought when a press lands on a sold-out one', async () => {
    mockDiscovery.product.mockResolvedValue(dress());
    await draw();
    // Black / L is discontinued, so Black lands on Black / M.
    await fireEvent.press(screen.getByTestId('variant-option-0-Black'));
    expect(screen.getByText('Size: M')).toBeOnTheScreen();
    expect(screen.getByText(/1,200\.00/u)).toBeOnTheScreen();
  });

  it('wishes the chosen combination', async () => {
    mockDiscovery.product.mockResolvedValue(dress());
    mockFeed.setProductWishlist.mockResolvedValue({ wished: true, wishlistCount: 1 });
    await draw();
    await fireEvent.press(screen.getByTestId('product-wishlist'));
    expect(mockFeed.setProductWishlist).toHaveBeenCalledWith(
      PRODUCT,
      true,
      '0b6c0000-0000-4000-8000-000000000002',
    );
  });

  it('says "from" when nothing can be bought', async () => {
    mockDiscovery.product.mockResolvedValue(
      dress([
        variant('0001', ['Navy', 'M'], 100_000, 'out_of_stock'),
        variant('0002', ['Navy', 'L'], 110_000, 'out_of_stock'),
      ]),
    );
    await draw();
    expect(screen.getByText(/^from /u)).toBeOnTheScreen();
    expect(screen.getByText('No option is available right now.')).toBeOnTheScreen();
  });
});

describe('the product screen’s Permits line (TASK-295)', () => {
  it('lists each permit as its kind and number, never a proof', async () => {
    mockDiscovery.product.mockResolvedValue(
      view({
        permits: [
          {
            kind: 'fda_cpr',
            label: 'FDA CPR',
            number: 'FR-123456',
            issuer: 'Food and Drug Administration',
          },
        ],
      }),
    );
    await draw();
    await openDetails();
    expect(screen.getByTestId('product-specifications')).toBeOnTheScreen();
    expect(screen.getByTestId('product-permits')).toHaveTextContent('PermitsFDA CPR · FR-123456');
  });

  it('draws no Permits line when the read carries none', async () => {
    await draw();
    expect(screen.queryByTestId('product-permits')).toBeNull();
  });
});
