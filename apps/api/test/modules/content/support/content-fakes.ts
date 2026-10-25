/**
 * In-memory stand-ins for what `collections/` and `reviews/` reach outside
 * themselves.
 *
 * Beside `fakes.ts` rather than inside it, because the two sets answer for
 * different collaborators and a single file would hide which service grew a
 * dependency — the split `product-fakes.ts` already makes in `business/`.
 *
 * Every one of these is a narrow port in production too: `ContentSubjectRegistry`
 * answers three questions, `NotificationsService` has one method,
 * `MediaLookupPort` has three. That is what makes each a few lines rather than a
 * Testcontainers boot; the integration suite covers the SQL, and these cover the
 * rules.
 *
 * The two **stores** are the exception and are deliberately the largest things
 * here. `CollectionStore` and `ReviewStore` are where the SQL lives, and a fake
 * of one is a re-implementation of its semantics — so each is written to be
 * *strict* about the properties the real schema enforces (the partial unique
 * index on the two default kinds, the one-review-per-person index) rather than
 * permissive. A fake that let a second Wishlist through would let a test pass
 * that the database would refuse.
 */

/* oxlint-disable no-await-in-loop -- `ensureDefaults` writes the two default
   collections one at a time and checks each against what is already there,
   which is the partial unique index it stands in for. Running them in parallel
   would race the very constraint this fake exists to enforce. */

import { randomUUID } from 'node:crypto';

import {
  DEFAULT_COLLECTION_KINDS,
  DEFAULT_COLLECTION_NAMES,
  emptyHistogram,
  type CollectionEntityType,
  type CollectionInviteStatus,
  type CollectionKind,
  type CollectionVisibility,
  type ReviewEntityType,
  type ReviewFeedbackKind,
  type ReviewOfTheDayCandidate,
  type ReviewSort,
  type ReviewStatus,
  type ReviewerStats,
} from '@jeiger/contracts';

import type {
  ContentSubjectContributor,
  ContentSubjectType,
} from '../../../../src/modules/content/subjects/content-subject.registry.js';
import type { CollectionEditorialSlotRow } from '../../../../src/modules/content/collections/entities/collection-editorial-slot.entity.js';
import type { CollectionItemRow } from '../../../../src/modules/content/collections/entities/collection-item.entity.js';
import type {
  CollectionCollaboratorRow,
  CollectionFollowRow,
} from '../../../../src/modules/content/collections/entities/collection-membership.entity.js';
import type { CollectionRow } from '../../../../src/modules/content/collections/entities/collection.entity.js';
import { CollectionNotFoundError } from '../../../../src/modules/content/collections/collection.store.js';
import type { ReviewAggregateRow } from '../../../../src/modules/content/reviews/entities/review-aggregate.entity.js';
import type { ReviewOfTheDayRow } from '../../../../src/modules/content/reviews/entities/review-of-the-day.entity.js';
import type {
  ReviewFeedbackRow,
  ReviewReplyRow,
} from '../../../../src/modules/content/reviews/entities/review-thread.entity.js';
import type { ReviewRow } from '../../../../src/modules/content/reviews/entities/review.entity.js';
import { ReviewNotFoundError } from '../../../../src/modules/content/reviews/review.store.js';
import type { Principal } from '../../../../src/modules/identity/identity.types.js';

export const OWNER = '11111111-1111-4111-8111-111111111111';
export const COLLABORATOR = '22222222-2222-4222-8222-222222222222';
export const STRANGER = '33333333-3333-4333-8333-333333333333';
export const BUSINESS_OWNER = '44444444-4444-4444-8444-444444444444';
export const BUSINESS = '55555555-5555-4555-8555-555555555555';
export const PRODUCT = '66666666-6666-4666-8666-666666666666';
export const MEDIA = '77777777-7777-4777-8777-777777777777';

/** A principal with the shape `JwtAuthGuard` produces. */
export function principal(id: string): Principal {
  return {
    id,
    userType: 'consumer',
    status: 'active',
    emailVerified: true,
    phoneVerified: false,
    sessionId: `session-${id.slice(0, 4)}`,
    roles: [],
  } as unknown as Principal;
}

/**
 * A `DataSource` whose `transaction` hands the callback a manager nothing uses.
 *
 * Every store method in these tests is the fake's, and the fakes ignore the
 * manager — which is the honest shape for a unit test: what a transaction
 * *guarantees* is a property of PostgreSQL, and the integration suite is where
 * it is asserted.
 */
export const fakeDataSource = () =>
  ({
    transaction: async <T>(work: (manager: unknown) => Promise<T> | T): Promise<T> => work({}),
  }) as never;

/*
 * ---------------------------------------------------------------------------
 * The seam
 * ---------------------------------------------------------------------------
 */

/** A `ContentSubjectContributor` a test drives directly. */
export class FakeSubject implements ContentSubjectContributor {
  visible = true;
  owners = new Set<string>();
  name: string | null = 'Blue Bottle';
  throwOn: 'isVisible' | 'canActAsOwner' | 'displayName' | undefined;

  constructor(readonly entityType: ContentSubjectType) {}

  async isVisible(_principal: Principal | null, _entityId: string): Promise<boolean> {
    if (this.throwOn === 'isVisible') throw new Error('the owning module is unwell');
    return this.visible;
  }

  async canActAsOwner(actor: Principal, _entityId: string): Promise<boolean> {
    if (this.throwOn === 'canActAsOwner') throw new Error('the owning module is unwell');
    return this.owners.has(actor.id);
  }

  async displayName(_entityId: string): Promise<string | null> {
    if (this.throwOn === 'displayName') throw new Error('the owning module is unwell');
    return this.name;
  }
}

/** Records what was triggered, so a test can assert the key and the variables. */
export class FakeNotifications {
  readonly triggers: {
    templateKey: string;
    recipients: readonly { userId?: string | undefined }[];
    variables: Record<string, unknown>;
    idempotencyKey: string | undefined;
  }[] = [];
  fail = false;

  async trigger(input: {
    templateKey: string;
    recipients: readonly { userId?: string | undefined }[];
    variables?: Readonly<Record<string, unknown>>;
    idempotencyKey?: string;
  }) {
    if (this.fail) throw new Error('the queue is unreachable');
    this.triggers.push({
      templateKey: input.templateKey,
      recipients: input.recipients,
      variables: { ...input.variables },
      idempotencyKey: input.idempotencyKey,
    });
    return { notificationId: randomUUID(), enqueued: input.recipients.length };
  }
}

/** Records what was published. */
export class FakeCollectionEvents {
  readonly published: { change: string; collectionId: string; actorId: string }[] = [];

  async updated(collection: CollectionRow, change: string, actorId: string): Promise<void> {
    this.published.push({ change, collectionId: collection.id, actorId });
  }
}

export class FakeReviewEvents {
  readonly published: ReviewRow[] = [];

  async created(review: ReviewRow): Promise<void> {
    this.published.push(review);
  }
}

/** A `CatalogService` narrowed to the one method `ReviewService` calls. */
export class FakeCatalog {
  readonly byCatalog = new Map<string, string[]>();

  async items(catalog: string) {
    return (this.byCatalog.get(catalog) ?? []).map((key) => ({ key }));
  }
}

/** A `MediaLookupPort` narrowed to the one method `ReviewService` calls. */
export class FakeMediaLookup {
  readonly owned = new Map<string, string[]>();

  async countFor(): Promise<number> {
    return 0;
  }

  async profileMediaIds(): Promise<string[]> {
    return [];
  }

  async mediaIdsFor(ownerType: string, ownerId: string): Promise<string[]> {
    return this.owned.get(`${ownerType}:${ownerId}`) ?? [];
  }
}

/*
 * ---------------------------------------------------------------------------
 * The collection store
 * ---------------------------------------------------------------------------
 */

export function collectionRow(overrides: Partial<CollectionRow> = {}): CollectionRow {
  const now = new Date('2026-09-10T09:00:00.000Z');
  return {
    id: randomUUID(),
    ownerId: OWNER,
    kind: 'custom',
    name: 'Weekend in Lisbon',
    description: null,
    visibility: 'private',
    shareSlug: null,
    itemCount: 0,
    followerCount: 0,
    collaboratorCount: 0,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

export class FakeCollectionStore {
  readonly collections = new Map<string, CollectionRow>();
  readonly items = new Map<string, CollectionItemRow>();
  readonly collaborators = new Map<string, CollectionCollaboratorRow>();
  readonly follows = new Map<string, CollectionFollowRow>();
  readonly reports: { collectionId: string; reporterId: string; reason: string }[] = [];
  readonly slots = new Map<string, CollectionEditorialSlotRow>();

  put(row: CollectionRow): CollectionRow {
    this.collections.set(row.id, row);
    return row;
  }

  async findById(id: string): Promise<CollectionRow | null> {
    return this.collections.get(id) ?? null;
  }

  async require(id: string): Promise<CollectionRow> {
    const row = await this.findById(id);
    if (row === null) throw new CollectionNotFoundError(id);
    return row;
  }

  async findBySlug(shareSlug: string): Promise<CollectionRow | null> {
    return [...this.collections.values()].find((row) => row.shareSlug === shareSlug) ?? null;
  }

  async listOwned(ownerId: string): Promise<CollectionRow[]> {
    return [...this.collections.values()]
      .filter((row) => row.ownerId === ownerId)
      .toSorted((left, right) => Number(left.kind === 'custom') - Number(right.kind === 'custom'));
  }

  async findDefault(ownerId: string, kind: CollectionKind): Promise<CollectionRow | null> {
    return (
      [...this.collections.values()].find((row) => row.ownerId === ownerId && row.kind === kind) ??
      null
    );
  }

  async countCustom(ownerId: string): Promise<number> {
    return [...this.collections.values()].filter(
      (row) => row.ownerId === ownerId && row.kind === 'custom',
    ).length;
  }

  /**
   * The partial unique index, enforced.
   *
   * A fake that let a second Wishlist through would let the redelivery test
   * pass while the database refused — which is the whole property under test.
   */
  async ensureDefaults(ownerId: string, visibility: CollectionVisibility): Promise<number> {
    let created = 0;
    for (const kind of DEFAULT_COLLECTION_KINDS) {
      if ((await this.findDefault(ownerId, kind)) !== null) continue;
      this.put(
        collectionRow({
          ownerId,
          kind,
          name: DEFAULT_COLLECTION_NAMES[kind],
          visibility,
        }),
      );
      created += 1;
    }
    return created;
  }

  async create(input: {
    ownerId: string;
    kind: CollectionKind;
    name: string;
    description: string | null;
    visibility: CollectionVisibility;
    shareSlug: string | null;
  }): Promise<CollectionRow> {
    return this.put(collectionRow(input));
  }

  async update(
    id: string,
    patch: Partial<Pick<CollectionRow, 'name' | 'description' | 'visibility' | 'shareSlug'>>,
  ): Promise<CollectionRow> {
    const row = await this.require(id);
    const next = { ...row, ...patch, updatedAt: new Date() };
    this.collections.set(id, next);
    return next;
  }

  async delete(id: string): Promise<void> {
    this.collections.delete(id);
    for (const [key, item] of this.items) if (item.collectionId === id) this.items.delete(key);
  }

  async listItems(collectionId: string): Promise<CollectionItemRow[]> {
    return [...this.items.values()]
      .filter((item) => item.collectionId === collectionId)
      .toSorted((left, right) => left.position - right.position);
  }

  async entityIdsIn(
    collectionId: string,
    entityType: CollectionEntityType,
    entityIds: readonly string[],
  ): Promise<Set<string>> {
    return new Set(
      [...this.items.values()]
        .filter(
          (item) =>
            item.collectionId === collectionId &&
            item.entityType === entityType &&
            entityIds.includes(item.entityId),
        )
        .map((item) => item.entityId),
    );
  }

  async wishlistOwnerCount(entityType: CollectionEntityType, entityId: string): Promise<number> {
    const owners = new Set<string>();
    for (const item of this.items.values()) {
      const collection = this.collections.get(item.collectionId);
      if (
        collection?.kind === 'wishlist' &&
        item.entityType === entityType &&
        item.entityId === entityId
      ) {
        owners.add(collection.ownerId);
      }
    }
    return owners.size;
  }

  async findItem(
    collectionId: string,
    entityType: CollectionEntityType,
    entityId: string,
  ): Promise<CollectionItemRow | null> {
    return (
      [...this.items.values()].find(
        (item) =>
          item.collectionId === collectionId &&
          item.entityType === entityType &&
          item.entityId === entityId,
      ) ?? null
    );
  }

  async itemById(itemId: string): Promise<CollectionItemRow | null> {
    return this.items.get(itemId) ?? null;
  }

  async countItems(collectionId: string): Promise<number> {
    return (await this.listItems(collectionId)).length;
  }

  /** `ON CONFLICT DO NOTHING`: `null` when the entry was already there. */
  async addItem(input: {
    collectionId: string;
    entityType: CollectionEntityType;
    entityId: string;
    note: string | null;
    addedBy: string;
  }): Promise<CollectionItemRow | null> {
    if ((await this.findItem(input.collectionId, input.entityType, input.entityId)) !== null) {
      return null;
    }

    const now = new Date();
    const row: CollectionItemRow = {
      id: randomUUID(),
      collectionId: input.collectionId,
      entityType: input.entityType,
      entityId: input.entityId,
      note: input.note,
      addedBy: input.addedBy,
      position: (await this.countItems(input.collectionId)) as number,
      createdAt: now,
      updatedAt: now,
    };
    this.items.set(row.id, row);
    await this.bump(input.collectionId, 'itemCount', 1);
    return row;
  }

  async updateItem(
    itemId: string,
    patch: { note?: string | null; position?: number },
  ): Promise<void> {
    const row = this.items.get(itemId);
    if (row === undefined) return;
    this.items.set(itemId, { ...row, ...patch, updatedAt: new Date() });
  }

  async removeItem(itemId: string): Promise<CollectionItemRow | null> {
    const row = this.items.get(itemId);
    if (row === undefined) return null;
    this.items.delete(itemId);
    await this.bump(row.collectionId, 'itemCount', -1);
    return row;
  }

  async membershipsFor(ownerId: string, entityType: CollectionEntityType, entityId: string) {
    return [...this.items.values()]
      .filter((item) => item.entityType === entityType && item.entityId === entityId)
      .map((item) => ({ item, collection: this.collections.get(item.collectionId) }))
      .filter(({ collection }) => collection?.ownerId === ownerId)
      .map(({ item, collection }) => ({
        collectionId: item.collectionId,
        kind: collection?.kind ?? 'custom',
      }));
  }

  async findCollaborator(
    collectionId: string,
    userId: string,
  ): Promise<CollectionCollaboratorRow | null> {
    return this.collaborators.get(`${collectionId}:${userId}`) ?? null;
  }

  async listCollaborators(collectionId: string): Promise<CollectionCollaboratorRow[]> {
    return [...this.collaborators.values()].filter((row) => row.collectionId === collectionId);
  }

  async countAcceptedCollaborators(collectionId: string): Promise<number> {
    return (await this.listCollaborators(collectionId)).filter((row) => row.status === 'accepted')
      .length;
  }

  async upsertCollaborator(input: {
    collectionId: string;
    userId: string;
    invitedBy: string;
  }): Promise<void> {
    this.collaborators.set(`${input.collectionId}:${input.userId}`, {
      collectionId: input.collectionId,
      userId: input.userId,
      status: 'pending',
      invitedBy: input.invitedBy,
      invitedAt: new Date(),
      respondedAt: null,
    });
  }

  async setCollaboratorStatus(
    collectionId: string,
    userId: string,
    status: CollectionInviteStatus,
  ): Promise<void> {
    const key = `${collectionId}:${userId}`;
    const before = this.collaborators.get(key);
    if (before === undefined) return;

    this.collaborators.set(key, {
      ...before,
      status,
      respondedAt: status === 'pending' ? null : new Date(),
    });

    const delta = Number(status === 'accepted') - Number(before.status === 'accepted');
    if (delta !== 0) await this.bump(collectionId, 'collaboratorCount', delta);
  }

  async deleteCollaborator(collectionId: string, userId: string): Promise<boolean> {
    const key = `${collectionId}:${userId}`;
    const before = this.collaborators.get(key);
    if (before === undefined) return false;
    this.collaborators.delete(key);
    if (before.status === 'accepted') await this.bump(collectionId, 'collaboratorCount', -1);
    return true;
  }

  async listCollaborations(
    userId: string,
    status?: CollectionInviteStatus,
  ): Promise<CollectionCollaboratorRow[]> {
    return [...this.collaborators.values()].filter(
      (row) => row.userId === userId && (status === undefined || row.status === status),
    );
  }

  async collectionsByIds(ids: readonly string[]): Promise<CollectionRow[]> {
    return ids
      .map((id) => this.collections.get(id))
      .filter((row): row is CollectionRow => row !== undefined);
  }

  async isFollowing(collectionId: string, userId: string): Promise<boolean> {
    return this.follows.has(`${collectionId}:${userId}`);
  }

  async follow(collectionId: string, userId: string): Promise<boolean> {
    const key = `${collectionId}:${userId}`;
    if (this.follows.has(key)) return false;
    this.follows.set(key, { collectionId, userId, createdAt: new Date() });
    await this.bump(collectionId, 'followerCount', 1);
    return true;
  }

  async unfollow(collectionId: string, userId: string): Promise<boolean> {
    const key = `${collectionId}:${userId}`;
    if (!this.follows.has(key)) return false;
    this.follows.delete(key);
    await this.bump(collectionId, 'followerCount', -1);
    return true;
  }

  async listFollows(userId: string): Promise<CollectionFollowRow[]> {
    return [...this.follows.values()].filter((row) => row.userId === userId);
  }

  async upsertReport(input: {
    collectionId: string;
    reporterId: string;
    reason: string;
  }): Promise<void> {
    const existing = this.reports.find(
      (row) => row.collectionId === input.collectionId && row.reporterId === input.reporterId,
    );
    if (existing) existing.reason = input.reason;
    else this.reports.push({ ...input });
  }

  async liveSlots(
    kind: string,
    locationId: string | null,
    now: Date,
  ): Promise<CollectionEditorialSlotRow[]> {
    return [...this.slots.values()]
      .filter((slot) => slot.kind === kind)
      .filter((slot) => slot.locationId === null || slot.locationId === locationId)
      .filter((slot) => slot.startsAt === null || slot.startsAt <= now)
      .filter((slot) => slot.endsAt === null || slot.endsAt > now)
      .toSorted((left, right) => left.position - right.position);
  }

  private async bump(
    collectionId: string,
    field: 'itemCount' | 'followerCount' | 'collaboratorCount',
    delta: number,
  ): Promise<void> {
    const row = this.collections.get(collectionId);
    if (row === undefined) return;
    this.collections.set(collectionId, { ...row, [field]: row[field] + delta });
  }
}

/*
 * ---------------------------------------------------------------------------
 * The review store
 * ---------------------------------------------------------------------------
 */

export function reviewRow(overrides: Partial<ReviewRow> = {}): ReviewRow {
  const now = new Date('2026-09-10T09:00:00.000Z');
  return {
    id: randomUUID(),
    entityType: 'business',
    entityId: BUSINESS,
    userId: OWNER,
    rating: 4,
    text: null,
    mediaIds: [],
    status: 'published',
    recommended: true,
    recommendationKind: null,
    recommendationScore: null,
    recommendationDecidedBy: null,
    recommendationDecidedAt: null,
    helpfulCount: 0,
    moderationNote: null,
    moderatedBy: null,
    moderatedAt: null,
    createdAt: now,
    updatedAt: now,
    editedAt: null,
    ...overrides,
  };
}

export class FakeReviewStore {
  readonly reviews = new Map<string, ReviewRow>();
  readonly replies = new Map<string, ReviewReplyRow>();
  readonly votes = new Set<string>();
  readonly feedback = new Map<string, ReviewFeedbackRow[]>();
  readonly aggregateRows = new Map<string, ReviewAggregateRow>();
  readonly reports: { reviewId: string; replyId: string | null; reporterId: string }[] = [];
  /** How many times the aggregate was rebuilt — the "in the same transaction" assertion. */
  recomputes = 0;

  /* ------------------------------------------------- P85c · recommendation */

  /** Emulates the real `WHERE recommendation_decided_by IS NULL`. */
  async setDetectedRecommendation(
    reviewId: string,
    verdict: {
      readonly recommended: boolean;
      readonly kind: string | null;
      readonly score: number | null;
    },
  ): Promise<boolean> {
    const row = this.reviews.get(reviewId);
    if (row === undefined || row.recommendationDecidedBy !== null) return false;
    const moved = row.recommended !== verdict.recommended;
    row.recommended = verdict.recommended;
    row.recommendationKind = verdict.kind as ReviewRow['recommendationKind'];
    row.recommendationScore = verdict.score === null ? null : String(verdict.score);
    return moved;
  }

  async setModeratedRecommendation(
    reviewId: string,
    recommended: boolean,
    actorId: string,
  ): Promise<ReviewRow> {
    const row = await this.require(reviewId);
    row.recommended = recommended;
    row.recommendationDecidedBy = actorId;
    row.recommendationDecidedAt = new Date();
    return row;
  }

  /* --------------------------------------------------- P85c · recognition */

  /** The union the real query answers: recent authors ∪ badge holders. */
  badgeHolders: string[] = [];

  async reviewerIdsSince(since: Date): Promise<readonly string[]> {
    const authors = [...this.reviews.values()]
      .filter((row) => row.status === 'published' && row.createdAt >= since)
      .map((row) => row.userId);
    return [...new Set([...authors, ...this.badgeHolders])];
  }

  async reviewerStats(userId: string, since: Date): Promise<ReviewerStats> {
    const own = [...this.reviews.values()].filter(
      (row) => row.userId === userId && row.status === 'published',
    );
    const recent = own.filter((row) => row.createdAt >= since);
    const firstToReviewEver = own.filter(
      (row) =>
        ![...this.reviews.values()].some(
          (other) =>
            other.entityType === row.entityType &&
            other.entityId === row.entityId &&
            other.status === 'published' &&
            (other.createdAt < row.createdAt ||
              (other.createdAt.getTime() === row.createdAt.getTime() && other.id < row.id)),
        ),
    ).length;
    return {
      recent: {
        reviews: recent.length,
        withPhotos: recent.filter((row) => row.mediaIds.length > 0).length,
        helpfulVotes: recent.reduce((sum, row) => sum + row.helpfulCount, 0),
        notRecommended: recent.filter((row) => !row.recommended).length,
      },
      firstToReviewEver,
    };
  }

  /* ---------------------------------------------- P85c · review of the day */

  readonly picks = new Map<string, ReviewOfTheDayRow>();

  async reviewOfTheDayCandidates(
    rules: {
      readonly since: Date;
      readonly minLength: number;
      readonly minRating: number;
      readonly minHelpfulVotes: number;
      readonly requireMedia: boolean;
    },
    limit: number,
  ): Promise<readonly ReviewOfTheDayCandidate[]> {
    const alreadyPicked = new Set([...this.picks.values()].map((row) => row.reviewId));
    return [...this.reviews.values()]
      .filter(
        (row) =>
          row.status === 'published' &&
          row.recommended &&
          row.text !== null &&
          row.createdAt >= rules.since &&
          row.text.length >= rules.minLength &&
          row.rating >= rules.minRating &&
          row.helpfulCount >= rules.minHelpfulVotes &&
          (!rules.requireMedia || row.mediaIds.length > 0) &&
          !alreadyPicked.has(row.id),
      )
      .toSorted((left, right) => right.createdAt.getTime() - left.createdAt.getTime())
      .slice(0, limit)
      .map((row) => ({
        reviewId: row.id,
        rating: row.rating,
        textLength: row.text?.length ?? 0,
        helpfulVotes: row.helpfulCount,
        hasMedia: row.mediaIds.length > 0,
        createdAt: row.createdAt,
      }));
  }

  async saveReviewOfTheDay(
    day: string,
    reviewId: string,
    score: number | null,
  ): Promise<ReviewOfTheDayRow | null> {
    const taken = [...this.picks.values()].some((row) => row.reviewId === reviewId);
    if (!this.picks.has(day) && !taken) {
      this.picks.set(day, {
        pickedFor: day,
        reviewId,
        score: score === null ? null : String(score),
        pickedAt: new Date('2026-09-21T04:40:00.000Z'),
      });
    }
    return this.picks.get(day) ?? null;
  }

  async reviewOfTheDay(day: string): Promise<ReviewOfTheDayRow | null> {
    return this.picks.get(day) ?? null;
  }

  put(row: ReviewRow): ReviewRow {
    this.reviews.set(row.id, row);
    return row;
  }

  async findById(id: string): Promise<ReviewRow | null> {
    return this.reviews.get(id) ?? null;
  }

  async require(id: string): Promise<ReviewRow> {
    const row = await this.findById(id);
    if (row === null) throw new ReviewNotFoundError(id);
    return row;
  }

  async ratingsByAuthor(
    entityType: ReviewEntityType,
    entityIds: readonly string[],
    userId: string,
  ): Promise<Map<string, number>> {
    return new Map(
      [...this.reviews.values()]
        .filter(
          (row) =>
            row.entityType === entityType &&
            row.userId === userId &&
            entityIds.includes(row.entityId),
        )
        .map((row) => [row.entityId, row.rating]),
    );
  }

  async findByAuthor(
    entityType: ReviewEntityType,
    entityId: string,
    userId: string,
  ): Promise<ReviewRow | null> {
    return (
      [...this.reviews.values()].find(
        (row) =>
          row.entityType === entityType && row.entityId === entityId && row.userId === userId,
      ) ?? null
    );
  }

  async listByAuthor(userId: string): Promise<ReviewRow[]> {
    return [...this.reviews.values()].filter((row) => row.userId === userId);
  }

  async list(filter: {
    entityType: ReviewEntityType;
    entityId: string;
    sort: ReviewSort;
    minRating?: number | undefined;
    maxRating?: number | undefined;
    hasText?: boolean | undefined;
    limit: number;
    offset?: number;
  }): Promise<ReviewRow[]> {
    const matching = [...this.reviews.values()].filter(
      (row) =>
        row.entityType === filter.entityType &&
        row.entityId === filter.entityId &&
        row.status === 'published' &&
        (filter.minRating === undefined || row.rating >= filter.minRating) &&
        (filter.maxRating === undefined || row.rating <= filter.maxRating) &&
        (filter.hasText === undefined || (row.text !== null) === filter.hasText),
    );

    const sorted = matching.toSorted((left, right) => {
      if (filter.sort === 'highest') return right.rating - left.rating;
      if (filter.sort === 'lowest') return left.rating - right.rating;
      if (filter.sort === 'recency') return right.createdAt.getTime() - left.createdAt.getTime();
      return right.helpfulCount - left.helpfulCount;
    });
    const offset = filter.offset ?? 0;
    return sorted.slice(offset, offset + filter.limit);
  }

  async count(filter: Parameters<FakeReviewStore['list']>[0]): Promise<number> {
    // The *matching* count, before the page — which is what `total` means, and
    // what makes "47 results, three shown" the failure it is written to catch.
    return (await this.list({ ...filter, limit: Number.MAX_SAFE_INTEGER, offset: 0 })).length;
  }

  async create(input: {
    entityType: ReviewEntityType;
    entityId: string;
    userId: string;
    rating: number;
    text: string | null;
    mediaIds: readonly string[];
    status: ReviewStatus;
  }): Promise<ReviewRow> {
    // The unique index, enforced — see the file header.
    if ((await this.findByAuthor(input.entityType, input.entityId, input.userId)) !== null) {
      throw new Error('duplicate key value violates unique constraint "reviews_author_key"');
    }
    return this.put(reviewRow({ ...input, mediaIds: [...input.mediaIds] }));
  }

  async update(id: string, patch: Partial<ReviewRow>): Promise<ReviewRow> {
    const row = await this.require(id);
    const next = { ...row, ...patch, updatedAt: new Date() };
    this.reviews.set(id, next);
    return next;
  }

  async delete(id: string): Promise<void> {
    this.reviews.delete(id);
  }

  async listByStatus(status: ReviewStatus, limit: number, offset: number): Promise<ReviewRow[]> {
    return [...this.reviews.values()]
      .filter((row) => row.status === status)
      .slice(offset, offset + limit);
  }

  async listReplies(reviewIds: readonly string[]): Promise<ReviewReplyRow[]> {
    return [...this.replies.values()].filter((row) => reviewIds.includes(row.reviewId));
  }

  async replyById(id: string): Promise<ReviewReplyRow | null> {
    return this.replies.get(id) ?? null;
  }

  async countRepliesBy(reviewId: string, authorId: string): Promise<number> {
    return [...this.replies.values()].filter(
      (row) => row.reviewId === reviewId && row.authorId === authorId,
    ).length;
  }

  async createReply(input: {
    reviewId: string;
    authorId: string;
    visibility: ReviewReplyRow['visibility'];
    body: string;
  }): Promise<ReviewReplyRow> {
    const now = new Date();
    const row: ReviewReplyRow = {
      id: randomUUID(),
      ...input,
      createdAt: now,
      updatedAt: now,
      editedAt: null,
    };
    this.replies.set(row.id, row);
    return row;
  }

  async updateReply(id: string, body: string): Promise<ReviewReplyRow> {
    const row = this.replies.get(id);
    if (row === undefined) throw new ReviewNotFoundError(id);
    const next = { ...row, body, editedAt: new Date(), updatedAt: new Date() };
    this.replies.set(id, next);
    return next;
  }

  async deleteReply(id: string): Promise<void> {
    this.replies.delete(id);
  }

  async hasVoted(reviewId: string, userId: string): Promise<boolean> {
    return this.votes.has(`${reviewId}:${userId}`);
  }

  async votedAmong(reviewIds: readonly string[], userId: string): Promise<Set<string>> {
    return new Set(reviewIds.filter((id) => this.votes.has(`${id}:${userId}`)));
  }

  async addVote(reviewId: string, userId: string): Promise<number> {
    const key = `${reviewId}:${userId}`;
    if (!this.votes.has(key)) {
      this.votes.add(key);
      const row = await this.require(reviewId);
      this.reviews.set(reviewId, { ...row, helpfulCount: row.helpfulCount + 1 });
    }
    return (await this.require(reviewId)).helpfulCount;
  }

  async removeVote(reviewId: string, userId: string): Promise<number> {
    const key = `${reviewId}:${userId}`;
    if (this.votes.has(key)) {
      this.votes.delete(key);
      const row = await this.require(reviewId);
      this.reviews.set(reviewId, { ...row, helpfulCount: row.helpfulCount - 1 });
    }
    return (await this.require(reviewId)).helpfulCount;
  }

  async listFeedback(reviewIds: readonly string[]): Promise<ReviewFeedbackRow[]> {
    return reviewIds.flatMap((id) => this.feedback.get(id) ?? []);
  }

  async setFeedback(
    reviewId: string,
    tags: readonly { kind: ReviewFeedbackKind; key: string }[],
  ): Promise<void> {
    this.feedback.set(
      reviewId,
      tags.map((tag) => ({ reviewId, kind: tag.kind, key: tag.key })),
    );
  }

  async feedbackTally(entityType: ReviewEntityType, entityId: string) {
    const tally = new Map<string, { kind: ReviewFeedbackKind; key: string; count: number }>();
    for (const review of this.reviews.values()) {
      if (review.entityType !== entityType || review.entityId !== entityId) continue;
      if (review.status !== 'published') continue;
      for (const tag of this.feedback.get(review.id) ?? []) {
        const key = `${tag.kind}:${tag.key}`;
        const row = tally.get(key) ?? { kind: tag.kind, key: tag.key, count: 0 };
        row.count += 1;
        tally.set(key, row);
      }
    }
    return [...tally.values()];
  }

  async upsertReport(input: {
    reviewId: string;
    replyId: string | null;
    reporterId: string;
  }): Promise<void> {
    const existing = this.reports.find(
      (row) =>
        row.reviewId === input.reviewId &&
        row.replyId === input.replyId &&
        row.reporterId === input.reporterId,
    );
    if (existing === undefined) this.reports.push({ ...input });
  }

  async reportCount(reviewId: string): Promise<number> {
    return this.reports.filter((row) => row.reviewId === reviewId).length;
  }

  async aggregate(
    entityType: ReviewEntityType,
    entityId: string,
  ): Promise<ReviewAggregateRow | null> {
    return this.aggregateRows.get(`${entityType}:${entityId}`) ?? null;
  }

  async aggregates(
    entityType: ReviewEntityType,
    entityIds: readonly string[],
  ): Promise<ReviewAggregateRow[]> {
    return entityIds
      .map((id) => this.aggregateRows.get(`${entityType}:${id}`))
      .filter((row): row is ReviewAggregateRow => row !== undefined);
  }

  /**
   * The rebuild, from the published reviews — the real statement's semantics.
   *
   * Counting the calls is what lets a test assert "the aggregate moved in the
   * same breath as the review", which is the property the real code keeps by
   * doing it inside one transaction.
   */
  async recomputeAggregate(
    entityType: ReviewEntityType,
    entityId: string,
    scaleMax: number,
  ): Promise<void> {
    this.recomputes += 1;

    const published = [...this.reviews.values()].filter(
      (row) =>
        row.entityType === entityType && row.entityId === entityId && row.status === 'published',
    );
    const histogram = emptyHistogram(scaleMax);
    for (const row of published) {
      const bucket = histogram[row.rating - 1];
      if (bucket !== undefined) histogram[row.rating - 1] = bucket + 1;
    }

    this.aggregateRows.set(`${entityType}:${entityId}`, {
      entityType,
      entityId,
      reviewCount: published.length,
      ratingSum: published.reduce((sum, row) => sum + row.rating, 0),
      histogram,
      recommendedCount: published.filter((row) => row.recommended).length,
      updatedAt: new Date(),
    });
  }
}

/**
 * The map is `aggregateRows` and the batched read is `aggregates`, because the
 * real store has a method of that name and a class cannot have both. Tests seed
 * the map and the services call the method.
 */
