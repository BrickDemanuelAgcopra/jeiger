/**
 * Content ▸ Reviews (`REV-1`, feature map §16, §40).
 *
 * The review queue, plus the two things an operator needs beside it: the rules
 * that bound what can be written, and the aggregate lookup that answers "why is
 * this business showing no rating".
 *
 * ## The aggregate panel is a lookup, and it answers a real question
 *
 * `review.min_reviews_for_display` hides an average below a threshold, so a
 * business with two five-star reviews shows nothing at all — which reads to
 * everybody involved as a bug. `GET /admin/reviews/aggregates/:type/:id`
 * returns the raw counts *and* what the threshold makes of them, which is the
 * only way to tell "withheld" from "none".
 */

import type { Metadata } from 'next';
import { Badge, Button, Input, Select } from '@jeiger/ui';
import { REVIEW_ENTITY_TYPES, REVIEW_STATUSES, isReviewEntityType } from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { ReviewRow } from '@/components/content/review-row';
import { SettingsScreen } from '@/components/config/settings-screen';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { pageSummary } from '@/components/table';
import { can } from '@/lib/operator';
import { listReviews, reviewAggregate } from '@/lib/server/content';
import { listConfig } from '@/lib/server/config';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Reviews' };

export default async function ReviewsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const status = pickStatus(one(params['status']));
  const entityType = one(params['entityType']);
  const entityId = one(params['entityId']);

  const [session, reviews, settings, aggregate] = await Promise.all([
    currentSession(),
    listReviews({ status }),
    listConfig(),
    entityType !== undefined && isReviewEntityType(entityType) && entityId !== undefined
      ? reviewAggregate(entityType, entityId)
      : Promise.resolve(undefined),
  ]);

  const canModerate = session !== undefined && can(session, 'permission.review.moderate');
  const canEditConfig = session !== undefined && can(session, 'permission.config.edit');

  return (
    <>
      <PageHeader
        title="Reviews"
        description="Reviews across every entity JEIGER carries them for. Oldest first, so nothing starves. Removing one keeps the row — an appeal has to point at something — and rebuilds the aggregate in the same transaction."
      />

      <Panel
        title="Queue"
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
          reviews.data.items.length === 0 ? (
            <EmptyNotice>
              {status === 'pending'
                ? 'Nothing is waiting. Reviews are published straight away unless a rule holds them, so an empty pending queue is the normal state.'
                : `No ${status} reviews.`}
            </EmptyNotice>
          ) : (
            <div>
              {reviews.data.items.map((review) => (
                <ReviewRow
                  key={review.id}
                  review={review}
                  canModerate={canModerate}
                  status={status}
                  csrfField={<CsrfField />}
                />
              ))}
            </div>
          )
        ) : (
          <ReadNotice reason={reviews.reason} />
        )}
      </Panel>

      <Panel
        title="Why is this entity showing no rating?"
        description="The stored aggregate, and what review.min_reviews_for_display makes of it. Withheld and absent look identical on a listing and are entirely different problems."
      >
        <form className="grid items-end gap-3 sm:grid-cols-[12rem_1fr_auto]">
          <Select
            name="entityType"
            label="Entity type"
            defaultValue={entityType ?? REVIEW_ENTITY_TYPES[0]}
            options={REVIEW_ENTITY_TYPES.map((value) => ({ value, label: value }))}
          />
          <Input name="entityId" label="Entity id" mono defaultValue={entityId ?? ''} />
          <Button type="submit" variant="secondary">
            Look up
          </Button>
        </form>

        {aggregate === undefined ? null : aggregate.ok ? (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 pt-4 text-sm">
            <dt className="text-foreground-muted">Stored count</dt>
            <dd className="font-mono">{aggregate.data.reviewCount ?? 'no row'}</dd>
            <dt className="text-foreground-muted">Stored sum</dt>
            <dd className="font-mono">{aggregate.data.ratingSum ?? 'no row'}</dd>
            <dt className="text-foreground-muted">Histogram</dt>
            <dd className="font-mono">{(aggregate.data.histogram ?? []).join(' · ') || '—'}</dd>
            <dt className="text-foreground-muted">Shown publicly</dt>
            <dd>
              {aggregate.data.visible.displayed ? (
                <span className="font-mono">
                  {aggregate.data.visible.rating} from {aggregate.data.visible.reviewCount}
                </span>
              ) : (
                <Badge mono size="sm" tone="warning">
                  {aggregate.data.visible.reviewCount === 0
                    ? 'nobody has reviewed this'
                    : 'withheld below review.min_reviews_for_display'}
                </Badge>
              )}
            </dd>
          </dl>
        ) : (
          <div className="pt-4">
            <ReadNotice reason={aggregate.reason} />
          </div>
        )}
      </Panel>

      <SettingsScreen
        settings={settings}
        canEdit={canEditConfig}
        prefixes={['review.']}
        emptyMessage="No review settings are catalogued, which means the config seed has not been run against this database."
      />
    </>
  );
}

function pickStatus(value: string | undefined): (typeof REVIEW_STATUSES)[number] {
  const found = REVIEW_STATUSES.find((status) => status === value);
  return found ?? 'pending';
}

function one(value: string | string[] | undefined): string | undefined {
  const first = Array.isArray(value) ? value[0] : value;
  return first === undefined || first.length === 0 ? undefined : first;
}
