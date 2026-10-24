'use client';

/**
 * Writing in a group — a new discussion, a reply, and the small controls on a
 * post: like, follow, report (`GRP-4`, feature map §10 "Group discussions:
 * create, reply, like, follow, delete, lock, report").
 *
 * Moderation — lock, remove, the report queue — is the organizer console's, not
 * this page's: `permission.discussion.moderate` is an organizer grant, and a
 * member's screen that carried the controls would be one more place to hide
 * them correctly.
 *
 * ## Like and follow send the state they move **to**
 *
 * Each is a tiny form whose hidden `liked`/`followed` field is the target
 * state, so a double-click lands on the same answer instead of toggling back —
 * the API's `PUT`/`DELETE` pair is idempotent for exactly that reason.
 */

import { useRouter } from 'next/navigation';
import { useActionState, useEffect, useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Input } from '@jeiger/ui';

import {
  replyToDiscussion,
  reportPost,
  setDiscussionFollowed,
  setPostLiked,
  startDiscussion,
} from '@/actions/group.actions';
import { glassPanel } from '@/lib/glass';
import { CsrfField, errorFor, FormError } from '@/components/forms/form-parts';

interface GroupRef {
  readonly csrf: string;
  readonly groupId: string;
  readonly slug: string;
}

const TEXTAREA =
  'rounded-md border border-border bg-surface px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

function GroupFields({ csrf, groupId, slug }: GroupRef): React.JSX.Element {
  return (
    <>
      <CsrfField token={csrf} />
      <input type="hidden" name="groupId" value={groupId} />
      <input type="hidden" name="slug" value={slug} />
    </>
  );
}

/** Start a discussion, then open it. */
export function DiscussionComposer(props: GroupRef): React.JSX.Element {
  const t = useTranslations('groups.discussions');
  const router = useRouter();
  const bodyId = useId();
  const [result, formAction, pending] = useActionState(startDiscussion, undefined);

  useEffect(() => {
    if (result?.ok === true) {
      router.push(
        `/groups/${encodeURIComponent(props.slug)}/discussions/${encodeURIComponent(result.data.id)}`,
      );
    }
  }, [result, router, props.slug]);

  const bodyError = errorFor(result, 'body');

  return (
    <form
      action={formAction}
      aria-label={t('composerLabel')}
      className={glassPanel('flex max-w-2xl flex-col gap-3 p-4')}
    >
      <GroupFields {...props} />
      <FormError result={result} />
      <Input
        label={t('titleLabel')}
        name="title"
        required
        maxLength={200}
        error={errorFor(result, 'title')}
      />
      <div className="flex flex-col gap-1.5">
        <label htmlFor={bodyId} className="text-sm font-medium">
          {t('bodyLabel')}
        </label>
        <textarea
          id={bodyId}
          name="body"
          required
          rows={4}
          maxLength={10_000}
          aria-invalid={bodyError === undefined ? undefined : true}
          className={TEXTAREA}
        />
        {bodyError === undefined ? null : <p className="text-xs text-danger">{bodyError}</p>}
      </div>
      <Button type="submit" loading={pending} className="self-start">
        {t('post')}
      </Button>
    </form>
  );
}

/** Reply to a discussion, or — with `parentReplyId` — to a reply in it (one level, q290). */
export function ReplyForm({
  discussionId,
  parentReplyId,
  ...group
}: GroupRef & {
  readonly discussionId: string;
  readonly parentReplyId?: string;
}): React.JSX.Element {
  const t = useTranslations('groups.discussions');
  const bodyId = useId();
  const [result, formAction, pending] = useActionState(replyToDiscussion, undefined);
  return (
    <form action={formAction} className="flex max-w-2xl flex-col gap-2">
      <GroupFields {...group} />
      <input type="hidden" name="discussionId" value={discussionId} />
      {parentReplyId === undefined ? null : (
        <input type="hidden" name="parentReplyId" value={parentReplyId} />
      )}
      <label htmlFor={bodyId} className="text-sm font-medium">
        {t('replyLabel')}
      </label>
      <textarea id={bodyId} name="body" required rows={3} maxLength={5_000} className={TEXTAREA} />
      <FormError result={result} />
      <Button type="submit" size="sm" loading={pending} className="self-start">
        {t('reply')}
      </Button>
    </form>
  );
}

export interface ReportReasonOption {
  readonly key: string;
  readonly label: string;
}

/** Like, follow and report for one post. */
export function PostActions({
  kind,
  postId,
  discussionId,
  liked,
  likeCount,
  followed,
  canLike,
  reasons,
  ...group
}: GroupRef & {
  readonly kind: 'discussion' | 'reply';
  readonly postId: string;
  readonly discussionId: string;
  readonly liked: boolean;
  readonly likeCount: number;
  /** `undefined` for a reply, which cannot be followed. */
  readonly followed?: boolean;
  readonly canLike: boolean;
  readonly reasons: readonly ReportReasonOption[];
}): React.JSX.Element {
  const t = useTranslations('groups.discussions');
  const [likeResult, likeAction, liking] = useActionState(setPostLiked, undefined);
  const [followResult, followAction, following] = useActionState(setDiscussionFollowed, undefined);
  const [reporting, setReporting] = useState(false);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        {canLike ? (
          <form action={likeAction}>
            <GroupFields {...group} />
            <input type="hidden" name="kind" value={kind} />
            <input type="hidden" name="postId" value={postId} />
            <input type="hidden" name="liked" value={liked ? 'false' : 'true'} />
            <Button type="submit" size="sm" variant="ghost" loading={liking} aria-pressed={liked}>
              {liked ? t('unlike', { count: likeCount }) : t('like', { count: likeCount })}
            </Button>
          </form>
        ) : (
          <span className="text-foreground-muted">{t('likes', { count: likeCount })}</span>
        )}

        {followed === undefined ? null : (
          <form action={followAction}>
            <GroupFields {...group} />
            <input type="hidden" name="discussionId" value={discussionId} />
            <input type="hidden" name="followed" value={followed ? 'false' : 'true'} />
            <Button
              type="submit"
              size="sm"
              variant="ghost"
              loading={following}
              aria-pressed={followed}
            >
              {followed ? t('unfollow') : t('follow')}
            </Button>
          </form>
        )}

        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => setReporting((open) => !open)}
        >
          {t('report')}
        </Button>
      </div>

      <FormError result={likeResult} />
      <FormError result={followResult} />

      {reporting ? (
        <ReportForm
          {...group}
          kind={kind}
          postId={postId}
          reasons={reasons}
          onDone={() => setReporting(false)}
        />
      ) : null}
    </div>
  );
}

function ReportForm({
  kind,
  postId,
  reasons,
  onDone,
  ...group
}: GroupRef & {
  readonly kind: 'discussion' | 'reply';
  readonly postId: string;
  readonly reasons: readonly ReportReasonOption[];
  readonly onDone: () => void;
}): React.JSX.Element {
  const t = useTranslations('groups.discussions');
  const reasonId = useId();
  const noteId = useId();
  const [result, formAction, pending] = useActionState(reportPost, undefined);

  if (result?.ok === true) {
    return <output className="text-sm text-foreground-muted">{t('reported')}</output>;
  }

  return (
    <form
      action={formAction}
      className="flex max-w-md flex-col gap-2 rounded-md bg-surface-muted p-3"
    >
      <GroupFields {...group} />
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="postId" value={postId} />

      <label htmlFor={reasonId} className="text-sm font-medium">
        {t('reportReason')}
      </label>
      {/* `report_reasons` ships empty; a free-text reason rather than an empty select. */}
      {reasons.length === 0 ? (
        <input id={reasonId} name="reason" required maxLength={120} className={TEXTAREA} />
      ) : (
        <select id={reasonId} name="reason" required className={TEXTAREA}>
          {reasons.map((reason) => (
            <option key={reason.key} value={reason.key}>
              {reason.label}
            </option>
          ))}
        </select>
      )}

      <label htmlFor={noteId} className="text-sm font-medium">
        {t('reportNote')}
      </label>
      <textarea id={noteId} name="note" rows={2} maxLength={2_000} className={TEXTAREA} />

      <FormError result={result} />
      <div className="flex gap-2">
        <Button type="submit" size="sm" variant="danger" loading={pending}>
          {t('sendReport')}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>
          {t('cancel')}
        </Button>
      </div>
    </form>
  );
}
