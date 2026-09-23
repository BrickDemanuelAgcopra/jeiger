import 'server-only';

/**
 * The Content consoles' reads (`REV-1`, `COL-1`, `MED-1`, feature map §16, §40).
 *
 * Three §40 nodes over `modules/content`'s three halves: reviews, the media
 * moderation queue, and the editorial collection slots. The media queue is also
 * what *Profiles ▸ Media* shows, filtered to profile owners — one queue, two
 * ways in, because a moderator working through photographs does not care which
 * console they came from and a duplicate queue would let one starve.
 *
 * ## Signed URLs are the point of `MediaView`, and they expire
 *
 * A queue item's variants carry a short-TTL `signedUrl` — `media.
 * signed_url_ttl_seconds`, five minutes by default — because moderation
 * content is in the private bucket and must stay there. A screen that cached
 * this read would show a moderator broken images; `api-client.ts` sends
 * `no-store` on every call, which is what makes that impossible here.
 *
 * ## `rejected` is a queue too
 *
 * Reading what the automated pipeline turned down is the only way anybody finds
 * out that a rule is too aggressive. The API's own summary says so, and the
 * screens offer the filter rather than defaulting to `pending` and stopping.
 */

import {
  AdminReviewSchema,
  MediaViewSchema,
  CollectionEditorialSlotSchema,
  type AdminReview,
  type CollectionEditorialSlot,
  type MediaStatus,
  type MediaView,
  type ReviewEntityType,
  type ReviewStatus,
  type VisibleAggregate,
} from '@jeiger/contracts';
import { z } from 'zod';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

export type { AdminReview, CollectionEditorialSlot, MediaView };

/* ---------------------------------------------------------------- reviews */

export interface ReviewQuery {
  readonly status?: ReviewStatus | undefined;
  /**
   * P55: §40's *Groups ▸ Group Reviews* is this queue narrowed to one kind of
   * subject, not a console of its own — a reviewer deciding on a group review
   * is doing the same work under the same permission, and two queues would be
   * two places for a decision to be recorded.
   */
  readonly entityType?: ReviewEntityType | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

export const REVIEW_PAGE_SIZE = 50;

/**
 * The review queue, oldest first.
 *
 * `total` is the page's own length rather than a count over the table — the API
 * says so, and it is why the screens say "showing N" rather than "N of M". A
 * count over `reviews` for every render of a moderation page would be a
 * sequential scan for a number nobody acts on.
 */
/*
 * `AdminReviewSchema`, not `ReviewSchema` (P85e).
 *
 * P85c widened this route to carry each row's `recommendation` — the finding
 * kind, the confidence and who decided — and `ReviewSchema` is `.strict()`, so
 * this parse refused **every** response from the day that shipped and Content ▸
 * Reviews rendered "could not be read" where the queue should be. Nothing
 * caught it, because a strict schema nobody parses with is a schema nobody
 * discovers has drifted (P51, fifth sighting), and because a read that degrades
 * to a notice never throws.
 *
 * The schema itself now lives in `@jeiger/contracts` rather than being restated
 * here, so the next app to read this queue reads the same definition.
 */
export async function listReviews(
  query: ReviewQuery = {},
): Promise<ReadResult<{ items: AdminReview[]; total: number }>> {
  return parsed(
    await readApi<unknown>(
      `/admin/reviews${queryString({
        status: query.status ?? 'pending',
        entityType: query.entityType,
        limit: query.limit ?? REVIEW_PAGE_SIZE,
        offset: query.offset ?? 0,
      })}`,
    ),
    z.object({ items: z.array(AdminReviewSchema), total: z.number() }),
  );
}

/** The raw aggregate for one entity, and what the display threshold makes of it. */
export interface AdminAggregate {
  readonly ratingSum: number | null;
  readonly reviewCount: number | null;
  readonly histogram: number[] | null;
  readonly recommendedCount: number | null;
  readonly visible: VisibleAggregate;
}

export async function reviewAggregate(
  entityType: string,
  entityId: string,
): Promise<ReadResult<AdminAggregate>> {
  return readApi<AdminAggregate>(
    `/admin/reviews/aggregates/${encodeURIComponent(entityType)}/${encodeURIComponent(entityId)}`,
  );
}

/* ------------------------------------------------------------------ media */

export interface MediaQuery {
  readonly status?: MediaStatus | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

export const MEDIA_PAGE_SIZE = 24;

export async function mediaQueue(
  query: MediaQuery = {},
): Promise<ReadResult<{ items: MediaView[]; total: number }>> {
  return parsed(
    await readApi<unknown>(
      `/admin/media${queryString({
        status: query.status ?? 'pending',
        limit: query.limit ?? MEDIA_PAGE_SIZE,
        offset: query.offset ?? 0,
      })}`,
    ),
    z.object({ items: z.array(MediaViewSchema), total: z.number() }),
  );
}

/*
 * `previewUrl` used to live here. It reads a `MediaView`'s variants and picks
 * one — pure — so it moved to `lib/media-preview.ts` and is re-exported. See
 * `lib/read-failure.ts` for the rule.
 */
export { previewUrl } from '@/lib/media-preview';

/* ------------------------------------------------------------ collections */

export interface EditorialQuery {
  readonly kind?: string | undefined;
  readonly locationId?: string | undefined;
}

/**
 * `COL-1`'s editorial slots: a collection promoted platform-wide or in a city.
 *
 * A slot is the *only* administrative write in `modules/content`'s collection
 * half — somebody's own wishlist is theirs, and the console reads none of them.
 * What an operator may do is decide which public collection is featured where,
 * and for how long.
 */
export async function listEditorialSlots(
  query: EditorialQuery = {},
): Promise<ReadResult<CollectionEditorialSlot[]>> {
  const result = await readApi<unknown>(
    `/admin/collections/editorial${queryString({
      kind: query.kind,
      locationId: query.locationId,
    })}`,
  );
  if (!result.ok) return result;

  // The route answers `{ items }` for a list and the shared schema describes a
  // slot, so the envelope is unwrapped here rather than restated as a type.
  const envelope = z
    .object({ items: z.array(CollectionEditorialSlotSchema) })
    .safeParse(result.data);
  return envelope.success
    ? { ok: true, data: envelope.data.items }
    : { ok: false, reason: 'unavailable' };
}

function parsed<T>(result: ReadResult<unknown>, schema: z.ZodType<T>): ReadResult<T> {
  if (!result.ok) return result;
  const outcome = schema.safeParse(result.data);
  return outcome.success ? { ok: true, data: outcome.data } : { ok: false, reason: 'unavailable' };
}
