'use client';

/**
 * One answer, with §20's owner indicator, role label and helpful vote.
 *
 * ## The badge says "from the business", and the label says which role
 *
 * `isOwner` is the distinction a reader actually needs — "is this the shop
 * talking?" — and `roleLabel` is the detail beside it ("Manager", "Customer
 * Service"). Both are resolved **when the answer is read**, from the roles held
 * at this listing now, so an answer written by somebody who has since sold the
 * business stops calling them Owner (PRD §12 q560). Neither is a job title the
 * business typed.
 *
 * ## The vote is the server's count, not a guess
 *
 * `review-card.tsx`'s argument, and the same shape: the route answers with the
 * count after the change and that is what is rendered. `canVote` is false on
 * your own answer and for a signed-out reader, and the count is then still
 * shown — the number is information; a button that would 403 is not.
 *
 * ## A tombstone keeps its place
 *
 * A withdrawn or removed answer arrives with `body: null` and `author: null`
 * and is rendered as a line saying so, because the replies and the vote counts
 * around it only make sense if the gap is visible.
 */

import { useActionState, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Badge, Button, Icon } from '@jeiger/ui';
import { qaAnswerControls, type QaAnswer } from '@jeiger/contracts';

import { voteAnswerHelpful } from '@/actions/qa.actions';
import type { ActionResult } from '@/actions/action-result';
import type { ApiReportReason } from '@/lib/server/content';
import { CsrfField, FormError } from '@/components/forms/form-parts';
import { QaReportForm } from '@/components/qa/qa-report-form';

export interface QaAnswerCardProps {
  readonly csrf: string;
  readonly answer: QaAnswer;
  readonly reportReasons: readonly ApiReportReason[];
  readonly signedIn: boolean;
  readonly returnTo: string;
  readonly locale: string;
}

export function QaAnswerCard({
  csrf,
  answer,
  reportReasons,
  signedIn,
  returnTo,
  locale,
}: QaAnswerCardProps): React.JSX.Element {
  const t = useTranslations('qa');
  const [reporting, setReporting] = useState(false);

  const [voteResult, voteAction, voting] = useActionState<
    ActionResult<{ helpfulCount: number }> | undefined,
    FormData
  >(voteAnswerHelpful, undefined);

  /*
   * Both read off the props, not off the result.
   *
   * The action revalidates the path, so a successful vote arrives back as a
   * re-rendered `answer` with the new count and the new `votedHelpful` — and
   * *that* is the server's answer. Deriving `voted` from the result instead
   * would be right for one press and wrong for the second, because the result
   * stays successful while the prop flips underneath it. The result is used
   * for one thing: saying so when the vote was refused.
   */
  const { helpfulCount, votedHelpful: voted } = answer;
  // `@jeiger/contracts`' since TASK-094g, so the phone offers the same two.
  const controls = qaAnswerControls(answer, { signedIn });

  if (answer.body === null) {
    return (
      <li className="py-3 text-sm text-foreground-subtle" data-testid="qa-answer-withdrawn">
        {t(answer.status === 'removed' ? 'answerRemoved' : 'answerWithdrawn')}
      </li>
    );
  }

  return (
    <li className="flex flex-col gap-2 py-3" data-testid="qa-answer">
      <p className="flex flex-wrap items-center gap-2 text-xs text-foreground-muted">
        <span className="font-medium text-foreground">
          {answer.author?.displayName ?? t('someone')}
        </span>
        {answer.author?.isOwner === true ? (
          <Badge tone="solid" size="sm" data-testid="qa-owner-badge">
            {t('fromTheBusiness')}
          </Badge>
        ) : null}
        {answer.author?.roleLabel === null || answer.author?.roleLabel === undefined ? null : (
          <Badge tone="glass" size="sm">
            {answer.author.roleLabel}
          </Badge>
        )}
        <time dateTime={answer.createdAt}>
          {new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(
            new Date(answer.createdAt),
          )}
        </time>
        {answer.editedAt === null ? null : (
          <span className="text-foreground-subtle">{t('edited')}</span>
        )}
      </p>

      {/* Plain text through React, so it is escaped; `whitespace-pre-line`
          keeps the paragraph breaks somebody typed without admitting markup. */}
      <p className="whitespace-pre-line text-sm">{answer.body}</p>

      <div className="flex flex-wrap items-center gap-2">
        {controls.vote ? (
          <form action={voteAction}>
            <CsrfField token={csrf} />
            <input type="hidden" name="answerId" value={answer.id} />
            <input type="hidden" name="helpful" value={voted ? 'false' : 'true'} />
            <input type="hidden" name="returnTo" value={returnTo} />
            <Button
              type="submit"
              size="sm"
              variant={voted ? 'primary' : 'secondary'}
              aria-pressed={voted}
              loading={voting}
            >
              <Icon name="thumbs-up" className="size-4" />
              {t('helpful', { count: helpfulCount })}
            </Button>
          </form>
        ) : (
          <span className="text-xs text-foreground-muted">
            {t('helpfulCount', { count: helpfulCount })}
          </span>
        )}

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

      <FormError result={voteResult} />

      {reporting ? (
        <QaReportForm csrf={csrf} kind="answer" postId={answer.id} reasons={reportReasons} />
      ) : null}
    </li>
  );
}
