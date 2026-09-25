/**
 * One Talk thread and its replies, as a moderator sees them (`SOC-4`, feature
 * map §19, §40 · P88f).
 *
 * The thread is `GET /admin/forum/threads/:threadId` — any status, reason
 * included, added at P88f because the public read answers `published` threads
 * only and an appeal is about a removed one. The replies are the admin read,
 * every status, oldest first. Nothing here is the public page: a moderator
 * deciding a complaint must see what was taken down as well as what stands.
 */

import type { Metadata } from 'next';
import type { Route } from 'next';
import Link from 'next/link';

import { CsrfField } from '@/components/csrf-field';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { pageSummary } from '@/components/table';
import { TalkReplyRow, TalkThreadRow } from '@/components/talk/talk-rows';
import { can } from '@/lib/operator';
import { TALK_REPLY_PAGE_SIZE, forumReplies, forumTaxonomy, forumThread } from '@/lib/server/forum';
import { currentSession } from '@/lib/server/roles';
import {
  TALK_MODERATE,
  TALK_OUTCOME_COPY,
  TALK_PATH,
  talkThreadPath,
  toTalkOutcome,
} from '@/lib/talk-console';

export const metadata: Metadata = { title: 'Talk thread' };

export default async function TalkThreadPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ threadId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ threadId }, query] = await Promise.all([params, searchParams]);
  const offsetParam = Number(typeof query['offset'] === 'string' ? query['offset'] : 0);
  const offset = Number.isInteger(offsetParam) && offsetParam > 0 ? offsetParam : 0;

  const [session, thread, replies, taxonomy] = await Promise.all([
    currentSession(),
    forumThread(threadId),
    forumReplies(threadId, offset),
    forumTaxonomy(),
  ]);
  const canModerate = session !== undefined && can(session, TALK_MODERATE);
  const done = toTalkOutcome(query['done']);
  const here =
    offset > 0 ? `${talkThreadPath(threadId)}?offset=${offset}` : talkThreadPath(threadId);

  const back = (
    <Link href={TALK_PATH as Route} className="text-sm underline underline-offset-4">
      Back to Talk
    </Link>
  );

  if (!thread.ok) {
    return (
      <>
        <PageHeader title="Talk thread" description="This thread could not be read." />
        <ReadNotice reason={thread.reason} />
        {back}
      </>
    );
  }

  const cities = new Map(taxonomy.ok ? taxonomy.data.cities.map((e) => [e.id, e.name]) : []);
  const categories = new Map(
    taxonomy.ok ? taxonomy.data.categories.map((e) => [e.id, e.name]) : [],
  );

  return (
    <>
      <PageHeader
        title={thread.data.title ?? 'A removed or withdrawn thread'}
        description="The thread and every reply, in every status. Removing keeps the row and its reason for the author's appeal."
      />
      {back}

      {done === undefined ? null : (
        <output
          className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm"
          data-testid="talk-done"
        >
          {TALK_OUTCOME_COPY[done]}
        </output>
      )}

      <Panel title="Thread">
        <TalkThreadRow
          thread={thread.data}
          place={{
            city: cities.get(thread.data.cityId) ?? null,
            category: categories.get(thread.data.categoryId) ?? null,
          }}
          canModerate={canModerate}
          returnTo={here}
          csrfField={<CsrfField />}
          linked={false}
        />
      </Panel>

      <Panel
        title="Replies"
        description={
          replies.ok
            ? pageSummary(replies.data.items.length, replies.data.total, 'replies on this page')
            : undefined
        }
      >
        {replies.ok ? (
          replies.data.items.length === 0 ? (
            <EmptyNotice>No replies, in any status.</EmptyNotice>
          ) : (
            <ul>
              {replies.data.items.map((reply) => (
                <TalkReplyRow
                  key={reply.id}
                  reply={reply}
                  canModerate={canModerate}
                  returnTo={here}
                  csrfField={<CsrfField />}
                />
              ))}
            </ul>
          )
        ) : (
          <ReadNotice reason={replies.reason} />
        )}
        {replies.ok && (offset > 0 || replies.data.total > offset + replies.data.items.length) ? (
          <p className="flex gap-4 pt-3 text-sm">
            {offset > 0 ? (
              <Link
                href={
                  `${talkThreadPath(threadId)}?offset=${Math.max(0, offset - TALK_REPLY_PAGE_SIZE)}` as Route
                }
                className="underline underline-offset-4"
              >
                Previous
              </Link>
            ) : null}
            {replies.data.total > offset + replies.data.items.length ? (
              <Link
                href={
                  `${talkThreadPath(threadId)}?offset=${offset + TALK_REPLY_PAGE_SIZE}` as Route
                }
                className="underline underline-offset-4"
              >
                Next
              </Link>
            ) : null}
          </p>
        ) : null}
      </Panel>
    </>
  );
}
