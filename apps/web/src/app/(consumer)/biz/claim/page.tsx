/**
 * `/biz/claim?businessId=…` — `BIZ-2`, feature map §8.
 *
 * A query parameter rather than a path segment, because a claim is started from
 * a listing page and the listing is the *subject* rather than the page. It also
 * keeps the URL out of the `/biz/[slug]` route, which would otherwise match
 * `claim` as a slug.
 */

import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { ClaimBusinessForm } from '@/components/forms/claim-business-form';
import { business } from '@/lib/server/business';
import { csrfToken } from '@/lib/server/csrf';
import { hasSessionCookie } from '@/lib/server/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('business.claim');
  return { title: t('heading'), robots: { index: false, follow: false } };
}

export default async function ClaimBusinessPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const query = await searchParams;
  const raw = query['businessId'];
  const businessId = Array.isArray(raw) ? raw[0] : raw;

  const [t, signedIn] = await Promise.all([
    getTranslations('business.claim'),
    hasSessionCookie(),
  ]);

  if (businessId === undefined) notFound();
  if (!signedIn) {
    redirect(`/login?next=${encodeURIComponent(`/biz/claim?businessId=${businessId}`)}`);
  }

  const [csrf, listing] = await Promise.all([csrfToken(), business(businessId)]);
  if (listing === null) notFound();

  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-heading-lg">{t('heading')}</h1>
      <ClaimBusinessForm csrf={csrf} businessId={listing.id} businessName={listing.name} />
    </div>
  );
}
