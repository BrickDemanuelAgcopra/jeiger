'use client';

/**
 * One question, its answers, and the three things a reader can do with it —
 * §20 row 1 (`QA-1`).
 *
 * ## Following is the server's state, re-read
 *
 * `PUT`/`DELETE …/follow` answer **204 with no body**, so there is nothing to
 * render from the result. The action revalidates the path and the re-render
 * carries `followedByViewer`; the button shows `aria-pressed` off that prop.
 * The same reason the vote does: a state the client invented would disagree
 * with the next page load.
 *
 * ## The list page carries only the first few answers
 *
 * `qa.limits.answersPerQuestion` bounds what rides on a question in a list, so
 * a question with more says how many and links to its own page, which returns
 * every one. `full` is what the question page passes to turn that off — the
 * same component, so the card cannot look like two different things.
 */

import { useActionState, useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Badge, Button, Icon } from '@jeiger/ui';
import { businessQuestionPath, qaQuestionControls, type QaQuestion } from '@jeiger/contracts';
import type { Route } from 'next';

import { followQuestion } from '@/actions/qa.actions';
import type { ActionResult } from '@/actions/action-result';
import type { ApiReportReason } from '@/lib/server/content';
import { CsrfField, FormError } from '@/components/forms/form-parts';
import { QaAnswerCard } from '@/components/qa/qa-answer-card';
import { QaComposer } from '@/components/qa/qa-composer';
import { QaReportForm } from '@/components/qa/qa-report-form';

export interface QaQuestionCardProps {
  readonly csrf: string;
  readonly question: QaQuestion;
  readonly businessSlug: string;
  readonly reportReasons: readonly ApiReportReason[];
  readonly signedIn: boolean;
  /** `qa.limits.answerMax`, so the answer composer agrees with the API. */
  readonly answerMax: number;
  /** True on the question's own page: every answer is here, so no "see all". */
  readonly full: boolean;
  readonly returnTo: string;
  readonly locale: string;
}

export function QaQuestionCard({
  csrf,
  question,
  businessSlug,
  reportReasons,
  signedIn,
  answerMax,
  full,
  returnTo,
  locale,
}: QaQuestionCardProps): React.JSX.Element {
  const t = useTranslations('qa');
  const [answering, setAnswering] = useState(false);
  const [reporting, setReporting] = useState(false);

  const [followResult, followAction, following] = useActionState<
    ActionResult<{ following: boolean }> | undefined,
    FormData
  >(followQuestion, undefined);

  const followed = question.followedByViewer;
  const path = businessQuestionPath(businessSlug, question.id) as Route;
  // Which controls to draw is `@jeiger/contracts`' (TASK-094g): the phone draws the same ones.
  const controls = qaQuestionControls(question, { signedIn, full });
  const hidden = controls.hiddenAnswers;

  return (
    <article
      className="flex flex-col gap-3 border-b border-border py-5 last:border-b-0"
      data-testid="qa-question"
    >
      <p className="flex flex-wrap items-center gap-2 text-xs text-foreground-muted">
        <span className="font-medium text-foreground">
          {question.author?.displayName ?? t('someone')}
        </span>
        {question.author?.roleLabel === null || question.author?.roleLabel === undefined ? null : (
          <Badge tone="glass" size="sm">
            {question.author.roleLabel}
          </Badge>
        )}
        <time dateTime={question.createdAt}>
          {new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(
            new Date(question.createdAt),
          )}
        </time>
      </p>

      {question.body === null ? (
        <p className="text-sm text-foreground-subtle">
          {t(question.status === 'removed' ? 'questionRemoved' : 'questionWithdrawn')}
        </p>
      ) : (
        <h3 className="type-h3 whitespace-pre-line text-base">
          {full ? (
            question.body
          ) : (
            // The whole question is the link, because "open this thread" is
            // what a reader wants from a list and a separate "see answers"
            // link beside the text is two targets for one intention.
            <Link href={path} className="underline-offset-4 hover:underline">
              {question.body}
            </Link>
          )}
        </h3>
      )}

      {question.answers.length === 0 ? (
        <p className="text-sm text-foreground-muted" data-testid="qa-unanswered">
          {t('noAnswersYet')}
        </p>
      ) : (
        <ul className="divide-y divide-border border-l-2 border-border pl-4">
          {question.answers.map((answer) => (
            <QaAnswerCard
              key={answer.id}
              csrf={csrf}
              answer={answer}
              reportReasons={reportReasons}
              signedIn={signedIn}
              returnTo={returnTo}
              locale={locale}
            />
          ))}
        </ul>
      )}

      {hidden > 0 ? (
        <p className="text-sm">
          <Link href={path} className="underline underline-offset-4">
            {t('seeAllAnswers', { count: question.answerCount })}
          </Link>
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        {controls.answer ? (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            aria-expanded={answering}
            onClick={() => setAnswering((on) => !on)}
          >
            <Icon name="reply" className="size-4" />
            {t('answerThis')}
          </Button>
        ) : null}

        {controls.follow ? (
          <form action={followAction}>
            <CsrfField token={csrf} />
            <input type="hidden" name="questionId" value={question.id} />
            <input type="hidden" name="following" value={followed ? 'false' : 'true'} />
            <input type="hidden" name="returnTo" value={returnTo} />
            <Button
              type="submit"
              size="sm"
              variant={followed ? 'primary' : 'ghost'}
              aria-pressed={followed}
              loading={following}
            >
              <Icon name="bell" className="size-4" />
              {t(followed ? 'following' : 'follow')}
            </Button>
          </form>
        ) : null}

        {controls.report ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-expanded={reporting}
            onClick={() => setReporting((on) => !on)}
          >
            <Icon name="flag" className="size-4" />
            {t('reportAction')}
          </Button>
        ) : null}
      </div>

      <FormError result={followResult} />

      {answering ? (
        <QaComposer
          csrf={csrf}
          mode="answer"
          subjectId={question.id}
          maxLength={answerMax}
          returnTo={returnTo}
        />
      ) : null}

      {reporting ? (
        <QaReportForm csrf={csrf} kind="question" postId={question.id} reasons={reportReasons} />
      ) : null}
    </article>
  );
}
