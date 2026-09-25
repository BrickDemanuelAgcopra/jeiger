/**
 * The attributes a server-rendered link carries to be counted when clicked
 * (P89 · TASK-089b · `ANA-1`). A plain module — not `'use client'` — so the
 * listing header, a Server Component, can spread them onto its `tel:` and
 * website links; `lib/client/analytics-beacon.ts` reads the same two names
 * through one delegated listener.
 */

import type { ClientAnalyticsEventType } from '@jeiger/contracts';

export const ANALYTICS_EVENT_ATTRIBUTE = 'data-analytics-event';
export const ANALYTICS_ENTITY_ATTRIBUTE = 'data-analytics-entity';

export type AnalyticsClickType = Extract<
  ClientAnalyticsEventType,
  'business.website_click' | 'business.call_click' | 'business.directions_click'
>;

/** The attributes that make a link count as `type` for `entityId` when clicked. */
export function analyticsLinkProps(
  type: AnalyticsClickType,
  entityId: string,
): Record<string, string> {
  return { [ANALYTICS_EVENT_ATTRIBUTE]: type, [ANALYTICS_ENTITY_ATTRIBUTE]: entityId };
}
