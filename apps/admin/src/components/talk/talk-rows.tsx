'use client';

/**
 * A thread in the Talk moderation queue, and a reply on a thread's screen
 * (`SOC-4`, feature map §19, §40 · P88f).
 *
 * `qa-rows.tsx`'s arrangement, for the forum:
 *
 * - **The outcome is on the page, not on the form.** A removed thread stops
 *   being `published` and its form unmounts, so the action redirects with a
 *   closed-list outcome and the page says what happened (P52).
 * - **Removal asks for a reason**, which the author's appeal reads and no other
 *   reader sees. Taking a thread down leaves its replies standing — they are
 *   other people's words — and the screen says so, because an operator who
 *   expects the whole thread to go will otherwise remove each reply as well.
 * - **Text is rendered as text.** This is a screen of stranger-supplied prose
 *   read by people with enforcement powers; React escapes it.
 * - **A refusal keeps the reason typed.** React 19 resets a `<form action>`
 *   after the action settles, a refusal included (P88e), so each form
 *   dispatches from `onSubmit` in a transition and keeps `action` for no-JS.
 */

import { startTransition, useActionState } from 'react';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, Button, Input } from '@jeiger/ui';
import type { AdminForumReply, AdminForumThread, CommunityPostStatus } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import {
  lockForumThreadAction,
  removeForumReplyAction,
  removeForumThreadAction,
  type TalkDecisionResult,
} from '@/actions/talk.actions';
import { FormMessage } from '@/components/form-message';
import { talkThreadPath } from '@/lib/talk-console';

type Result = ActionResult<TalkDecisionResult> | undefined;
type ServerAction = (previous: Result, form: FormData) => Promise<Result>;

const TONES: Readonly<Record<CommunityPostStatus, 'success' | 'neutral' | 'warning'>> = {
  published: 'success',
  deleted: 'neutral',
  removed: 'warning',
};

function useKeptForm(serverAction: ServerAction): {
  readonly result: Result;
  readonly pending: boolean;
  readonly formProps: {
    readonly action: (form: FormData) => void;
    readonly onSubmit: (event: React.FormEvent<HTMLFormElement>) => void;
  };
} {
  const [result, dispatch, pending] = useActionState<Result, FormData>(serverAction, undefined);
  const onSubmit = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(() => {
      dispatch(data);
    });
  };
  return { result, pending, formProps: { action: dispatch, onSubmit } };
}

/** What a queue row says about where a thread is filed. `null` names a row that stopped resolving. */
export interface ThreadPlace {
  readonly city: string | null;
  readonly category: string | null;
}

export function TalkThreadRow({
  thread,
  place,
  canModerate,
  returnTo,
  csrfField,
  linked = true,
}: {
  readonly thread: AdminForumThread;
  readonly place: ThreadPlace;
  readonly canModerate: boolean;
  /** The queue or thread as it is now, so a decision comes back to it. */
  readonly returnTo: string;
  readonly csrfField: React.ReactNode;
  /** False on the thread's own screen, where a link to itself is noise. */
  readonly linked?: boolean;
}): React.JSX.Element {
  return (
    <article
      className="space-y-2 border-t border-border py-3"
      data-testid={`talk-thread-${thread.id}`}
    >
      <div className="flex flex-wrap items-center gap-2 text-xs text-foreground-muted">
        <Badge mono size="sm" tone={TONES[thread.status]}>
          {thread.status}
        </Badge>
        {thread.locked ? (
          <Badge size="sm" tone="neutral">
            locked
          </Badge>
        ) : null}
        <span className="font-mono">{thread.createdAt.slice(0, 10)}</span>
        <span>{thread.replyCount === 1 ? '1 reply' : `${thread.replyCount} replies`}</span>
        <span>
          {place.city ?? 'a city that no longer resolves'} ·{' '}
          {place.category ?? 'a category that no longer resolves'}
        </span>
        {linked ? (
          <Link href={talkThreadPath(thread.id) as Route} className="underline underline-offset-4">
            Open the thread
          </Link>
        ) : null}
      </div>

      <h3 className="text-sm font-semibold">
        {thread.title ?? <span className="text-foreground-subtle">No title — a tombstone.</span>}
      </h3>
      {thread.body === null ? null : (
        <p className="max-w-3xl whitespace-pre-wrap text-sm">{thread.body}</p>
      )}

      <dl className="grid grid-cols-[auto_1fr] gap-x-4 text-xs text-foreground-muted">
        <dt>Author</dt>
        <dd className="font-mono">{thread.authorId ?? '—'}</dd>
        {thread.removalReason === null ? null : (
          <>
            <dt>Removed because</dt>
            <dd>{thread.removalReason}</dd>
          </>
        )}
      </dl>

      {canModerate && thread.status === 'published' ? (
        <div className="flex flex-col gap-2">
          <RemoveForm
            action={removeForumThreadAction}
            kind="thread"
            postId={thread.id}
            returnTo={returnTo}
            csrfField={csrfField}
            note="Its replies stand — they are other people’s words."
          />
          <LockForm
            threadId={thread.id}
            locked={thread.locked}
            returnTo={returnTo}
            csrfField={csrfField}
          />
        </div>
      ) : null}
    </article>
  );
}

export function TalkReplyRow({
  reply,
  canModerate,
  returnTo,
  csrfField,
}: {
  readonly reply: AdminForumReply;
  readonly canModerate: boolean;
  readonly returnTo: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  return (
    <li className="space-y-2 border-t border-border py-3" data-testid={`talk-reply-${reply.id}`}>
      <div className="flex flex-wrap items-center gap-2 text-xs text-foreground-muted">
        <Badge mono size="sm" tone={TONES[reply.status]}>
          {reply.status}
        </Badge>
        <span className="font-mono">{reply.createdAt.slice(0, 16).replace('T', ' ')}</span>
        <span className="font-mono">author {reply.authorId ?? '—'}</span>
      </div>
      <p className="max-w-3xl whitespace-pre-wrap text-sm">
        {reply.body ?? <span className="text-foreground-subtle">No body — a tombstone.</span>}
      </p>
      {reply.removalReason === null ? null : (
        <p className="text-xs text-foreground-muted">Removed because: {reply.removalReason}</p>
      )}
      {canModerate && reply.status === 'published' ? (
        <RemoveForm
          action={removeForumReplyAction}
          kind="reply"
          postId={reply.id}
          returnTo={returnTo}
          csrfField={csrfField}
        />
      ) : null}
    </li>
  );
}

function RemoveForm({
  action: serverAction,
  kind,
  postId,
  returnTo,
  csrfField,
  note,
}: {
  readonly action: ServerAction;
  readonly kind: 'thread' | 'reply';
  readonly postId: string;
  readonly returnTo: string;
  readonly csrfField: React.ReactNode;
  readonly note?: string;
}): React.JSX.Element {
  const { result, pending, formProps } = useKeptForm(serverAction);
  return (
    <form {...formProps} className="flex flex-wrap items-end gap-2">
      {csrfField}
      <input type="hidden" name="postId" value={postId} />
      <input type="hidden" name="returnTo" value={returnTo} />
      <Input
        name="reason"
        label={`Why this ${kind} comes down`}
        className="min-w-72"
        required
        minLength={3}
        maxLength={500}
        error={
          result !== undefined && !result.ok
            ? result.fieldErrors.find((error) => error.path === 'reason')?.message
            : undefined
        }
      />
      <Button type="submit" size="sm" variant="secondary" loading={pending}>
        Remove {kind}
      </Button>
      {note === undefined ? null : <p className="w-full text-xs text-foreground-muted">{note}</p>}
      <FormMessage state={result} />
    </form>
  );
}

function LockForm({
  threadId,
  locked,
  returnTo,
  csrfField,
}: {
  readonly threadId: string;
  readonly locked: boolean;
  readonly returnTo: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const { result, pending, formProps } = useKeptForm(lockForumThreadAction);
  return (
    <form {...formProps} className="flex flex-wrap items-center gap-2">
      {csrfField}
      <input type="hidden" name="postId" value={threadId} />
      <input type="hidden" name="returnTo" value={returnTo} />
      <input type="hidden" name="locked" value={locked ? 'false' : 'true'} />
      <Button type="submit" size="sm" variant="ghost" loading={pending}>
        {locked ? 'Reopen for replies' : 'Lock against replies'}
      </Button>
      <FormMessage state={result} />
    </form>
  );
}
