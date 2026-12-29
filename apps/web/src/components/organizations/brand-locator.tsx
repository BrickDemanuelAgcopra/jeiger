'use client';

/**
 * "Nearest to me" on a brand's page (TASK-336 · `ADS-5`).
 *
 * The browser asks; a refusal simply leaves the list in name order. The point
 * is rounded to about a hundred metres before it goes into the address, which
 * is as fine as ordering shops needs (the search page's rule).
 */

import { useCallback, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';

const PRECISION = 3;

export function BrandLocator({ located }: { readonly located: boolean }): React.JSX.Element {
  const t = useTranslations('brandPage');
  const router = useRouter();
  const pathname = usePathname();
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
        const next = new URLSearchParams();
        next.set('lat', position.coords.latitude.toFixed(PRECISION));
        next.set('lon', position.coords.longitude.toFixed(PRECISION));
        setAsking(false);
        router.replace(`${pathname}?${next.toString()}`);
      },
      () => {
        setAsking(false);
        setRefused(true);
      },
      { enableHighAccuracy: false, timeout: 10_000, maximumAge: 600_000 },
    );
  }, [pathname, router]);

  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button type="button" variant="secondary" loading={asking} onClick={ask}>
        {located ? t('locateAgain') : t('locate')}
      </Button>
      {located ? (
        <Button type="button" variant="ghost" onClick={() => router.replace(pathname)}>
          {t('byName')}
        </Button>
      ) : null}
      {refused ? <output className="text-sm text-foreground-muted">{t('refused')}</output> : null}
    </div>
  );
}
