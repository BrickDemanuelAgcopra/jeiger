/**
 * `/groups/:slug/discussions/:discussionId` — one conversation (`GRP-4`).
 *
 * ## What the API has already decided, and this page only draws
 *
 * `DiscussionSchema` carries `canReply` (published, and unlocked or the viewer
 * moderates — q291) and `likedByViewer`/`followedByViewer`. The reply box and
 * the like control follow those flags rather than re-deriving them, so a locked
 * discussion shows "locked" to a member and a reply box to its moderator
 * without this page knowing which the viewer is.
 *
 * ## A removed post is a tombstone
 *
 * `body: null` with a non-published status. It stays in place so the replies
 * under it keep their context (ADR-058), and it is rendered as "removed" —
 * never as an empty card.
 */

import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge } from '@jeiger/ui';
import { IdSchema, type DiscussionReply } from '@jeiger/contracts';

import { glassPanel } from '@/lib/glass';
import { PostActions, ReplyForm } from '@/components/groups/discussion-forms';
import { HiddenSection } from '@/components/groups/group-tabs';
import { groupTabHref, isHidden } from '@/lib/group-view';
import { reportReasons } from '@/lib/server/content';
import { csrfToken } from '@/lib/server/csrf';
import { discussion, discussionReplies, loadGroupPage } from '@/lib/server/groups';
import { hasSessionCookie } from '@/lib/server/session';

export default async function DiscussionPage({
  params,
}: {
  readonly params: Promise<{ slug: string; discussionId: string }>;
}): Promise<React.JSX.Element> {
  const [{ slug, discussionId }, t, signedIn, csrf, locale] = await Promise.all([
    params,
    getTranslations('groups'),
    hasSessionCookie(),
    csrfToken(),
    getLocale(),
  ]);

  const page = await loadGroupPage(slug);
  if (page === null || !IdSchema.safeParse(discussionId).success) notFound();
  const { group } = page;

  if (isHidden(group, 'discussions')) {
    return <HiddenSection>{t('hidden.discussions')}</HiddenSection>;
  }

  const [post, replies, reasons] = await Promise.all([
    discussion(group.id, discussionId),
    discussionReplies(group.id, discussionId),
    signedIn ? reportReasons('discussion') : Promise.resolve([]),
  ]);
  if (post === null) notFound();

  const ref = { csrf, groupId: group.id, slug: group.slug };
  const dates = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
  const published = post.status === 'published';
  const topLevel = replies.filter((reply) => reply.parentReplyId === null);
  const childrenOf = (id: string): readonly DiscussionReply[] =>
    replies.filter((reply) => reply.parentReplyId === id);

  return (
    <article aria-labelledby="discussion-title" className="flex flex-col gap-6">
      <Link
        href={groupTabHref(group.slug, 'discussions')}
        className="text-sm underline underline-offset-4"
      >
        {t('discussions.back')}
      </Link>

      <header className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="discussion-title" className="type-h2">
            {post.title ?? t('discussions.removed')}
          </h2>
          {post.locked ? (
            <Badge size="sm" tone="neutral">
              {t('discussions.locked')}
            </Badge>
          ) : null}
        </div>
        <p className="text-sm text-foreground-muted">
          {t('discussions.postedBy', {
            name: post.author?.displayName ?? t('members.unnamed'),
            date: dates.format(new Date(post.createdAt)),
          })}
        </p>
      </header>

      {published && post.body !== null ? (
        <p className="type-body max-w-3xl whitespace-pre-line">{post.body}</p>
      ) : (
        <p className="text-sm text-foreground-muted italic">{t('discussions.removedBody')}</p>
      )}

      {signedIn && published ? (
        <PostActions
          {...ref}
          kind="discussion"
          postId={post.id}
          discussionId={post.id}
          liked={post.likedByViewer}
          likeCount={post.likeCount}
          followed={post.followedByViewer}
          canLike={post.canReply}
          reasons={reasons}
        />
      ) : null}

      <section
        aria-labelledby="replies-heading"
        className={glassPanel('flex flex-col gap-4 p-5 sm:p-6')}
      >
        <h3 id="replies-heading" className="type-title">
          {t('discussions.replies', { count: post.replyCount })}
        </h3>

        <ol className="flex flex-col gap-4">
          {topLevel.map((reply) => (
            <li key={reply.id} className="flex flex-col gap-3 border-l-2 border-border pl-4">
              <Reply
                reply={reply}
                dates={dates}
                unnamed={t('members.unnamed')}
                removed={t('discussions.removedBody')}
              />
              {signedIn && reply.status === 'published' ? (
                <PostActions
                  {...ref}
                  kind="reply"
                  postId={reply.id}
                  discussionId={post.id}
                  liked={reply.likedByViewer}
                  likeCount={reply.likeCount}
                  canLike={post.canReply}
                  reasons={reasons}
                />
              ) : null}
              {childrenOf(reply.id).length === 0 ? null : (
                <ol className="flex flex-col gap-3 pl-4">
                  {childrenOf(reply.id).map((child) => (
                    <li key={child.id}>
                      <Reply
                        reply={child}
                        dates={dates}
                        unnamed={t('members.unnamed')}
                        removed={t('discussions.removedBody')}
                      />
                    </li>
                  ))}
                </ol>
              )}
            </li>
          ))}
        </ol>

        {post.canReply ? (
          <ReplyForm {...ref} discussionId={post.id} />
        ) : (
          <p className="text-sm text-foreground-muted">
            {post.locked
              ? t('discussions.lockedExplained')
              : signedIn
                ? t('discussions.membersOnly')
                : t('discussions.signInToTakePart')}
          </p>
        )}
      </section>
    </article>
  );
}

function Reply({
  reply,
  dates,
  unnamed,
  removed,
}: {
  readonly reply: DiscussionReply;
  readonly dates: Intl.DateTimeFormat;
  readonly unnamed: string;
  readonly removed: string;
}): React.JSX.Element {
  return (
    <div className="flex flex-col gap-1">
      <p className="text-xs text-foreground-muted">
        {reply.author?.displayName ?? unnamed} · {dates.format(new Date(reply.createdAt))}
      </p>
      {reply.status === 'published' && reply.body !== null ? (
        <p className="text-sm whitespace-pre-line">{reply.body}</p>
      ) : (
        <p className="text-sm text-foreground-muted italic">{removed}</p>
      )}
    </div>
  );
}
