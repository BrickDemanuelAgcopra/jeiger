/**
 * Request a quote from one business (`SVC-1`, `BIZ-5`'s Request Quote button;
 * feature map §21 row 2 "send to one / multiple businesses"; TASK-094c).
 *
 * Two ways in, and both end on a project page: start a new request for this
 * business, or send one already written to it as well — which is how one
 * request reaches several businesses. Whether this business takes it is the
 * API's answer at the send (`can('raq')` on its owner's plan, its own
 * accepting switch), drawn as that business's refusal; this page asks
 * nothing on its behalf.
 *
 * The button that opens it is still keyed on the `raq` taxonomy attribute
 * (PRD §12 q530): a business taking leads without the attribute is reached
 * from a link and Nearby Jobs, and shows no button.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { getTranslations } from 'next-intl/server';
import { buttonVariants, cn } from '@jeiger/ui';

import { SendPanel } from '@/components/services/project-panels';
import { csrfToken } from '@/lib/server/csrf';
import { loadBusinessPage } from '@/lib/server/business-page';
import { isRefused, myProjects } from '@/lib/server/services';
import { hasSessionCookie } from '@/lib/server/session';
import { businessQuotePath, newProjectPath, serviceProjectPath } from '@/lib/services-view';
import { glassPanel } from '@/lib/glass';

export async function generateMetadata({
  params,
}: {
  readonly params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const [{ slug }, t] = await Promise.all([params, getTranslations('services.quote')]);
  return { title: t('title'), alternates: { canonical: businessQuotePath(slug) } };
}

export default async function BusinessQuotePage({
  params,
}: {
  readonly params: Promise<{ slug: string }>;
}): Promise<React.JSX.Element> {
  const [{ slug }, t, signedIn] = await Promise.all([
    params,
    getTranslations('services.quote'),
    hasSessionCookie(),
  ]);
  const page = await loadBusinessPage(slug);
  const target = page.business;

  const header = (
    <header className="space-y-1">
      <h2 className="type-h2">{t('heading', { name: target.name })}</h2>
      <p className="text-sm text-foreground-muted">{t('subtitle')}</p>
    </header>
  );

  if (!signedIn) {
    return (
      <section className="flex max-w-2xl flex-col gap-4">
        {header}
        <Link
          href={`/login?next=${encodeURIComponent(businessQuotePath(slug))}` as Route}
          className="self-start text-sm font-medium text-link underline underline-offset-2"
          data-testid="quote-sign-in"
        >
          {t('signIn')}
        </Link>
      </section>
    );
  }

  const [csrf, drafts, open] = await Promise.all([
    csrfToken(),
    myProjects('draft'),
    myProjects('open'),
  ]);
  const live = [
    ...(drafts === null || isRefused(drafts) ? [] : drafts.items),
    ...(open === null || isRefused(open) ? [] : open.items),
  ];

  return (
    <section className="flex max-w-2xl flex-col gap-6">
      {header}
      <Link
        href={
          newProjectPath({
            business: target.id,
            ...(target.primaryCategoryId === null ? {} : { category: target.primaryCategoryId }),
          }) as Route
        }
        className={cn(buttonVariants({ variant: 'primary' }), 'self-start')}
        data-testid="quote-start"
      >
        {t('start')}
      </Link>

      {live.length === 0 ? null : (
        <section aria-labelledby="quote-existing" className="flex flex-col gap-4">
          <h2 id="quote-existing" className="type-h3">
            {t('orSend')}
          </h2>
          <ul className="flex flex-col gap-4">
            {live.map((project) => (
              <li
                key={project.id}
                className={glassPanel('flex flex-col gap-2 p-4')}
                data-testid="quote-existing-project"
              >
                <Link
                  href={serviceProjectPath(project.id) as Route}
                  className="font-medium text-link underline underline-offset-2"
                >
                  {project.title}
                </Link>
                <SendPanel
                  compact
                  csrf={csrf}
                  project={project}
                  candidates={[{ businessId: target.id, name: target.name }]}
                  refusedFromUrl={[]}
                  names={{ [target.id]: target.name }}
                />
              </li>
            ))}
          </ul>
        </section>
      )}
    </section>
  );
}
