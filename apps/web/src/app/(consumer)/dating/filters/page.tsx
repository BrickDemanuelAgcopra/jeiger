/**
 * `/dating/filters` — basic and premium filters (P72 · `DATE-2`).
 *
 * `GET /me/dating/filters` carries the values, the fields and the two tiers'
 * `can()` answers; `FiltersForm` draws controls or upgrade notices from them.
 */

import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { DatingHeader, RefusedSection } from '@/components/dating/dating-header';
import { FiltersForm } from '@/components/dating/filters-form';
import { csrfToken } from '@/lib/server/csrf';
import { filters, isRefused } from '@/lib/server/dating';
import { hasSessionCookie } from '@/lib/server/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('dating.filters');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function FiltersPage(): Promise<React.JSX.Element> {
  const [t, signedIn, csrf] = await Promise.all([
    getTranslations('dating.filters'),
    hasSessionCookie(),
    csrfToken(),
  ]);
  if (!signedIn) redirect(`/login?next=${encodeURIComponent('/dating/filters')}`);

  const view = await filters();

  return (
    <>
      <DatingHeader title={t('title')} intro={t('intro')} current="/dating/filters" />
      {view === null ? (
        <p className="text-sm">{t('unavailable')}</p>
      ) : isRefused(view) ? (
        <RefusedSection refused={view} feature={t('title')} />
      ) : (
        <FiltersForm view={view} csrf={csrf} />
      )}
    </>
  );
}
