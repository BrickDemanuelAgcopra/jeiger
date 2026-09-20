'use client';

/**
 * The questions asked about this listing, with the answer box under each
 * (`QA-1`, feature map §20's "Answer" column · P83d).
 *
 * ## Unanswered first, and the screen says so
 *
 * The API returns questions newest first and has no "unanswered" filter; this
 * is the ordering the *business* needs, so the screen does it and labels the
 * two groups rather than silently reordering. A question with no answer is the
 * only thing on this page with a deadline attached to it.
 *
 * ## Your own answers, and only your own
 *
 * `canEdit`/`canDelete` are author-only. "The business" is not an account, so
 * an Owner cannot rewrite what a staff member wrote under their own name — the
 * API refuses it with `not_author` and this draws no control for it. Somebody
 * else's wrong answer is Trust & Safety's, which is where the consumer page's
 * Report goes.
 *
 * ## The answer appearing **is** the confirmation
 *
 * A posted answer moves its question from the unanswered group to the answered
 * one, so the form that posted it is re-parented and remounts — its own
 * success message renders to nobody. That is P52's shape again, and here the
 * right answer is not a redirect: the answer itself arrives under the question
 * in the same round trip, which is better feedback than a sentence. So
 * `FormMessage` carries failures only, and a `success` prop would be a
 * message that can never appear.
 *
 * ## No helpful vote here
 *
 * `canVote` is false on your own answer and this console's visitors are mostly
 * looking at their own; more to the point, a vote is a reader's signal and a
 * business pressing it on a page called "Questions" would read as the business
 * ranking itself. The count is shown, because it is what tells a business which
 * answer settled the question.
 */

import { useActionState, useState } from 'react';
import { useFormatter, useTranslations } from 'next-intl';
import { Badge, Button } from '@jeiger/ui';
import type { QaAnswer, QaQuestion } from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { answerQuestionAction, editAnswerAction, withdrawAnswerAction } from '@/actions/qa.actions';
import { FormMessage } from '@/components/form-message';
import { EmptyNotice } from '@/components/panel';

export function QuestionList({
  businessId,
  questions,
  answerMax,
  csrfField,
}: {
  readonly businessId: string;
  readonly questions: readonly QaQuestion[];
  readonly answerMax: number;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('qa');

  if (questions.length === 0) return <EmptyNotice>{t('empty')}</EmptyNotice>;

  const unanswered = questions.filter((question) => question.answers.length === 0);
  const answered = questions.filter((question) => question.answers.length > 0);

  return (
    <div className="space-y-8">
      {unanswered.length === 0 ? null : (
        <section className="space-y-4">
          <h3 className="type-label">{t('groupUnanswered', { count: unanswered.length })}</h3>
          <Group
            businessId={businessId}
            questions={unanswered}
            answerMax={answerMax}
            csrfField={csrfField}
          />
        </section>
      )}

      {answered.length === 0 ? null : (
        <section className="space-y-4">
          <h3 className="type-label">{t('groupAnswered', { count: answered.length })}</h3>
          <Group
            businessId={businessId}
            questions={answered}
            answerMax={answerMax}
            csrfField={csrfField}
          />
        </section>
      )}
    </div>
  );
}

function Group({
  businessId,
  questions,
  answerMax,
  csrfField,
}: {
  readonly businessId: string;
  readonly questions: readonly QaQuestion[];
  readonly answerMax: number;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('qa');
  const format = useFormatter();

  return (
    <ul className="space-y-6">
      {questions.map((question) => (
        <li key={question.id} className="space-y-3 border-b border-border pb-6 last:border-0">
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-xs text-foreground-subtle">
              {question.author?.displayName ?? t('someone')}
            </span>
            <span className="text-xs text-foreground-subtle">
              {format.dateTime(new Date(question.createdAt), 'short')}
            </span>
          </div>

          <p className="max-w-3xl whitespace-pre-wrap text-sm font-medium">
            {question.body ?? t('questionWithdrawn')}
          </p>

          {question.answers.length === 0 ? null : (
            <ul className="space-y-3 border-l-2 border-border pl-3">
              {question.answers.map((answer) => (
                <AnswerRow
                  key={answer.id}
                  businessId={businessId}
                  answer={answer}
                  answerMax={answerMax}
                  csrfField={csrfField}
                />
              ))}
            </ul>
          )}

          {question.canAnswer ? (
            <AnswerForm
              businessId={businessId}
              questionId={question.id}
              answerMax={answerMax}
              csrfField={csrfField}
            />
          ) : (
            // `canAnswer` folds three facts together — the category allows Q&A,
            // there is a session, the question is published — and the API
            // refuses all three the same way. Saying which would mean guessing.
            <p className="text-sm text-foreground-subtle">{t('cannotAnswer')}</p>
          )}
        </li>
      ))}
    </ul>
  );
}

function AnswerRow({
  businessId,
  answer,
  answerMax,
  csrfField,
}: {
  readonly businessId: string;
  readonly answer: QaAnswer;
  readonly answerMax: number;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('qa');
  const [editing, setEditing] = useState(false);

  const [withdrawState, withdrawAction, withdrawing] = useActionState<
    ActionResult<{ readonly withdrawn: true }> | undefined,
    FormData
  >(withdrawAnswerAction, IDLE);

  if (answer.body === null) {
    return <li className="text-sm text-foreground-subtle">{t('answerWithdrawn')}</li>;
  }

  return (
    <li className="space-y-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-foreground-subtle">
          {answer.author?.displayName ?? t('someone')}
        </span>
        {answer.author?.isOwner === true ? (
          <Badge size="sm" tone="uv">
            {t('fromTheBusiness')}
          </Badge>
        ) : null}
        {answer.author?.roleLabel === null || answer.author?.roleLabel === undefined ? null : (
          <Badge size="sm" tone="neutral">
            {answer.author.roleLabel}
          </Badge>
        )}
        <span className="text-xs text-foreground-subtle">
          {t('helpfulCount', { count: answer.helpfulCount })}
        </span>
      </div>

      <p className="max-w-3xl whitespace-pre-wrap">{answer.body}</p>

      {answer.canEdit ? (
        editing ? (
          <AnswerForm
            businessId={businessId}
            answerId={answer.id}
            initial={answer.body}
            answerMax={answerMax}
            csrfField={csrfField}
          />
        ) : (
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(true)}>
              {t('edit')}
            </Button>
            {answer.canDelete ? (
              <form action={withdrawAction}>
                {csrfField}
                <input type="hidden" name="businessId" value={businessId} />
                <input type="hidden" name="answerId" value={answer.id} />
                <Button type="submit" size="sm" variant="ghost" loading={withdrawing}>
                  {t('withdraw')}
                </Button>
              </form>
            ) : null}
          </div>
        )
      ) : null}

      {/* Failures only, for the same reason: a withdrawal tombstones the row
          this form lives in. */}
      <FormMessage state={withdrawState} />
    </li>
  );
}

/**
 * One form for a new answer and for an edit.
 *
 * `answerId` picks the action and the hidden binding — P53's rule, the same
 * one the consumer composer follows, and the reason there is one component is
 * that two would drift on the `maxLength` and the error placement.
 */
function AnswerForm({
  businessId,
  questionId,
  answerId,
  initial,
  answerMax,
  csrfField,
}: {
  readonly businessId: string;
  readonly questionId?: string;
  readonly answerId?: string;
  readonly initial?: string;
  readonly answerMax: number;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('qa');
  const [state, action, pending] = useActionState<ActionResult<QaQuestion> | undefined, FormData>(
    answerId === undefined ? answerQuestionAction : editAnswerAction,
    IDLE,
  );

  return (
    <form action={action} className="max-w-3xl space-y-3">
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      {answerId === undefined ? (
        <input type="hidden" name="questionId" value={questionId} />
      ) : (
        <input type="hidden" name="answerId" value={answerId} />
      )}

      <label className="block space-y-1.5">
        <span className="type-label block">{t('yourAnswer')}</span>
        <textarea
          name="body"
          rows={3}
          required
          // `qa.limits.answerMax`, read from the owner. The wire ceiling is ten
          // times it, so a box built from that would accept a page the API
          // refuses.
          maxLength={answerMax}
          defaultValue={initial}
          className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm"
        />
      </label>

      {/* Failures only — see the header: a success re-parents this form. */}
      <FormMessage state={state} />
      <Button type="submit" size="sm" loading={pending}>
        {answerId === undefined ? t('postAnswer') : t('saveAnswer')}
      </Button>
    </form>
  );
}
