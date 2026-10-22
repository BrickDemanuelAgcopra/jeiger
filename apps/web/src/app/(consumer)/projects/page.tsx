/**
 * My quote requests (`SVC-1`, feature map §21 row 3 "Consumer": "save,
 * status"; TASK-094c).
 *
 * Every Request-a-Quote project this account has written, newest first — the
 * page the app's own navigation lands on, beside the ones each email opens.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { redirect } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';

import { isRefused, myProjects } from '@/lib/server/services';
import { hasSessionCookie } from '@/lib/server/session';
import {
  MY_PROJECTS_PATH,
  newProjectPath,
  projectStatusParam,
  serviceProjectPath,
} from '@/lib/services-view';
import { glassPanel } from '@/lib/glass';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('services.projects');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function MyProjectsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [query, t, tStatus, format, signedIn] = await Promise.all([
    searchParams,
    getTranslations('services.projects'),
    getTranslations('services.statuses'),
    getFormatter(),
    hasSessionCookie(),
  ]);
  if (!signedIn) redirect(`/login?next=${encodeURIComponent(MY_PROJECTS_PATH)}`);

  const projects = await myProjects(projectStatusParam(query['status']));

  return (
    <section className="flex max-w-3xl flex-col gap-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h1 className="type-h2">{t('title')}</h1>
          <p className="text-sm text-foreground-muted">{t('subtitle')}</p>
        </div>
        <Link
          href={newProjectPath() as Route}
          className="text-sm font-medium text-link underline underline-offset-2"
          data-testid="new-project"
        >
          {t('new')}
        </Link>
      </header>

      {projects === null ? (
        <p className="text-sm">{t('unreadable')}</p>
      ) : isRefused(projects) ? (
        <p className="text-sm" data-testid="projects-refused">
          {projects.message}
        </p>
      ) : projects.items.length === 0 ? (
        <p className={glassPanel('text-sm p-4')} data-testid="no-projects">
          {t('empty')}
        </p>
      ) : (
        <ul className={glassPanel('divide-y divide-border px-4')}>
          {projects.items.map((project) => (
            <li key={project.id} className="py-3">
              <Link
                href={serviceProjectPath(project.id) as Route}
                className="block space-y-1"
                data-testid="my-project"
                data-status={project.status}
              >
                <span className="block font-medium">{project.title}</span>
                <span className="block text-sm text-foreground-muted">
                  {tStatus(project.status)}
                  {' · '}
                  {t('leadCount', { count: project.leadCount })}
                  {' · '}
                  {format.dateTime(new Date(project.updatedAt), { dateStyle: 'medium' })}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
