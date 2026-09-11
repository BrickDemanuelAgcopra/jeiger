/**
 * `/biz/:slug/report` — `BIZ-7`, feature map §8.
 *
 * > "Duplicate report, suggested edits, fraudulent listing report"
 *
 * Behind a session: `POST /businesses/:id/reports` is authenticated, and an
 * anonymous report queue is a spam queue. A signed-out visitor is sent to sign
 * in and back by `proxy.ts`, because `/biz/:slug/report` is under `/biz` and
 * therefore public by prefix — so the page checks for itself rather than
 * relying on the route table.
 */

import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { ReportBusinessForm } from '@/components/forms/report-business-form';
import { loadBusinessPage } from '@/lib/server/business-page';
import { csrfToken } from '@/lib/server/csrf';

/** Never indexed: a report form is not content, and every listing has one. */
export const metadata: Metadata = { robots: { index: false, follow: false } };

export default async function ReportBusinessPage({
  params,
}: {
  readonly params: Promise<{ slug: string }>;
}): Promise<React.JSX.Element> {
  const { slug } = await params;
  const [data, t, csrf] = await Promise.all([
    loadBusinessPage(slug),
    getTranslations('business.report'),
    csrfToken(),
  ]);

  /*
   * `/biz` is a public prefix in `lib/routes.ts` — a listing page must be
   * readable logged-out — so the proxy does not guard this path. Checking here
   * is what makes the sign-in redirect happen at all, and doing it in the page
   * rather than widening the route table keeps the listing itself public.
   */
  if (!data.signedIn) {
    redirect(`/login?next=${encodeURIComponent(`/biz/${slug}/report`)}`);
  }

  return (
    <div className="flex flex-col gap-4">
      <h2 className="text-heading-sm">{t('heading')}</h2>
      <ReportBusinessForm
        csrf={csrf}
        businessId={data.business.id}
        businessName={data.business.name}
        current={{
          name: data.business.name,
          phone: data.business.phone,
          website: data.business.website,
        }}
      />
    </div>
  );
}
