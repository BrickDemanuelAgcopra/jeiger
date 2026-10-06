/**
 * TASK-101n · q987, q996 (`ADS-3`; ADR-144 §5, ADR-145 §3) on the phone.
 *
 * - An organization's unit, search result and masonry card carry the unit's id
 *   (`jeiger_unit`) to the screen they open; a business's never does.
 * - `/businesses/:id` keeps the id on its way to the listing, and the
 *   listing's Website hands it to the brand's own site.
 * - Each surface draws the creative's words, the co-brand partner and a call
 *   button to the campaign's tracking number.
 * - TASK-101p (q987): a masonry Visit hands an organization's unit id to the
 *   product's site, and a sponsored visit's listing offers a counter code.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Linking } from 'react-native';
import { ThemeProvider } from '@jeiger/ui-native';
import type { AdServeResponse, MasonryCard } from '@jeiger/contracts';

const mockAds = { adSlot: jest.fn(), reportAdClick: jest.fn(), counterCode: jest.fn() };
jest.mock('@/lib/api/ads', () => ({
  adSlot: (...a: unknown[]) => mockAds.adSlot(...a),
  reportAdClick: (...a: unknown[]) => mockAds.reportAdClick(...a),
  counterCode: (...a: unknown[]) => mockAds.counterCode(...a),
}));
const mockDiscovery = {
  search: jest.fn(),
  searchFilters: jest.fn(async (..._args: unknown[]) => null),
};
jest.mock('@/lib/api/discovery', () => ({
  search: (...a: unknown[]) => mockDiscovery.search(...a),
  searchFilters: (...a: unknown[]) => mockDiscovery.searchFilters(...a),
}));
jest.mock('@/components/search/VoiceSearchButton', () => ({ VoiceSearchButton: () => null }));
jest.mock('@/lib/session/session-store', () => ({
  sessionState: () => ({ status: 'signedOut' }),
  useSession: () => ({ status: 'signedOut' }),
}));

const mockRouter = { push: jest.fn() };
const mockParams: Record<string, string | undefined> = {};
const mockRedirects: unknown[] = [];
jest.mock('expo-router', () => ({
  router: { push: (...args: unknown[]) => mockRouter.push(...args) },
  Link: ({ children }: { children: React.ReactNode }) => children,
  Redirect: ({ href }: { href: unknown }) => {
    mockRedirects.push(href);
    return null;
  },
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

import { AdSlot } from '@/components/ads/AdSlot';
import { CounterCodeCard } from '@/components/ads/CounterCodeCard';
import {
  forgetAdHandoffs,
  rememberAdHandoff,
  unitParams,
  visitUrlFor,
  websiteFor,
} from '@/lib/ad-handoff';
import { ApiError } from '@/lib/api/client';
import { cardForProduct, toFeedProduct } from '@/lib/api/feed';
import { AD_COPY } from '@/lib/cms-copy';
import SearchScreen from '../app/(tabs)/search';
import BusinessById from '../app/businesses/[businessId]';

const ID = (n: number): string => `9a999999-0000-4000-8000-${String(n).padStart(12, '0')}`;
const UNIT = 'AbCdEfGhIjKlMnOpQrStUv';
const PHONE = '+442071230000';
const LOGO = { url: 'https://cdn.test/logo-thumb.webp', width: 160, height: 160 };
const CREATIVE = {
  headline: 'Fresh at Leeds',
  body: 'Open late tonight',
  cta: 'view' as const,
  coBrand: { businessId: ID(7), name: 'Corner Café', logo: LOGO },
};

function wrap(node: React.ReactElement) {
  return render(<ThemeProvider>{node}</ThemeProvider>);
}

function served(owner: 'business' | 'organization'): AdServeResponse {
  return {
    units: [
      {
        impressionId: UNIT,
        sponsored: true,
        placement: 'event_page',
        campaignId: ID(1),
        owner: { type: owner, id: ID(2) },
        subject: { type: 'business', id: ID(3) },
        headline: 'Brand week',
        body: null,
        cta: 'view',
        image: null,
        destination: `/businesses/${ID(3)}`,
        ...(owner === 'organization'
          ? {
              trackingPhone: PHONE,
              coBrand: { businessId: ID(7), name: 'Corner Café', logo: LOGO },
            }
          : {}),
      },
    ],
    adFree: false,
    upgradePrompt: null,
  };
}

let openURL: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  forgetAdHandoffs();
  mockRedirects.length = 0;
  for (const key of Object.keys(mockParams)) delete mockParams[key];
  openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
});

describe('AdSlot', () => {
  it('opens an organization’s unit with its id, draws its partner and dials its number', async () => {
    mockAds.adSlot.mockResolvedValue(served('organization'));
    await wrap(<AdSlot placement="event_page" />);

    expect(await screen.findByTestId('ad-unit-co-brand')).toHaveTextContent(
      AD_COPY.coBrand('Corner Café'),
    );
    // q998 · the partner's logo beside its name.
    expect(screen.getByTestId('ad-unit-co-brand-logo').props.source).toEqual([{ uri: LOGO.url }]);
    await fireEvent.press(screen.getByLabelText(`${AD_COPY.sponsored}: Brand week`));
    expect(mockRouter.push).toHaveBeenCalledWith(`/businesses/${ID(3)}?jeiger_unit=${UNIT}`);

    await fireEvent.press(screen.getByTestId('ad-unit-call'));
    expect(openURL).toHaveBeenCalledWith(`tel:${PHONE}`);
  });

  it('opens a business’s unit unchanged, with no partner and no call button', async () => {
    mockAds.adSlot.mockResolvedValue(served('business'));
    await wrap(<AdSlot placement="event_page" />);
    await fireEvent.press(await screen.findByLabelText(`${AD_COPY.sponsored}: Brand week`));
    expect(mockRouter.push).toHaveBeenCalledWith(`/businesses/${ID(3)}`);
    expect(screen.queryByTestId('ad-unit-co-brand')).toBeNull();
    expect(screen.queryByTestId('ad-unit-call')).toBeNull();
  });
});

describe('search', () => {
  it('draws an organization’s creative and call button, and carries its id to the listing', async () => {
    mockDiscovery.search.mockResolvedValue({
      items: [
        {
          id: ID(3),
          entityType: 'business',
          slug: 'brand-leeds',
          name: 'Brand Leeds',
          description: 'Matched words',
          categories: [],
          badges: [],
          sponsored: true,
          ad: { impressionId: UNIT, trackingPhone: PHONE, creative: CREATIVE },
        },
      ],
    });
    await wrap(<SearchScreen />);
    await fireEvent.press(screen.getByTestId('search-submit'));

    expect(await screen.findByText('Fresh at Leeds')).toBeTruthy();
    expect(screen.getByText('Open late tonight')).toBeTruthy();
    expect(screen.getByTestId('ad-co-brand')).toHaveTextContent(AD_COPY.coBrand('Corner Café'));
    expect(screen.getByTestId('ad-co-brand-logo').props.source).toEqual([{ uri: LOGO.url }]);
    // The creative replaces the matched description.
    expect(screen.queryByText('Matched words')).toBeNull();

    await fireEvent.press(screen.getByTestId('search-result-call-brand-leeds'));
    expect(openURL).toHaveBeenCalledWith(`tel:${PHONE}`);

    await fireEvent.press(screen.getByTestId('search-result-brand-leeds'));
    expect(mockRouter.push).toHaveBeenLastCalledWith({
      pathname: '/biz/[slug]',
      params: { slug: 'brand-leeds', via: 'ad', jeiger_unit: UNIT },
    });
  });
});

describe('the masonry card', () => {
  it('carries the creative and a tel: link for an organization’s card only', () => {
    const card = {
      productId: ID(4),
      name: 'Oat latte',
      businessName: 'Brand Leeds',
      priceMinor: 350,
      currency: 'GBP',
      featured: false,
      sponsored: true,
      image: { aspect: 1.25, variants: [] },
      ad: { impressionId: UNIT, trackingPhone: PHONE, creative: CREATIVE },
    } as unknown as MasonryCard;
    expect(toFeedProduct(card, 180)).toMatchObject({
      promotion: {
        headline: 'Fresh at Leeds',
        body: 'Open late tonight',
        coBrandLabel: AD_COPY.coBrand('Corner Café'),
        coBrandLogoUrl: LOGO.url,
      },
      callHref: `tel:${PHONE}`,
    });
    const plain = toFeedProduct({ ...card, ad: { impressionId: UNIT } } as MasonryCard, 180);
    expect(plain.promotion).toBeUndefined();
    expect(plain.callHref).toBeUndefined();
  });
});

describe('the masonry card pressed (TASK-101o)', () => {
  it('is the copy the feed drew, not the first card with its product id', () => {
    const base = {
      productId: ID(4),
      name: 'Oat latte',
      businessName: 'Brand Leeds',
      priceMinor: 350,
      currency: 'GBP',
      featured: false,
      image: { aspect: 1.25, variants: [] },
    };
    const cards = [
      { ...base, sponsored: false },
      { ...base, sponsored: true, ad: { impressionId: UNIT } },
      { ...base, sponsored: true, ad: { impressionId: 'ZyXwVuTsRqPoNmLkJiHgFe' } },
    ] as unknown as MasonryCard[];
    const products = cards.map((card) => toFeedProduct(card, 180));
    expect(cardForProduct(cards, products, products[2]!)?.ad?.impressionId).toBe(
      'ZyXwVuTsRqPoNmLkJiHgFe',
    );
    expect(cardForProduct(cards, products, products[0]!)?.sponsored).toBe(false);
    // A product from an earlier render falls back to its id.
    expect(cardForProduct(cards, products, { ...products[1]! })).toBe(cards[0]);
  });
});

describe('the hand-off', () => {
  it('keeps the id on the way from /businesses/:id to the listing, and drops a bad one', async () => {
    Object.assign(mockParams, { businessId: ID(3), jeiger_unit: UNIT });
    await wrap(<BusinessById />);
    Object.assign(mockParams, { jeiger_unit: 'not-a-unit' });
    await wrap(<BusinessById />);
    expect(mockRedirects).toEqual([
      { pathname: '/biz/[slug]', params: { slug: ID(3), jeiger_unit: UNIT } },
      { pathname: '/biz/[slug]', params: { slug: ID(3) } },
    ]);
  });

  it('hands a remembered id to that listing’s website only', () => {
    rememberAdHandoff(ID(3), UNIT);
    rememberAdHandoff(ID(5), 'not-a-unit');
    expect(websiteFor(ID(3), 'https://brand.example/leeds')).toBe(
      `https://brand.example/leeds?jeiger_unit=${UNIT}`,
    );
    expect(websiteFor(ID(5), 'https://other.example')).toBe('https://other.example');
    expect(unitParams(undefined)).toEqual({});
    expect(unitParams(UNIT)).toEqual({ jeiger_unit: UNIT });
  });
});

describe('a masonry Visit (TASK-101p)', () => {
  it('hands an organization’s unit id to the product’s site, and nothing else’s', () => {
    const site = 'https://brand.example/croissant?ref=feed#buy';
    expect(visitUrlFor({ visitUrl: site, ad: { impressionId: UNIT, creative: CREATIVE } })).toBe(
      `https://brand.example/croissant?ref=feed&jeiger_unit=${UNIT}#buy`,
    );
    expect(visitUrlFor({ visitUrl: site, ad: { impressionId: UNIT } })).toBe(site);
    expect(visitUrlFor({ visitUrl: site, ad: undefined })).toBe(site);
    expect(visitUrlFor({ visitUrl: null, ad: { impressionId: UNIT, creative: CREATIVE } })).toBe(
      null,
    );
  });
});

describe('the counter code (TASK-101p)', () => {
  it('draws nothing on a listing no sponsored press opened', async () => {
    await wrap(<CounterCodeCard businessId={ID(3)} />);
    expect(screen.queryByTestId('counter-code')).toBeNull();
  });

  it('asks for the remembered unit’s code on press and shows it grouped for a till', async () => {
    mockAds.counterCode.mockResolvedValue({
      code: 'ABCD2345',
      expiresAt: '2026-11-11T12:00:05.000Z',
    });
    rememberAdHandoff(ID(3), UNIT);
    await wrap(<CounterCodeCard businessId={ID(3)} />);
    expect(mockAds.counterCode).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByTestId('counter-code-show'));

    await waitFor(() =>
      expect(screen.getByTestId('counter-code-value')).toHaveTextContent('ABCD-2345'),
    );
    expect(mockAds.counterCode).toHaveBeenCalledWith(UNIT);
  });

  it('says the offer has ended when the API no longer knows the unit', async () => {
    mockAds.counterCode.mockRejectedValue(
      new ApiError(422, {
        code: 'unprocessable_entity',
        message: 'No clicked unit has that id.',
        fieldErrors: [],
        details: { reason: 'unknown_unit' },
      } as never),
    );
    rememberAdHandoff(ID(3), UNIT);
    await wrap(<CounterCodeCard businessId={ID(3)} />);
    await fireEvent.press(screen.getByTestId('counter-code-show'));
    await waitFor(() =>
      expect(screen.getByTestId('counter-code-error')).toHaveTextContent(AD_COPY.counter.expired),
    );
  });
});
