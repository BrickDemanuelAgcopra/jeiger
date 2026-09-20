'use client';

/**
 * "Near you" needs a point, and this is how the reader offers one (`SRCH-4`).
 *
 * `GET /discovery` answers `unavailableReason: 'location_required'` for
 * `near_you` when the caller sends no `lat`/`lon`. That is a *different*
 * statement from an empty shelf — "nothing is near you" would be a claim the
 * platform cannot make without knowing where you are — so it renders as an
 * invitation rather than a shrug.
 *
 * ## The prompt is a button, never a page load
 *
 * `navigator.geolocation` raises the browser's own permission sheet, and a
 * page that asked for it on mount would raise it on every visit to `/search`
 * for a band somebody may not be looking at. The phone surface has the same
 * rule for the same reason (P73: a capability the app exercises silently must
 * never raise a system sheet unasked).
 *
 * ## The point goes in the URL, rounded
 *
 * So the shelf is a link somebody can share and a back navigation brings it
 * back — `/search`'s whole argument. Three decimal places is about a hundred
 * metres, which is as much precision as a city-wide band can use and less than
 * a shareable URL should carry.
 */

import { useCallback, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button, Icon } from '@jeiger/ui';

/** ~100 m. See the header: more precision than a band can use is a leak. */
const PRECISION = 3;

export function LocationPrompt(): React.JSX.Element {
  const t = useTranslations('search.discovery');
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();

  const [asking, setAsking] = useState(false);
  const [refused, setRefused] = useState(false);

  const ask = useCallback(() => {
    if (globalThis.navigator?.geolocation === undefined) {
      setRefused(true);
      return;
    }

    setAsking(true);
    globalThis.navigator.geolocation.getCurrentPosition(
      (position) => {
        const next = new URLSearchParams(params.toString());
        next.set('lat', position.coords.latitude.toFixed(PRECISION));
        next.set('lon', position.coords.longitude.toFixed(PRECISION));
        setAsking(false);
        router.replace(`${pathname}?${next.toString()}`);
      },
      () => {
        // Refused, unavailable, or timed out. The browser has already said so
        // in its own words; this just stops offering.
        setAsking(false);
        setRefused(true);
      },
      { enableHighAccuracy: false, timeout: 10_000, maximumAge: 600_000 },
    );
  }, [params, pathname, router]);

  return (
    <div
      className="flex flex-wrap items-center gap-3 rounded-lg border border-border p-4"
      data-testid="location-required"
    >
      <Icon name="map-pin" className="size-4 text-foreground-muted" />
      <p className="text-sm text-foreground-muted">
        {refused ? t('locationRefused') : t('locationNeeded')}
      </p>
      {refused ? null : (
        <Button type="button" size="sm" variant="secondary" loading={asking} onClick={ask}>
          {t('shareLocation')}
        </Button>
      )}
    </div>
  );
}
