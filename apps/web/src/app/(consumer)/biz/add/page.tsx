/**
 * `/biz/add` — `BIZ-2`, feature map §8.
 *
 * Behind a session: `POST /businesses/submissions` is authenticated and carries
 * `@RequiresIdempotencyKey()`. `/biz` is a public prefix — a listing page has to
 * be readable logged-out — so this page redirects for itself rather than
 * widening the route table.
 */

import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { AddBusinessForm } from '@/components/forms/add-business-form';
import { csrfToken } from '@/lib/server/csrf';
import { hasSessionCookie } from '@/lib/server/session';
import { categories } from '@/lib/server/taxonomy';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('business.add');
  return { title: t('heading'), robots: { index: false, follow: false } };
}

export default async function AddBusinessPage(): Promise<React.JSX.Element> {
  const [t, signedIn] = await Promise.all([
    getTranslations('business.add'),
    hasSessionCookie(),
  ]);

  if (!signedIn) redirect(`/login?next=${encodeURIComponent('/biz/add')}`);

  const [csrf, businessCategories] = await Promise.all([csrfToken(), categories('business')]);

  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-heading-lg">{t('heading')}</h1>
      <p className="text-foreground-muted">{t('intro')}</p>
      <AddBusinessForm csrf={csrf} categories={businessCategories} />
    </div>
  );
}
