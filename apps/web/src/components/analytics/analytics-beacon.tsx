'use client';

/**
 * Count a page view, and the counted links on it (P89 · TASK-089b · `ANA-1`).
 *
 * Renders nothing. Mounted by a page that is about a business or a product;
 * the links a server component draws are counted by attribute
 * (`lib/analytics-links.ts`), through one delegated listener, so the listing
 * header stays a server component.
 */

import { useEffect } from 'react';
import type { ClientAnalyticsEventType } from '@jeiger/contracts';

import {
  beginAnalyticsPage,
  recordAnalytics,
  trafficSourceHere,
} from '@/lib/client/analytics-beacon';

export function AnalyticsViewBeacon({
  type,
  entityId,
}: {
  readonly type: Extract<ClientAnalyticsEventType, 'business.page_view' | 'product.view'>;
  readonly entityId: string;
}): null {
  useEffect(() => {
    const end = beginAnalyticsPage(`${type}:${entityId}`);
    recordAnalytics({ type, entityId, source: trafficSourceHere() });
    return end;
  }, [type, entityId]);
  return null;
}

/**
 * A product view for the product a link anchored (`/biz/:slug/products#slug`),
 * which is where the feed, search and a collection send somebody: the web has
 * no product page (`resultHref`), so "the product somebody was sent to" is the
 * anchor. Re-read when the anchor changes on the page.
 */
export function ProductAnchorBeacon({
  products,
}: {
  readonly products: readonly { readonly id: string; readonly slug: string }[];
}): null {
  // No `beginAnalyticsPage`: the listing layout around this tab already began
  // the visit, so moving between tabs and back is one visit, not two.
  useEffect(() => {
    const record = (): void => {
      const slug = decodeURIComponent(window.location.hash.replace(/^#/u, ''));
      const product = products.find((entry) => entry.slug === slug);
      if (product !== undefined) {
        recordAnalytics({
          type: 'product.view',
          entityId: product.id,
          source: trafficSourceHere(),
        });
      }
    };
    record();
    window.addEventListener('hashchange', record);
    return () => window.removeEventListener('hashchange', record);
  }, [products]);
  return null;
}
