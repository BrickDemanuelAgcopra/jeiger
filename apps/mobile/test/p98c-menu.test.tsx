/**
 * The guest's menu and Order button on the phone (TASK-098c, `RST-3`).
 *
 * What the phone decides: how a price reads in its menu's currency, which
 * marks a dish carries (a retired one is dropped, q885), that a covered photo
 * is not drawn, that each ordering link is its own button (a repeated mode
 * names its provider), that a tap hands the answered URL to the OS and a
 * refusal to the screen — and that the listing draws Order exactly where the
 * web's rule does: on the ordering links, never the `delivery` attribute
 * (q887). The Order tap itself goes out with **no session**, proved against
 * `fetch` in the API half below.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Linking } from 'react-native';
import { ThemeProvider } from '@jeiger/ui-native';
import type { PublicMenu, PublicOrdering } from '@jeiger/contracts';

const mockRestaurant = {
  publicMenus: jest.fn(),
  orderingOptions: jest.fn(),
  orderFrom: jest.fn(),
};
jest.mock('@/lib/api/restaurant', () => ({
  publicMenus: (...a: unknown[]) => mockRestaurant.publicMenus(...a),
  orderingOptions: (...a: unknown[]) => mockRestaurant.orderingOptions(...a),
  orderFrom: (...a: unknown[]) => mockRestaurant.orderFrom(...a),
}));

const mockDiscovery = {
  business: jest.fn(),
  businessHours: jest.fn(),
  productSearch: jest.fn(),
  attributeKeysById: jest.fn(),
  dietaryMarks: jest.fn(),
};
jest.mock('@/lib/api/discovery', () => ({
  business: (...a: unknown[]) => mockDiscovery.business(...a),
  businessHours: (...a: unknown[]) => mockDiscovery.businessHours(...a),
  productSearch: (...a: unknown[]) => mockDiscovery.productSearch(...a),
  attributeKeysById: (...a: unknown[]) => mockDiscovery.attributeKeysById(...a),
  // TASK-291: the listing's "Amenities and more" — none drawn in these suites.
  attributeCatalogue: () => Promise.resolve([]),
  dietaryMarks: (...a: unknown[]) => mockDiscovery.dietaryMarks(...a),
}));
jest.mock('@/lib/api/content', () => ({ reviewSummary: () => Promise.resolve(null) }));
// TASK-328, -336, -338: the listing's portfolio, vouchers and brand links; none here.
jest.mock('@/lib/api/business-page', () => ({
  listingExtras: () => Promise.resolve({ hasPortfolio: false, onSale: [], brand: null }),
}));
jest.mock('@/lib/api/social', () => ({ createConversation: jest.fn() }));
jest.mock('@/lib/analytics', () => ({ recordAnalytics: jest.fn() }));
jest.mock('@/lib/use-analytics-view', () => ({ useAnalyticsView: () => undefined }));
jest.mock('@/components/ads/AdSlot', () => ({ AdSlot: () => null }));
// Signed out: Order needs no account, unlike Reserve.
jest.mock('@/lib/session/session-store', () => ({ sessionState: () => ({ tokens: null }) }));

const mockRouter = { push: jest.fn(), replace: jest.fn() };
const mockParams: Record<string, string | undefined> = {};
jest.mock('expo-router', () => ({
  router: {
    push: (...args: unknown[]) => mockRouter.push(...args),
    replace: (...args: unknown[]) => mockRouter.replace(...args),
  },
  Link: ({ children }: { children: React.ReactNode }) => children,
  useLocalSearchParams: () => mockParams,
  useFocusEffect: (effect: () => void | (() => void)) => {
    const React = jest.requireActual<typeof import('react')>('react');
    React.useEffect(() => effect(), [effect]);
  },
}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
}));

import { dietaryLabelsFor, dietaryMarksOf } from '@jeiger/contracts';

import { ApiError } from '@/lib/api/client';
import BusinessScreen from '../app/biz/[slug]/index';
import MenuScreen from '../app/biz/[slug]/menu';

const ID = (n: number): string => `9a444444-0000-4000-8000-${String(n).padStart(12, '0')}`;
const BUSINESS = ID(1);

const LISTING = {
  id: BUSINESS,
  slug: 'nori-ramen',
  name: 'Nori Ramen',
  description: null,
  address: null,
  coordinates: null,
  phone: null,
  website: null,
  ownerUserId: null,
  verifiedAt: null,
  venueCapable: false,
  primaryCategoryId: null,
  badges: [],
  certifiedPrograms: [],
  region: null,
  categoryIds: [],
  attributes: [{ attributeId: 'a1', value: true }],
};

function dish(n: number, overrides: Partial<PublicMenu['sections'][number]['items'][number]>) {
  return {
    id: ID(100 + n),
    name: `Dish ${String(n)}`,
    description: null,
    priceMinor: null,
    dietary: [],
    popular: false,
    photos: [],
    available: true,
    position: n,
    ...overrides,
  };
}

function menu(currency: string, items: PublicMenu['sections'][number]['items']): PublicMenu {
  return {
    id: ID(10),
    name: 'Dinner',
    description: null,
    currency,
    position: 0,
    updatedAt: '2026-09-29T12:00:00.000Z',
    sections: [{ id: ID(20), name: 'Bowls', description: null, position: 0, items }],
  };
}

const photo = (sensitive: boolean) => ({
  id: ID(300),
  ownerType: 'business',
  ownerId: BUSINESS,
  kind: 'image',
  status: 'approved',
  sensitive,
  variants: { thumb: { url: 'https://cdn.example/t.webp', width: 64, height: 64 } },
});

async function draw(node: React.ReactElement): Promise<void> {
  await render(<ThemeProvider>{node}</ThemeProvider>);
}

beforeEach(() => {
  jest.clearAllMocks();
  mockParams['slug'] = 'nori-ramen';
  mockDiscovery.business.mockResolvedValue(LISTING);
  mockDiscovery.businessHours.mockResolvedValue(null);
  mockDiscovery.productSearch.mockResolvedValue({ items: [] });
  mockDiscovery.attributeKeysById.mockResolvedValue(new Map([['a1', 'delivery']]));
  mockDiscovery.dietaryMarks.mockResolvedValue([
    { key: 'vegan', label: 'Vegan' },
    { key: 'halal', label: 'Halal' },
  ]);
  mockRestaurant.publicMenus.mockResolvedValue([]);
  mockRestaurant.orderingOptions.mockResolvedValue([]);
});

describe('the menu', () => {
  it('reads each price in its menu’s currency and says so when there is none', async () => {
    mockRestaurant.publicMenus.mockResolvedValue([
      menu('JPY', [dish(1, { priceMinor: 1200 }), dish(2, { priceMinor: null })]),
    ]);
    await draw(<MenuScreen />);

    await waitFor(() => expect(screen.getByTestId(`dish-price-${ID(101)}`)).toBeTruthy());
    // JPY has no minor unit: 1,200 minor units is ¥1,200, never ¥12.00.
    expect(screen.getByTestId(`dish-price-${ID(101)}`)).toHaveTextContent(/1,200/u);
    expect(screen.getByTestId(`dish-price-${ID(101)}`)).not.toHaveTextContent(/12\.00/u);
    expect(screen.getByTestId(`dish-price-${ID(102)}`)).toHaveTextContent('Price on request');
  });

  it('marks a dish in the catalogue’s words and drops a retired mark', async () => {
    mockRestaurant.publicMenus.mockResolvedValue([
      menu('USD', [
        dish(1, {
          priceMinor: 950,
          popular: true,
          available: false,
          dietary: ['halal', 'kosher', 'vegan'],
        }),
      ]),
    ]);
    await draw(<MenuScreen />);

    const row = await screen.findByTestId(`dish-${ID(101)}`);
    expect(row.props.accessibilityLabel).toBe(
      'Dish 1, $9.50, Popular, Unavailable today, Vegan, Halal',
    );
    expect(screen.queryByText('kosher')).toBeNull();
  });

  it('draws an approved photo and never a covered one', async () => {
    mockRestaurant.publicMenus.mockResolvedValue([
      menu('USD', [
        dish(1, { photos: [photo(false)] as never }),
        dish(2, { photos: [photo(true)] as never }),
      ]),
    ]);
    await draw(<MenuScreen />);

    await screen.findByTestId(`dish-${ID(102)}`);
    expect(screen.getByTestId(`dish-photo-${ID(101)}`).props.source).toEqual({
      uri: 'https://cdn.example/t.webp',
    });
    expect(screen.queryByTestId(`dish-photo-${ID(102)}`)).toBeNull();
  });

  it('says there is no menu rather than drawing an empty screen', async () => {
    mockRestaurant.orderingOptions.mockResolvedValue([
      { linkId: ID(40), provider: 'direct', mode: 'takeout' },
    ]);
    await draw(<MenuScreen />);
    await waitFor(() => expect(screen.getByTestId('menu-none')).toBeTruthy());
    expect(screen.getByTestId('menu-order-takeout-direct')).toBeTruthy();
  });
});

describe('Order', () => {
  const OPTIONS: PublicOrdering['options'] = [
    { linkId: ID(40), provider: 'direct', mode: 'delivery' },
    { linkId: ID(41), provider: 'rapido', mode: 'delivery' },
    { linkId: ID(42), provider: 'direct', mode: 'catering' },
  ];

  it('draws one button per link, naming a provider only where a mode repeats', async () => {
    mockRestaurant.orderingOptions.mockResolvedValue(OPTIONS);
    await draw(<MenuScreen />);

    await waitFor(() => expect(screen.getByText('Order delivery')).toBeTruthy());
    expect(screen.getByText('Order delivery with rapido')).toBeTruthy();
    expect(screen.getByText('Order catering')).toBeTruthy();
  });

  it('records the tap and hands the answered URL to the OS', async () => {
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    mockRestaurant.orderingOptions.mockResolvedValue(OPTIONS);
    mockRestaurant.orderFrom.mockResolvedValue({
      referralId: ID(50),
      url: 'https://order.example/nori?ref=x',
    });
    await draw(<MenuScreen />);

    await fireEvent.press(await screen.findByTestId('menu-order-catering-direct'));
    await waitFor(() => expect(openURL).toHaveBeenCalledWith('https://order.example/nori?ref=x'));
    expect(mockRestaurant.orderFrom).toHaveBeenCalledWith(BUSINESS, ID(42));
    openURL.mockRestore();
  });

  it('shows a refusal in place and opens nothing', async () => {
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    mockRestaurant.orderingOptions.mockResolvedValue(OPTIONS);
    mockRestaurant.orderFrom.mockRejectedValue(
      new ApiError(409, {
        code: 'link_inactive',
        message: 'That ordering link is not available.',
      } as never),
    );
    await draw(<MenuScreen />);

    await fireEvent.press(await screen.findByTestId('menu-order-delivery-rapido'));
    await waitFor(() =>
      expect(screen.getByTestId('menu-order-problem')).toHaveTextContent(
        'That ordering link is not available.',
      ),
    );
    expect(openURL).not.toHaveBeenCalled();
    openURL.mockRestore();
  });
});

describe('the listing’s Order and Menu (q887)', () => {
  it('draws Order on the ordering links, signed out, and opens the Menu screen', async () => {
    mockRestaurant.orderingOptions.mockResolvedValue([
      { linkId: ID(40), provider: 'direct', mode: 'takeout' },
    ]);
    await draw(<BusinessScreen />);

    await fireEvent.press(await screen.findByTestId('biz-order'));
    expect(mockRouter.push).toHaveBeenCalledWith('/biz/nori-ramen/menu');
    expect(screen.getByTestId('biz-menu')).toBeTruthy();
  });

  it('draws no Order for a listing that declares delivery and links nothing', async () => {
    await draw(<BusinessScreen />);
    await waitFor(() => expect(screen.getByTestId('biz-share')).toBeTruthy());
    expect(screen.queryByTestId('biz-order')).toBeNull();
    expect(screen.queryByTestId('biz-menu')).toBeNull();
  });

  it('offers the Menu for a published menu with no ordering link, and no Order', async () => {
    mockRestaurant.publicMenus.mockResolvedValue([menu('USD', [dish(1, {})])]);
    await draw(<BusinessScreen />);
    await waitFor(() => expect(screen.getByTestId('biz-menu')).toBeTruthy());
    expect(screen.queryByTestId('biz-order')).toBeNull();
  });
});

describe('the dietary reading runs on Hermes (q856)', () => {
  // Hermes has no `toSorted`, `toReversed`, `toSpliced` or `with`; Node does, so
  // a contracts rule using one passes Jest and throws on a device — and here
  // the throw would be swallowed by `dietaryMarks()`' catch, leaving every dish
  // silently unlabelled. The methods are removed for the call, as on a device.
  const METHODS = ['toSorted', 'toReversed', 'toSpliced', 'with'] as const;
  function asOnHermes<T>(run: () => T): T {
    const prototype = Array.prototype as unknown as Record<string, unknown>;
    const saved = METHODS.map((name) => [name, prototype[name]] as const);
    for (const name of METHODS) delete prototype[name];
    try {
      return run();
    } finally {
      for (const [name, value] of saved) prototype[name] = value;
    }
  }

  it('reads the catalogue and labels a dish without the ES2023 copy methods', () => {
    const tree = [
      {
        key: 'dietary',
        status: 'active',
        attributes: [
          { key: 'vegan', label: 'Vegan', status: 'active', position: 2 },
          { key: 'halal', label: 'Halal', status: 'active', position: 1 },
        ],
      },
    ];
    const labels = asOnHermes(() =>
      dietaryLabelsFor({ dietary: ['vegan', 'halal'] }, dietaryMarksOf(tree)),
    );
    expect(labels).toEqual(['Halal', 'Vegan']);
  });
});
