/**
 * The rules and readers behind the Part K phone screens (TASK-321b, TASK-328,
 * TASK-336, TASK-338, TASK-339): what the phone says about a voucher, which
 * slideshow item is a video it may play, the page that plays it, the brand
 * locator's one reading, a click-out that names nobody, and that each path
 * the site uses has a screen here.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { VOUCHER_STATUSES, type MediaView, type Voucher } from '@jeiger/contracts';

const mockApi = jest.fn();
jest.mock('@/lib/api/client', () => {
  const actual = jest.requireActual<typeof import('@/lib/api/client')>('@/lib/api/client');
  return { ...actual, api: (...args: unknown[]) => mockApi(...args) };
});

const mockFetchVoid = jest.fn();
jest.mock('@/lib/api/http', () => {
  const actual = jest.requireActual<typeof import('@/lib/api/http')>('@/lib/api/http');
  return { ...actual, fetchVoid: (...args: unknown[]) => mockFetchVoid(...args) };
});

const mockMediaItem = jest.fn();
jest.mock('@/lib/api/media', () => ({ mediaItem: (...a: unknown[]) => mockMediaItem(...a) }));

jest.mock('expo-location', () => ({
  Accuracy: { Balanced: 3 },
  requestForegroundPermissionsAsync: jest.fn(),
  hasServicesEnabledAsync: jest.fn(),
  getCurrentPositionAsync: jest.fn(),
}));
jest.mock('expo-crypto', () => ({ randomUUID: () => '0193a7c2-5d1e-4b3f-8a9c-0000000005ff' }));
jest.mock('expo-web-browser', () => ({ openBrowserAsync: jest.fn() }));

import { listingExtras, publishedPortfolio } from '@/lib/api/business-page';
import { ApiError } from '@/lib/api/client';
import { recordClickOut } from '@/lib/api/click-outs';
import { listingOrganization, organizationPage } from '@/lib/api/organization-page';
import { projectMatches } from '@/lib/api/services';
import { myVouchers, voucherShopUrl, vouchersOnSale } from '@/lib/api/vouchers';
import { brandOriginOf, locateForBrand, type BrandLocatorPort } from '@/lib/brand-locator';
import { pathFromDeepLink } from '@/lib/deep-links';
import { PORTFOLIO_ROLE_LABEL, albumFacts } from '@/lib/portfolio-copy';
import { mediaUrlAdmitted, slideshowSlides } from '@/lib/profile-media';
import { serviceMatchDetail } from '@/lib/services-copy';
import { PAGE_POLICY, attributeEscaped, videoPageHtml, videoPageMayLoad } from '@/lib/video-page';
import {
  VOUCHER_STATUS_LABEL,
  voucherDay,
  voucherHeldExpiry,
  voucherLeft,
  voucherOfferExpiry,
  voucherRemaining,
  voucherTerms,
  vouchersOnSaleLabel,
} from '@/lib/voucher-copy';

const ID = (n: number): string => `9a338339-0000-4000-8000-${String(n).padStart(12, '0')}`;
const CDN = 'http://localhost:9000/media';

const failure = (status: number) =>
  new ApiError(status, { code: 'not_found', message: 'No.', fieldErrors: [] });

beforeEach(() => {
  mockApi.mockReset();
  mockFetchVoid.mockReset();
  mockMediaItem.mockReset();
});

/* ------------------------------------------------------------- vouchers */

describe('what the phone says about a voucher', () => {
  it('words a deal by what is paid, what it is worth and what that saves', () => {
    expect(voucherTerms({ kind: 'deal', paidMinor: 3000, faceMinor: 5000, currency: 'USD' })).toBe(
      'Pay $30.00 for $50.00 of value — 40% off.',
    );
    expect(
      voucherTerms({ kind: 'gift_certificate', paidMinor: 2500, faceMinor: 2500, currency: 'USD' }),
    ).toBe('Pay $25.00; it is worth $25.00.');
  });

  it('says the paid part never expires, with or without a promotional end', () => {
    expect(voucherOfferExpiry({ paidMinor: 3000, currency: 'USD', promoEndsAt: null })).toBe(
      'What you pay never expires.',
    );
    const ends = '2027-03-01T00:00:00.000Z';
    expect(voucherOfferExpiry({ paidMinor: 3000, currency: 'USD', promoEndsAt: ends })).toBe(
      `The extra value ends ${voucherDay(ends)}. The $30.00 you pay never expires.`,
    );
    // Midnight UTC is that day everywhere, not the evening before west of Greenwich.
    expect(voucherDay(ends)).toMatch(/\b1\b/u);
    expect(voucherDay(ends)).toMatch(/2027/u);
  });

  it('splits what is left into its paid and extra parts', () => {
    const balance = {
      paidLeftMinor: 1000,
      promoLeftMinor: 2000,
      redeemableMinor: 3000,
      promoExpired: false,
    };
    expect(voucherLeft({ balance, currency: 'USD' })).toBe(
      '$30.00 left: $10.00 paid value and $20.00 extra value.',
    );
    expect(voucherHeldExpiry({ balance, promoEndsAt: null })).toBe('It never expires.');
    expect(
      voucherHeldExpiry({
        balance: { ...balance, promoExpired: true },
        promoEndsAt: '2026-01-01T00:00:00.000Z',
      }),
    ).toBe('The extra value has ended; the paid value never does.');
  });

  it('counts what is left and what is on sale', () => {
    expect(voucherRemaining(0)).toBe('None left');
    expect(voucherRemaining(3)).toBe('3 left');
    expect(vouchersOnSaleLabel(1)).toBe('1 deal or gift certificate on sale');
    expect(vouchersOnSaleLabel(4)).toBe('4 deals and gift certificates on sale');
  });

  it('holds every status to the web’s word for it', () => {
    const web = JSON.parse(readFileSync(join(__dirname, '../../web/messages/en.json'), 'utf8')) as {
      vouchers: { mine: { status: Record<string, string> } };
    };
    for (const status of VOUCHER_STATUSES) {
      expect(VOUCHER_STATUS_LABEL[status]).toBe(web.vouchers.mine.status[status]);
    }
  });

  it('reads nothing on sale for any failure, and builds the site’s page for the card', async () => {
    mockApi.mockRejectedValue(failure(500));
    await expect(vouchersOnSale(ID(1))).resolves.toEqual([]);
    expect(mockApi.mock.calls[0]?.[0]).toEqual({ path: `/businesses/${ID(1)}/vouchers-on-sale` });
    expect(voucherShopUrl('nori ramen')).toMatch(/\/biz\/nori%20ramen\/vouchers$/u);
  });

  it('throws when a person’s own vouchers cannot be read, rather than show an empty wallet', async () => {
    mockApi.mockRejectedValue(failure(500));
    await expect(myVouchers()).rejects.toBeInstanceOf(ApiError);
    const held = [{ id: ID(2) } as unknown as Voucher];
    mockApi.mockResolvedValue({ items: held });
    await expect(myVouchers()).resolves.toBe(held);
  });
});

/* ------------------------------------------------------------ slideshow */

function media(overrides: Partial<MediaView> & { variants: MediaView['variants'] }): MediaView {
  return {
    id: ID(10),
    status: 'approved',
    sensitive: false,
    ...overrides,
  } as MediaView;
}

const rung = (url: string) => ({ url, width: 640, height: 480 }) as MediaView['variants']['small'];

describe('the slideshow', () => {
  it('admits HTTPS and the build’s own CDN, and nothing else', () => {
    expect(mediaUrlAdmitted('https://cdn.example.test/a.mp4', CDN)).toBe(true);
    expect(mediaUrlAdmitted(`${CDN}/a.mp4`, CDN)).toBe(true);
    expect(mediaUrlAdmitted('http://elsewhere.test/a.mp4', CDN)).toBe(false);
    // A host that merely begins like the CDN is not the CDN.
    expect(mediaUrlAdmitted(`${CDN}.evil.test/a.mp4`, CDN)).toBe(false);
    expect(mediaUrlAdmitted('file:///a.mp4', CDN)).toBe(false);
    expect(mediaUrlAdmitted('http://anything.test/a.mp4', '')).toBe(false);
  });

  it('keeps pictures, plays an approved video, and leaves out everything else', async () => {
    const byId: Record<string, MediaView | Error> = {
      photo: media({ id: 'photo', variants: { small: rung('https://cdn.test/p.webp') } }),
      covered: media({
        id: 'covered',
        sensitive: true,
        variants: { small: rung('https://cdn.test/c.webp') },
      }),
      video: media({
        id: 'video',
        variants: { mp4: rung('https://cdn.test/v.mp4'), poster: rung('https://cdn.test/v.jpg') },
      }),
      pending: media({ id: 'pending', status: 'pending', variants: {} }),
      held: media({
        id: 'held',
        sensitive: true,
        variants: { mp4: rung('https://cdn.test/h.mp4') },
      }),
      insecure: media({ id: 'insecure', variants: { mp4: rung('http://elsewhere.test/i.mp4') } }),
      gone: new Error('not found'),
    };
    mockMediaItem.mockImplementation(async (id: string) => {
      const found = byId[id];
      if (found === undefined || found instanceof Error) throw found ?? new Error('unknown');
      return found;
    });

    const slides = await slideshowSlides(Object.keys(byId), 600, CDN);
    expect(slides).toEqual([
      expect.objectContaining({ kind: 'photo' }),
      {
        kind: 'video',
        video: { id: 'video', url: 'https://cdn.test/v.mp4', posterUrl: 'https://cdn.test/v.jpg' },
      },
    ]);
  });
});

describe('the page a video plays in', () => {
  it('escapes every value it writes', () => {
    const hostile = `"><script>alert('x')</script>&`;
    expect(attributeEscaped(hostile)).toBe(
      '&quot;&gt;&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;&amp;',
    );
    const html = videoPageHtml({
      url: `https://cdn.test/v.mp4${hostile}`,
      posterUrl: `https://cdn.test/v.jpg${hostile}`,
      label: `Video from Ace${hostile}`,
      background: `black${hostile}`,
    });
    expect(html).not.toContain('<script');
    expect(html).not.toContain('</script>');
    expect(html.match(/<video /gu)).toHaveLength(1);
  });

  it('runs no script, loads only media and images, and starts muted', () => {
    const html = videoPageHtml({
      url: 'https://cdn.test/v.mp4',
      posterUrl: null,
      label: 'Video from Ace',
      background: 'black',
    });
    expect(PAGE_POLICY).toContain("default-src 'none'");
    expect(PAGE_POLICY).not.toContain('script-src');
    expect(html).toContain(PAGE_POLICY);
    expect(html).toContain(' muted ');
    expect(html).toContain(' controls ');
    expect(html).not.toContain('poster=');
    expect(html).toContain('<source src="https://cdn.test/v.mp4" type="video/mp4">');
  });

  it('may load its own page and nothing else', () => {
    expect(videoPageMayLoad('about:blank')).toBe(true);
    expect(videoPageMayLoad('https://cdn.test/v.mp4')).toBe(false);
    expect(videoPageMayLoad('https://evil.test/')).toBe(false);
  });
});

/* ---------------------------------------------------------- portfolio */

describe('a portfolio album', () => {
  const none = { costMinMinor: null, costMaxMinor: null, costCurrency: null, timelineDays: null };

  it('says a range, one figure, the time it took — or nothing', () => {
    expect(albumFacts(none)).toBeNull();
    expect(
      albumFacts({ ...none, costMinMinor: 20_000, costMaxMinor: 40_000, costCurrency: 'USD' }),
    ).toBe('Cost $200.00 to $400.00');
    expect(albumFacts({ ...none, costMaxMinor: 40_000, costCurrency: 'USD' })).toBe('Cost $400.00');
    expect(albumFacts({ ...none, costMinMinor: 5000, costCurrency: 'USD', timelineDays: 1 })).toBe(
      'Cost $50.00 · Took 1 day',
    );
    expect(albumFacts({ ...none, timelineDays: 5 })).toBe('Took 5 days');
    // An amount with no currency says nothing about cost.
    expect(albumFacts({ ...none, costMinMinor: 5000 })).toBeNull();
  });

  it('names each photo’s part in the web’s words, and reads no albums for a failure', async () => {
    const web = JSON.parse(readFileSync(join(__dirname, '../../web/messages/en.json'), 'utf8')) as {
      business: { portfolio: Record<string, string> };
    };
    for (const role of ['photo', 'before', 'after'] as const) {
      expect(PORTFOLIO_ROLE_LABEL[role]).toBe(web.business.portfolio[role]);
    }
    mockApi.mockRejectedValue(failure(404));
    await expect(publishedPortfolio('ace')).resolves.toEqual([]);
  });
});

/* -------------------------------------------------------------- brands */

describe('a brand’s page', () => {
  it('is not found for a 404 or a 400, and an error for anything else', async () => {
    mockApi.mockRejectedValueOnce(failure(404));
    await expect(organizationPage(ID(20), null)).resolves.toBeNull();
    mockApi.mockRejectedValueOnce(failure(400));
    await expect(organizationPage('nope', null)).resolves.toBeNull();
    mockApi.mockRejectedValueOnce(failure(500));
    await expect(organizationPage(ID(20), null)).rejects.toBeInstanceOf(ApiError);
  });

  it('sends the point as both `lat` and `lng`, or neither', async () => {
    mockApi.mockResolvedValue({ id: ID(20) });
    await organizationPage(ID(20), null);
    await organizationPage(ID(20), { latitude: 10.5, longitude: -20.25 });
    const asked = (mockApi.mock.calls as [{ path: string }][]).map(([request]) => request.path);
    expect(asked).toEqual([
      `/organization-pages/${ID(20)}`,
      `/organization-pages/${ID(20)}?lat=10.5&lng=-20.25`,
    ]);
  });

  it('draws no link when the listing’s brand cannot be read', async () => {
    mockApi.mockRejectedValue(failure(500));
    await expect(listingOrganization(ID(1))).resolves.toBeNull();
  });

  it('rounds a point to about a hundred metres, and refuses what is not on the globe', () => {
    expect(brandOriginOf(14.599_512_3, 120.984_219_9)).toEqual({
      latitude: 14.6,
      longitude: 120.984,
    });
    expect(brandOriginOf(91, 0)).toBeNull();
    expect(brandOriginOf(0, -181)).toBeNull();
    expect(brandOriginOf(Number.NaN, 0)).toBeNull();
  });

  it('reads one position only with permission and location on, and never throws', async () => {
    const position = jest.fn(async () => ({ latitude: 14.5995, longitude: 120.9842 }));
    const port = (over: Partial<BrandLocatorPort>): BrandLocatorPort => ({
      requestPermission: async () => true,
      servicesEnabled: async () => true,
      position,
      ...over,
    });

    await expect(locateForBrand(port({ requestPermission: async () => false }))).resolves.toEqual({
      kind: 'none',
    });
    await expect(locateForBrand(port({ servicesEnabled: async () => false }))).resolves.toEqual({
      kind: 'none',
    });
    // Refused or off: the position is never asked for.
    expect(position).not.toHaveBeenCalled();

    await expect(locateForBrand(port({}))).resolves.toEqual({
      kind: 'point',
      origin: { latitude: 14.6, longitude: 120.984 },
    });
    await expect(
      locateForBrand(
        port({
          position: async () => {
            throw new Error('no fix');
          },
        }),
      ),
    ).resolves.toEqual({ kind: 'none' });
  });
});

/* ------------------------------------------------------------- the rest */

describe('the listing’s extras', () => {
  it('answers all three, and none of them when every read fails', async () => {
    mockApi.mockImplementation(async ({ path }: { path: string }) => {
      if (path.endsWith('/portfolio')) return { items: [{ id: ID(30) }] };
      if (path.endsWith('/vouchers-on-sale')) return { items: [{ offerId: ID(31) }] };
      return { id: ID(32), name: 'Nori', locationCount: 3 };
    });
    await expect(listingExtras({ id: ID(1), slug: 'nori' })).resolves.toEqual({
      hasPortfolio: true,
      onSale: [{ offerId: ID(31) }],
      brand: { id: ID(32), name: 'Nori', locationCount: 3 },
    });

    mockApi.mockRejectedValue(failure(500));
    await expect(listingExtras({ id: ID(1), slug: 'nori' })).resolves.toEqual({
      hasPortfolio: false,
      onSale: [],
      brand: null,
    });
  });
});

describe('a suggested business', () => {
  it('says how far it is and how it answers, and that it paid when it did', () => {
    const match = { distanceKm: 2.4, responseRate: 0.9, sponsored: false };
    expect(serviceMatchDetail(match)).toBe('2.4 km away · answers 90% of requests');
    expect(serviceMatchDetail({ ...match, responseRate: null })).toBe(
      '2.4 km away · new to requests here',
    );
    expect(serviceMatchDetail({ ...match, sponsored: true })).toBe(
      'Sponsored · 2.4 km away · answers 90% of requests',
    );
  });

  it('is no suggestion at all when the read fails', async () => {
    mockApi.mockRejectedValue(failure(403));
    await expect(projectMatches(ID(40))).resolves.toEqual({ items: [], remaining: 0 });
    expect(mockApi.mock.calls[0]?.[0]).toEqual({ path: `/me/service-projects/${ID(40)}/matches` });
  });
});

describe('a click-out', () => {
  const TOKEN = '0193a7c2-5d1e-4b3f-8a9c-0000000005ff';

  it('names the listing, the kind and the phone — and nobody', async () => {
    mockFetchVoid.mockResolvedValue(undefined);
    await recordClickOut(ID(1), 'appointment_booking', TOKEN);
    expect(mockFetchVoid).toHaveBeenCalledTimes(1);
    const request = mockFetchVoid.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(request).toEqual({
      method: 'POST',
      path: `/businesses/${ID(1)}/click-outs`,
      body: { kind: 'appointment_booking', surface: 'phone', token: TOKEN },
    });
    // No session travels with it.
    expect(request).not.toHaveProperty('accessToken');
  });

  it('never throws, and sends nothing it could not have meant', async () => {
    mockFetchVoid.mockRejectedValue(new Error('offline'));
    await expect(recordClickOut(ID(1), 'venue_booking', TOKEN)).resolves.toBeUndefined();
    mockFetchVoid.mockClear();
    await expect(recordClickOut(ID(1), 'venue_booking', 'not-a-token')).resolves.toBeUndefined();
    expect(mockFetchVoid).not.toHaveBeenCalled();
  });
});

describe('the paths the site uses', () => {
  it.each([
    ['/biz/nori-ramen/portfolio', 'app/biz/[slug]/portfolio.tsx'],
    ['/biz/nori-ramen/vouchers', 'app/biz/[slug]/vouchers.tsx'],
    ['/vouchers', 'app/vouchers.tsx'],
    [`/brands/${ID(20)}`, 'app/brands/[organizationId].tsx'],
  ])('%s opens a screen', (path, file) => {
    expect(pathFromDeepLink(`jeiger://${path.slice(1)}`)).toBe(path);
    expect(existsSync(join(__dirname, '..', file))).toBe(true);
  });
});
