/**
 * TASK-094a · the sponsored unit, its click beacon, and the plan screen's rules
 * (`ADS-1`, `ADS-2`, `PLAN-1`, `PLAN-3`).
 *
 * - A unit is **always** labelled: the label is text and leads the link's
 *   accessible name, so a screen reader hears "Sponsored" before the headline.
 * - A click reports its impression as a beacon and never prevents the
 *   navigation; a malformed or absent impression sends nothing.
 * - `planControlOf` is swept over every subscription status and store: a live
 *   subscription is never offered a second one, a store's is never changed
 *   here, a lifetime one is never changed at all.
 * - A `plan` or `quota` denial links to the plan screen, and nothing else does.
 */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PLANS_PATH,
  SUBSCRIPTION_STATUSES,
  type AdUnit,
  type BillingSubscription,
  type PublicPlan,
} from '@jeiger/contracts';

import messages from '../../messages/en.json';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock('@/actions/product.actions', () => ({
  createEventDraft: vi.fn(),
  dateInvitees: vi.fn(async () => []),
  recordProductAction: vi.fn(),
}));
const { recordProductAction } = await import('@/actions/product.actions');

const { MasonryFeed } = await import('@/components/feed/masonry-feed');
import { AdUnitCard } from '@/components/ads/ad-unit-card';
import { UpgradeNotice } from '@/components/dating/upgrade-notice';
import { AD_CLICK_BEACON_PATH, reportAdClick } from '@/lib/client/ad-click';
import {
  adPromptOf,
  highlightedPlanOf,
  liveOf,
  planControlOf,
  planOutcomeOf,
} from '@/lib/plan-view';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const IMPRESSION = 'AbCdEfGhIjKlMnOpQrStUv';

function unit(over: Partial<AdUnit> = {}): AdUnit {
  return {
    impressionId: IMPRESSION,
    sponsored: true,
    placement: 'event_page',
    campaignId: '0f8fad5b-d9cb-469f-a165-70867728950e',
    owner: { type: 'business', id: '1b4e28ba-2fa1-41d2-883f-0016d3cca427' },
    subject: { type: 'product', id: '6ec0bd7f-11c0-43da-975e-2a8ad9ebae0b' },
    headline: 'Half-price pastries',
    body: 'Every morning until ten.',
    cta: 'shop',
    image: null,
    destination: '/products/6ec0bd7f-11c0-43da-975e-2a8ad9ebae0b',
    ...over,
  };
}

describe('AdUnitCard', () => {
  it('leads the link with the Sponsored label and opens the unit’s destination', () => {
    render(
      <AdUnitCard unit={unit()} sponsoredLabel="Sponsored" ctaLabel="Shop" callLabel="Call" />,
    );

    const link = screen.getByRole('link');
    expect(link).toHaveAccessibleName('Sponsored: Half-price pastries');
    expect(link).toHaveAttribute('href', unit().destination);
    // The visible label, not only the screen-reader prefix.
    expect(screen.getAllByText('Sponsored').length).toBeGreaterThan(0);
  });

  it('reports the click as a beacon', () => {
    const sendBeacon = vi.fn((_url: string, _data?: BodyInit | null) => true);
    vi.stubGlobal('navigator', { ...navigator, sendBeacon });
    render(
      <AdUnitCard unit={unit()} sponsoredLabel="Sponsored" ctaLabel="Shop" callLabel="Call" />,
    );

    fireEvent.click(screen.getByRole('link'));

    expect(sendBeacon).toHaveBeenCalledTimes(1);
    expect(sendBeacon.mock.calls[0]?.[0]).toBe(AD_CLICK_BEACON_PATH);
  });
});

describe('AdUnitCard — an organization’s unit (q987, q996)', () => {
  const ORG_UNIT = unit({
    owner: { type: 'organization', id: '1b4e28ba-2fa1-41d2-883f-0016d3cca427' },
    trackingPhone: '+442071230000',
    coBrand: {
      businessId: '6ec0bd7f-11c0-43da-975e-2a8ad9ebae0b',
      name: 'Corner Café',
      logo: { url: 'https://cdn.test/logo-thumb.webp', width: 160, height: 160 },
    },
  });

  it('carries the unit id to the listing, draws the partner and dials the tracking number', () => {
    render(
      <AdUnitCard
        unit={ORG_UNIT}
        sponsoredLabel="Sponsored"
        ctaLabel="Shop"
        coBrandLabel="With Corner Café"
        callLabel="Call"
      />,
    );

    expect(screen.getByRole('link', { name: 'Sponsored: Half-price pastries' })).toHaveAttribute(
      'href',
      `${ORG_UNIT.destination}?jeiger_unit=${IMPRESSION}`,
    );
    expect(screen.getByTestId('ad-unit-co-brand')).toHaveTextContent('With Corner Café');
    // q998 · the partner's logo beside its name, decorative.
    expect(screen.getByTestId('ad-unit-co-brand-logo')).toHaveAttribute(
      'src',
      'https://cdn.test/logo-thumb.webp',
    );
    expect(screen.getByTestId('ad-unit-co-brand-logo')).toHaveAttribute('alt', '');
    expect(screen.getByRole('link', { name: 'Call' })).toHaveAttribute('href', 'tel:+442071230000');
  });

  it('hands no id on for a business’s unit, and draws no call button without a number', () => {
    render(
      <AdUnitCard unit={unit()} sponsoredLabel="Sponsored" ctaLabel="Shop" callLabel="Call" />,
    );
    expect(screen.getByRole('link')).toHaveAttribute('href', unit().destination);
    expect(screen.queryByTestId('ad-unit-call')).toBeNull();
    expect(screen.queryByTestId('ad-unit-co-brand')).toBeNull();
  });
});

describe('reportAdClick', () => {
  it('sends nothing for an editorial slot or a malformed impression', () => {
    const sendBeacon = vi.fn((_url: string, _data?: BodyInit | null) => true);
    vi.stubGlobal('navigator', { ...navigator, sendBeacon });
    reportAdClick(undefined);
    reportAdClick('not-an-impression');
    expect(sendBeacon).not.toHaveBeenCalled();
  });

  it('falls back to a keepalive fetch when the beacon is refused, and never throws', () => {
    vi.stubGlobal('navigator', { ...navigator, sendBeacon: () => false });
    const fetch = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal('fetch', fetch);

    expect(() => reportAdClick(IMPRESSION)).not.toThrow();
    expect(fetch).toHaveBeenCalledWith(
      AD_CLICK_BEACON_PATH,
      expect.objectContaining({ method: 'POST', keepalive: true }),
    );
  });
});

const PLAN_ID = '11111111-1111-4111-8111-111111111111';

function plan(over: Partial<PublicPlan> = {}): PublicPlan {
  return {
    id: PLAN_ID,
    slug: 'plus',
    audience: 'consumer',
    name: 'Plus',
    description: null,
    price: { amount: 999, currency: 'GBP' },
    interval: 'monthly',
    trialDays: 0,
    introOffer: null,
    upgradePath: null,
    isDefault: false,
    quantityRule: null,
    firstTimeFree: false,
    ...over,
  };
}

function subscription(over: Partial<BillingSubscription> = {}): BillingSubscription {
  return {
    id: '22222222-2222-4222-8222-222222222222',
    planId: '33333333-3333-4333-8333-333333333333',
    status: 'active',
    store: 'web',
    perpetual: false,
    cancelAtPeriodEnd: false,
    ...over,
  } as BillingSubscription;
}

describe('planControlOf', () => {
  it('offers a subscription to somebody with none, and a purchase for a lifetime plan', () => {
    expect(planControlOf(plan(), undefined, true)).toBe('subscribe');
    expect(planControlOf(plan({ interval: 'lifetime' }), undefined, true)).toBe('buy');
  });

  it('marks the free tier as held by somebody with no subscription, and included otherwise', () => {
    const free = plan({ isDefault: true, price: null });
    expect(planControlOf(free, undefined, true)).toBe('current');
    expect(planControlOf(free, subscription(), true)).toBe('included');
    // Nobody's plan yet: a visitor is not told the free tier is theirs.
    expect(planControlOf(free, undefined, false)).toBe('free');
  });

  it('never offers a second subscription beside a live one, in any live status', () => {
    for (const status of SUBSCRIPTION_STATUSES) {
      const { live } = liveOf([subscription({ status })]);
      const control = planControlOf(plan(), live, true);
      if (live === undefined) expect(control).toBe('subscribe');
      else expect(control).toBe('change');
    }
  });

  it('marks the live plan current, and leaves a store’s or a lifetime subscription alone', () => {
    expect(planControlOf(plan(), subscription({ planId: PLAN_ID }), true)).toBe('current');
    expect(planControlOf(plan(), subscription({ store: 'apple' }), true)).toBe('managed_elsewhere');
    expect(planControlOf(plan(), subscription({ perpetual: true }), true)).toBe('held');
    expect(planControlOf(plan({ price: null }), undefined, true)).toBe('unavailable');
  });

  it('offers cancellation only on a renewing web subscription', () => {
    expect(liveOf([subscription()]).cancellable).toBe(true);
    expect(liveOf([subscription({ store: 'google' })]).cancellable).toBe(false);
    expect(liveOf([subscription({ perpetual: true })]).cancellable).toBe(false);
    expect(liveOf([subscription({ cancelAtPeriodEnd: true })]).cancellable).toBe(false);
    expect(liveOf([subscription({ status: 'expired' })]).cancellable).toBe(false);
  });
});

describe('the plan screen’s query values', () => {
  it('accepts only the closed outcomes and well-formed ids', () => {
    expect(planOutcomeOf('subscribed')).toBe('subscribed');
    expect(planOutcomeOf('<script>')).toBeUndefined();
    expect(planOutcomeOf(['subscribed'])).toBeUndefined();
    expect(highlightedPlanOf(PLAN_ID)).toBe(PLAN_ID);
    expect(highlightedPlanOf('plus')).toBeUndefined();
    expect(adPromptOf(IMPRESSION)).toBe(IMPRESSION);
    expect(adPromptOf('x')).toBeUndefined();
  });
});

describe('UpgradeNotice', () => {
  function notice(reason: string): void {
    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <UpgradeNotice feature="Backtrack" reason={reason} />
      </NextIntlClientProvider>,
    );
  }

  it.each(['plan', 'quota'])('links a %s denial to the plan screen', (reason) => {
    notice(reason);
    expect(screen.getByTestId('upgrade-link')).toHaveAttribute('href', PLANS_PATH);
  });

  it.each(['flag', 'geo', 'role', 'mode'])(
    'sends a %s denial nowhere near a checkout',
    (reason) => {
      notice(reason);
      expect(screen.queryByTestId('upgrade-link')).toBeNull();
    },
  );
});

describe('the masonry’s sponsored card', () => {
  const card = {
    productId: '6ec0bd7f-11c0-43da-975e-2a8ad9ebae0b',
    productSlug: 'croissant',
    name: 'Croissant',
    priceMinor: 250,
    currency: 'GBP',
    stockStatus: 'in_stock',
    businessId: '1b4e28ba-2fa1-41d2-883f-0016d3cca427',
    businessName: 'Corner Bakery',
    businessSlug: 'corner-bakery',
    image: {
      mediaId: '9b2f6c1e-1d2a-4c3b-8e4f-5a6b7c8d9e0f',
      aspect: 1,
      variants: [{ name: 'card', url: 'https://cdn.jeiger.test/c.webp', width: 400, height: 400 }],
    },
    share: { url: 'https://jeiger.test/p', appUrl: 'jeiger://p' },
    visitUrl: null,
    featured: false,
    sponsored: true,
    ad: { impressionId: IMPRESSION },
  } as const;

  function feed(items: readonly unknown[] = [card]): void {
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        observe(): void {}
        disconnect(): void {}
      },
    );
    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <MasonryFeed
          csrf="token"
          signedIn={false}
          initialItems={items as never[]}
          initialCursor={null}
          initialHasMore={false}
          columns={{ sm: 1, md: 2, lg: 3, xl: 4, colMinPx: 200, gapPx: 16 }}
          availability={{}}
        />
      </NextIntlClientProvider>,
    );
  }

  // The wire carried `sponsored` since P79 and the card conversion dropped it,
  // so no masonry unit was ever labelled.
  it('is labelled Sponsored', () => {
    feed();
    expect(screen.getByText('Sponsored')).toBeInTheDocument();
  });

  it('reports its click when opened', () => {
    const sendBeacon = vi.fn((_url: string, _data?: BodyInit | null) => true);
    vi.stubGlobal('navigator', { ...navigator, sendBeacon });
    feed();

    fireEvent.click(screen.getByRole('link', { name: /Croissant/u }));

    expect(sendBeacon).toHaveBeenCalledTimes(1);
    expect(sendBeacon.mock.calls[0]?.[0]).toBe(AD_CLICK_BEACON_PATH);
  });

  // TASK-101o · the same product twice on the page — organic first, then
  // sponsored copies — reports the copy that was pressed, by its own impression.
  it('reports the pressed copy’s impression when the product is on the page twice', async () => {
    const sendBeacon = vi.fn((_url: string, _data?: BodyInit | null) => true);
    vi.stubGlobal('navigator', { ...navigator, sendBeacon });
    const organic = { ...card, sponsored: false, ad: undefined };
    const other = 'ZyXwVuTsRqPoNmLkJiHgFe';
    feed([organic, card, { ...card, ad: { impressionId: other } }]);

    const links = screen.getAllByRole('link', { name: /Croissant/u });
    expect(links).toHaveLength(3);
    fireEvent.click(links[0]!);
    expect(sendBeacon).not.toHaveBeenCalled();
    fireEvent.click(links[2]!);
    expect(sendBeacon).toHaveBeenCalledTimes(1);
    const body = sendBeacon.mock.calls[0]?.[1] as Blob;
    expect(JSON.parse(await body.text())).toEqual({ impressionId: other });
  });

  // TASK-101p (q987) · Visit on a sponsored card is the advertiser's click, and
  // an organization's unit hands its id to the site it opens.
  it('reports a Visit as the card’s click and hands an organization’s unit id to the product’s site', async () => {
    const sendBeacon = vi.fn((_url: string, _data?: BodyInit | null) => true);
    vi.stubGlobal('navigator', { ...navigator, sendBeacon });
    const open = vi.fn();
    vi.stubGlobal('open', open);
    vi.mocked(recordProductAction).mockResolvedValue({
      ok: true,
      data: { url: 'https://brand.example/croissant?ref=feed#buy' },
    } as never);
    const creative = { headline: 'Fresh at eight', body: null, cta: 'shop', coBrand: null };
    feed([{ ...card, ad: { impressionId: IMPRESSION, creative } }]);

    fireEvent.click(screen.getByRole('button', { name: /Visit Corner Bakery/u }));

    expect(sendBeacon).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(1));
    expect(open).toHaveBeenCalledWith(
      `https://brand.example/croissant?ref=feed&jeiger_unit=${IMPRESSION}#buy`,
      '_blank',
      'noopener,noreferrer',
    );
  });

  it('opens the card’s own site for a visitor whose visit could not be recorded', async () => {
    vi.stubGlobal('navigator', { ...navigator, sendBeacon: vi.fn(() => true) });
    const open = vi.fn();
    vi.stubGlobal('open', open);
    vi.mocked(recordProductAction).mockResolvedValue({
      ok: false,
      message: 'Sign in first.',
      fieldErrors: [],
      code: 'unauthenticated',
    });
    const creative = { headline: 'Fresh at eight', body: null, cta: 'shop', coBrand: null };
    feed([
      { ...card, visitUrl: 'https://brand.example/', ad: { impressionId: IMPRESSION, creative } },
    ]);

    fireEvent.click(screen.getByRole('button', { name: /Visit Corner Bakery/u }));

    await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(1));
    expect(open.mock.calls[0]?.[0]).toBe(`https://brand.example/?jeiger_unit=${IMPRESSION}`);
    expect(screen.queryByText('Sign in first.')).toBeNull();
  });

  it('hands nothing on from a business’s sponsored card, and reports no click for an organic one', async () => {
    const sendBeacon = vi.fn((_url: string, _data?: BodyInit | null) => true);
    vi.stubGlobal('navigator', { ...navigator, sendBeacon });
    const open = vi.fn();
    vi.stubGlobal('open', open);
    vi.mocked(recordProductAction).mockResolvedValue({
      ok: true,
      data: { url: 'https://bakery.example/' },
    } as never);
    feed([card, { ...card, sponsored: false, ad: undefined }]);

    const [sponsored, organic] = screen.getAllByRole('button', { name: /Visit Corner Bakery/u });
    fireEvent.click(sponsored!);
    await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(1));
    expect(open.mock.calls[0]?.[0]).toBe('https://bakery.example/');
    expect(sendBeacon).toHaveBeenCalledTimes(1);

    fireEvent.click(organic!);
    await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(2));
    expect(sendBeacon).toHaveBeenCalledTimes(1);
  });
});
