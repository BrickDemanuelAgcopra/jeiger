/**
 * `/dating/settings` — Travel Mode, Snooze and Incognito (P72 · `DATE-7`).
 *
 * Each section renders from its own read and disappears when that read is
 * unavailable (a flag off answers 403 with `reason: 'flag'`, which is shown as
 * the notice). The two `can()` answers are asked once, server-side, so the
 * sections are right on first paint.
 */

import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { DatingHeader, RefusedSection } from '@/components/dating/dating-header';
import {
  IncognitoSection,
  SnoozeSection,
  TravelSection,
  type Gate,
} from '@/components/dating/visibility-settings';
import { canAll } from '@/lib/server/can';
import { csrfToken } from '@/lib/server/csrf';
import {
  isRefused,
  snoozeStatusLabels,
  travel,
  travelCities,
  visibility,
} from '@/lib/server/dating';
import { hasSessionCookie } from '@/lib/server/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('dating.settings');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function DatingSettingsPage(): Promise<React.JSX.Element> {
  const [t, signedIn, csrf] = await Promise.all([
    getTranslations('dating.settings'),
    hasSessionCookie(),
    csrfToken(),
  ]);
  if (!signedIn) redirect(`/login?next=${encodeURIComponent('/dating/settings')}`);

  const [vis, trip, cities, labels, decisions] = await Promise.all([
    visibility(),
    travel(),
    travelCities(),
    snoozeStatusLabels(),
    canAll(['geo.travel_mode', 'dating.incognito']),
  ]);

  const gateOf = (key: 'geo.travel_mode' | 'dating.incognito'): Gate => {
    const decision = decisions[key];
    if (decision === undefined) return { allowed: false, reason: undefined };
    return decision.allowed ? { allowed: true } : { allowed: false, reason: decision.reason };
  };

  return (
    <>
      <DatingHeader title={t('title')} intro={t('intro')} current="/dating/settings" />

      {trip === null ? null : isRefused(trip) ? (
        <RefusedSection refused={trip} feature={t('travel.heading')} />
      ) : (
        <TravelSection travel={trip} cities={cities} gate={gateOf('geo.travel_mode')} csrf={csrf} />
      )}

      {vis === null ? null : isRefused(vis) ? (
        <RefusedSection refused={vis} feature={t('snooze.heading')} />
      ) : (
        <>
          <SnoozeSection
            visibility={vis}
            statuses={[...labels].map(([key, label]) => ({ key, label }))}
            csrf={csrf}
          />
          <IncognitoSection visibility={vis} gate={gateOf('dating.incognito')} csrf={csrf} />
        </>
      )}
    </>
  );
}
