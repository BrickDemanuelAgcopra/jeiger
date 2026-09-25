import { render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AnalyticsBatchSchema, type AnalyticsBatch } from '@jeiger/contracts';

import { AnalyticsViewBeacon, ProductAnchorBeacon } from '@/components/analytics/analytics-beacon';
import { analyticsLinkProps } from '@/lib/analytics-links';
import {
  ANALYTICS_BEACON_PATH,
  flushAnalytics,
  pendingAnalytics,
} from '@/lib/client/analytics-beacon';

/**
 * The web's beacon (P89 · TASK-089b · `ANA-1`). What it must get right: one
 * view per page however often React mounts it, every counted click, the
 * traffic source the link said and never a URL, and a batch the server accepts
 * sent **when the page is hidden** — the one moment a closing tab still sends.
 */

const BUSINESS = '8a3c1f0e-4b7d-4c2a-9e1f-0a1b2c3d4e5f';
const PRODUCT = '1b2c3d4e-5f60-4718-8a9b-0c1d2e3f4a5b';

const sent: AnalyticsBatch[] = [];

async function blobJson(body: unknown): Promise<unknown> {
  return JSON.parse(await (body as Blob).text()) as unknown;
}

beforeEach(() => {
  sent.length = 0;
  const pending: Promise<void>[] = [];
  Object.defineProperty(navigator, 'sendBeacon', {
    configurable: true,
    value: vi.fn((url: string, body: unknown) => {
      expect(url).toBe(ANALYTICS_BEACON_PATH);
      pending.push(blobJson(body).then((json) => void sent.push(AnalyticsBatchSchema.parse(json))));
      return true;
    }),
  });
  (globalThis as { pendingBeacons?: Promise<void>[] }).pendingBeacons = pending;
});

afterEach(async () => {
  flushAnalytics();
  window.history.replaceState(null, '', '/');
  // A page is forgotten a tick after its beacon unmounts (the StrictMode rule).
  await new Promise((resolve) => setTimeout(resolve, 0));
});

async function hide(): Promise<AnalyticsBatch[]> {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
  document.dispatchEvent(new Event('visibilitychange'));
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  await Promise.all((globalThis as { pendingBeacons?: Promise<void>[] }).pendingBeacons ?? []);
  return sent;
}

describe('the view beacon', () => {
  it('counts one view per page, with the source the link said', async () => {
    window.history.replaceState(null, '', '/biz/nori?via=search');
    const { rerender, unmount } = render(
      <AnalyticsViewBeacon type="business.page_view" entityId={BUSINESS} />,
    );
    rerender(<AnalyticsViewBeacon type="business.page_view" entityId={BUSINESS} />);
    expect(pendingAnalytics()).toBe(1);

    const batches = await hide();
    expect(batches).toEqual([
      { events: [{ type: 'business.page_view', entityId: BUSINESS, source: 'search' }] },
    ]);
    unmount();
  });

  it('never sends a source it was not given as one of the closed list', async () => {
    window.history.replaceState(null, '', '/biz/nori?via=https%3A%2F%2Fevil.example');
    const { unmount } = render(
      <AnalyticsViewBeacon type="business.page_view" entityId={BUSINESS} />,
    );
    const [batch] = await hide();
    // No closed value: `direct`, or `other` when jsdom's document loaded elsewhere.
    expect(['direct', 'other']).toContain(batch?.events[0]?.source);
    unmount();
  });

  it('counts the product a link anchored', async () => {
    window.history.replaceState(null, '', '/biz/nori/products?via=feed#tonkotsu');
    const { unmount } = render(
      <ProductAnchorBeacon
        products={[
          { id: PRODUCT, slug: 'tonkotsu' },
          { id: BUSINESS, slug: 'shoyu' },
        ]}
      />,
    );
    const [batch] = await hide();
    expect(batch?.events).toEqual([{ type: 'product.view', entityId: PRODUCT, source: 'feed' }]);
    unmount();
  });
});

describe('counted links', () => {
  it('counts every click on a link carrying the attributes, and nothing else', async () => {
    const { container, unmount } = render(
      <>
        <AnalyticsViewBeacon type="business.page_view" entityId={BUSINESS} />
        <a href="#call" {...analyticsLinkProps('business.call_click', BUSINESS)}>
          <span>Call</span>
        </a>
        <a href="#elsewhere">Elsewhere</a>
      </>,
    );
    flushAnalytics();
    await hide();
    sent.length = 0;

    const [call, elsewhere] = [...container.querySelectorAll('a')];
    call?.querySelector('span')?.click();
    call?.click();
    elsewhere?.click();

    const batches = await hide();
    expect(batches.flatMap((batch) => batch.events)).toEqual([
      { type: 'business.call_click', entityId: BUSINESS },
      { type: 'business.call_click', entityId: BUSINESS },
    ]);
    unmount();
  });
});
