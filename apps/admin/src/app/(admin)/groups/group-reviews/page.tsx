/**
 * Groups ▸ Group Reviews (`REV-1`, feature map §16, §40).
 *
 * The review queue narrowed to `entityType=group` — the **same** queue, the
 * same `permission.review.moderate` and the same decision that Content ▸
 * Reviews shows, with one filter applied. Two queues would be two places for a
 * decision to be recorded and one of them would starve.
 *
 * That is also why the moderation controls are not reproduced here: a reviewer
 * who needs to act opens the review on the console that owns the action. This
 * screen answers "what is being said about groups, and is any of it waiting on
 * somebody" — which is what §40 files under Groups.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { Badge, Button, Select } from '@jeiger/ui';
import { REVIEW_STATUSES, type ReviewStatus } from '@jeiger/contracts';

import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable, Dash, pageSummary } from '@/components/table';
import { listReviews } from '@/lib/server/content';

export const metadata: Metadata = { title: 'Group Reviews' };

export default async function GroupReviewsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const raw = Array.isArray(params['status']) ? params['status'][0] : params['status'];
  const status = (REVIEW_STATUSES.find((value) => value === raw) ?? 'published') as ReviewStatus;

  const reviews = await listReviews({ status, entityType: 'group' });

  return (
    <>
      <PageHeader
        title="Group reviews"
        description="Reviews written about groups. This is the platform review queue with one filter applied — publishing, holding and removing one happens on Content ▸ Reviews, which is the console that owns the decision."
      />

      <Panel
        title="Reviews"
        description={
          reviews.ok
            ? pageSummary(reviews.data.items.length, reviews.data.total, 'reviews on this page')
            : undefined
        }
        actions={
          <form className="flex items-end gap-2">
            <Select
              name="status"
              label="Status"
              defaultValue={status}
              options={REVIEW_STATUSES.map((value) => ({ value, label: value }))}
            />
            <Button type="submit" size="sm" variant="secondary">
              Show
            </Button>
          </form>
        }
      >
        {reviews.ok ? (
          <DataTable
            caption="Reviews written about groups"
            columns={[
              { key: 'group', header: 'Group', mono: true },
              { key: 'rating', header: 'Rating', numeric: true },
              { key: 'status', header: 'Status' },
              { key: 'body', header: 'Review' },
              { key: 'created', header: 'Written', mono: true },
            ]}
            rows={reviews.data.items.map((review) => ({
              key: review.id,
              cells: {
                group: (
                  <Link
                    href={`/groups/all/${review.entityId}` as never}
                    className="text-xs underline-offset-2 hover:underline"
                  >
                    {review.entityId}
                  </Link>
                ),
                rating: review.rating,
                status: (
                  <Badge tone={review.status === 'pending' ? 'warning' : 'neutral'}>
                    {review.status}
                  </Badge>
                ),
                body:
                  review.text === null || review.text.length === 0 ? (
                    <Dash />
                  ) : (
                    <span className="line-clamp-2 text-sm">{review.text}</span>
                  ),
                created: review.createdAt.slice(0, 10),
              },
            }))}
            empty={
              status === 'pending'
                ? 'No group review is waiting. Reviews publish straight away unless a rule holds them, so an empty pending queue is the normal state.'
                : `No ${status} group reviews.`
            }
          />
        ) : (
          <ReadNotice reason={reviews.reason} />
        )}
      </Panel>

      <Panel title="Where a review is decided">
        <p className="text-sm text-foreground-muted">
          Publishing, holding and removing a review are on{' '}
          <Link href="/content/reviews" className="underline underline-offset-2">
            Content ▸ Reviews
          </Link>
          , under <span className="font-mono">permission.review.moderate</span>. Removing one keeps
          the row — an appeal has to point at something — and rebuilds the group’s aggregate in the
          same transaction.
        </p>
      </Panel>
    </>
  );
}
