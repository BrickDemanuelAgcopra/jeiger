/**
 * `/biz/:slug/qa/:questionId` — one question, with every answer (`QA-1`).
 *
 * This is the page the new-answer notice links to. The template's
 * `deep_link_tpl` is `/biz/{{businessSlug}}/qa/{{questionId}}` and
 * `businessQuestionPath` builds the same path with real values, so the copy,
 * this route and the mobile deep link cannot drift (PRD §12 q541).
 *
 * ## The id in the URL is checked against the listing in the URL
 *
 * A real question id under the wrong slug would otherwise render that
 * question's thread on a shop it has nothing to do with — a small lie, but the
 * page's whole subject is *who is answering for this business*, and the owner
 * badge beside an answer from somewhere else would be a real one. A mismatch
 * is a 404, the same answer as an invented id.
 */

import type { Metadata } from 'next';
import type { Route } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { businessQaPath } from '@jeiger/contracts';

import { QaQuestionCard } from '@/components/qa/qa-question-card';
import { csrfToken } from '@/lib/server/csrf';
import { loadBusinessPage } from '@/lib/server/business-page';
import { reportReasons } from '@/lib/server/content';
import { qaRules, question } from '@/lib/server/qa';
import { glassPanel } from '@/lib/glass';

export async function generateMetadata({
  params,
}: {
  readonly params: Promise<{ slug: string; questionId: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const [data, t] = await Promise.all([loadBusinessPage(slug), getTranslations('business')]);

  /*
   * `noindex`, unlike the tab.
   *
   * One question is a thin page over content the tab already carries in full,
   * and a directory with a URL per question is index bloat of exactly the kind
   * `/search` is kept out of the index for. `follow` stays on, so a crawler
   * still reaches the listing through it.
   */
  return {
    title: `${t('tabs.qa')} · ${data.business.name}`,
    robots: { index: false, follow: true },
  };
}

export default async function BusinessQuestionPage({
  params,
}: {
  readonly params: Promise<{ slug: string; questionId: string }>;
}): Promise<React.JSX.Element> {
  const { slug, questionId } = await params;

  const data = await loadBusinessPage(slug);

  const [t, csrf, rules, thread] = await Promise.all([
    getTranslations('qa'),
    csrfToken(),
    qaRules(data.business.id),
    question(questionId),
  ]);

  if (rules === null) {
    return <p className={glassPanel('text-sm text-foreground-muted p-4')}>{t('noSection')}</p>;
  }
  // A real id under the wrong listing is as absent as an invented one.
  if (thread === null || thread.businessId !== data.business.id) notFound();

  const reasons = data.signedIn ? await reportReasons('qa') : [];
  const listPath = businessQaPath(data.business.slug);

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm">
        <Link href={listPath as Route} className="underline underline-offset-4">
          {t('backToAll')}
        </Link>
      </p>

      <QaQuestionCard
        csrf={csrf}
        question={thread}
        businessSlug={data.business.slug}
        reportReasons={reasons}
        signedIn={data.signedIn}
        answerMax={rules.answerMax}
        full
        returnTo={`${listPath}/${thread.id}`}
        locale={data.locale}
      />
    </div>
  );
}
