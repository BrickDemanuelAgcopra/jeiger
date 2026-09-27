/**
 * Report a sponsored unit's click (TASK-094a · `ADS-1`).
 *
 * Called from the click handler of a link that is already navigating, so it
 * uses the one request a browser finishes for a page that is going away —
 * `navigator.sendBeacon`, with a `keepalive` fetch as its fallback — the
 * analytics beacon's arrangement (`analytics-beacon.ts`). It never throws and
 * never delays the navigation: a click that could not be reported is a click
 * nobody is charged for, which is the failure the advertiser can afford.
 */

import { AdImpressionIdSchema } from '@jeiger/contracts';

export const AD_CLICK_BEACON_PATH = '/api/ads/clicks';

export function reportAdClick(impressionId: string | undefined): void {
  // An editorial sponsored slot carries no impression (it is not billed), and a
  // malformed one would be a 400 nobody reads.
  if (impressionId === undefined || !AdImpressionIdSchema.safeParse(impressionId).success) return;

  const body = JSON.stringify({ impressionId });
  try {
    const sent =
      typeof navigator.sendBeacon === 'function' &&
      navigator.sendBeacon(AD_CLICK_BEACON_PATH, new Blob([body], { type: 'application/json' }));
    if (sent) return;
    void fetch(AD_CLICK_BEACON_PATH, {
      method: 'POST',
      body,
      headers: { 'Content-Type': 'application/json' },
      keepalive: true,
      credentials: 'same-origin',
    }).catch(() => undefined);
  } catch {
    // A browser that refuses both is a click that goes unreported, not a broken link.
  }
}
