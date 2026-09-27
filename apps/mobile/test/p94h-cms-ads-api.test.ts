/**
 * The CMS, legal consent and ad slots on the phone — the API layer, the links
 * and the route files (TASK-094h · `CMS-1`, `ADS-1`, `ADS-2`).
 *
 * What is proved here rather than on a device: that every read a sponsored
 * card or a CMS item may be targeted by names the platform (q505) — the
 * masonry, search, the serve, a click, the menu and the announcements — and
 * that an acceptance records it; that a serve and a click never fail a screen;
 * that the masonry card keeps `sponsored` (the web's q840, on the phone); that
 * a page and a legal document tell "not published" from a failure while a
 * menu, the announcements and `/me/legal` fail to "nothing to draw"; that a
 * covered CMS picture is dropped; that a CMS link is followed only when it is
 * a safe path or an `https:` URL; and that every path a sponsored unit or a
 * CMS page can open has a screen file (q687 — typed routes are not checked in
 * CI).
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  AD_SUBJECT_TYPES,
  EMPTY_AD_SLOT,
  adDestinationOf,
  cmsPagePath,
  legalPath,
  legalVersionPath,
  plansPath,
  type MasonryCard,
} from '@jeiger/contracts';

const mockApi = jest.fn();
jest.mock('@/lib/api/client', () => {
  const actual = jest.requireActual<typeof import('@/lib/api/client')>('@/lib/api/client');
  return { ...actual, api: (...args: unknown[]) => mockApi(...args) };
});
const mockRouter = { push: jest.fn() };
jest.mock('expo-router', () => ({
  router: { push: (...args: unknown[]) => mockRouter.push(...args) },
}));
const mockBrowser = { open: jest.fn(async (..._args: unknown[]) => ({ type: 'opened' })) };
jest.mock('expo-web-browser', () => ({
  openBrowserAsync: (...args: unknown[]) => mockBrowser.open(...args),
}));

import { adSlot, reportAdClick } from '@/lib/api/ads';
import {
  acceptLegalDocument,
  announcements,
  cmsImage,
  cmsPage,
  isStaleVersion,
  legalDocument,
  legalDocumentVersion,
  myLegalStatus,
  navigationMenu,
} from '@/lib/api/cms';
import { ApiError } from '@/lib/api/client';
import { search } from '@/lib/api/discovery';
import { masonryPage, toFeedProduct } from '@/lib/api/feed';
import { cmsLinkTarget, openCmsLink } from '@/lib/cms-links';
import { clientPlatform } from '@/lib/platform';

const APP = join(__dirname, '..', 'app');
const ID = (n: number): string => `9a888888-0000-4000-8000-${String(n).padStart(12, '0')}`;
const IMPRESSION = 'AbCdEfGhIjKlMnOpQrStUv';

/** Run the request through the schema the caller passed, as the real client does. */
function answering(...payloads: unknown[]): void {
  let call = 0;
  mockApi.mockImplementation(
    async (_request: unknown, schema: { '~standard': { validate: (v: unknown) => unknown } }) => {
      const payload = payloads[Math.min(call, payloads.length - 1)];
      call += 1;
      if (payload instanceof Error) throw payload;
      const result = (await schema['~standard'].validate(payload)) as {
        value?: unknown;
        issues?: unknown;
      };
      if (result.issues !== undefined) throw new Error('schema refused the fixture');
      return result.value;
    },
  );
}

function refused(status: number): ApiError {
  return new ApiError(status, { code: 'not_found', message: 'refused', fieldErrors: [] });
}

function lastRequest(): { path: string; method?: string; body?: unknown; platform?: string } {
  const call = mockApi.mock.calls.at(-1);
  if (call === undefined) throw new Error('no request was made');
  return call[0] as { path: string; method?: string; body?: unknown; platform?: string };
}

function unit(overrides: Record<string, unknown> = {}) {
  return {
    impressionId: IMPRESSION,
    sponsored: true,
    placement: 'event_page',
    campaignId: ID(1),
    owner: { type: 'business', id: ID(2) },
    subject: { type: 'product', id: ID(3) },
    headline: 'Half-price pastries',
    body: null,
    cta: 'shop',
    image: null,
    destination: `/products/${ID(3)}`,
    ...overrides,
  };
}

beforeEach(() => {
  mockApi.mockReset();
  mockRouter.push.mockReset();
  mockBrowser.open.mockClear();
});

describe('the platform (q505)', () => {
  it('is ios on iOS and android everywhere else', () => {
    expect(clientPlatform('ios')).toBe('ios');
    expect(clientPlatform('android')).toBe('android');
    expect(clientPlatform('web')).toBe('android');
  });

  it('rides the masonry, search, the serve, a click, the menu and the announcements', async () => {
    const platform = clientPlatform();

    mockApi.mockRejectedValue(new Error('offline'));
    await masonryPage();
    expect(lastRequest().platform).toBe(platform);

    await search({ q: 'pastries' }).catch(() => undefined);
    expect(lastRequest().platform).toBe(platform);

    await adSlot({ placement: 'event_page' });
    expect(lastRequest().platform).toBe(platform);
    expect(lastRequest().path).toContain(`platform=${platform}`);

    await navigationMenu('mobile');
    expect(lastRequest().path).toBe(`/cms/navigation/mobile?platform=${platform}`);
    expect(lastRequest().platform).toBe(platform);

    await announcements();
    expect(lastRequest().path).toBe(`/cms/announcements?platform=${platform}`);

    mockApi.mockResolvedValue({ destination: null });
    reportAdClick(IMPRESSION);
    expect(lastRequest()).toMatchObject({
      method: 'POST',
      path: '/ads/clicks',
      body: { impressionId: IMPRESSION },
      platform,
    });
  });
});

describe('ad slots', () => {
  it('asks for the placement with the screen’s own facts, and never names a missing one', async () => {
    answering({ units: [unit()], adFree: false, upgradePrompt: null });
    const slot = await adSlot({
      placement: 'product_feed',
      pageSubjectId: ID(9),
      categoryId: ID(8),
      locationId: undefined,
    });
    expect(slot.units).toHaveLength(1);
    const path = new URL(`https://x${lastRequest().path}`);
    expect(path.pathname).toBe('/ads/serve');
    expect(path.searchParams.get('placement')).toBe('product_feed');
    expect(path.searchParams.get('pageSubjectId')).toBe(ID(9));
    expect(path.searchParams.get('categoryId')).toBe(ID(8));
    expect(path.searchParams.has('locationId')).toBe(false);
  });

  it('turns every failure — a refusal, no answer, a drifted shape — into the empty slot', async () => {
    for (const failure of [refused(503), refused(404), new Error('offline')]) {
      answering(failure);
      // oxlint-disable-next-line no-await-in-loop -- one shared mock, so one serve at a time.
      await expect(adSlot({ placement: 'group_page' })).resolves.toEqual(EMPTY_AD_SLOT);
    }
    answering({ units: [unit({ sponsored: false })], adFree: false, upgradePrompt: null });
    await expect(adSlot({ placement: 'group_page' })).resolves.toEqual(EMPTY_AD_SLOT);
  });

  it('reports a click without waiting or throwing, and never a missing or malformed impression', async () => {
    mockApi.mockRejectedValue(new Error('offline'));
    expect(() => reportAdClick(IMPRESSION)).not.toThrow();
    await Promise.resolve();
    expect(mockApi).toHaveBeenCalledTimes(1);

    mockApi.mockClear();
    reportAdClick(undefined);
    reportAdClick('not-an-impression');
    expect(mockApi).not.toHaveBeenCalled();
  });

  it('keeps `sponsored` on a masonry card so ProductCard labels it (q840 on the phone)', () => {
    const card = {
      productId: ID(4),
      name: 'Croissant',
      businessName: 'Bakery',
      priceMinor: 300,
      currency: 'GBP',
      image: { aspect: 1, variants: [{ url: 'https://cdn.example/a.webp', width: 400 }] },
      featured: false,
      sponsored: true,
    } as unknown as MasonryCard;
    expect(toFeedProduct(card, 200).sponsored).toBe(true);
    expect(toFeedProduct({ ...card, sponsored: false }, 200).sponsored).toBeUndefined();
  });
});

describe('CMS reads', () => {
  const PAGE = {
    slug: 'help',
    kind: 'help',
    locale: 'en',
    title: 'Help',
    summary: null,
    blocks: [{ type: 'paragraph', text: 'Hello.' }],
    seo: { title: null, description: null },
    ogMediaId: null,
    noindex: false,
    version: 1,
    publishedAt: '2026-09-01T00:00:00.000Z',
  };
  const TERMS = {
    kind: 'terms',
    version: 2,
    requiresAcceptance: true,
    locale: 'en',
    title: 'Terms',
    blocks: [],
    seo: { title: null, description: null },
    changeSummary: 'Shorter.',
    publishedAt: '2026-09-01T00:00:00.000Z',
    superseded: false,
  };

  it('tells "not published" (404 → null) from a failure (throws) for a page and a legal text', async () => {
    answering(PAGE);
    await expect(cmsPage('help')).resolves.toMatchObject({ slug: 'help' });
    expect(lastRequest().path).toBe('/cms/pages/help');

    answering(refused(404));
    await expect(cmsPage('help')).resolves.toBeNull();
    await expect(legalDocument('terms')).resolves.toBeNull();
    await expect(legalDocumentVersion('terms', 1)).resolves.toBeNull();
    expect(lastRequest().path).toBe('/cms/legal/terms/versions/1');

    answering(refused(500));
    await expect(cmsPage('help')).rejects.toBeInstanceOf(ApiError);
    await expect(legalDocument('terms')).rejects.toBeInstanceOf(ApiError);

    answering(TERMS);
    await expect(legalDocument('terms')).resolves.toMatchObject({ version: 2 });
  });

  it('draws nothing — never an error — when a menu, the announcements or /me/legal cannot be read', async () => {
    answering(refused(500));
    await expect(navigationMenu('mobile')).resolves.toEqual([]);
    await expect(announcements()).resolves.toEqual([]);
    await expect(myLegalStatus()).resolves.toBeNull();
  });

  it('records the platform and the served language with an acceptance, and names a stale version', async () => {
    answering({ kind: 'terms', version: 2, acceptedAt: '2026-09-27T10:00:00.000Z' });
    await acceptLegalDocument({ kind: 'terms', version: 2, locale: 'es' });
    expect(lastRequest()).toMatchObject({
      method: 'POST',
      path: '/me/legal/acceptances',
      body: { kind: 'terms', version: 2, locale: 'es', platform: clientPlatform() },
    });

    await acceptLegalDocument({ kind: 'terms', version: 2, locale: null });
    expect(lastRequest().body).toEqual({ kind: 'terms', version: 2, platform: clientPlatform() });

    expect(isStaleVersion(refused(409))).toBe(true);
    expect(isStaleVersion(refused(400))).toBe(false);
    expect(isStaleVersion(new Error('offline'))).toBe(false);
  });

  it('drops a covered, pending or unreadable CMS picture and draws the largest approved rung', async () => {
    const media = (overrides: Record<string, unknown>) => ({
      id: ID(5),
      status: 'approved',
      sensitive: false,
      variants: {
        medium: { url: 'https://cdn.example/m.webp', width: 800, height: 600 },
        large: { signedUrl: 'https://cdn.example/l.webp', width: 1600, height: 1200 },
      },
      ...overrides,
    });
    // `mediaItem` parses with the full media schema; here the API layer's own rule is the subject.
    mockApi.mockResolvedValueOnce(media({}));
    await expect(cmsImage(ID(5))).resolves.toEqual({
      url: 'https://cdn.example/l.webp',
      width: 1600,
      height: 1200,
    });
    mockApi.mockResolvedValueOnce(media({ sensitive: true }));
    await expect(cmsImage(ID(5))).resolves.toBeNull();
    mockApi.mockResolvedValueOnce(media({ status: 'pending' }));
    await expect(cmsImage(ID(5))).resolves.toBeNull();
    mockApi.mockResolvedValueOnce(media({ variants: {} }));
    await expect(cmsImage(ID(5))).resolves.toBeNull();
    mockApi.mockRejectedValueOnce(refused(404));
    await expect(cmsImage(ID(5))).resolves.toBeNull();
  });
});

describe('CMS links', () => {
  it('follows a safe path in the app and an https URL in the browser, and nothing else', () => {
    expect(cmsLinkTarget('/p/help')).toEqual({ kind: 'screen', path: '/p/help' });
    expect(cmsLinkTarget('https://example.com/x')).toEqual({
      kind: 'external',
      url: 'https://example.com/x',
    });
    for (const unsafe of [
      null,
      'http://example.com',
      'javascript:alert(1)',
      '//evil.example',
      'p/help',
      '/\\evil',
      'https:nothing',
    ]) {
      expect(cmsLinkTarget(unsafe)).toBeNull();
    }

    openCmsLink('/legal/terms');
    expect(mockRouter.push).toHaveBeenCalledWith('/legal/terms');
    openCmsLink('https://example.com/x');
    expect(mockBrowser.open).toHaveBeenCalledWith('https://example.com/x');
    mockRouter.push.mockClear();
    openCmsLink('//evil.example');
    expect(mockRouter.push).not.toHaveBeenCalled();
  });
});

describe('every path these features open has a screen file (q687)', () => {
  const file = (...segments: string[]) => existsSync(join(APP, ...segments));

  it('a sponsored unit’s destination, for every subject type', () => {
    const files: Record<string, string[]> = {
      businesses: ['businesses', '[businessId].tsx'],
      products: ['products', '[productId].tsx'],
      events: ['events', '[eventId]', 'index.tsx'],
    };
    for (const type of AD_SUBJECT_TYPES) {
      const [, segment] = adDestinationOf({ type, id: ID(1) }).split('/');
      const expected = files[segment ?? ''];
      expect(expected).toBeDefined();
      expect(file(...(expected ?? []))).toBe(true);
    }
  });

  it('Remove ads, a CMS page and both legal routes', () => {
    expect(plansPath({ promptId: IMPRESSION }).split('?')[0]).toBe('/plans');
    expect(file('plans.tsx')).toBe(true);
    expect(cmsPagePath('help')).toBe('/p/help');
    expect(file('p', '[slug].tsx')).toBe(true);
    expect(legalPath('terms')).toBe('/legal/terms');
    expect(file('legal', '[kind]', 'index.tsx')).toBe(true);
    expect(legalVersionPath('terms', 3)).toBe('/legal/terms/versions/3');
    expect(file('legal', '[kind]', 'versions', '[version].tsx')).toBe(true);
  });
});
