/**
 * The Part K screens on the phone (TASK-328, TASK-336, TASK-338, TASK-339).
 *
 * What the phone decides: that a listing's own button is one of the row's
 * buttons reworded and never a new one, that the portfolio, voucher and brand
 * links appear only with something behind them, that buying opens the site
 * while the code is shown natively, that a position is asked for by a press
 * and never by opening the brand page, and that a followed booking link is
 * counted once per visit.
 *
 * Jest renders no layout and stands in for the WebView (`test/setup.ts`), so
 * that a video plays, and what each screen looks like, are a device's to show.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '@jeiger/ui-native';
import type { OrganizationPage, PortfolioAlbum, Voucher, VoucherOnSale } from '@jeiger/contracts';

const mockDiscovery = {
  business: jest.fn(),
  businessHours: jest.fn(),
  productSearch: jest.fn(),
  attributeKeysById: jest.fn(),
};
jest.mock('@/lib/api/discovery', () => ({
  business: (...a: unknown[]) => mockDiscovery.business(...a),
  businessHours: (...a: unknown[]) => mockDiscovery.businessHours(...a),
  productSearch: (...a: unknown[]) => mockDiscovery.productSearch(...a),
  attributeKeysById: (...a: unknown[]) => mockDiscovery.attributeKeysById(...a),
  attributeCatalogue: () => Promise.resolve([]),
  listingLicence: () => Promise.resolve(null),
}));

const mockPage = { listingExtras: jest.fn(), publishedPortfolio: jest.fn() };
jest.mock('@/lib/api/business-page', () => ({
  listingExtras: (...a: unknown[]) => mockPage.listingExtras(...a),
  publishedPortfolio: (...a: unknown[]) => mockPage.publishedPortfolio(...a),
}));

const mockVouchers = {
  vouchersOnSale: jest.fn(),
  myVouchers: jest.fn(),
  revealVoucherCode: jest.fn(),
};
jest.mock('@/lib/api/vouchers', () => ({
  vouchersOnSale: (...a: unknown[]) => mockVouchers.vouchersOnSale(...a),
  myVouchers: (...a: unknown[]) => mockVouchers.myVouchers(...a),
  revealVoucherCode: (...a: unknown[]) => mockVouchers.revealVoucherCode(...a),
  voucherShopUrl: (slug: string) => `https://site.test/biz/${slug}/vouchers`,
}));

const mockOrganizationPage = jest.fn();
jest.mock('@/lib/api/organization-page', () => ({
  organizationPage: (...a: unknown[]) => mockOrganizationPage(...a),
}));

const mockLocate = jest.fn();
jest.mock('@/lib/brand-locator', () => ({ locateForBrand: () => mockLocate() }));

const mockAppointmentOptions = jest.fn();
jest.mock('@/lib/api/services', () => ({
  appointmentOptions: (...a: unknown[]) => mockAppointmentOptions(...a),
  requestAppointment: jest.fn(),
}));

const mockPhotos = jest.fn();
jest.mock('@/lib/product-photos', () => ({ productPhotos: (...a: unknown[]) => mockPhotos(...a) }));

const mockFetchVoid = jest.fn();
jest.mock('@/lib/api/http', () => {
  const actual = jest.requireActual<typeof import('@/lib/api/http')>('@/lib/api/http');
  return { ...actual, fetchVoid: (...args: unknown[]) => mockFetchVoid(...args) };
});

jest.mock('@/lib/api/restaurant', () => ({
  publicMenus: () => Promise.resolve([]),
  orderingOptions: () => Promise.resolve([]),
}));
jest.mock('@/lib/api/certified', () => ({ listingFairPrices: () => Promise.resolve([]) }));
jest.mock('@/lib/api/content', () => ({ reviewSummary: () => Promise.resolve(null) }));
jest.mock('@/lib/api/social', () => ({ createConversation: jest.fn() }));
jest.mock('@/lib/analytics', () => ({ recordAnalytics: jest.fn() }));
jest.mock('@/lib/use-analytics-view', () => ({ useAnalyticsView: () => undefined }));
jest.mock('@/components/ads/AdSlot', () => ({ AdSlot: () => null }));
jest.mock('@/components/ads/CounterCodeCard', () => ({ CounterCodeCard: () => null }));
jest.mock('@/lib/session/session-store', () => ({ sessionState: () => ({ tokens: null }) }));

const mockBrowser = jest.fn();
jest.mock('expo-web-browser', () => ({
  openBrowserAsync: (...a: unknown[]) => mockBrowser(...a),
}));
jest.mock('expo-crypto', () => ({ randomUUID: () => '0193a7c2-5d1e-4b3f-8a9c-0000000006ff' }));

const mockRouter = { push: jest.fn() };
const mockParams: Record<string, string | undefined> = {};
// Delegated through arrows: a `jest.mock` factory runs before this file's consts.
jest.mock('expo-router', () => ({
  router: { push: (...args: unknown[]) => mockRouter.push(...args) },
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

import { Linking } from 'react-native';

import { ProfileVideo } from '@/components/ProfileVideo';
import BookAppointmentScreen from '../app/biz/[slug]/book';
import BusinessScreen from '../app/biz/[slug]/index';
import BusinessPortfolioScreen from '../app/biz/[slug]/portfolio';
import BusinessVouchersScreen from '../app/biz/[slug]/vouchers';
import BrandScreen from '../app/brands/[organizationId]';
import MyVouchersScreen from '../app/vouchers';

const ID = (n: number): string => `9a328336-0000-4000-8000-${String(n).padStart(12, '0')}`;
const BUSINESS = ID(1);
const BRAND = ID(2);

const LISTING = {
  id: BUSINESS,
  slug: 'ace',
  name: 'Ace Decorators',
  description: null,
  address: null,
  coordinates: null,
  phone: '+15550100',
  website: null,
  ownerUserId: null,
  verifiedAt: null,
  venueCapable: false,
  primaryCategoryId: null,
  categoryIds: [],
  attributes: [{ attributeId: 'a1', value: true }],
  badges: ['claimed'],
  certifiedPrograms: [],
  region: 'US',
};

const NO_EXTRAS = { hasPortfolio: false, onSale: [], brand: null };

const OFFER: VoucherOnSale = {
  offerId: ID(10),
  businessId: BUSINESS,
  kind: 'deal',
  title: 'Two rooms painted',
  finePrint: 'Weekdays only.',
  paidMinor: 3000,
  faceMinor: 5000,
  currency: 'USD',
  promoEndsAt: null,
  remaining: 2,
};

function voucher(overrides: Partial<Voucher> = {}): Voucher {
  return {
    id: ID(20),
    businessId: BUSINESS,
    kind: 'deal',
    title: 'Two rooms painted',
    finePrint: '',
    paidMinor: 3000,
    faceMinor: 5000,
    currency: 'USD',
    promoEndsAt: null,
    status: 'active',
    redeemedMinor: 0,
    refundedMinor: 0,
    balance: {
      paidLeftMinor: 3000,
      promoLeftMinor: 2000,
      redeemableMinor: 5000,
      promoExpired: false,
    },
    createdAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

const PAGE: OrganizationPage = {
  id: BRAND,
  name: 'Ace Group',
  description: 'Painters since 1990.',
  locationCount: 3,
  locations: [
    {
      businessId: ID(30),
      name: 'Ace North',
      slug: 'ace-north',
      addressLine: '1 High St, Leeds',
      coordinates: { latitude: 53.8, longitude: -1.55 },
      distanceMetres: null,
    },
    {
      businessId: ID(31),
      name: 'Ace South',
      slug: 'ace-south',
      addressLine: null,
      coordinates: null,
      distanceMetres: null,
    },
  ],
};

async function draw(node: React.ReactElement): Promise<void> {
  await render(<ThemeProvider>{node}</ThemeProvider>);
}

beforeEach(() => {
  jest.clearAllMocks();
  for (const group of [mockDiscovery, mockPage, mockVouchers]) {
    for (const mock of Object.values(group)) mock.mockReset();
  }
  for (const mock of [mockOrganizationPage, mockLocate, mockAppointmentOptions, mockPhotos]) {
    mock.mockReset();
  }
  mockFetchVoid.mockReset();
  mockFetchVoid.mockResolvedValue(undefined);
  for (const key of Object.keys(mockParams)) delete mockParams[key];
  mockParams['slug'] = 'ace';
  mockDiscovery.business.mockResolvedValue(LISTING);
  mockDiscovery.businessHours.mockResolvedValue(null);
  mockDiscovery.productSearch.mockResolvedValue({ items: [] });
  // `appointments` declared: the action row draws Book (q846).
  mockDiscovery.attributeKeysById.mockResolvedValue(new Map([['a1', 'appointments']]));
  mockPage.listingExtras.mockResolvedValue(NO_EXTRAS);
  mockPhotos.mockResolvedValue([]);
});

/* -------------------------------------------------------------- listing */

/** The action row's buttons, in the order they are drawn. */
function actionRow(): string[] {
  return screen
    .getAllByTestId(
      /^biz-(?:message|call|directions|website|reserve|join-waitlist|order|request-quote|book|share)$/u,
    )
    .map((node) => String(node.props['testID']));
}

describe('the listing’s own button', () => {
  it('is the row’s button reworded and drawn first, never a new one', async () => {
    mockDiscovery.business.mockResolvedValue({
      ...LISTING,
      upgrades: { branding: true, highlights: false },
      cta: { action: 'book', label: 'Book a free survey' },
    });
    await draw(<BusinessScreen />);
    await waitFor(() => expect(screen.getByTestId('biz-book')).toBeTruthy());

    expect(screen.getByTestId('biz-book')).toHaveTextContent('Book a free survey');
    const row = actionRow();
    expect(row[0]).toBe('biz-book');
    expect(row.filter((id) => id === 'biz-book')).toHaveLength(1);
    expect(row).toEqual(expect.arrayContaining(['biz-call', 'biz-share']));

    await fireEvent.press(screen.getByTestId('biz-book'));
    expect(mockRouter.push).toHaveBeenLastCalledWith('/biz/ace/book');
  });

  it('is not drawn without the upgrade, or for an action this listing cannot offer', async () => {
    mockDiscovery.business.mockResolvedValue({
      ...LISTING,
      upgrades: { branding: false, highlights: false },
      cta: { action: 'book', label: 'Book a free survey' },
    });
    const lapsed = await render(
      <ThemeProvider>
        <BusinessScreen />
      </ThemeProvider>,
    );
    await waitFor(() => expect(screen.getByTestId('biz-book')).toBeTruthy());
    expect(screen.getByTestId('biz-book')).toHaveTextContent('Book');
    expect(screen.queryByText('Book a free survey')).toBeNull();
    expect(actionRow()[0]).toBe('biz-call');
    await lapsed.unmount();

    // Reserve is keyed on an attribute this listing does not declare.
    mockDiscovery.business.mockResolvedValue({
      ...LISTING,
      upgrades: { branding: true, highlights: false },
      cta: { action: 'reserve', label: 'Get a table' },
    });
    await draw(<BusinessScreen />);
    await waitFor(() => expect(screen.getByTestId('biz-book')).toBeTruthy());
    expect(screen.queryByText('Get a table')).toBeNull();
    expect(screen.queryByTestId('biz-reserve')).toBeNull();
    expect(actionRow()[0]).toBe('biz-call');
  });
});

describe('the listing’s further links', () => {
  it('draws none of them with nothing behind them', async () => {
    await draw(<BusinessScreen />);
    await waitFor(() => expect(screen.getByTestId('biz-reviews')).toBeTruthy());
    expect(screen.queryByTestId('biz-portfolio')).toBeNull();
    expect(screen.queryByTestId('biz-vouchers')).toBeNull();
    expect(screen.queryByTestId('biz-brand')).toBeNull();
    expect(mockPage.listingExtras).toHaveBeenCalledWith(
      expect.objectContaining({ id: BUSINESS, slug: 'ace' }),
    );
  });

  it('draws the portfolio, what is on sale and the brand when each exists', async () => {
    mockPage.listingExtras.mockResolvedValue({
      hasPortfolio: true,
      onSale: [OFFER, { ...OFFER, offerId: ID(11) }],
      brand: { id: BRAND, name: 'Ace Group', locationCount: 3 },
    });
    await draw(<BusinessScreen />);
    await waitFor(() => expect(screen.getByTestId('biz-portfolio')).toBeTruthy());
    expect(screen.getByTestId('biz-vouchers')).toHaveTextContent(
      '2 deals and gift certificates on sale',
    );
    expect(screen.getByTestId('biz-brand')).toHaveTextContent('See all 3 Ace Group locations');
  });
});

/* ------------------------------------------------------------ portfolio */

describe('the portfolio', () => {
  const ALBUM: PortfolioAlbum = {
    id: ID(40),
    businessId: BUSINESS,
    status: 'published',
    title: 'Victorian hallway',
    description: 'Stripped and repainted.',
    costMinMinor: 20_000,
    costMaxMinor: 40_000,
    costCurrency: 'USD',
    timelineDays: 5,
    cta: null,
    labels: [],
    position: 0,
    items: [
      { id: ID(41), mediaId: 'before', role: 'before', caption: 'As we found it', position: 0 },
      { id: ID(42), mediaId: 'after', role: 'after', caption: null, position: 1 },
      { id: ID(43), mediaId: 'covered', role: 'photo', caption: 'Detail', position: 2 },
    ],
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  };

  it('draws each album with what it cost and which photo is which', async () => {
    mockPage.publishedPortfolio.mockResolvedValue([ALBUM]);
    mockPhotos.mockResolvedValue([
      { id: 'before', url: 'https://cdn.test/b.webp', previewUrl: '', aspect: 1, sensitive: false },
      { id: 'after', url: 'https://cdn.test/a.webp', previewUrl: '', aspect: 1, sensitive: false },
      { id: 'covered', url: 'https://cdn.test/c.webp', previewUrl: '', aspect: 1, sensitive: true },
    ]);
    await draw(<BusinessPortfolioScreen />);
    await waitFor(() => expect(screen.getByTestId(`portfolio-album-${ID(40)}`)).toBeTruthy());

    expect(screen.getByText('Victorian hallway')).toBeTruthy();
    expect(screen.getByTestId('portfolio-facts')).toHaveTextContent(
      'Cost $200.00 to $400.00 · Took 5 days',
    );
    // The words say which photo is which; a screen reader has no "left one".
    expect(screen.getByText('Before')).toBeTruthy();
    expect(screen.getByText('As we found it')).toBeTruthy();
    expect(screen.getByText('After')).toBeTruthy();
    // A photo held behind a cover has no tile to sit in.
    expect(screen.queryByText('Photo')).toBeNull();
    expect(screen.queryByText('Detail')).toBeNull();
    expect(mockPhotos.mock.calls[0]?.[0]).toEqual(['before', 'after', 'covered']);
  });

  it('says so when there is no work to show', async () => {
    mockPage.publishedPortfolio.mockResolvedValue([]);
    await draw(<BusinessPortfolioScreen />);
    await waitFor(() => expect(screen.getByTestId('portfolio-empty')).toBeTruthy());
  });
});

/* ------------------------------------------------------------- vouchers */

describe('what a listing sells', () => {
  it('draws each offer’s terms, and opens the site to buy', async () => {
    mockVouchers.vouchersOnSale.mockResolvedValue([OFFER]);
    await draw(<BusinessVouchersScreen />);
    await waitFor(() => expect(screen.getByTestId(`voucher-offer-${ID(10)}`)).toBeTruthy());

    expect(mockVouchers.vouchersOnSale).toHaveBeenCalledWith(BUSINESS);
    expect(screen.getByTestId('voucher-terms')).toHaveTextContent(
      'Pay $30.00 for $50.00 of value — 40% off.',
    );
    expect(screen.getByTestId('voucher-expiry')).toHaveTextContent('What you pay never expires.');
    expect(screen.getByTestId('voucher-remaining')).toHaveTextContent('2 left');
    expect(screen.getByText('Weekdays only.')).toBeTruthy();

    // The card stays in the browser: the button opens the site's page for this listing.
    await fireEvent.press(screen.getByTestId(`voucher-buy-${ID(10)}`));
    expect(mockBrowser).toHaveBeenCalledWith('https://site.test/biz/ace/vouchers');
  });

  it('offers nothing to buy when none are left, or nothing is on sale', async () => {
    mockVouchers.vouchersOnSale.mockResolvedValue([{ ...OFFER, remaining: 0 }]);
    const view = await render(
      <ThemeProvider>
        <BusinessVouchersScreen />
      </ThemeProvider>,
    );
    await waitFor(() => expect(screen.getByTestId('voucher-remaining')).toBeTruthy());
    expect(screen.getByTestId('voucher-remaining')).toHaveTextContent('None left');
    expect(screen.queryByTestId(`voucher-buy-${ID(10)}`)).toBeNull();
    await view.unmount();

    mockVouchers.vouchersOnSale.mockResolvedValue([]);
    await draw(<BusinessVouchersScreen />);
    await waitFor(() => expect(screen.getByTestId('vouchers-none-on-sale')).toBeTruthy());
  });
});

describe('a person’s own vouchers', () => {
  it('shows what is left, and a code only when it is asked for', async () => {
    mockVouchers.myVouchers.mockResolvedValue([voucher()]);
    mockVouchers.revealVoucherCode.mockResolvedValueOnce('ABCD-1234');
    mockVouchers.revealVoucherCode.mockResolvedValueOnce('WXYZ-9876');
    await draw(<MyVouchersScreen />);
    await waitFor(() => expect(screen.getByTestId(`voucher-${ID(20)}`)).toBeTruthy());

    expect(screen.getByTestId(`voucher-status-${ID(20)}`)).toHaveTextContent('Ready to use');
    expect(screen.getByTestId(`voucher-left-${ID(20)}`)).toHaveTextContent(
      '$50.00 left: $30.00 paid value and $20.00 extra value.',
    );
    // The list never carries a code.
    expect(screen.queryByTestId(`voucher-code-${ID(20)}`)).toBeNull();
    expect(mockVouchers.revealVoucherCode).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByTestId(`voucher-show-code-${ID(20)}`));
    await waitFor(() =>
      expect(screen.getByTestId(`voucher-code-${ID(20)}`)).toHaveTextContent('ABCD-1234'),
    );
    expect(mockVouchers.revealVoucherCode).toHaveBeenCalledWith(ID(20));
    expect(screen.getByTestId(`voucher-show-code-${ID(20)}`)).toHaveTextContent('Make a new code');

    // Asking again replaces the code: the one before it has stopped working.
    await fireEvent.press(screen.getByTestId(`voucher-show-code-${ID(20)}`));
    await waitFor(() =>
      expect(screen.getByTestId(`voucher-code-${ID(20)}`)).toHaveTextContent('WXYZ-9876'),
    );
    expect(screen.queryByText('ABCD-1234')).toBeNull();
  });

  it('says why a code could not be made, and offers none on an empty or unfinished voucher', async () => {
    mockVouchers.myVouchers.mockResolvedValue([
      voucher(),
      voucher({
        id: ID(21),
        balance: { paidLeftMinor: 0, promoLeftMinor: 0, redeemableMinor: 0, promoExpired: false },
      }),
      voucher({ id: ID(22), status: 'pending' }),
      voucher({ id: ID(23), status: 'refunded', refundedMinor: 3000 }),
    ]);
    mockVouchers.revealVoucherCode.mockRejectedValue(new Error('That voucher is not active.'));
    await draw(<MyVouchersScreen />);
    await waitFor(() => expect(screen.getByTestId(`voucher-${ID(23)}`)).toBeTruthy());

    expect(screen.queryByTestId(`voucher-show-code-${ID(21)}`)).toBeNull();
    expect(screen.queryByTestId(`voucher-show-code-${ID(22)}`)).toBeNull();
    expect(screen.getByTestId(`voucher-status-${ID(22)}`)).toHaveTextContent('Payment pending');
    expect(screen.getByText('$30.00 was refunded to you.')).toBeTruthy();

    await fireEvent.press(screen.getByTestId(`voucher-show-code-${ID(20)}`));
    await waitFor(() => expect(mockVouchers.revealVoucherCode).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId(`voucher-code-${ID(20)}`)).toBeNull();
  });

  it('says so with none bought, and that they could not be read when they could not', async () => {
    mockVouchers.myVouchers.mockResolvedValue([]);
    const view = await render(
      <ThemeProvider>
        <MyVouchersScreen />
      </ThemeProvider>,
    );
    await waitFor(() => expect(screen.getByTestId('my-vouchers-empty')).toBeTruthy());
    await view.unmount();

    mockVouchers.myVouchers.mockRejectedValue(new Error('offline'));
    await draw(<MyVouchersScreen />);
    await waitFor(() => expect(screen.queryByTestId('my-vouchers-empty')).toBeNull());
    expect(screen.queryByTestId(`voucher-${ID(20)}`)).toBeNull();
  });
});

/* ---------------------------------------------------------------- brand */

describe('a brand’s page', () => {
  beforeEach(() => {
    mockParams['organizationId'] = BRAND;
  });

  it('lists the locations without asking where anybody is', async () => {
    mockOrganizationPage.mockResolvedValue(PAGE);
    await draw(<BrandScreen />);
    await waitFor(() => expect(screen.getByTestId(`brand-location-${ID(30)}`)).toBeTruthy());

    // Opening the screen is not a reason to ask for a position.
    expect(mockLocate).not.toHaveBeenCalled();
    expect(mockOrganizationPage).toHaveBeenCalledWith(BRAND, null);
    expect(screen.getByText('Ace Group')).toBeTruthy();
    expect(screen.getByText('3 locations')).toBeTruthy();
    expect(screen.getByText('1 High St, Leeds')).toBeTruthy();
    expect(screen.getByText('Showing 2 of 3 locations.')).toBeTruthy();
    expect(screen.queryByTestId(`brand-distance-${ID(30)}`)).toBeNull();

    await fireEvent.press(screen.getByTestId(`brand-location-${ID(31)}`));
    expect(mockRouter.push).toHaveBeenLastCalledWith('/biz/ace-south');
  });

  it('orders by distance once the button is pressed, and goes back to names', async () => {
    const origin = { latitude: 53.8, longitude: -1.55 };
    mockOrganizationPage.mockImplementation(async (_id: string, point: unknown) =>
      point === null
        ? PAGE
        : {
            ...PAGE,
            locations: PAGE.locations.map((location, index) =>
              index === 0 ? { ...location, distanceMetres: 1240 } : location,
            ),
          },
    );
    mockLocate.mockResolvedValue({ kind: 'point', origin });
    await draw(<BrandScreen />);
    await waitFor(() => expect(screen.getByTestId('brand-locate')).toBeTruthy());

    await fireEvent.press(screen.getByTestId('brand-locate'));
    await waitFor(() =>
      expect(screen.getByTestId(`brand-distance-${ID(30)}`)).toHaveTextContent('1.2 km away'),
    );
    expect(mockOrganizationPage).toHaveBeenLastCalledWith(BRAND, origin);
    expect(screen.getByText('Nearest to you')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('brand-by-name'));
    await waitFor(() => expect(screen.queryByTestId(`brand-distance-${ID(30)}`)).toBeNull());
    expect(mockOrganizationPage).toHaveBeenLastCalledWith(BRAND, null);
  });

  it('keeps the list in name order and says why when no position is shared', async () => {
    mockOrganizationPage.mockResolvedValue(PAGE);
    mockLocate.mockResolvedValue({ kind: 'none' });
    await draw(<BrandScreen />);
    await waitFor(() => expect(screen.getByTestId('brand-locate')).toBeTruthy());

    await fireEvent.press(screen.getByTestId('brand-locate'));
    await waitFor(() => expect(screen.getByTestId('brand-locate-refused')).toBeTruthy());
    expect(mockOrganizationPage).toHaveBeenLastCalledWith(BRAND, null);
    expect(screen.queryByTestId('brand-by-name')).toBeNull();
  });

  it('says a brand that is not live could not be found', async () => {
    mockOrganizationPage.mockResolvedValue(null);
    await draw(<BrandScreen />);
    await waitFor(() => expect(screen.getByTestId('brand-not-found')).toBeTruthy());
  });
});

/* ---------------------------------------------------------------- video */

describe('the slideshow’s video', () => {
  it('loads nothing until Play is pressed', async () => {
    await draw(
      <ProfileVideo
        video={{ id: 'v', url: 'https://cdn.test/v.mp4', posterUrl: null }}
        label="Video from Ace Decorators"
        width={220}
        height={140}
      />,
    );
    expect(screen.queryByTestId('profile-video-page')).toBeNull();
    await fireEvent.press(screen.getByLabelText('Play Video from Ace Decorators'));
    expect(screen.getByTestId('profile-video-page')).toBeTruthy();
    expect(screen.queryByTestId('profile-video')).toBeNull();
  });
});

/* ------------------------------------------------------------ click-out */

describe('a followed booking link', () => {
  it('is counted once per visit, names nobody, and opens either way', async () => {
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    mockAppointmentOptions.mockResolvedValue({
      mode: 'booking_url',
      bookingUrl: 'https://book.example.test/ace',
      slotMinutes: null,
      timezone: null,
      slots: [],
    });
    // The count failing is not the person's problem.
    mockFetchVoid.mockRejectedValue(new Error('offline'));
    await draw(<BookAppointmentScreen />);
    await waitFor(() => expect(screen.getByTestId('book-external')).toBeTruthy());
    expect(mockFetchVoid).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByTestId('book-external'));
    await fireEvent.press(screen.getByTestId('book-external'));
    expect(open).toHaveBeenCalledTimes(2);
    expect(open).toHaveBeenLastCalledWith('https://book.example.test/ace');

    // The same token both times, which the API records once.
    const sent = mockFetchVoid.mock.calls.map(([request]) => request as Record<string, unknown>);
    expect(sent).toHaveLength(2);
    expect(sent[0]).toEqual({
      method: 'POST',
      path: `/businesses/${BUSINESS}/click-outs`,
      body: {
        kind: 'appointment_booking',
        surface: 'phone',
        token: '0193a7c2-5d1e-4b3f-8a9c-0000000006ff',
      },
    });
    expect(sent[1]).toEqual(sent[0]);
    open.mockRestore();
  });
});
