/**
 * A new quote request (`SVC-1`, feature map §21 row 1 "Consumer": "dynamic
 * form, AI service suggestion, photos, save"; TASK-094c).
 *
 * ## Two steps, and the URL holds the choice between them
 *
 * First the kind of job (`?category=`), because the questions are the
 * category's — the most specific active questionnaire on its ancestor path —
 * and are read on the server for it. Then the request itself, saved as a
 * draft; photos and sending happen on the draft's own page, because a photo is
 * uploaded *against* the project and the project has to exist first.
 *
 * ## From a business page
 *
 * `?business=` is the listing whose Request Quote button opened this. It
 * preselects that listing's primary category and rides through to the draft,
 * whose Send panel offers it — it decides nothing: whether that business takes
 * the request is `can('raq')` on its owner's plan, asked by the API at the
 * send.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { forumCategoryOptions } from '@jeiger/contracts';

import { CategoryChooser } from '@/components/services/category-chooser';
import { ProjectForm } from '@/components/services/project-form';
import { business as listing } from '@/lib/server/business';
import { csrfToken } from '@/lib/server/csrf';
import { questionnaire, serviceCategory, serviceCities } from '@/lib/server/services';
import { hasSessionCookie } from '@/lib/server/session';
import { categories } from '@/lib/server/taxonomy';
import { idParam, newProjectPath } from '@/lib/services-view';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('services.new');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function NewProjectPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [query, t, signedIn] = await Promise.all([
    searchParams,
    getTranslations('services.new'),
    hasSessionCookie(),
  ]);
  const businessId = idParam(query['business']);
  const categoryId = idParam(query['category']);
  if (!signedIn) {
    redirect(
      `/login?next=${encodeURIComponent(newProjectPath({ business: businessId, category: categoryId }))}`,
    );
  }

  const [csrf, catalogue, from, chosen] = await Promise.all([
    csrfToken(),
    categories('business'),
    businessId === undefined ? Promise.resolve(null) : listing(businessId),
    // The owner's own read decides the kind of job, not the cached picker list.
    categoryId === undefined ? Promise.resolve(null) : serviceCategory(categoryId),
  ]);
  const options = forumCategoryOptions(catalogue);

  const header = (
    <header className="space-y-1">
      <h1 className="type-h2">{t('title')}</h1>
      {from === null ? (
        <p className="text-sm text-foreground-muted">{t('subtitle')}</p>
      ) : (
        <p className="text-sm text-foreground-muted" data-testid="project-for-business">
          {t('forBusiness', { name: from.name })}
        </p>
      )}
    </header>
  );

  if (chosen === null) {
    return (
      <section className="flex max-w-2xl flex-col gap-6">
        {header}
        <CategoryChooser
          csrf={csrf}
          categories={options}
          business={businessId}
          initialCategoryId={from?.primaryCategoryId ?? undefined}
          signedIn={signedIn}
        />
      </section>
    );
  }

  const [asked, cities] = await Promise.all([questionnaire(chosen.id), serviceCities()]);

  return (
    <section className="flex max-w-2xl flex-col gap-6">
      {header}
      <Link
        href={newProjectPath({ business: businessId }) as Route}
        className="self-start text-sm text-link underline underline-offset-2"
        data-testid="change-category"
      >
        {t('changeCategory')}
      </Link>
      <ProjectForm
        csrf={csrf}
        categoryId={chosen.id}
        categoryName={chosen.name}
        questions={asked?.questions ?? []}
        cities={cities.map(({ id, name, currency }) => ({ id, name, currency }))}
        business={businessId}
      />
    </section>
  );
}
