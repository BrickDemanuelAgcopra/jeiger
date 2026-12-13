import 'server-only';

/**
 * Collections and reviews, as this app reads them (`COL-1`, `REV-1`, feature
 * map §16, §18).
 *
 * Both live in `apps/api`'s `content` module and both follow the same rule
 * there, which is worth restating because it decides how this file is written:
 * **the reads are `@Public()` and the writes are not**. A collection's public
 * page and a listing's reviews are things a logged-out visitor sees; saving,
 * voting, replying and reporting are not. So every function below takes an
 * optional token and the ones that need one say so in their name.
 *
 * ## `GET /collections/:id/items` gives references, not entities
 *
 * A collection item is `{ entityType, entityId, note, position }`. Rendering a
 * wishlist as product cards therefore means resolving each reference, and there
 * is no batch route — the same gap `lib/server/media.ts` records. It is
 * bounded here in a way it is not there: a collection page shows one page of
 * items, the reads are concurrent, and a failure resolves to a reference the
 * page renders as "unavailable" rather than dropping silently.
 *
 * Recorded in PRD §12 alongside the media one, because the fix is the same
 * shape: a batch read.
 */

import {
  type ReviewCriteriaEligibility,
  ReviewCriteriaEligibilitySchema,
  type ReviewCriterion,
  type ReviewOfTheDay,
  ReviewOfTheDaySchema,
} from '@jeiger/contracts';
import type {
  CaseEntityType,
  CollectionEntityType,
  CollectionKind,
  CollectionRelation,
  CollectionVisibility,
  ReplyVisibility,
  ReviewEntityType,
  ReviewSort,
  ReviewStatus,
} from '@jeiger/contracts';

import { forwardedFromHeaders } from '@/lib/server/bff';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { accessToken } from '@/lib/server/session';

/* ------------------------------------------------------------- collections */

/** `CollectionResponse`. */
export interface ApiCollection {
  readonly id: string;
  readonly ownerId: string;
  readonly kind: CollectionKind;
  readonly name: string;
  readonly description: string | null;
  readonly visibility: CollectionVisibility;
  readonly shareSlug: string | null;
  readonly itemCount: number;
  readonly followerCount: number;
  readonly collaboratorCount: number;
  /** What the asking principal may do. Clients render affordances from this. */
  readonly relation: CollectionRelation;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** `CollectionItemResponse`. */
export interface ApiCollectionItem {
  readonly id: string;
  readonly collectionId: string;
  readonly entityType: CollectionEntityType;
  readonly entityId: string;
  readonly note: string | null;
  readonly addedBy: string;
  readonly position: number;
  readonly createdAt: string;
  /** TASK-294: the combination a product entry names ("Navy / M"). */
  readonly variantId?: string | null;
  readonly variantLabel?: string | null;
}

export interface ApiCollaborator {
  readonly userId: string;
  readonly status: 'pending' | 'accepted' | 'declined' | 'revoked';
  readonly invitedBy: string;
  readonly invitedAt: string;
  readonly respondedAt: string | null;
}

/**
 * Every collection this account owns or collaborates on.
 *
 * `COL-1`'s two defaults — "Want to go" and Wishlist — are created at
 * registration by `apps/api`, so this is never empty for a real account and the
 * page never has to create one before it can render.
 */
export async function myCollections(): Promise<readonly ApiCollection[]> {
  const token = await accessToken();
  if (token === undefined) return [];

  try {
    const response = await apiFetch<{ items: ApiCollection[] }>({
      forward: await forwardedFromHeaders(),
      path: '/collections',
      accessToken: token,
    });
    return response.items;
  } catch {
    return [];
  }
}

/** One collection, public or the caller's own. `null` when it is neither. */
export async function collection(collectionId: string): Promise<ApiCollection | null> {
  try {
    return await apiFetch<ApiCollection>({
      forward: await forwardedFromHeaders(),
      path: `/collections/${collectionId}`,
      accessToken: await accessToken(),
    });
  } catch (error) {
    // 400 as well: an id the API will not parse names no collection, and the
    // right page for it is "not found" rather than an error boundary.
    if (error instanceof ApiError && [400, 403, 404].includes(error.status)) return null;
    throw error;
  }
}

/** A collection by its share link — the logged-out path (`COL-1`, "shareable"). */
export async function sharedCollection(shareSlug: string): Promise<ApiCollection | null> {
  try {
    return await apiFetch<ApiCollection>({
      forward: await forwardedFromHeaders(),
      path: `/collections/shared/${encodeURIComponent(shareSlug)}`,
      accessToken: await accessToken(),
    });
  } catch (error) {
    if (error instanceof ApiError && [400, 404].includes(error.status)) return null;
    throw error;
  }
}

/**
 * What a collection reached by its share link holds (P94d). By slug, because
 * an `unlisted` collection is not readable by id: `collectionItems` answered
 * everybody the link was sent to with a refusal, which this page drew as an
 * empty list — so a shared Wishlist showed nothing to gift.
 */
export async function sharedCollectionItems(
  shareSlug: string,
): Promise<readonly ApiCollectionItem[]> {
  try {
    const response = await apiFetch<{ items: ApiCollectionItem[] }>({
      forward: await forwardedFromHeaders(),
      path: `/collections/shared/${encodeURIComponent(shareSlug)}/items`,
      accessToken: await accessToken(),
    });
    return response.items;
  } catch {
    return [];
  }
}

export async function collectionItems(collectionId: string): Promise<readonly ApiCollectionItem[]> {
  try {
    const response = await apiFetch<{ items: ApiCollectionItem[] }>({
      forward: await forwardedFromHeaders(),
      path: `/collections/${collectionId}/items`,
      accessToken: await accessToken(),
    });
    return response.items;
  } catch {
    return [];
  }
}

export async function collaborators(collectionId: string): Promise<readonly ApiCollaborator[]> {
  try {
    const response = await apiFetch<{ items: ApiCollaborator[] }>({
      forward: await forwardedFromHeaders(),
      path: `/collections/${collectionId}/collaborators`,
      accessToken: await accessToken(),
    });
    return response.items;
  } catch {
    return [];
  }
}

/**
 * Which of the caller's own collections already hold this entity.
 *
 * What the Save control renders from, and the reason the masonry card can show
 * "Wishlisted" rather than offering to add a second copy.
 */
export async function collectionsHolding(
  entityType: CollectionEntityType,
  entityId: string,
): Promise<readonly { collectionId: string; kind: CollectionKind }[]> {
  const token = await accessToken();
  if (token === undefined) return [];

  try {
    const response = await apiFetch<{ items: { collectionId: string; kind: CollectionKind }[] }>({
      forward: await forwardedFromHeaders(),
      path: `/collections/saved?entityType=${entityType}&entityId=${entityId}`,
      accessToken: token,
    });
    return response.items;
  } catch {
    return [];
  }
}

/** Featured, city and Explore Weekly collections for a place (feature map §18). */
export async function editorialCollections(
  options: { readonly kind?: string; readonly locationId?: string } = {},
): Promise<readonly ApiCollection[]> {
  const params = new URLSearchParams();
  if (options.kind !== undefined) params.set('kind', options.kind);
  if (options.locationId !== undefined) params.set('locationId', options.locationId);

  try {
    const response = await apiFetch<{ items: ApiCollection[] }>({
      forward: await forwardedFromHeaders(),
      path: `/collections/editorial${params.size === 0 ? '' : `?${params.toString()}`}`,
    });
    return response.items;
  } catch {
    return [];
  }
}

/* ----------------------------------------------------------------- reviews */

export interface ApiReviewReply {
  readonly id: string;
  readonly reviewId: string;
  readonly authorId: string;
  readonly visibility: ReplyVisibility;
  readonly body: string;
  readonly createdAt: string;
  readonly editedAt: string | null;
}

/** `ReviewResponse`. */
export interface ApiReview {
  readonly id: string;
  readonly entityType: ReviewEntityType;
  readonly entityId: string;
  readonly userId: string;
  readonly rating: number;
  readonly text: string | null;
  readonly mediaIds: readonly string[];
  readonly status: ReviewStatus;
  /** `REV-2`'s split. True until a detector says otherwise; P85 owns the detector. */
  readonly recommended: boolean;
  readonly helpfulCount: number;
  readonly votedHelpful: boolean;
  /** TASK-241g: booked here through JEIGER and the booking ended; absent with the flag off. */
  readonly verifiedBooking?: boolean;
  /** TASK-243h: the golf or bowling criteria the writer rated; absent with the flag off. */
  readonly criteria?: readonly { readonly key: ReviewCriterion; readonly rating: number }[];
  readonly feedback: readonly { readonly kind: string; readonly key: string }[];
  readonly replies: readonly ApiReviewReply[];
  readonly createdAt: string;
  readonly editedAt: string | null;
}

/** `ReviewSummaryResponse`. */
export interface ApiReviewSummary {
  readonly aggregate: {
    /** `null` below `review.min_reviews_for_display`; the count stays honest. */
    readonly rating: number | null;
    readonly reviewCount: number;
    readonly displayed: boolean;
  };
  readonly feedback: readonly {
    readonly kind: string;
    readonly key: string;
    readonly count: number;
  }[];
}

export const EMPTY_SUMMARY: ApiReviewSummary = {
  aggregate: { rating: null, reviewCount: 0, displayed: false },
  feedback: [],
};

export interface ReviewListRequest {
  readonly entityType: ReviewEntityType;
  readonly entityId: string;
  readonly sort?: ReviewSort;
  readonly minRating?: number;
  readonly hasMedia?: boolean;
  /** TASK-241g: only reviews labelled Verified booking. */
  readonly verifiedOnly?: boolean;
  readonly limit?: number;
  readonly offset?: number;
}

export async function reviews(
  request: ReviewListRequest,
): Promise<{ items: readonly ApiReview[]; total: number }> {
  const params = new URLSearchParams();
  if (request.sort !== undefined) params.set('sort', request.sort);
  if (request.minRating !== undefined) params.set('minRating', String(request.minRating));
  if (request.hasMedia !== undefined) params.set('hasMedia', String(request.hasMedia));
  if (request.verifiedOnly === true) params.set('verifiedOnly', 'true');
  params.set('limit', String(request.limit ?? 20));
  if (request.offset !== undefined) params.set('offset', String(request.offset));

  try {
    return await apiFetch<{ items: ApiReview[]; total: number }>({
      forward: await forwardedFromHeaders(),
      path: `/reviews/${request.entityType}/${request.entityId}?${params.toString()}`,
      // Sent when present: it decides `votedHelpful` and whether a private
      // reply addressed to this reader is included.
      accessToken: await accessToken(),
    });
  } catch {
    return { items: [], total: 0 };
  }
}

export async function reviewSummary(
  entityType: ReviewEntityType,
  entityId: string,
): Promise<ApiReviewSummary> {
  try {
    return await apiFetch<ApiReviewSummary>({
      forward: await forwardedFromHeaders(),
      path: `/reviews/${entityType}/${entityId}/summary`,
      accessToken: await accessToken(),
    });
  } catch {
    return EMPTY_SUMMARY;
  }
}

/**
 * This account's own review of an entity, or `null`.
 *
 * The composer renders from it: `REV-1` gives one review per person per entity,
 * so the form is "write" or "edit" and never "add another".
 */
export async function myReview(
  entityType: ReviewEntityType,
  entityId: string,
): Promise<ApiReview | null> {
  const token = await accessToken();
  if (token === undefined) return null;

  try {
    return await apiFetch<ApiReview | null>({
      forward: await forwardedFromHeaders(),
      path: `/reviews/${entityType}/${entityId}/mine`,
      accessToken: token,
    });
  } catch {
    return null;
  }
}

/**
 * TASK-243h: the golf or bowling criteria the signed-in writer may rate here,
 * from their bookings at the venue. Empty when there are none, the flag is off
 * or the call fails — the composer then simply shows no criteria.
 */
export async function reviewCriteria(
  entityType: ReviewEntityType,
  entityId: string,
): Promise<ReviewCriteriaEligibility> {
  const none: ReviewCriteriaEligibility = { criteria: [], played: false };
  const token = await accessToken();
  if (token === undefined) return none;

  try {
    const raw = await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      path: `/reviews/${entityType}/${entityId}/criteria`,
      accessToken: token,
    });
    const parsed = ReviewCriteriaEligibilitySchema.safeParse(raw);
    return parsed.success ? parsed.data : none;
  } catch {
    return none;
  }
}

/**
 * The report reasons an administrator has catalogued for one entity type
 * (`TS-1`, feature map §31).
 *
 * **Ships empty.** `report_reasons` is a CMS table and no design document names
 * a single reason, so a fresh installation answers `[]` — which is why every
 * report form below falls back to a free-text note rather than requiring a
 * choice from a list that may have nothing in it.
 *
 * Authenticated: the route carries no `@Public()`, so a signed-out visitor gets
 * a 401 and an empty list, and the form is behind a sign-in prompt anyway.
 */
export async function reportReasons(
  entityType: CaseEntityType,
): Promise<readonly ApiReportReason[]> {
  const token = await accessToken();
  if (token === undefined) return [];

  try {
    const response = await apiFetch<{ items: ApiReportReason[] }>({
      forward: await forwardedFromHeaders(),
      path: `/report-reasons?entityType=${encodeURIComponent(entityType)}`,
      accessToken: token,
    });
    return response.items;
  } catch {
    return [];
  }
}

/** `ReportReasonResponse`. `requiresNote` is what makes the note field required. */
export interface ApiReportReason {
  readonly key: string;
  readonly label: string;
  readonly description: string | null;
  readonly position: number;
  readonly requiresNote: boolean;
}

/* ------------------------------------------------- review of the day (REV-2) */

/**
 * The day's review, or `null` (`REV-2`, feature map §16 row 4; P85c's route).
 *
 * `GET /reviews/review-of-the-day` is `@Public()` and answers **no pick with a
 * 200**, never a 404 — the route's own Swagger says why: there is no Review of
 * the Day on a deployment whose nightly pass has not run, or on a day when
 * nothing was eligible, and a section a page does not render is not an error.
 *
 * ## "It answers `null`" is true of the handler and **not of the wire**
 *
 * Nest serialises a handler that returns `null` as an **empty body**, not as
 * the four characters `null`. `readJson` therefore hands this `undefined`,
 * and a first draft that tested `payload === null` fell through to the parse,
 * threw "a shape this app does not recognise", and error-boundaried the
 * **landing page** — on every deployment whose nightly pass had not run,
 * which is every fresh one. Found by asking the running API for it
 * (`status=200 len=0`), which is the only place it was visible: the route's
 * own tests assert the handler's return value, and a schema nothing parsed
 * with had nothing to say.
 *
 * So both are "no pick", and only a shape the app does not recognise is a
 * problem.
 *
 * **Parsed, not cast.** This app is `ReviewOfTheDaySchema`'s first reader, and
 * that schema's own file records what happens to a `.strict()` shape nothing
 * parses with (P51, five sightings). Parsing is what keeps the two honest.
 *
 * `score` is deliberately not exposed to any caller: it is `null` whenever the
 * seeded draw decided — the shipped state, because every
 * `review.review_of_the_day` weight is zero — and a surface that printed a
 * number would be claiming a ranking nobody configured.
 */
export async function reviewOfTheDay(): Promise<ReviewOfTheDay | null> {
  try {
    const payload = await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      path: '/reviews/review-of-the-day',
    });
    if (payload === null || payload === undefined) return null;

    const parsed = ReviewOfTheDaySchema.safeParse(payload);
    if (!parsed.success) {
      throw new Error(
        'The API answered GET /reviews/review-of-the-day with a shape this app does not recognise.',
      );
    }
    return parsed.data;
  } catch (error) {
    // A band on the home page is not worth an error boundary. Anything other
    // than a shape mismatch — an outage, a blip — is "no Review of the Day
    // today", which is a state this page already renders.
    if (error instanceof ApiError) return null;
    throw error;
  }
}
