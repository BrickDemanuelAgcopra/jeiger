/**
 * `/talk/:threadId` — one thread and its replies (`SOC-4`, feature map §19;
 * P88e over P88b's API).
 *
 * ## What the API decided, and this page draws
 *
 * Each post's `canEdit`, `canDelete` and `canReport` are the API's answers for
 * this reader, and the reply box is `forumReplyBox` over the thread's own
 * `canReply` and `GET /forum/rules` for the thread's city — so a locked,
 * withdrawn or switched-off thread says which, and a signed-out reader is
 * asked to sign in only when signing in is what is missing. Editing,
 * withdrawing and reporting stay drawn while `talk_forum` is off: the flag
 * stops new posts only (ADR-113).
 *
 * ## A withdrawn post is a tombstone
 *
 * `title`/`body` are `null` on a post that is not published. A thread stays
 * listed while published replies hang off it, and each reply keeps its place
 * — rendered as "withdrawn" or "removed", never as an empty card.
 *
 * ## Replies are paged, oldest first
 *
 * `?offset=` in steps of the API's default page (50). A new reply lands on
 * the last page (the action computes which), with `#reply-<id>` as its anchor.
 */

import type { Metadata, Route } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge } from '@jeiger/ui';
import {
  forumReplyBox,
  forumThreadPath,
  IdSchema,
  type ForumReply,
  type ForumRules,
  type ForumThread,
} from '@jeiger/contracts';

import { glassPanel } from '@/lib/glass';
import { EditPost, ReplyComposer, ReportPost, WithdrawPost } from '@/components/forum/forum-forms';
import { boardHref, offsetOf } from '@/lib/forum-view';
import { reportReasons, type ApiReportReason } from '@/lib/server/content';
import { csrfToken } from '@/lib/server/csrf';
import { FORUM_REPLY_PAGE_SIZE, forumReplies, forumRules, forumThread } from '@/lib/server/forum';
import { hasSessionCookie } from '@/lib/server/session';

export async function generateMetadata({
  params,
}: {
  readonly params: Promise<{ threadId: string }>;
}): Promise<Metadata> {
  const { threadId } = await params;
  const t = await getTranslations('talk');
  if (!IdSchema.safeParse(threadId).success) return { title: t('title') };
  const thread = await forumThread(threadId);
  return { title: thread?.title ?? t('title') };
}

export default async function ThreadPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ threadId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ threadId }, query] = await Promise.all([params, searchParams]);
  if (!IdSchema.safeParse(threadId).success) notFound();
  const offset = offsetOf(query['offset']);

  const [thread, replies] = await Promise.all([
    forumThread(threadId),
    forumReplies(threadId, offset),
  ]);
  if (thread === null || replies === null) notFound();

  const [t, locale, csrf, signedIn, rules] = await Promise.all([
    getTranslations('talk'),
    getLocale(),
    csrfToken(),
    hasSessionCookie(),
    // No city (the row stopped resolving) asks for no city — which is still
    // the right lengths for an edit, and `closed` for a reply box `canReply`
    // has already said no to.
    forumRules(thread.city?.id),
  ]);
  const reasons: readonly ApiReportReason[] = signedIn ? await reportReasons('talk_post') : [];

  const dates = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
  const path = forumThreadPath(thread.id);
  const here = offset === 0 ? path : `${path}?offset=${String(offset)}`;
  const box = forumReplyBox(thread, rules ?? { open: false, canPost: false });

  return (
    <article aria-labelledby="talk-thread-title" className="flex flex-col gap-6">
      <Link
        href={boardHref({ cityId: thread.city?.id, categoryId: thread.category?.id }) as Route}
        className="text-sm underline underline-offset-4"
      >
        {t('backToBoard')}
      </Link>

      <header className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h1
            id="talk-thread-title"
            className={thread.title === null ? 'type-h1 text-foreground-muted italic' : 'type-h1'}
          >
            {thread.title ?? t(`tombstone.${tombstoneOf(thread)}`)}
          </h1>
          {thread.locked ? (
            <Badge size="sm" tone="neutral">
              {t('locked')}
            </Badge>
          ) : null}
        </div>
        <p className="text-sm text-foreground-muted">
          {[
            thread.city?.name ?? t('placeUnknown'),
            thread.category?.name ?? t('placeUnknown'),
            thread.author === null
              ? null
              : t('postedBy', {
                  name: thread.author.displayName ?? t('unnamed'),
                  date: dates.format(new Date(thread.createdAt)),
                }),
            thread.editedAt === null ? null : t('edited'),
          ]
            .filter((part): part is string => part !== null)
            .join(' · ')}
        </p>
      </header>

      {thread.body === null ? (
        <p className="text-sm text-foreground-muted italic" data-testid="talk-thread-tombstone">
          {t(`tombstoneBody.${tombstoneOf(thread)}`)}
        </p>
      ) : (
        <p className="type-body max-w-3xl whitespace-pre-line" data-testid="talk-thread-body">
          {thread.body}
        </p>
      )}

      <ThreadControls
        thread={thread}
        rules={rules}
        csrf={csrf}
        reasons={reasons}
        // Any reply row keeps a withdrawn thread as a tombstone — a withdrawn
        // reply included — so this is the replies read's total (tombstones
        // count), never the thread's `replyCount` (published only).
        hasReplies={replies.total > 0 || thread.replyCount > 0}
      />

      <section
        aria-labelledby="talk-replies"
        className={glassPanel('flex flex-col gap-4 p-5 sm:p-6')}
      >
        <h2 id="talk-replies" className="type-h3 text-base">
          {t('replies', { count: thread.replyCount })}
        </h2>

        {replies.items.length === 0 ? null : (
          <ol className="flex flex-col gap-4" data-testid="talk-replies">
            {replies.items.map((reply) => (
              <li
                key={reply.id}
                id={`reply-${reply.id}`}
                className="flex flex-col gap-2 border-l-2 border-border pl-4"
                data-testid="talk-reply"
              >
                <ReplyView
                  reply={reply}
                  dates={dates}
                  csrf={csrf}
                  rules={rules}
                  reasons={reasons}
                />
              </li>
            ))}
          </ol>
        )}

        <nav aria-label={t('replyPages')} className="flex justify-between gap-2 text-sm">
          {offset > 0 ? (
            <Link
              href={
                (offset - FORUM_REPLY_PAGE_SIZE <= 0
                  ? path
                  : `${path}?offset=${String(offset - FORUM_REPLY_PAGE_SIZE)}`) as Route
              }
              className="underline underline-offset-4"
            >
              {t('earlierReplies')}
            </Link>
          ) : (
            <span />
          )}
          {replies.total > offset + FORUM_REPLY_PAGE_SIZE ? (
            <Link
              href={`${path}?offset=${String(offset + FORUM_REPLY_PAGE_SIZE)}` as Route}
              className="underline underline-offset-4"
            >
              {t('laterReplies')}
            </Link>
          ) : null}
        </nav>

        <ReplyBox
          box={box}
          csrf={csrf}
          threadId={thread.id}
          replyMax={rules?.replyMax}
          signInHref={`/login?next=${encodeURIComponent(here)}`}
        />
      </section>
    </article>
  );
}

function tombstoneOf(post: { readonly status: string }): 'removed' | 'deleted' {
  return post.status === 'removed' ? 'removed' : 'deleted';
}

async function ThreadControls({
  thread,
  rules,
  csrf,
  reasons,
  hasReplies,
}: {
  readonly thread: ForumThread;
  readonly rules: ForumRules | null;
  readonly csrf: string;
  readonly reasons: readonly ApiReportReason[];
  readonly hasReplies: boolean;
}): Promise<React.JSX.Element | null> {
  // An edit needs the lengths; without rules there is nothing honest to bound
  // the fields with, so the control is left out rather than guessed.
  const edit = thread.canEdit && rules !== null && thread.title !== null && thread.body !== null;
  if (!edit && !thread.canDelete && !thread.canReport) return null;
  const post = { kind: 'thread', threadId: thread.id, title: thread.title ?? '' } as const;

  return (
    <div className="flex flex-col gap-2" data-testid="talk-thread-controls">
      {edit ? (
        <EditPost
          csrf={csrf}
          post={post}
          body={thread.body ?? ''}
          maxLength={rules.bodyMax}
          titleMax={rules.titleMax}
        />
      ) : null}
      {thread.canDelete ? <WithdrawPost csrf={csrf} post={post} hasReplies={hasReplies} /> : null}
      {thread.canReport ? (
        <ReportPost csrf={csrf} kind="thread" postId={thread.id} reasons={reasons} />
      ) : null}
    </div>
  );
}

async function ReplyView({
  reply,
  dates,
  csrf,
  rules,
  reasons,
}: {
  readonly reply: ForumReply;
  readonly dates: Intl.DateTimeFormat;
  readonly csrf: string;
  readonly rules: ForumRules | null;
  readonly reasons: readonly ApiReportReason[];
}): Promise<React.JSX.Element> {
  const t = await getTranslations('talk');
  const post = { kind: 'reply', threadId: reply.threadId, replyId: reply.id } as const;
  const edit = reply.canEdit && rules !== null && reply.body !== null;

  return (
    <>
      <p className="text-xs text-foreground-muted">
        {[
          reply.author === null ? null : (reply.author.displayName ?? t('unnamed')),
          dates.format(new Date(reply.createdAt)),
          reply.editedAt === null ? null : t('edited'),
        ]
          .filter((part): part is string => part !== null)
          .join(' · ')}
      </p>
      {reply.body === null ? (
        <p className="text-sm text-foreground-muted italic">
          {t(`tombstoneBody.${tombstoneOf(reply)}`)}
        </p>
      ) : (
        <p className="text-sm whitespace-pre-line" data-testid="talk-reply-body">
          {reply.body}
        </p>
      )}
      {edit ? (
        <EditPost csrf={csrf} post={post} body={reply.body ?? ''} maxLength={rules.replyMax} />
      ) : null}
      {reply.canDelete ? <WithdrawPost csrf={csrf} post={post} hasReplies={false} /> : null}
      {reply.canReport ? (
        <ReportPost csrf={csrf} kind="reply" postId={reply.id} reasons={reasons} />
      ) : null}
    </>
  );
}

async function ReplyBox({
  box,
  csrf,
  threadId,
  replyMax,
  signInHref,
}: {
  readonly box: ReturnType<typeof forumReplyBox>;
  readonly csrf: string;
  readonly threadId: string;
  readonly replyMax: number | undefined;
  readonly signInHref: string;
}): Promise<React.JSX.Element> {
  const t = await getTranslations('talk.replyBox');
  if (box === 'reply' && replyMax !== undefined) {
    return <ReplyComposer csrf={csrf} threadId={threadId} replyMax={replyMax} />;
  }
  if (box === 'signIn') {
    return (
      <p className="text-sm text-foreground-muted" data-testid="talk-reply-sign-in">
        {t('signIn')}{' '}
        <Link href={signInHref as Route} className="underline underline-offset-4">
          {t('signInLink')}
        </Link>
      </p>
    );
  }
  return (
    <p className="text-sm text-foreground-muted" data-testid={`talk-reply-${box}`}>
      {t(box === 'reply' ? 'closed' : box)}
    </p>
  );
}
