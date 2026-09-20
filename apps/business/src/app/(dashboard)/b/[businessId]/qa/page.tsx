/**
 * Questions people have asked about this listing (`QA-1`, feature map §20's
 * "Answer" column · P83d).
 *
 * ## The node is ungated, and so is this page
 *
 * Every Q&A route carries no `@Requires()` and no `@RequiresPermission()`:
 * answering a question about a business is something any account may do from
 * the listing's own page, and what marks the shop's answer as the shop's is the
 * role label derived when it is read. A `PermissionRequired` gate here would
 * refuse staff who demonstrably may answer — P55's rule, that what a screen
 * asks must be what its routes ask.
 *
 * What still gates it is membership: the layout 404s anybody who does not work
 * at this listing, so this page is reachable by the team and nobody else. That
 * is navigation, not authorisation, and the API re-decides every write.
 *
 * ## There is no moderation queue here, deliberately
 *
 * A question is *about* the listing, so letting its subject decide what stays
 * visible would hand the accused the complaints (PRD §12 q558). Reports go to
 * Trust & Safety from the consumer page and removal is theirs; this screen
 * answers questions and takes down its own answers, which is the whole of what
 * §20 gives the business column.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { CsrfField } from '@/components/csrf-field';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { QuestionList } from '@/components/qa/question-list';
import { membership } from '@/lib/server/memberships';
import { listQuestions, qaRules } from '@/lib/server/qa';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('qa');
  return { title: t('title') };
}

export default async function QaPage({
  params,
}: {
  readonly params: Promise<{ businessId: string }>;
}): Promise<React.JSX.Element> {
  const { businessId } = await params;
  const [mine, t] = await Promise.all([membership(businessId), getTranslations('qa')]);
  if (mine === undefined) notFound();

  const [page, rules] = await Promise.all([listQuestions(businessId), qaRules(businessId)]);

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />

      <Panel title={t('title')}>
        {!page.ok ? (
          /*
           * `business_qa` off is a 503 on the read, which `readApi` reports as
           * `unavailable` — the same notice as a network failure, and that is
           * right: both mean "we could not show this", and neither is
           * something a business can fix from here.
           */
          <ReadNotice reason={page.reason} />
        ) : !rules.ok ? (
          <ReadNotice reason={rules.reason} />
        ) : page.data.items.length === 0 ? (
          <EmptyNotice>{t('empty')}</EmptyNotice>
        ) : (
          <QuestionList
            businessId={businessId}
            questions={page.data.items}
            answerMax={rules.data.answerMax}
            csrfField={<CsrfField />}
          />
        )}
      </Panel>
    </>
  );
}
