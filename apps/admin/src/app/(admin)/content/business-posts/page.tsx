/**
 * Content ▸ Business Posts (`PAGE-1`, feature map §25 row 2, §40; P82b).
 *
 * ## It is empty on a fresh platform, and that is the posture rather than a bug
 *
 * `business.post_review_mode` ships **`auto`**, so a post is stamped `approved`
 * the moment it is written and nothing waits here — deliberately, because a
 * post appears on its author's own page, its photos already pass the `MED-1`
 * pipeline, and a queue nobody staffs would have made the feature live and
 * unusable on day one. The screen says that and names the one config write that
 * changes it (PRD §12 q547), instead of showing an empty table that reads as a
 * broken console.
 *
 * ## Reports do not come here
 *
 * P50's moderation shape has two readers — Trust & Safety and the organizer —
 * and here the author **is** the business, so a queue on its own console would
 * hand the accused the complaints. A reader's report on a post goes to Trust &
 * Safety ▸ Reports and a `remove_content` decision reaches the same removal
 * this page's button does.
 *
 * ## Taking a post down is a tombstone
 *
 * The row survives without its body, so a case that named it still points at
 * something. That is why removal is a decision on this page rather than a
 * delete: an appeal has to have something to appeal about.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { BUSINESS_POST_REVIEW_STATUSES } from '@jeiger/contracts';
import { Badge } from '@jeiger/ui';

import { CsrfField } from '@/components/csrf-field';
import { PostDecisionForms } from '@/components/page-moderation/decision-forms';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { pageSummary } from '@/components/table';
import { can } from '@/lib/operator';
import {
  PAGE_QUEUE_PAGE_SIZE,
  POST_QUEUES,
  POST_QUEUE_IDS,
  offsetOf,
  postQueueOf,
} from '@/lib/page-queues';
import { listBusinessPosts } from '@/lib/server/page-moderation';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Business Posts' };

const PATH = '/content/business-posts';

function href(params: Record<string, string | number | undefined>): Route {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === '' || value === 0) continue;
    search.set(key, String(value));
  }
  const query = search.toString();
  return (query === '' ? PATH : `${PATH}?${query}`) as Route;
}

export default async function BusinessPostsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const pick = (name: string): string | undefined =>
    typeof params[name] === 'string' ? params[name] : undefined;

  const queue = postQueueOf(pick('queue'));
  const offset = offsetOf(pick('offset'));
  const screen = POST_QUEUES[queue];

  const [session, page] = await Promise.all([
    currentSession(),
    listBusinessPosts({ reviewStatus: screen.reviewStatus, offset }),
  ]);

  const canModerate = session !== undefined && can(session, 'permission.content.moderate');

  // Where a decision lands. A closed list from the shipped catalogue, never
  // echoed back raw — plus `removed`, which is a lifecycle move rather than a
  // review status and so is not in that enum.
  const decidedParam = pick('decided');
  const decided = [...BUSINESS_POST_REVIEW_STATUSES, 'removed'].find(
    (value) => value === decidedParam,
  );

  return (
    <>
      <PageHeader
        title="Business Posts"
        description="Posts a business wrote for its own page. Reading this queue and deciding on a post both need permission.content.moderate. It is empty while business.post_review_mode is auto, which is what it ships as — every post is approved on arrival. Writing manual to that row sends every new post here instead."
      />

      {decided === undefined ? null : (
        <output className="block text-sm text-success">
          Decided: {decided}. The business has been told, and the reason is in the audit log.
        </output>
      )}

      <Panel title="Queue">
        <nav aria-label="Review state" className="mb-4 flex flex-wrap gap-4 text-sm">
          {POST_QUEUE_IDS.map((id) => (
            <Link
              key={id}
              href={href({ queue: id })}
              aria-current={id === queue ? 'page' : undefined}
              className={
                id === queue
                  ? 'font-medium text-foreground'
                  : 'text-link underline underline-offset-2'
              }
            >
              {POST_QUEUES[id].label}
            </Link>
          ))}
        </nav>

        {!page.ok ? (
          <ReadNotice reason={page.reason} />
        ) : page.data.items.length === 0 ? (
          <EmptyNotice>
            Nothing is waiting here. With business.post_review_mode at auto that is the expected
            state, not an empty console.
          </EmptyNotice>
        ) : (
          <>
            <ul className="space-y-4">
              {page.data.items.map((post) => (
                <li key={post.id} className="space-y-2 rounded-md border border-border p-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="type-title-sm flex-1">{post.title}</h3>
                    <Badge tone="neutral">{post.kind}</Badge>
                    <Badge tone={post.status === 'published' ? 'success' : 'neutral'}>
                      {post.status}
                    </Badge>
                  </div>

                  {post.body === null ? null : (
                    <p className="text-sm whitespace-pre-wrap">{post.body}</p>
                  )}

                  <p className="text-xs text-foreground-muted">
                    Business {post.businessId} · {post.mediaIds.length} photo(s)
                    {post.publishAt === null ? '' : ` · goes live ${post.publishAt}`}
                  </p>

                  {post.reviewNote === null ? null : (
                    <p className="text-sm">Previous note: {post.reviewNote}</p>
                  )}

                  <PostDecisionForms
                    postId={post.id}
                    csrfField={<CsrfField />}
                    canDecide={canModerate}
                  />
                </li>
              ))}
            </ul>

            <p className="mt-3 text-xs text-foreground-muted">
              {pageSummary(page.data.items.length, page.data.total, 'posts')}
            </p>

            <div className="mt-2 flex gap-4 text-sm">
              {offset > 0 ? (
                <Link
                  href={href({ queue, offset: Math.max(0, offset - PAGE_QUEUE_PAGE_SIZE) })}
                  className="text-link underline underline-offset-2"
                >
                  Previous
                </Link>
              ) : null}
              {offset + page.data.items.length < page.data.total ? (
                <Link
                  href={href({ queue, offset: offset + PAGE_QUEUE_PAGE_SIZE })}
                  className="text-link underline underline-offset-2"
                >
                  Next
                </Link>
              ) : null}
            </div>
          </>
        )}
      </Panel>
    </>
  );
}
