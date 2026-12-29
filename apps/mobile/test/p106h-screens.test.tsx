/**
 * The Certified Partner badge, the fair-price estimate and the data licensing
 * consent switch on the phone's screens (TASK-106h · `MON-3`; PRD §12 q1101,
 * q1117).
 *
 * The listing draws each program's own label where the web's header does, and
 * the ranges beside a Request a quote that appears exactly when the action row
 * draws it; a search card carries the same labels; Privacy shows whether a
 * release made now would count the person, says why, and stores the switch's
 * state as their answer — nothing optimistic, so a refusal leaves the switch on
 * the stored answer.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '@jeiger/ui-native';

const mockApi = jest.fn();
jest.mock('@/lib/api/client', () => {
  const actual = jest.requireActual<typeof import('@/lib/api/client')>('@/lib/api/client');
  return { ...actual, api: (...args: unknown[]) => mockApi(...args) };
});

const mockRestaurant = { publicMenus: jest.fn(), orderingOptions: jest.fn() };
jest.mock('@/lib/api/restaurant', () => ({
  publicMenus: (...a: unknown[]) => mockRestaurant.publicMenus(...a),
  orderingOptions: (...a: unknown[]) => mockRestaurant.orderingOptions(...a),
}));

const mockDiscovery = {
  business: jest.fn(),
  businessHours: jest.fn(),
  productSearch: jest.fn(),
  attributeKeysById: jest.fn(),
  search: jest.fn(),
  searchFilters: jest.fn(async (..._args: unknown[]) => null),
};
jest.mock('@/lib/api/discovery', () => ({
  business: (...a: unknown[]) => mockDiscovery.business(...a),
  businessHours: (...a: unknown[]) => mockDiscovery.businessHours(...a),
  productSearch: (...a: unknown[]) => mockDiscovery.productSearch(...a),
  attributeKeysById: (...a: unknown[]) => mockDiscovery.attributeKeysById(...a),
  // TASK-291: the listing's "Amenities and more" — none drawn in these suites.
  attributeCatalogue: () => Promise.resolve([]),
  search: (...a: unknown[]) => mockDiscovery.search(...a),
  searchFilters: (...a: unknown[]) => mockDiscovery.searchFilters(...a),
}));

const mockProfile = { myProfile: jest.fn(), updateMyProfile: jest.fn() };
jest.mock('@/lib/api/profile', () => ({
  myProfile: (...a: unknown[]) => mockProfile.myProfile(...a),
  updateMyProfile: (...a: unknown[]) => mockProfile.updateMyProfile(...a),
}));

jest.mock('@/lib/api/content', () => ({ reviewSummary: () => Promise.resolve(null) }));
// TASK-328, -336, -338: the listing's portfolio, vouchers and brand links; none here.
jest.mock('@/lib/api/business-page', () => ({
  listingExtras: () => Promise.resolve({ hasPortfolio: false, onSale: [], brand: null }),
}));
jest.mock('@/lib/api/social', () => ({ createConversation: jest.fn() }));
jest.mock('@/lib/api/ads', () => ({
  counterCode: jest.fn(async () => null),
  reportAdClick: jest.fn(),
}));
jest.mock('@/lib/analytics', () => ({ recordAnalytics: jest.fn() }));
jest.mock('@/lib/use-analytics-view', () => ({ useAnalyticsView: () => undefined }));
jest.mock('@/components/ads/AdSlot', () => ({ AdSlot: () => null }));
jest.mock('@/components/ads/CounterCodeCard', () => ({ CounterCodeCard: () => null }));
jest.mock('@/components/search/VoiceSearchButton', () => ({ VoiceSearchButton: () => null }));
jest.mock('@/lib/session/session-store', () => ({
  sessionState: () => ({ tokens: { accessToken: 'a', refreshToken: 'r' } }),
}));
jest.mock('@/lib/session/secure-store', () => ({
  loadPreference: async () => null,
  savePreference: async () => undefined,
}));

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

import { ApiError } from '@/lib/api/client';
import { CONSENT_UNSAVED } from '@/lib/api/data-licensing';
import { CERTIFIED_GENERIC, FAIR_PRICE_COPY } from '@/lib/certified-copy';
import { DATA_LICENSING_COPY, DATA_LICENSING_STATE_WORDS } from '@/lib/settings-copy';
import SearchScreen from '../app/(tabs)/search';
import BusinessScreen from '../app/biz/[slug]/index';
import PrivacyScreen from '../app/settings/privacy';

const ID = (n: number): string => `9a106107-0000-4000-8000-${String(n).padStart(12, '0')}`;
const PLUMBER = { programId: ID(1), badgeLabel: 'Certified Plumber' };
const HEATING = { programId: ID(2), badgeLabel: 'Gas Safe' };

const LISTING = {
  id: ID(10),
  slug: 'pipe-works',
  name: 'Pipe Works',
  description: null,
  address: null,
  coordinates: null,
  phone: null,
  website: null,
  ownerUserId: null,
  verifiedAt: null,
  venueCapable: false,
  primaryCategoryId: null,
  categoryIds: [],
  attributes: [{ attributeId: 'a1', value: true }],
  badges: ['claimed', 'certified'],
  certifiedPrograms: [PLUMBER, HEATING],
  region: 'US',
};

function estimates(programId: string, rows: readonly [string, number, number][]) {
  return {
    programId,
    categoryId: ID(9),
    name: programId === PLUMBER.programId ? 'Plumbing program' : 'Heating program',
    badgeLabel: 'x',
    region: 'US',
    estimates: rows.map(([key, lowMinor, highMinor]) => ({
      key,
      label: key === 'drain' ? 'Unclog a drain' : 'Replace a tap',
      currency: 'USD',
      lowMinor,
      highMinor,
    })),
  };
}

const notFound = () => new ApiError(404, { code: 'not_found', message: 'No.', fieldErrors: [] });

async function draw(node: React.ReactElement): Promise<void> {
  await render(<ThemeProvider>{node}</ThemeProvider>);
}

beforeEach(() => {
  jest.clearAllMocks();
  mockApi.mockReset();
  mockParams['slug'] = 'pipe-works';
  mockDiscovery.business.mockResolvedValue(LISTING);
  mockDiscovery.businessHours.mockResolvedValue(null);
  mockDiscovery.productSearch.mockResolvedValue({ items: [] });
  // `raq` declared: the action row draws Request Quote (q530).
  mockDiscovery.attributeKeysById.mockResolvedValue(new Map([['a1', 'raq']]));
  mockRestaurant.publicMenus.mockResolvedValue([]);
  mockRestaurant.orderingOptions.mockResolvedValue([]);
  mockApi.mockImplementation(async ({ path }: { path: string }) => {
    if (path.startsWith(`/certified-programs/${PLUMBER.programId}/estimates`)) {
      return estimates(PLUMBER.programId, [
        ['drain', 12_000, 25_000],
        ['tap', 8_000, 8_000],
      ]);
    }
    throw notFound();
  });
});

describe('the listing', () => {
  it('draws each program label in place of the badge, and the ranges for its region', async () => {
    await draw(<BusinessScreen />);

    expect(await screen.findByTestId('biz-fair-price')).toBeTruthy();
    expect(screen.getByTestId('biz-certified-0')).toHaveTextContent('Certified Plumber');
    expect(screen.getByTestId('biz-certified-1')).toHaveTextContent('Gas Safe');
    expect(screen.queryByText(CERTIFIED_GENERIC)).toBeNull();

    // The program that answered 404 drops out; the one that answered is drawn.
    expect(screen.getByTestId(`biz-fair-price-${PLUMBER.programId}`)).toBeTruthy();
    expect(screen.queryByTestId(`biz-fair-price-${HEATING.programId}`)).toBeNull();
    expect(screen.getByText(FAIR_PRICE_COPY.explainer)).toBeTruthy();
    expect(screen.getByLabelText('Unclog a drain: $120.00 – $250.00')).toBeTruthy();
    expect(screen.getByLabelText('Replace a tap: $80.00')).toBeTruthy();

    const asked = (mockApi.mock.calls as [{ path: string }][]).map(([request]) => request.path);
    expect(asked).toEqual(
      expect.arrayContaining([
        `/certified-programs/${PLUMBER.programId}/estimates?region=US`,
        `/certified-programs/${HEATING.programId}/estimates?region=US`,
      ]),
    );

    await fireEvent.press(screen.getByTestId('biz-fair-price-quote'));
    expect(mockRouter.push).toHaveBeenLastCalledWith('/biz/pipe-works/quote');
  });

  it('offers no Request a quote where the action row draws none', async () => {
    mockDiscovery.attributeKeysById.mockResolvedValue(new Map());
    await draw(<BusinessScreen />);
    expect(await screen.findByTestId('biz-fair-price')).toBeTruthy();
    expect(screen.queryByTestId('biz-request-quote')).toBeNull();
    expect(screen.queryByTestId('biz-fair-price-quote')).toBeNull();
  });

  it('reads no ranges without a region, and keeps the generic word without programs', async () => {
    mockDiscovery.business.mockResolvedValue({
      ...LISTING,
      certifiedPrograms: [],
      region: null,
    });
    await draw(<BusinessScreen />);
    expect(await screen.findByTestId('biz-certified-0')).toHaveTextContent(CERTIFIED_GENERIC);
    expect(screen.queryByTestId('biz-fair-price')).toBeNull();
    expect(mockApi).not.toHaveBeenCalledWith(
      expect.objectContaining({ path: expect.stringContaining('/certified-programs/') }),
      expect.anything(),
    );
  });

  it('draws nothing certified for a listing that is not', async () => {
    mockDiscovery.business.mockResolvedValue({
      ...LISTING,
      badges: ['claimed'],
      certifiedPrograms: [],
    });
    await draw(<BusinessScreen />);
    await waitFor(() => expect(screen.getByTestId('biz-share')).toBeTruthy());
    expect(screen.queryByTestId('biz-certified-0')).toBeNull();
    expect(screen.queryByTestId('biz-fair-price')).toBeNull();
  });
});

/** A business search result as `GET /search` answers it, decorated with its programs. */
function card(slug: string, badges: string[], programs: (typeof PLUMBER)[]) {
  return {
    id: slug,
    entityType: 'business',
    slug,
    name: slug,
    description: null,
    categories: [],
    badges,
    sponsored: false,
    business: { openState: null, certifiedPrograms: programs },
  };
}

describe('a search card', () => {
  it('carries the program labels behind `certified`, once each', async () => {
    mockDiscovery.search.mockResolvedValue({
      items: [
        card(
          'certified-one',
          ['certified', 'claimed'],
          [PLUMBER, { programId: ID(3), badgeLabel: 'Certified Plumber' }],
        ),
        card('plain-one', ['claimed'], []),
      ],
    });
    await draw(<SearchScreen />);
    await fireEvent.press(screen.getByTestId('search-submit'));

    expect(await screen.findByTestId('search-result-certified-certified-one-0')).toHaveTextContent(
      'Certified Plumber',
    );
    expect(screen.queryByTestId('search-result-certified-certified-one-1')).toBeNull();
    expect(screen.queryByTestId('search-result-certified-plain-one-0')).toBeNull();
  });
});

describe('Privacy: the data licensing consent switch', () => {
  const PRIVACY = {
    hideGroups: false,
    hideInterests: false,
    hideStats: false,
    hideFromLeaderboard: false,
    dmControl: 'anyone',
  };
  let stored: { granted: boolean | null; basis: 'opt_in' | 'opt_out' };

  function answer() {
    const included = stored.basis === 'opt_in' ? stored.granted === true : stored.granted !== false;
    return {
      granted: stored.granted,
      decidedAt: stored.granted === null ? null : '2026-10-06T10:00:00.000Z',
      basis: stored.basis,
      included,
    };
  }

  beforeEach(() => {
    stored = { granted: null, basis: 'opt_in' };
    mockProfile.myProfile.mockResolvedValue({ privacy: PRIVACY });
    mockApi.mockImplementation(
      async ({ method, body }: { method?: string; body?: { granted: boolean } }) => {
        if (method === 'PUT' && body !== undefined) stored = { ...stored, granted: body.granted };
        return answer();
      },
    );
  });

  it('is off and says why for somebody who never answered under opt_in; on stores yes', async () => {
    await draw(<PrivacyScreen />);
    const toggle = await screen.findByTestId('data-licensing-consent');
    expect(toggle).not.toBeChecked();
    expect(screen.getByLabelText(DATA_LICENSING_COPY.label)).toBeTruthy();
    expect(screen.getByTestId('data-licensing-consent-state-silent_opt_in')).toHaveTextContent(
      DATA_LICENSING_STATE_WORDS.silent_opt_in,
    );
    expect(screen.getByText(DATA_LICENSING_COPY.afterwards)).toBeTruthy();

    await fireEvent.press(toggle);
    await waitFor(() => expect(screen.getByTestId('data-licensing-consent')).toBeChecked());
    expect(mockApi).toHaveBeenCalledWith(
      { method: 'PUT', path: '/me/data-licensing/consent', body: { granted: true } },
      expect.anything(),
    );
    expect(screen.getByTestId('data-licensing-consent-state-said_yes')).toBeTruthy();
    expect(screen.getByTestId('data-licensing-consent-notice')).toHaveTextContent('Saved.');

    await fireEvent.press(screen.getByTestId('data-licensing-consent'));
    await waitFor(() => expect(screen.getByTestId('data-licensing-consent')).not.toBeChecked());
    expect(stored.granted).toBe(false);
    expect(screen.getByTestId('data-licensing-consent-state-said_no')).toBeTruthy();
  });

  it('is on for silence under opt_out, and off stores no', async () => {
    stored = { granted: null, basis: 'opt_out' };
    await draw(<PrivacyScreen />);
    const toggle = await screen.findByTestId('data-licensing-consent');
    expect(toggle).toBeChecked();
    expect(screen.getByTestId('data-licensing-consent-state-silent_opt_out')).toBeTruthy();

    await fireEvent.press(toggle);
    await waitFor(() => expect(screen.getByTestId('data-licensing-consent')).not.toBeChecked());
    expect(stored.granted).toBe(false);
  });

  it('leaves the switch on the stored answer when the write is refused', async () => {
    await draw(<PrivacyScreen />);
    const toggle = await screen.findByTestId('data-licensing-consent');
    mockApi.mockRejectedValueOnce(new ApiError(503, { code: 'x', message: 'off' } as never));

    await fireEvent.press(toggle);
    expect(await screen.findByText(CONSENT_UNSAVED)).toBeTruthy();
    expect(screen.getByTestId('data-licensing-consent')).not.toBeChecked();
    expect(screen.getByTestId('data-licensing-consent-state-silent_opt_in')).toBeTruthy();
  });

  it('draws no switch when the answer cannot be read, and keeps the rest of the screen', async () => {
    mockApi.mockRejectedValue(new ApiError(503, { code: 'x', message: 'off' } as never));
    await draw(<PrivacyScreen />);
    expect(await screen.findByTestId('data-licensing-consent-unread')).toHaveTextContent(
      DATA_LICENSING_COPY.unread,
    );
    expect(screen.queryByTestId('data-licensing-consent')).toBeNull();
    expect(screen.getByTestId('privacy-hide-groups')).toBeTruthy();
  });
});
