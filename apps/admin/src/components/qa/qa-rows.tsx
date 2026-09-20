'use client';

/**
 * A question in the moderation queue, and an answer inside a thread (`QA-1`,
 * feature map §20, §40 · P83d).
 *
 * ## The outcome is on the queue, not on the form
 *
 * A removed question stops being `published`, so the form that removed it
 * unmounts — its own success message would render to nobody. The action
 * redirects with the outcome in the URL and the page says what happened
 * (P52's rule; found by an end-to-end run that watched the row change while
 * the screen said nothing).
 *
 * ## The only decision is removal, and it asks for a reason
 *
 * `removed` keeps the row and the reason so `TS-1`'s appeal has something to
 * point at; the reason is shown to no other reader. There is no "restore" here
 * — an appeal is decided in Trust & Safety ▸ Appeals, not by un-pressing a
 * button on a queue.
 *
 * ## Taking a question down leaves its answers standing
 *
 * They are other people's words about a business, and the objection was to the
 * question. The API does that; this screen says it, because an operator who
 * expects the whole thread to disappear will otherwise press the second button
 * as well.
 *
 * ## The text is rendered as text
 *
 * React escapes it. `review-row.tsx`'s reason applies unchanged: this is a
 * screen whose entire content is stranger-supplied prose read by people with
 * enforcement powers, which makes it the last place in the platform that
 * should interpret markup.
 */

import { useActionState } from 'react';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, Button, Input } from '@jeiger/ui';
import type { QaAnswer } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import {
  removeAnswerAction,
  removeQuestionAction,
  type QaDecisionResult,
} from '@/actions/qa.actions';
import { FormMessage } from '@/components/form-message';
import type { AdminQaQuestion } from '@/lib/server/qa';

const TONES = {
  published: 'success',
  deleted: 'neutral',
  removed: 'warning',
} as const;

export function QaQuestionRow({
  question,
  canModerate,
  returnTo,
  csrfField,
}: {
  readonly question: AdminQaQuestion;
  readonly canModerate: boolean;
  /** The queue as it is filtered now, so a decision comes back to it. */
  readonly returnTo: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  return (
    <article className="space-y-2 border-t border-border py-3">
      <div className="flex flex-wrap items-center gap-2 text-xs text-foreground-muted">
        <Badge mono size="sm" tone={TONES[question.status]}>
          {question.status}
        </Badge>
        <span className="font-mono">{question.createdAt.slice(0, 10)}</span>
        <span>{question.answerCount === 1 ? '1 answer' : `${question.answerCount} answers`}</span>
        <Link
          href={`/content/q-a/${question.id}` as Route}
          className="underline underline-offset-4"
        >
          Open the thread
        </Link>
      </div>

      <p className="max-w-3xl whitespace-pre-wrap text-sm">
        {question.body ?? <span className="text-foreground-subtle">No body — a tombstone.</span>}
      </p>

      <dl className="grid grid-cols-[auto_1fr] gap-x-4 text-xs text-foreground-muted">
        <dt>Listing</dt>
        <dd className="font-mono">{question.businessId}</dd>
        <dt>Author</dt>
        <dd className="font-mono">{question.authorId ?? '—'}</dd>
        {question.removalReason === null ? null : (
          <>
            <dt>Removed because</dt>
            <dd>{question.removalReason}</dd>
          </>
        )}
      </dl>

      {question.status === 'published' && canModerate ? (
        <RemoveForm
          kind="question"
          idField="questionId"
          id={question.id}
          returnTo={returnTo}
          csrfField={csrfField}
          note="Its answers stand — they are other people’s words."
        />
      ) : null}
    </article>
  );
}

export function QaAnswerRow({
  answer,
  canModerate,
  returnTo,
  csrfField,
}: {
  readonly answer: QaAnswer;
  readonly canModerate: boolean;
  readonly returnTo: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  return (
    <li className="space-y-2 border-t border-border py-3">
      <div className="flex flex-wrap items-center gap-2 text-xs text-foreground-muted">
        <Badge mono size="sm" tone={TONES[answer.status]}>
          {answer.status}
        </Badge>
        <span>{answer.author?.displayName ?? 'Someone'}</span>
        {answer.author?.isOwner === true ? (
          <Badge size="sm" tone="uv">
            From the business
          </Badge>
        ) : null}
        {answer.author?.roleLabel === null || answer.author?.roleLabel === undefined ? null : (
          <Badge size="sm" tone="neutral">
            {answer.author.roleLabel}
          </Badge>
        )}
        <span className="font-mono">{answer.id}</span>
      </div>

      <p className="max-w-3xl whitespace-pre-wrap text-sm">
        {answer.body ?? <span className="text-foreground-subtle">No body — a tombstone.</span>}
      </p>

      {answer.status === 'published' && canModerate ? (
        <RemoveForm
          kind="answer"
          idField="answerId"
          id={answer.id}
          returnTo={returnTo}
          csrfField={csrfField}
        />
      ) : null}
    </li>
  );
}

function RemoveForm({
  kind,
  idField,
  id,
  returnTo,
  csrfField,
  note,
}: {
  readonly kind: 'question' | 'answer';
  readonly idField: 'questionId' | 'answerId';
  readonly id: string;
  readonly returnTo: string;
  readonly csrfField: React.ReactNode;
  readonly note?: string;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<
    ActionResult<QaDecisionResult> | undefined,
    FormData
  >(kind === 'question' ? removeQuestionAction : removeAnswerAction, undefined);

  return (
    <form action={action} className="flex flex-wrap items-end gap-2">
      {csrfField}
      <input type="hidden" name={idField} value={id} />
      <input type="hidden" name="returnTo" value={returnTo} />
      <Input
        name="reason"
        label={`Why this ${kind} comes down`}
        className="min-w-72"
        required
        minLength={3}
        maxLength={500}
      />
      <Button type="submit" size="sm" variant="secondary" loading={pending}>
        Remove {kind}
      </Button>
      {note === undefined ? null : <p className="w-full text-xs text-foreground-muted">{note}</p>}
      {/* Failures only: a success redirects, and this form is gone by then. */}
      <FormMessage state={state} />
    </form>
  );
}
