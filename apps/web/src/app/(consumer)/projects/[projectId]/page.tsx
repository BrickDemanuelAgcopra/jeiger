/**
 * One quote request (`SVC-1`, feature map §21 rows 1–3 "Consumer": "photos,
 * save, send to one / multiple businesses (Nearby Jobs), compare quotes,
 * status, hire, close/cancel, broadcast updates"; TASK-094c).
 *
 * The page `business.quote_received` links to (`serviceProjectPath`), so its
 * path is not a free choice.
 *
 * ## One page for the whole life of a request
 *
 * A draft shows its details, its photos and the Send panel; once sent it shows
 * the businesses it reached, the ranked comparison `GET …/quotes` answered, the
 * updates sent to them, and Close/Withdraw. Which of those exist is
 * `serviceProjectActions(status)` — the transition table the service asks —
 * never a list written here.
 *
 * ## Every write comes back here
 *
 * Each action `redirect()`s to this page with a closed `?done=` (checked
 * against `PROJECT_OUTCOMES`), and a send's refusals ride as `?refused=` ids
 * and closed reasons — nothing in the URL can put words on the page.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound, redirect } from 'next/navigation';
import { getFormatter, getLocale, getTranslations } from 'next-intl/server';
import { canHireServiceLead, serviceAnswerText, serviceProjectActions } from '@jeiger/contracts';
import { formatMoney } from '@jeiger/ui';

import { glassPanel } from '@/lib/glass';
import { ProjectForm } from '@/components/services/project-form';
import { ProjectPhotos } from '@/components/services/project-photos';
import {
  BroadcastPanel,
  FinishPanel,
  QuoteComparison,
  SendPanel,
  type ComparedQuote,
  type SendCandidate,
} from '@/components/services/project-panels';
import { business as listing } from '@/lib/server/business';
import { csrfToken } from '@/lib/server/csrf';
import {
  isRefused,
  myProject,
  projectLeads,
  projectMatches,
  projectPhotos,
  projectQuotes,
  projectUpdates,
  questionnaire,
  serviceCategory,
  serviceCities,
} from '@/lib/server/services';
import { hasSessionCookie } from '@/lib/server/session';
import {
  businessBookPath,
  cityOfProject,
  idParam,
  projectOutcomeParam,
  refusedDeliveriesOf,
  serviceProjectPath,
} from '@/lib/services-view';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('services.project');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function ProjectPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ projectId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ projectId }, query, t, tStatus, tForm, format, locale, signedIn] = await Promise.all([
    params,
    searchParams,
    getTranslations('services.project'),
    getTranslations('services.statuses'),
    getTranslations('services.form'),
    getFormatter(),
    getLocale(),
    hasSessionCookie(),
  ]);
  if (!signedIn) redirect(`/login?next=${encodeURIComponent(serviceProjectPath(projectId))}`);
  if (idParam(projectId) === undefined) notFound();

  const project = await myProject(projectId);
  if (project === null) notFound();
  if (isRefused(project)) {
    return (
      <section className="flex max-w-3xl flex-col gap-3">
        <h1 className="type-h2">{t('title')}</h1>
        <p className="text-sm" data-testid="project-refused">
          {project.message}
        </p>
      </section>
    );
  }

  const actions = serviceProjectActions(project.status);
  const draft = project.status === 'draft';
  const businessId = idParam(query['business']);
  const editing = actions.includes('edit') && query['edit'] === '1';

  const [csrf, category, photos, leads, comparison, updates] = await Promise.all([
    csrfToken(),
    serviceCategory(project.categoryId),
    projectPhotos(project.id),
    draft ? Promise.resolve(null) : projectLeads(project.id),
    draft ? Promise.resolve(null) : projectQuotes(project.id),
    draft ? Promise.resolve(null) : projectUpdates(project.id),
  ]);
  const categoryName = category?.name ?? t('unknownCategory');
  const leadList = leads === null || isRefused(leads) ? [] : leads;

  /* ---------------------------------------------------------- the edit form */

  if (editing) {
    const [asked, cities] = await Promise.all([questionnaire(project.categoryId), serviceCities()]);
    return (
      <section className="flex max-w-2xl flex-col gap-6">
        <header className="space-y-1">
          <h1 className="type-h2">{t('editTitle')}</h1>
          <Link
            href={
              `${serviceProjectPath(project.id)}${businessId === undefined ? '' : `?business=${businessId}`}` as Route
            }
            className="text-sm text-link underline underline-offset-2"
          >
            {t('backToProject')}
          </Link>
        </header>
        <ProjectForm
          csrf={csrf}
          categoryId={project.categoryId}
          categoryName={categoryName}
          questions={asked?.questions ?? project.questions}
          cities={cities.map(({ id, name, currency }) => ({ id, name, currency }))}
          initial={project}
          initialCityId={cityOfProject(cities, project)}
          business={businessId}
        />
      </section>
    );
  }

  /* ----------------------------------------- businesses the send can offer */

  // The listing the request started from, unless it already holds a lead.
  const offered = new Set(leadList.map((lead) => lead.businessId));
  const from =
    actions.includes('send') && businessId !== undefined && !offered.has(businessId)
      ? await listing(businessId)
      : null;
  // TASK-321 · and the businesses that could take it, best responders first:
  // offered unticked, each with how far it is and how it answers.
  const matches = actions.includes('send') ? await projectMatches(project.id) : null;
  const candidates: SendCandidate[] = [
    ...(from === null ? [] : [{ businessId: from.id, name: from.name }]),
    ...(matches?.items ?? [])
      .filter((match) => match.businessId !== from?.id)
      .map((match) => {
        const detail =
          match.responseRate === null
            ? t('send.matchNew', { km: match.distanceKm })
            : t('send.matchMeasured', {
                km: match.distanceKm,
                percent: Math.round(match.responseRate * 100),
              });
        return {
          businessId: match.businessId,
          name: match.name,
          // TASK-322 · a business that paid to be suggested first says so, always.
          suggested: {
            detail: match.sponsored ? t('send.matchSponsored', { detail }) : detail,
            sponsored: match.sponsored,
          },
        };
      }),
  ];

  const refused = refusedDeliveriesOf(query['refused']);
  const refusedNames = Object.fromEntries(
    (
      await Promise.all(
        refused.map(async (entry) => [entry.businessId, (await listing(entry.businessId))?.name]),
      )
    ).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  );
  if (from !== null) refusedNames[from.id] = from.name;

  /* ------------------------------------------------------------ the quotes */

  const quotes: ComparedQuote[] =
    comparison === null || isRefused(comparison)
      ? []
      : await Promise.all(
          comparison.items.map(async (item) => {
            const page = await listing(item.lead.businessId);
            return {
              rank: item.rank,
              lead: item.lead,
              expired: item.expired,
              badges: item.badges,
              canHire: canHireServiceLead({
                projectStatus: project.status,
                leadStatus: item.lead.status,
                quoteExpired: item.expired,
              }),
              bookHref: page === null ? undefined : businessBookPath(page.slug, item.lead.id),
            };
          }),
        );
  const quoted = new Set(quotes.map((quote) => quote.lead.id));

  const done = projectOutcomeParam(query['done']);
  const money = (minor: number): string =>
    formatMoney(minor, project.budget?.currency ?? '', locale);
  const budget =
    project.budget === null
      ? null
      : project.budget.minMinor !== null && project.budget.maxMinor !== null
        ? t('budgetRange', {
            min: money(project.budget.minMinor),
            max: money(project.budget.maxMinor),
          })
        : project.budget.minMinor !== null
          ? t('budgetFrom', { min: money(project.budget.minMinor) })
          : t('budgetUpTo', { max: money(project.budget.maxMinor ?? 0) });
  const words = { yes: tForm('yes'), no: tForm('no'), none: t('noAnswer') };

  return (
    <section className="flex max-w-3xl flex-col gap-8">
      <header className="space-y-2">
        <p className="text-sm text-foreground-muted">
          <Link href="/projects" className="text-link underline underline-offset-2">
            {t('allRequests')}
          </Link>
        </p>
        <h1 className="type-h2" data-testid="project-title-heading">
          {project.title}
        </h1>
        <p className="text-sm" data-testid="project-status" data-status={project.status}>
          {tStatus(project.status)}
          {project.expiresAt === null || project.status !== 'open'
            ? null
            : ` · ${t('expires', { date: format.dateTime(new Date(project.expiresAt), { dateStyle: 'medium' }) })}`}
        </p>
        {done === undefined ? null : (
          <output
            className="block rounded-md border border-success bg-success-soft px-3 py-2 text-sm"
            data-testid="project-outcome"
            data-outcome={done}
          >
            {t(`outcomes.${done}`)}
          </output>
        )}
      </header>

      <section
        aria-labelledby="project-details"
        className={glassPanel('flex flex-col gap-3 p-5 sm:p-6')}
      >
        <h2 id="project-details" className="type-h3">
          {t('details')}
        </h2>
        <p className="text-sm whitespace-pre-line">{project.description}</p>
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-sm">
          <dt className="text-foreground-muted">{t('category')}</dt>
          <dd>{categoryName}</dd>
          <dt className="text-foreground-muted">{t('when')}</dt>
          <dd>
            {project.timing === 'on_date' && project.desiredDate !== null
              ? format.dateTime(new Date(`${project.desiredDate}T00:00:00Z`), {
                  dateStyle: 'medium',
                  timeZone: 'UTC',
                })
              : tForm(`timings.${project.timing}`)}
          </dd>
          <dt className="text-foreground-muted">{t('budget')}</dt>
          <dd>{budget ?? t('noBudget')}</dd>
          <dt className="text-foreground-muted">{t('area')}</dt>
          <dd data-testid="project-area">{project.locationLabel}</dd>
          {project.questions.map((question) => (
            <div key={question.key} className="contents">
              <dt className="text-foreground-muted">{question.label}</dt>
              <dd data-testid={`project-answer-${question.key}`}>
                {serviceAnswerText(question, project.answers[question.key], words)}
              </dd>
            </div>
          ))}
        </dl>
        {actions.includes('edit') ? (
          <Link
            href={
              `${serviceProjectPath(project.id)}?edit=1${businessId === undefined ? '' : `&business=${businessId}`}` as Route
            }
            className="self-start text-sm text-link underline underline-offset-2"
            data-testid="project-edit"
          >
            {t('edit')}
          </Link>
        ) : null}
      </section>

      <ProjectPhotos
        csrf={csrf}
        projectId={project.id}
        business={businessId}
        photos={photos.map((photo) => ({
          id: photo.id,
          url: photo.image?.url,
          covered: photo.image?.sensitive ?? false,
        }))}
        attached={project.photoMediaIds}
        editable={draft}
      />

      {actions.includes('send') ? (
        <SendPanel
          csrf={csrf}
          project={project}
          candidates={candidates}
          refusedFromUrl={refused}
          names={refusedNames}
        />
      ) : null}

      {draft ? null : (
        <>
          <QuoteComparison csrf={csrf} projectId={project.id} quotes={quotes} locale={locale} />

          <section
            aria-labelledby="project-leads"
            className={glassPanel('flex flex-col gap-2 p-5 sm:p-6')}
          >
            <h2 id="project-leads" className="type-h3">
              {t('leads.heading')}
            </h2>
            {leadList.length === 0 ? (
              <p className="text-sm text-foreground-muted" data-testid="project-no-leads">
                {project.nearbyOptIn ? t('leads.noneNearby') : t('leads.none')}
              </p>
            ) : (
              <ul className="divide-y divide-border text-sm">
                {leadList.map((lead) => (
                  <li
                    key={lead.id}
                    className="flex flex-wrap items-center justify-between gap-2 py-2"
                    data-testid="project-lead"
                    data-status={lead.status}
                  >
                    <span>{lead.businessName ?? t('unknownBusiness')}</span>
                    <span className="text-foreground-muted">
                      {t(`leads.statuses.${lead.status}`)}
                      {!quoted.has(lead.id) && lead.conversationId !== null ? (
                        <>
                          {' · '}
                          <Link
                            href={`/messages/${lead.conversationId}` as Route}
                            className="text-link underline underline-offset-2"
                          >
                            {t('leads.message')}
                          </Link>
                        </>
                      ) : null}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}

      {actions.includes('broadcast') ? (
        <BroadcastPanel
          csrf={csrf}
          projectId={project.id}
          updates={updates === null || isRefused(updates) ? [] : updates}
          locale={locale}
        />
      ) : null}

      {actions.includes('close') || actions.includes('cancel') ? (
        <FinishPanel
          csrf={csrf}
          projectId={project.id}
          canClose={actions.includes('close')}
          canCancel={actions.includes('cancel')}
        />
      ) : null}
    </section>
  );
}
