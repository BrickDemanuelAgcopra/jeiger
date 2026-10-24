/**
 * `/biz/:slug/qa` — the listing's Q&A tab (`QA-1`, feature map §20).
 *
 * The path is not a choice made here: `businessQaPath` in `@jeiger/contracts`
 * has said `/biz/:slug/qa` since P83a, the seeded new-answer template's
 * `deep_link_tpl` is the same path with `{{businessSlug}}`/`{{questionId}}` in
 * it, and a test holds the copy to it. Three things that never import each
 * other agree because the path lives in one place (P81b, PRD §12 q541).
 *
 * ## Server-rendered, like the reviews tab
 *
 * Questions and answers about a business are exactly the content a directory
 * is read for, so the first page is in the HTML. What needs a browser is the
 * vote, the follow, the report and the composers, which are the client
 * components inside.
 *
 * ## `sort` is a URL parameter, and a hand-edited one falls back
 *
 * So a sorted page is a link, and `?sort=banana` renders the default instead
 * of reaching the API to be refused — the reviews tab's arrangement.
 *
 * ## No section at all is a real answer
 *
 * `business_qa` off answers 503 on the *read*, and a listing whose category
 * has no Q&A section answers `canAsk: false` while still serving the questions
 * asked before it was turned off. The first is rendered as nothing, the second
 * as the questions without a composer — neither is an error, and the tab says
 * which.
 */

import type { Metadata } from 'next';
import type { Route } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { QA_SORTS, type QaSort } from '@jeiger/contracts';

import { QaAiPanel } from '@/components/qa/qa-ai-panel';
import { QaComposer } from '@/components/qa/qa-composer';
import { QaQuestionCard } from '@/components/qa/qa-question-card';
import { csrfToken } from '@/lib/server/csrf';
import { loadBusinessPage } from '@/lib/server/business-page';
import { reportReasons } from '@/lib/server/content';
import { QA_PAGE_SIZE, qaRules, questions } from '@/lib/server/qa';
import { glassPanel } from '@/lib/glass';

export async function generateMetadata({
  params,
}: {
  readonly params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const [data, t] = await Promise.all([loadBusinessPage(slug), getTranslations('business')]);

  return { title: `${t('tabs.qa')} · ${data.business.name}` };
}

export default async function BusinessQaPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ slug: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ slug }, query] = await Promise.all([params, searchParams]);

  const data = await loadBusinessPage(slug);
  const basePath = `/biz/${data.business.slug}/qa`;

  const sort = toSort(query['sort']);
  const offset = toOffset(query['offset']);

  const [t, csrf, rules, page, reasons] = await Promise.all([
    getTranslations('qa'),
    csrfToken(),
    qaRules(data.business.id),
    questions(data.business.id, { sort, offset }),
    // Needs a token and answers 401 without one, so only worth asking for a
    // signed-in reader — the reviews tab's rule.
    data.signedIn ? reportReasons('qa') : Promise.resolve([]),
  ]);

  // Both `null` together: the flag is off platform-wide, or the listing is not
  // visible. There is no Q&A section here, and saying so is the whole answer.
  if (rules === null || page === null) {
    return <p className={glassPanel('text-sm text-foreground-muted p-4')}>{t('noSection')}</p>;
  }

  return (
    <div className="flex flex-col gap-6">
      {/* §20 row 2. Signed in only, because the route is: it costs a model
          call. A signed-out reader gets the human questions, which is most of
          the value and all of the indexable part. */}
      {data.signedIn ? (
        <QaAiPanel
          csrf={csrf}
          businessId={data.business.id}
          businessName={data.business.name}
          maxLength={rules.questionMax}
        />
      ) : null}

      <section
        aria-labelledby="qa-ask-heading"
        className={glassPanel('flex flex-col gap-2 p-5 sm:p-6')}
      >
        <h2 id="qa-ask-heading" className="type-h3 text-base">
          {t('askHeading', { name: data.business.name })}
        </h2>
        {!data.signedIn ? (
          <p className="text-sm text-foreground-muted" data-testid="qa-sign-in">
            {t('signInToAsk')}{' '}
            <Link
              href={`/login?next=${encodeURIComponent(basePath)}` as Route}
              className="underline underline-offset-4"
            >
              {t('signIn')}
            </Link>
          </p>
        ) : rules.canAsk ? (
          <QaComposer
            csrf={csrf}
            mode="ask"
            subjectId={data.business.id}
            maxLength={rules.questionMax}
            returnTo={basePath}
          />
        ) : (
          // The category has no Q&A section. Not a permission and not a plan —
          // §29 sells no Q&A tier — so there is nothing to upgrade to and the
          // sentence says what is actually true.
          <p className="text-sm text-foreground-muted" data-testid="qa-category-off">
            {t('categoryOff')}
          </p>
        )}
      </section>

      <section aria-labelledby="qa-list-heading" className="flex flex-col gap-2">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="qa-list-heading" className="type-h3 text-base">
            {t('questionCount', { count: page.total })}
          </h2>
          <nav aria-label={t('sortLabel')} className="flex gap-3 text-sm">
            {QA_SORTS.map((option) => (
              <Link
                key={option}
                href={(option === 'helpful' ? basePath : `${basePath}?sort=${option}`) as Route}
                aria-current={option === sort ? 'true' : undefined}
                className={option === sort ? 'font-medium underline underline-offset-4' : ''}
              >
                {t(`sort.${option}`)}
              </Link>
            ))}
          </nav>
        </div>

        {page.items.length === 0 ? (
          <p className={glassPanel('text-sm text-foreground-muted p-4')} data-testid="qa-empty">
            {t('noQuestionsYet')}
          </p>
        ) : (
          <div>
            {page.items.map((item) => (
              <QaQuestionCard
                key={item.id}
                csrf={csrf}
                question={item}
                businessSlug={data.business.slug}
                reportReasons={reasons}
                signedIn={data.signedIn}
                answerMax={rules.answerMax}
                full={false}
                returnTo={basePath}
                locale={data.locale}
              />
            ))}
          </div>
        )}

        <div className="flex justify-between gap-2 text-sm">
          {offset > 0 ? (
            <Link
              href={pageHref(basePath, sort, Math.max(0, offset - QA_PAGE_SIZE))}
              className="underline underline-offset-4"
            >
              {t('previousPage')}
            </Link>
          ) : (
            <span />
          )}
          {page.hasMore ? (
            <Link
              href={pageHref(basePath, sort, offset + QA_PAGE_SIZE)}
              className="underline underline-offset-4"
            >
              {t('nextPage')}
            </Link>
          ) : null}
        </div>
      </section>
    </div>
  );
}

function pageHref(basePath: string, sort: QaSort, offset: number): Route {
  const params = new URLSearchParams();
  if (sort !== 'helpful') params.set('sort', sort);
  if (offset > 0) params.set('offset', String(offset));
  return (params.size === 0 ? basePath : `${basePath}?${params.toString()}`) as Route;
}

/** A hand-edited sort falls back rather than reaching the API to be refused. */
function toSort(value: string | string[] | undefined): QaSort {
  const first = Array.isArray(value) ? value[0] : value;
  return (QA_SORTS as readonly string[]).includes(first ?? '') ? (first as QaSort) : 'helpful';
}

function toOffset(value: string | string[] | undefined): number {
  const first = Array.isArray(value) ? value[0] : value;
  const parsed = Number(first);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 0;
}
