/**
 * `/friends/nearby` — people whose home city is near this one's (`SOC-1`, §19).
 *
 * Behind `friends_enabled` like the rest of §19's first row. The radius and the
 * result cap are `social.nearby_radius_km` and `social.nearby_result_limit`,
 * resolved by the API — this page states neither and passes no radius, so a
 * deployment changes the behaviour with a config write.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Button } from '@jeiger/ui';

import { PeopleList, type PersonEntry } from '@/components/social/people-list';
import { csrfToken } from '@/lib/server/csrf';
import { nearby, peopleIn } from '@/lib/server/social';
import { hasSessionCookie } from '@/lib/server/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('social');
  return { title: t('nearbyTitle'), robots: { index: false, follow: false } };
}

export default async function NearbyPage(): Promise<React.JSX.Element> {
  const [t, signedIn, result, csrf] = await Promise.all([
    getTranslations('social'),
    hasSessionCookie(),
    nearby(),
    csrfToken(),
  ]);

  if (!signedIn) {
    redirect(`/login?next=${encodeURIComponent('/friends/nearby')}`);
  }

  if (result.kind === 'unavailable') {
    return (
      <div className="flex max-w-2xl flex-col gap-4">
        <h1 className="type-h1">{t('nearbyTitle')}</h1>
        <p className="type-body-sm text-foreground-muted">{t('unavailable')}</p>
      </div>
    );
  }

  const people = await peopleIn(result.items.map((row) => row.userId));

  const entries: PersonEntry[] = result.items.map((row) => ({
    userId: row.userId,
    kind: 'stranger',
    // Rounded to the kilometre: a distance to the metre between two *home
    // cities* would imply a precision the data does not have, and would be a
    // location disclosure this page has no business making.
    detail: t('kilometresAway', { km: Math.round(row.distanceKm) }),
  }));

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="type-h1">{t('nearbyTitle')}</h1>
        <Button asChild variant="secondary" size="sm">
          <Link href="/friends">{t('backToFriends')}</Link>
        </Button>
      </div>

      <PeopleList
        entries={entries}
        people={people}
        csrf={csrf}
        emptyLabel={t('noNearby')}
        listLabel={t('nearbyTitle')}
      />
    </div>
  );
}
