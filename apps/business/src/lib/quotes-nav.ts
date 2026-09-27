/**
 * The Quotes section's own link row (P93b · `SVC-1`; feature map §21).
 *
 * Five routes under one sidebar node, the Ads and Reservations arrangement:
 * the leads, Nearby Jobs, appointments, the response figures, and the
 * settings that decide whether any of it arrives.
 *
 * ## One permission, so no tab is hidden
 *
 * Every route under `/businesses/:id/services` asks `permission.inbox.manage`
 * at the business (P80) — the key feature map §24 gives "business messages,
 * leads and quote requests", and the one whose `gates` include `raq`. So unlike
 * Ads, where Billing is a second permission, every tab here is drawn for
 * everybody who can open the section at all. The permission is still named
 * per tab, so a test holds each to what its routes ask and a later split
 * (a read-only analyst, say) has one place to land.
 */

import type { PermissionKey } from '@jeiger/contracts';

export const QUOTES_SEGMENT = 'quotes';

/** What every route in this section asks, at the business. */
export const QUOTES_PERMISSION = 'permission.inbox.manage' satisfies PermissionKey;

export interface QuotesTab {
  /** The path under `quotes/`. Empty is the lead list, the section's landing page. */
  readonly segment: string;
  /** The `messages/` key its label is read from. */
  readonly messageKey: string;
  /** What that tab's API routes ask, at the business. */
  readonly permission: PermissionKey;
}

export const QUOTES_TABS: readonly QuotesTab[] = [
  { segment: '', messageKey: 'quotes.tabs.leads', permission: QUOTES_PERMISSION },
  { segment: 'nearby', messageKey: 'quotes.tabs.nearby', permission: QUOTES_PERMISSION },
  {
    segment: 'appointments',
    messageKey: 'quotes.tabs.appointments',
    permission: QUOTES_PERMISSION,
  },
  {
    segment: 'performance',
    messageKey: 'quotes.tabs.performance',
    permission: QUOTES_PERMISSION,
  },
  { segment: 'settings', messageKey: 'quotes.tabs.settings', permission: QUOTES_PERMISSION },
];

export function quotesTabPath(businessId: string, segment: string): string {
  const suffix = segment.length === 0 ? '' : `/${segment}`;
  return `/b/${encodeURIComponent(businessId)}/${QUOTES_SEGMENT}${suffix}`;
}

/** One lead's own page. Opening it is what marks the lead viewed (the API's rule). */
export function quotesLeadPath(businessId: string, leadId: string): string {
  return `${quotesTabPath(businessId, '')}/${encodeURIComponent(leadId)}`;
}

/** The tabs a membership may open, in order. */
export function visibleQuotesTabs(permissions: readonly string[]): readonly QuotesTab[] {
  return QUOTES_TABS.filter((tab) => permissions.includes(tab.permission));
}
