'use client';

/**
 * Writing on the Talk forum — start a thread, reply, reword, withdraw, report
 * (`SOC-4`, feature map §19 "Post"; P88e · TASK-088e).
 *
 * ## Every `maxLength` is the server's
 *
 * `forum.limits` ships a 200-character title, a 10 000-character opening post
 * and 5 000-character replies under wire ceilings far above them, so each
 * length arrives from `GET /forum/rules` and no component here has a default
 * for one (P83d's trap).
 *
 * ## A refusal keeps the words — and the choices
 *
 * React 19 **resets a `<form action>` once its action settles**, a refusal
 * included, so the answer that asks the writer to try again would empty what
 * they wrote. The e2e found it twice: a thread refused for the daily allowance
 * came back with its title blank, and once the title was held in state, with
 * its **category** back on "Choose a category" — a reset `<select>` is not
 * restored from React state. So every form here is dispatched from `onSubmit`
 * ({@link useForumForm}), which calls the action in a transition without the
 * reset, and keeps `action` for a browser with no JavaScript. Fields are still
 * held in state ({@link useDraft}); a success navigates or re-renders the page
 * from the server, so nothing needs clearing.
 *
 * ## Moderation is not here
 *
 * Remove and lock are the Super Admin's (`/admin/forum`,
 * `permission.content.moderate`), and a report goes to Trust & Safety alone:
 * there is no forum-side queue, and the report form says so.
 */

import { startTransition, useActionState, useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { broadcastWait, broadcastWaitUnits } from '@jeiger/contracts';
import { Button, Input } from '@jeiger/ui';

import {
  editForumReply,
  editForumThread,
  replyToForumThread,
  reportForumPost,
  startForumThread,
  withdrawForumReply,
  withdrawForumThread,
} from '@/actions/forum.actions';
import type { ActionResult } from '@/actions/action-result';
import { CsrfField, errorFor, FormSuccess } from '@/components/forms/form-parts';
import { categoryOptionLabel, type CategoryOption } from '@/lib/forum-view';
import type { ApiReportReason } from '@/lib/server/content';

const FIELD =
  'w-full rounded-md border border-border bg-surface p-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

/* ----------------------------------------------------------------- refusal */

/**
 * The form-level line for a refused write, worded by the forum's own refusal
 * (`forumRefusalOf`) rather than by the envelope's message where the sentence
 * matters: "closed here" must never read as an error, and a spent allowance
 * says when it comes back — as a duration, because a server-rendered clock
 * time is in the server's zone (P60). The duration arithmetic is the
 * broadcast composer's (`broadcastWait`), which is about instants, not about
 * broadcasts.
 */
export function ForumRefusal<T>({
  result,
}: {
  readonly result: ActionResult<T> | undefined;
}): React.JSX.Element | null {
  const t = useTranslations('talk.refusal');
  if (result === undefined || result.ok) return null;

  let message = result.message;
  if (result.fieldErrors.length > 0) {
    message = t('checkFields');
  } else if (result.code === 'quota' && result.details?.['resetsAt'] !== undefined) {
    const wait = broadcastWait(new Date(result.details['resetsAt']), new Date());
    message = t('quota', {
      max: Number(result.details['max']),
      wait: t(`wait.${broadcastWaitUnits(wait)}`, { hours: wait.hours, minutes: wait.minutes }),
    });
  } else if (
    result.code === 'flag' ||
    result.code === 'locked' ||
    result.code === 'gone' ||
    result.code === 'throttled' ||
    result.code === 'own_post' ||
    result.code === 'not_author' ||
    result.code === 'unauthenticated'
  ) {
    message = t(result.code);
  }

  return (
    <p
      role="alert"
      data-testid="talk-refusal"
      className="rounded-md border border-danger bg-danger-soft px-3 py-2 text-sm text-foreground"
    >
      {message}
    </p>
  );
}

/** A field React owns, so the reset after a refused action cannot empty it. */
function useDraft(initial: string): {
  readonly value: string;
  readonly onChange: (
    event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>,
  ) => void;
} {
  const [value, setValue] = useState(initial);
  return { value, onChange: (event) => setValue(event.target.value) };
}

type ForumAction<T> = (
  previous: ActionResult<T> | undefined,
  form: FormData,
) => Promise<ActionResult<T>>;

/**
 * A form over one forum action, dispatched without React's post-action reset
 * (see the header). `pending` replaces `useFormStatus`, which only sees a
 * submission React itself dispatched.
 */
function useForumForm<T>(serverAction: ForumAction<T>): {
  readonly result: ActionResult<T> | undefined;
  readonly pending: boolean;
  readonly formProps: {
    readonly action: (form: FormData) => void;
    readonly onSubmit: (event: React.FormEvent<HTMLFormElement>) => void;
  };
} {
  const [result, dispatch, pending] = useActionState<ActionResult<T> | undefined, FormData>(
    serverAction,
    undefined,
  );
  const onSubmit = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(() => {
      dispatch(data);
    });
  };
  return { result, pending, formProps: { action: dispatch, onSubmit } };
}

function Submit({
  pending,
  pendingLabel,
  children,
}: {
  readonly pending: boolean;
  readonly pendingLabel: string;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  return (
    <Button type="submit" loading={pending}>
      {pending ? pendingLabel : children}
    </Button>
  );
}

function FieldMessage({ id, message }: { readonly id: string; readonly message?: string }) {
  return message === undefined ? null : (
    <p id={id} className="text-xs text-danger">
      {message}
    </p>
  );
}

/* ----------------------------------------------------------- a new thread */

export interface CategoryPickerGroup {
  readonly kind: string;
  readonly label: string;
  readonly options: readonly CategoryOption[];
}

export interface ThreadComposerProps {
  readonly csrf: string;
  readonly cityId: string;
  readonly categoryGroups: readonly CategoryPickerGroup[];
  readonly categoryId?: string | undefined;
  readonly titleMax: number;
  readonly bodyMax: number;
}

/** Start a thread in one city. The city was chosen on the page before this form. */
export function ThreadComposer({
  csrf,
  cityId,
  categoryGroups,
  categoryId,
  titleMax,
  bodyMax,
}: ThreadComposerProps): React.JSX.Element {
  const t = useTranslations('talk.composer');
  const categoryField = useId();
  const categoryError = useId();
  const bodyField = useId();
  const bodyError = useId();
  const category = useDraft(categoryId ?? '');
  const title = useDraft('');
  const body = useDraft('');
  const { result, pending, formProps } = useForumForm<never>(startForumThread);

  const categoryMessage = errorFor(result, 'categoryId');
  // The city was chosen on the page before this form and has no control here,
  // so its refusal (it stopped being a supported city) is a line of its own.
  const cityMessage = errorFor(result, 'cityId');
  const bodyMessage = errorFor(result, 'body');

  return (
    <form {...formProps} aria-label={t('form')} className="flex max-w-2xl flex-col gap-3">
      <CsrfField token={csrf} />
      <input type="hidden" name="cityId" value={cityId} />
      {cityMessage === undefined ? null : (
        <p role="alert" className="text-sm text-danger">
          {cityMessage}
        </p>
      )}

      <div className="flex flex-col gap-1.5">
        <label htmlFor={categoryField} className="text-sm font-medium">
          {t('category')}
        </label>
        <select
          id={categoryField}
          name="categoryId"
          required
          {...category}
          aria-invalid={categoryMessage === undefined ? undefined : true}
          aria-describedby={categoryMessage === undefined ? undefined : categoryError}
          className={FIELD}
        >
          <option value="" disabled>
            {t('chooseCategory')}
          </option>
          {categoryGroups.map((group) => (
            <optgroup key={group.kind} label={group.label}>
              {group.options.map((option) => (
                <option key={option.id} value={option.id}>
                  {categoryOptionLabel(option)}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        <FieldMessage id={categoryError} message={categoryMessage} />
      </div>

      <Input
        label={t('title')}
        name="title"
        required
        {...title}
        maxLength={titleMax}
        error={errorFor(result, 'title')}
      />

      <div className="flex flex-col gap-1.5">
        <label htmlFor={bodyField} className="text-sm font-medium">
          {t('body')}
        </label>
        <textarea
          id={bodyField}
          name="body"
          required
          rows={8}
          maxLength={bodyMax}
          {...body}
          aria-invalid={bodyMessage === undefined ? undefined : true}
          aria-describedby={bodyMessage === undefined ? undefined : bodyError}
          className={FIELD}
        />
        <FieldMessage id={bodyError} message={bodyMessage} />
      </div>

      <ForumRefusal result={result} />

      <div>
        <Submit pending={pending} pendingLabel={t('posting')}>
          {t('submit')}
        </Submit>
      </div>
    </form>
  );
}

/* ---------------------------------------------------------------- a reply */

export function ReplyComposer({
  csrf,
  threadId,
  replyMax,
}: {
  readonly csrf: string;
  readonly threadId: string;
  readonly replyMax: number;
}): React.JSX.Element {
  const t = useTranslations('talk.reply');
  const field = useId();
  const fieldError = useId();
  const draft = useDraft('');
  const { result, pending, formProps } = useForumForm<never>(replyToForumThread);
  const message = errorFor(result, 'body');

  return (
    <form {...formProps} aria-label={t('form')} className="flex max-w-2xl flex-col gap-2">
      <CsrfField token={csrf} />
      <input type="hidden" name="threadId" value={threadId} />
      <label htmlFor={field} className="text-sm font-medium">
        {t('label')}
      </label>
      <textarea
        id={field}
        name="body"
        required
        rows={4}
        maxLength={replyMax}
        {...draft}
        aria-invalid={message === undefined ? undefined : true}
        aria-describedby={message === undefined ? undefined : fieldError}
        className={FIELD}
      />
      <FieldMessage id={fieldError} message={message} />
      <ForumRefusal result={result} />
      <div>
        <Submit pending={pending} pendingLabel={t('posting')}>
          {t('submit')}
        </Submit>
      </div>
    </form>
  );
}

/* --------------------------------------------------------------- rewording */

type PostRef =
  | { readonly kind: 'thread'; readonly threadId: string; readonly title: string }
  | { readonly kind: 'reply'; readonly threadId: string; readonly replyId: string };

/**
 * Reword a thread (title and body) or a reply (body). Behind a `<details>`:
 * the post is what the page is for, and an always-open editor under every
 * post you wrote would bury it.
 */
export function EditPost({
  csrf,
  post,
  body,
  maxLength,
  titleMax,
}: {
  readonly csrf: string;
  readonly post: PostRef;
  readonly body: string;
  readonly maxLength: number;
  readonly titleMax?: number;
}): React.JSX.Element {
  const t = useTranslations('talk.edit');
  const field = useId();
  const fieldError = useId();
  const title = useDraft(post.kind === 'thread' ? post.title : '');
  const text = useDraft(body);
  const { result, pending, formProps } = useForumForm<null>(
    post.kind === 'thread' ? editForumThread : editForumReply,
  );
  const message = errorFor(result, 'body');

  return (
    <details className="text-sm">
      <summary className="cursor-pointer underline underline-offset-4">
        {t(`open.${post.kind}`)}
      </summary>
      <form
        {...formProps}
        aria-label={t(`form.${post.kind}`)}
        className="mt-2 flex max-w-2xl flex-col gap-2"
      >
        <CsrfField token={csrf} />
        <input type="hidden" name="threadId" value={post.threadId} />
        {post.kind === 'reply' ? <input type="hidden" name="replyId" value={post.replyId} /> : null}
        {post.kind === 'thread' ? (
          <Input
            label={t('title')}
            name="title"
            required
            {...title}
            maxLength={titleMax}
            error={errorFor(result, 'title')}
          />
        ) : null}
        <label htmlFor={field} className="font-medium">
          {t('body')}
        </label>
        <textarea
          id={field}
          name="body"
          required
          rows={post.kind === 'thread' ? 8 : 4}
          maxLength={maxLength}
          {...text}
          aria-invalid={message === undefined ? undefined : true}
          aria-describedby={message === undefined ? undefined : fieldError}
          className={FIELD}
        />
        <FieldMessage id={fieldError} message={message} />
        <ForumRefusal result={result} />
        <div>
          <Submit pending={pending} pendingLabel={t('saving')}>
            {t('submit')}
          </Submit>
        </div>
      </form>
    </details>
  );
}

/* -------------------------------------------------------------- withdrawal */

/**
 * Withdraw your own post. A second press inside a `<details>` rather than a
 * browser `confirm()`: the sentence says what happens to the replies, which a
 * dialog's "OK / Cancel" cannot.
 */
export function WithdrawPost({
  csrf,
  post,
  hasReplies,
}: {
  readonly csrf: string;
  readonly post: PostRef;
  readonly hasReplies: boolean;
}): React.JSX.Element {
  const t = useTranslations('talk.withdraw');
  const { result, pending, formProps } = useForumForm<null>(
    post.kind === 'thread' ? withdrawForumThread : withdrawForumReply,
  );

  return (
    <details className="text-sm">
      <summary className="cursor-pointer underline underline-offset-4">
        {t(`open.${post.kind}`)}
      </summary>
      <form
        {...formProps}
        aria-label={t(`form.${post.kind}`)}
        className="mt-2 flex max-w-2xl flex-col gap-2"
      >
        <CsrfField token={csrf} />
        <input type="hidden" name="threadId" value={post.threadId} />
        {post.kind === 'reply' ? <input type="hidden" name="replyId" value={post.replyId} /> : null}
        <p className="text-foreground-muted">
          {post.kind === 'reply'
            ? t('explain.reply')
            : hasReplies
              ? t('explain.threadWithReplies')
              : t('explain.thread')}
        </p>
        <ForumRefusal result={result} />
        <div>
          <Submit pending={pending} pendingLabel={t('withdrawing')}>
            {t(`submit.${post.kind}`)}
          </Submit>
        </div>
      </form>
    </details>
  );
}

/* --------------------------------------------------------------- reporting */

/**
 * Report a thread or a reply to Trust & Safety (`talk_post`).
 *
 * `report_reasons` ships empty, so the select is drawn only when there is
 * something to choose, and a free-text note stands in otherwise — the Q&A
 * report form's arrangement (P83d).
 */
export function ReportPost({
  csrf,
  kind,
  postId,
  reasons,
}: {
  readonly csrf: string;
  readonly kind: 'thread' | 'reply';
  readonly postId: string;
  readonly reasons: readonly ApiReportReason[];
}): React.JSX.Element {
  const t = useTranslations('talk.report');
  const reasonId = useId();
  const noteId = useId();
  const [chosen, setChosen] = useState(reasons[0]?.key ?? '');
  const note = useDraft('');
  const { result, pending, formProps } = useForumForm<{ caseId: string }>(reportForumPost);
  const requiresNote =
    reasons.length === 0 ||
    (reasons.find((reason) => reason.key === chosen)?.requiresNote ?? false);

  return (
    <details className="text-sm">
      <summary className="cursor-pointer underline underline-offset-4">{t(`open.${kind}`)}</summary>
      {result?.ok === true ? (
        <FormSuccess>{t('filed')}</FormSuccess>
      ) : (
        <form
          {...formProps}
          aria-label={t(`form.${kind}`)}
          className="mt-2 flex max-w-2xl flex-col gap-2"
        >
          <CsrfField token={csrf} />
          <input type="hidden" name="kind" value={kind} />
          <input type="hidden" name="postId" value={postId} />
          {reasons.length === 0 ? (
            <input type="hidden" name="reason" value="other" />
          ) : (
            <>
              <label htmlFor={reasonId} className="font-medium">
                {t('reason')}
              </label>
              <select
                id={reasonId}
                name="reason"
                value={chosen}
                onChange={(event) => setChosen(event.target.value)}
                className={FIELD}
              >
                {reasons.map((reason) => (
                  <option key={reason.key} value={reason.key}>
                    {reason.label}
                  </option>
                ))}
              </select>
            </>
          )}
          <label htmlFor={noteId} className="font-medium">
            {requiresNote ? t('note') : t('noteOptional')}
          </label>
          <textarea
            id={noteId}
            name="note"
            rows={2}
            maxLength={2_000}
            required={requiresNote}
            {...note}
            className={FIELD}
          />
          <p className="text-xs text-foreground-subtle">{t('goesToTrustAndSafety')}</p>
          <ForumRefusal result={result} />
          <div>
            <Submit pending={pending} pendingLabel={t('filing')}>
              {t('submit')}
            </Submit>
          </div>
        </form>
      )}
    </details>
  );
}
