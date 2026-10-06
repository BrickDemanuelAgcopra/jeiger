/**
 * The CMS, legal consent and ad slots on the phone — the screens and parts
 * (TASK-094h · `CMS-1`, `ADS-1`, `ADS-2`).
 *
 * What the phone decides, and nothing the API decides: that a slot draws
 * units, the ad-free note or nothing by `adSlotOutcome`; that every unit is
 * labelled Sponsored with the label leading its name, and a press reports the
 * click and opens the destination; that Remove ads carries the prompt into
 * `plansPath`; that search labels a sponsored result, reports its press and
 * names `ad` as its traffic source; that only position-0 bands are drawn and
 * an unsafe band link is not a link; that a dismissed announcement stays
 * dismissed for its version only; that the consent prompt asks about exactly
 * the documents `/me/legal` names, accepts the version shown with the served
 * language, re-reads, and says so when a newer version beat it; that the menu
 * draws nothing when unpublished; and that the legal and page screens tell a
 * bad address, an unpublished document and a superseded version apart.
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '@jeiger/ui-native';
import type {
  AdServeResponse,
  CmsAnnouncementView,
  FeedSection,
  LegalDocumentView,
  MyLegalStatus,
} from '@jeiger/contracts';

const mockAds = { adSlot: jest.fn(), reportAdClick: jest.fn() };
jest.mock('@/lib/api/ads', () => ({
  adSlot: (...a: unknown[]) => mockAds.adSlot(...a),
  reportAdClick: (...a: unknown[]) => mockAds.reportAdClick(...a),
}));

const mockCms = {
  cmsPage: jest.fn(),
  legalDocument: jest.fn(),
  legalDocumentVersion: jest.fn(),
  navigationMenu: jest.fn(),
  announcements: jest.fn(),
  myLegalStatus: jest.fn(),
  acceptLegalDocument: jest.fn(),
  cmsImage: jest.fn(async () => null),
};
jest.mock('@/lib/api/cms', () => {
  const actual = jest.requireActual<typeof import('@/lib/api/cms')>('@/lib/api/cms');
  return {
    isStaleVersion: actual.isStaleVersion,
    ...Object.fromEntries(
      Object.keys({
        cmsPage: 0,
        legalDocument: 0,
        legalDocumentVersion: 0,
        navigationMenu: 0,
        announcements: 0,
        myLegalStatus: 0,
        acceptLegalDocument: 0,
        cmsImage: 0,
      }).map((name) => [
        name,
        (...args: unknown[]) =>
          (mockCms as Record<string, (...a: unknown[]) => unknown>)[name]?.(...args),
      ]),
    ),
  };
});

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
  sessionState: () => ({ tokens: { accessToken: 'a', refreshToken: 'r' } }),
}));

const mockStored = new Map<string, string>();
jest.mock('@/lib/session/secure-store', () => ({
  loadPreference: async (name: string) => mockStored.get(name) ?? null,
  savePreference: async (name: string, value: string | null) => {
    if (value === null) mockStored.delete(name);
    else mockStored.set(name, value);
  },
}));

const mockRouter = { push: jest.fn() };
const mockParams: Record<string, string | undefined> = {};
jest.mock('expo-router', () => ({
  router: { push: (...args: unknown[]) => mockRouter.push(...args) },
  Link: ({ children }: { children: React.ReactNode }) => children,
  useLocalSearchParams: () => mockParams,
  useFocusEffect: (effect: () => void | (() => void)) => {
    const React = jest.requireActual<typeof import('react')>('react');
    React.useEffect(() => effect(), [effect]);
  },
}));
jest.mock('expo-web-browser', () => ({ openBrowserAsync: jest.fn(async () => undefined) }));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
}));

import { ApiError } from '@/lib/api/client';
import { AdSlot } from '@/components/ads/AdSlot';
import { AnnouncementBanners } from '@/components/cms/AnnouncementBanners';
import { CmsMenu, menuIconOf } from '@/components/cms/CmsMenu';
import { FeedBands } from '@/components/cms/FeedBands';
import { LegalConsent } from '@/components/cms/LegalConsent';
import { LegalScreen } from '@/components/cms/LegalScreen';
import { AD_COPY, CMS_COPY } from '@/lib/cms-copy';
import { resetPreferencesForTests } from '@/lib/game/preferences';
import SearchScreen from '../app/(tabs)/search';
import CmsPageScreen from '../app/p/[slug]';

const ID = (n: number): string => `9a999999-0000-4000-8000-${String(n).padStart(12, '0')}`;
const IMPRESSION = 'AbCdEfGhIjKlMnOpQrStUv';
const PROMPT = 'ZyXwVuTsRqPoNmLkJiHgFe';

/** Let the keychain hydration (a preference's first read) land inside act. */
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function wrap(node: React.ReactElement) {
  return render(<ThemeProvider>{node}</ThemeProvider>);
}

function served(overrides: Partial<AdServeResponse> = {}): AdServeResponse {
  return {
    units: [
      {
        impressionId: IMPRESSION,
        sponsored: true,
        placement: 'event_page',
        campaignId: ID(1),
        owner: { type: 'business', id: ID(2) },
        subject: { type: 'product', id: ID(3) },
        headline: 'Half-price pastries',
        body: 'Only this week.',
        cta: 'shop',
        image: null,
        destination: `/products/${ID(3)}`,
      },
    ],
    adFree: false,
    upgradePrompt: null,
    ...overrides,
  };
}

function legal(overrides: Partial<LegalDocumentView> = {}): LegalDocumentView {
  return {
    kind: 'terms',
    version: 2,
    requiresAcceptance: true,
    locale: 'es',
    title: 'Terms of Service (2026)',
    blocks: [{ type: 'paragraph', text: 'Be kind.' }],
    seo: { title: null, description: null },
    changeSummary: 'Shorter and plainer.',
    publishedAt: '2026-09-01T00:00:00.000Z',
    superseded: false,
    ...overrides,
  };
}

function status(needs: boolean, current: number | null = 2): MyLegalStatus {
  return {
    documents: [
      {
        kind: 'terms',
        currentVersion: current,
        requiredVersion: current,
        acceptedVersion: needs ? 1 : current,
        acceptedAt: null,
        needsAcceptance: needs,
      },
      {
        kind: 'privacy',
        currentVersion: 1,
        requiredVersion: null,
        acceptedVersion: null,
        acceptedAt: null,
        needsAcceptance: false,
      },
    ],
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockStored.clear();
  resetPreferencesForTests();
  for (const key of Object.keys(mockParams)) delete mockParams[key];
});

describe('AdSlot', () => {
  it('labels every unit Sponsored — first in its name — and a press reports, then opens', async () => {
    mockAds.adSlot.mockResolvedValue(served());
    await wrap(<AdSlot placement="event_page" pageSubjectId={ID(9)} />);

    const link = await screen.findByLabelText(`${AD_COPY.sponsored}: Half-price pastries`);
    expect(screen.getByTestId('ad-unit-label')).toHaveTextContent(AD_COPY.sponsored);
    expect(screen.getByText(AD_COPY.cta.shop)).toBeTruthy();
    expect(mockAds.adSlot).toHaveBeenCalledWith(
      expect.objectContaining({ placement: 'event_page', pageSubjectId: ID(9) }),
    );

    await fireEvent.press(link);
    expect(mockAds.reportAdClick).toHaveBeenCalledWith(IMPRESSION);
    expect(mockRouter.push).toHaveBeenCalledWith(`/products/${ID(3)}`);
    // No prompt minted, so no Remove ads.
    expect(screen.queryByTestId('remove-ads')).toBeNull();
  });

  it('offers Remove ads carrying the serve’s prompt into the plan screen', async () => {
    mockAds.adSlot.mockResolvedValue(
      served({ upgradePrompt: { promptId: PROMPT, expiresAt: '2026-09-28T00:00:00.000Z' } }),
    );
    await wrap(<AdSlot placement="group_page" />);
    await fireEvent.press(await screen.findByTestId('remove-ads'));
    expect(mockRouter.push).toHaveBeenCalledWith(`/plans?promptId=${PROMPT}`);
  });

  it('says the screen is ad-free rather than leaving a gap, and draws no unit', async () => {
    mockAds.adSlot.mockResolvedValue(served({ adFree: true }));
    await wrap(<AdSlot placement="product_feed" />);
    expect(await screen.findByText(AD_COPY.adFree)).toBeTruthy();
    expect(screen.queryByTestId('ad-unit')).toBeNull();
  });

  it('draws nothing at all for an empty serve', async () => {
    mockAds.adSlot.mockResolvedValue(served({ units: [] }));
    await wrap(<AdSlot placement="product_feed" />);
    await waitFor(() => expect(mockAds.adSlot).toHaveBeenCalled());
    expect(screen.queryByTestId('ad-slot-product_feed')).toBeNull();
    expect(screen.queryByTestId('ad-free-note')).toBeNull();
  });
});

describe('search', () => {
  it('labels a sponsored result, reports its press and names `ad` as the source', async () => {
    const card = (slug: string, sponsored: boolean) => ({
      id: slug,
      entityType: 'business',
      slug,
      name: slug === 'promoted' ? 'Promoted bakery' : 'Plain bakery',
      description: null,
      categories: [],
      badges: [],
      sponsored,
      ...(sponsored ? { ad: { impressionId: IMPRESSION } } : {}),
    });
    mockDiscovery.search.mockResolvedValue({
      items: [card('promoted', true), card('plain', false)],
    });
    await wrap(<SearchScreen />);
    await fireEvent.press(screen.getByTestId('search-submit'));

    expect(await screen.findByTestId('search-result-sponsored-promoted')).toBeTruthy();
    expect(screen.queryByTestId('search-result-sponsored-plain')).toBeNull();
    expect(screen.getByLabelText(`${AD_COPY.sponsored}: Promoted bakery`)).toBeTruthy();

    await fireEvent.press(screen.getByTestId('search-result-promoted'));
    expect(mockAds.reportAdClick).toHaveBeenCalledWith(IMPRESSION);
    expect(mockRouter.push).toHaveBeenLastCalledWith({
      pathname: '/biz/[slug]',
      params: { slug: 'promoted', via: 'ad' },
    });

    mockAds.reportAdClick.mockClear();
    await fireEvent.press(screen.getByTestId('search-result-plain'));
    expect(mockAds.reportAdClick).not.toHaveBeenCalled();
    expect(mockRouter.push).toHaveBeenLastCalledWith({
      pathname: '/biz/[slug]',
      params: { slug: 'plain', via: 'search' },
    });
  });
});

const band = (key: string, overrides: Partial<FeedSection> = {}): FeedSection => ({
  key,
  kind: 'hot_new',
  title: `Band ${key}`,
  subtitle: null,
  imageUrl: null,
  href: '/search',
  afterPosition: 0,
  items: [
    { title: 'Croissants', subtitle: 'Fresh', imageUrl: null, href: '/biz/bakery' },
    { title: 'Off-site', subtitle: null, imageUrl: null, href: 'https://evil.example' },
  ],
  ...overrides,
});

describe('FeedBands', () => {
  it('draws position-0 bands only, follows a safe path, and never an unsafe one', async () => {
    await wrap(
      <FeedBands
        sections={[
          band('top'),
          band('later', { afterPosition: 12 }),
          band('quotes', { kind: 'testimonials', href: '//evil' }),
        ]}
      />,
    );
    expect(screen.getByTestId('feed-band-top')).toBeTruthy();
    expect(screen.queryByTestId('feed-band-later')).toBeNull();

    await fireEvent.press(screen.getByLabelText('Croissants'));
    expect(mockRouter.push).toHaveBeenCalledWith('/biz/bakery');
    // The off-site item is drawn as text, not as a link.
    expect(screen.queryByLabelText('Off-site')).toBeNull();
    expect(screen.getAllByText('Off-site').length).toBeGreaterThan(0);
    // A testimonial band whose own link is unsafe keeps its title as plain text.
    expect(screen.getByText('Band quotes')).toBeTruthy();
    expect(screen.queryAllByRole('link', { name: 'Band quotes' })).toHaveLength(0);
  });

  it('draws nothing when no band is at the top', async () => {
    await wrap(<FeedBands sections={[band('later', { afterPosition: 3 })]} />);
    expect(screen.queryByTestId('feed-bands')).toBeNull();
  });
});

const announcement = (version: number): CmsAnnouncementView => ({
  key: 'autumn',
  version,
  tone: 'promotion',
  locale: 'en',
  title: 'Autumn meetups',
  body: 'Plenty on this week.',
  ctaLabel: null,
  href: '/p/autumn',
  external: false,
  dismissible: true,
  endsAt: null,
});

describe('AnnouncementBanners', () => {
  it('remembers a dismissal for that version only', async () => {
    mockCms.announcements.mockResolvedValue([announcement(1)]);
    const first = await wrap(<AnnouncementBanners />);
    const dismiss = await screen.findByLabelText(CMS_COPY.announcementDismiss('Autumn meetups'));
    await settle();
    await fireEvent.press(dismiss);
    await settle();
    expect(screen.queryByTestId('announcement-autumn')).toBeNull();
    expect(mockStored.get('jeiger.cms.dismissed.autumn.v1')).toBe('on');
    await first.unmount();

    // An edit is a new version, and shows again.
    mockCms.announcements.mockResolvedValue([announcement(2)]);
    const second = await wrap(<AnnouncementBanners />);
    expect(await screen.findByTestId('announcement-autumn')).toBeTruthy();
    await fireEvent.press(screen.getByText(CMS_COPY.announcementMore));
    expect(mockRouter.push).toHaveBeenCalledWith('/p/autumn');
    await settle();
    await second.unmount();
  });
});

describe('LegalConsent', () => {
  it('asks about exactly the documents /me/legal names, with the document’s own words', async () => {
    mockCms.myLegalStatus.mockResolvedValue(status(true));
    mockCms.legalDocument.mockResolvedValue(legal());
    await wrap(<LegalConsent />);

    expect(await screen.findByTestId('legal-consent-terms')).toBeTruthy();
    expect(screen.queryByTestId('legal-consent-privacy')).toBeNull();
    expect(screen.getByText(CMS_COPY.consentBody('Terms of Service (2026)'))).toBeTruthy();
    expect(screen.getByText('Shorter and plainer.')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('legal-consent-read-terms'));
    expect(mockRouter.push).toHaveBeenCalledWith('/legal/terms');
  });

  it('accepts the version shown in the language it was served, then re-reads', async () => {
    mockCms.myLegalStatus.mockResolvedValueOnce(status(true)).mockResolvedValue(status(false));
    mockCms.legalDocument.mockResolvedValue(legal());
    mockCms.acceptLegalDocument.mockResolvedValue({
      kind: 'terms',
      version: 2,
      acceptedAt: '2026-09-27T10:00:00.000Z',
    });
    await wrap(<LegalConsent />);

    await fireEvent.press(await screen.findByTestId('legal-consent-accept-terms'));
    expect(mockCms.acceptLegalDocument).toHaveBeenCalledWith({
      kind: 'terms',
      version: 2,
      locale: 'es',
    });
    await waitFor(() => expect(screen.queryByTestId('legal-consent')).toBeNull());
  });

  it('says a newer version was published when the API refuses the one shown', async () => {
    mockCms.myLegalStatus.mockResolvedValue(status(true));
    mockCms.legalDocument.mockResolvedValue(legal());
    mockCms.acceptLegalDocument.mockRejectedValue(
      new ApiError(409, { code: 'conflict', message: 'stale', fieldErrors: [] }),
    );
    await wrap(<LegalConsent />);
    await fireEvent.press(await screen.findByTestId('legal-consent-accept-terms'));
    expect(await screen.findByText(CMS_COPY.consentStale)).toBeTruthy();
  });

  it('uses the kind’s own label when the document read is of another version', async () => {
    mockCms.myLegalStatus.mockResolvedValue(status(true));
    mockCms.legalDocument.mockResolvedValue(legal({ version: 3 }));
    await wrap(<LegalConsent />);
    expect(await screen.findByText(CMS_COPY.consentBody('Terms of Service'))).toBeTruthy();
  });

  it('draws nothing when nothing needs accepting or the status cannot be read', async () => {
    mockCms.myLegalStatus.mockResolvedValue(status(false));
    await wrap(<LegalConsent />);
    await waitFor(() => expect(mockCms.myLegalStatus).toHaveBeenCalled());
    expect(screen.queryByTestId('legal-consent')).toBeNull();
    expect(mockCms.legalDocument).not.toHaveBeenCalled();
  });
});

describe('CmsMenu', () => {
  it('draws the published items and their children, and nothing when unpublished', async () => {
    mockCms.navigationMenu.mockResolvedValue([
      {
        id: 'help',
        label: 'Help centre',
        href: '/p/help',
        external: false,
        icon: 'star',
        children: [
          {
            id: 'status',
            label: 'Status page',
            href: 'https://status.example.com',
            external: true,
            icon: null,
            children: [],
          },
        ],
      },
    ]);
    const first = await wrap(<CmsMenu />);
    await fireEvent.press(await screen.findByTestId('cms-menu-help'));
    expect(mockRouter.push).toHaveBeenCalledWith('/p/help');
    expect(screen.getByTestId('cms-menu-status')).toBeTruthy();
    expect(mockCms.navigationMenu).toHaveBeenCalledWith('mobile');
    await first.unmount();

    mockCms.navigationMenu.mockResolvedValue([]);
    await wrap(<CmsMenu />);
    await waitFor(() => expect(mockCms.navigationMenu).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId('cms-menu')).toBeNull();
  });

  it('draws an icon only for a name this app has', () => {
    expect(menuIconOf('star')).toBe('star');
    expect(menuIconOf('not-an-icon')).toBeNull();
    expect(menuIconOf(null)).toBeNull();
  });
});

describe('legal and page screens', () => {
  it('reads the current version and states its version first', async () => {
    mockCms.legalDocument.mockResolvedValue(legal());
    await wrap(<LegalScreen kindSegment="terms" />);
    expect(await screen.findByTestId('legal-document-terms-v2')).toBeTruthy();
    expect(screen.getByTestId('legal-version')).toHaveTextContent(/Version 2/u);
    expect(screen.getByText('Be kind.')).toBeTruthy();
  });

  it('marks a superseded version and links to the current one', async () => {
    mockCms.legalDocumentVersion.mockResolvedValue(legal({ version: 1, superseded: true }));
    await wrap(<LegalScreen kindSegment="terms" versionSegment="1" />);
    expect(await screen.findByTestId('legal-superseded')).toBeTruthy();
    expect(mockCms.legalDocumentVersion).toHaveBeenCalledWith('terms', 1);
    await fireEvent.press(screen.getByTestId('legal-read-current'));
    expect(mockRouter.push).toHaveBeenCalledWith('/legal/terms');
  });

  it('says a document nobody published is not published, and a bad address is not found', async () => {
    mockCms.legalDocument.mockResolvedValue(null);
    const first = await wrap(<LegalScreen kindSegment="privacy" />);
    expect(await screen.findByTestId('legal-not-published')).toBeTruthy();
    await first.unmount();

    const second = await wrap(<LegalScreen kindSegment="cookies" />);
    expect(await screen.findByTestId('legal-missing')).toBeTruthy();
    await second.unmount();
    await wrap(<LegalScreen kindSegment="terms" versionSegment="01" />);
    expect(await screen.findByTestId('legal-missing')).toBeTruthy();
    expect(mockCms.legalDocumentVersion).not.toHaveBeenCalled();
  });

  it('asks nothing for a slug that is not one, and says a missing page is missing', async () => {
    mockParams['slug'] = 'Not A Slug';
    const first = await wrap(<CmsPageScreen />);
    expect(await screen.findByTestId('cms-page-missing')).toBeTruthy();
    expect(mockCms.cmsPage).not.toHaveBeenCalled();
    await first.unmount();

    mockParams['slug'] = 'help';
    mockCms.cmsPage.mockResolvedValue({
      slug: 'help',
      kind: 'help',
      locale: 'en',
      title: 'Help',
      summary: 'Answers.',
      blocks: [
        { type: 'heading', level: 2, text: 'Getting started' },
        { type: 'faq', question: 'Is it free?', answer: 'Mostly.' },
      ],
      seo: { title: null, description: null },
      ogMediaId: null,
      noindex: false,
      version: 1,
      publishedAt: '2026-09-01T00:00:00.000Z',
    });
    await wrap(<CmsPageScreen />);
    expect(await screen.findByTestId('cms-page-help')).toBeTruthy();
    expect(screen.queryByText('Mostly.')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Is it free?' }));
    expect(await screen.findByText('Mostly.')).toBeTruthy();
  });
});
