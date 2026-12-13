/* oxlint-disable no-await-in-loop -- the erasure sweep recounts one collection
   at a time inside one transaction. Fanning it out would issue N concurrent
   UPDATEs against rows the same transaction already holds locks on, which is a
   deadlock rather than a speed-up. */
/**
 * Every query against the six `collection*` tables.
 *
 * One class, so the tables have one reader — which is what makes "no module
 * reads another module's tables" checkable by looking at the imports of one
 * file, and what keeps the counter arithmetic from being restated in three
 * services with three subtly different `UPDATE`s.
 *
 * ## Three things here are not obvious
 *
 * **`ensureDefaults` is an insert that expects to lose.** It writes both
 * default collections with `ON CONFLICT DO NOTHING` against the partial unique
 * index, and reports how many rows it actually created. That is what makes the
 * `user.registered` handler safe under an at-least-once bus *and* safe to call
 * again on every read — no `SELECT` first, so there is no window between the
 * check and the write for a redelivery to race into.
 *
 * **Counters move with the rows they count, in the same statement's
 * transaction.** `itemCount`, `followerCount` and `collaboratorCount` are
 * denormalised because a list of twenty collection cards would otherwise be
 * sixty correlated sub-queries; keeping them in the caller's transaction is
 * what stops them from drifting. Every one is `GREATEST(0, …)`-free on purpose:
 * a `CHECK (>= 0)` turns a decrement bug into a failed transaction rather than
 * a silently clamped number nobody investigates.
 *
 * **A share slug is minted, never derived.** It is 128 bits of `randomUUID`
 * with the hyphens removed rather than a hash of the id or the name: a
 * derivable slug is one anybody can compute for a collection they were never
 * shown, which would make "unlisted" mean nothing.
 */

import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In, type EntityManager, type ObjectLiteral, type Repository } from 'typeorm';
import {
  DEFAULT_COLLECTION_KINDS,
  DEFAULT_COLLECTION_NAMES,
  type CollectionEntityType,
  type CollectionInviteStatus,
  type CollectionKind,
  type CollectionVisibility,
} from '@jeiger/contracts';

import {
  CollectionCollaboratorRow,
  CollectionFollowRow,
} from './entities/collection-membership.entity.js';
import { CollectionEditorialSlotRow } from './entities/collection-editorial-slot.entity.js';
import { CollectionItemRow } from './entities/collection-item.entity.js';
import { CollectionReportRow } from './entities/collection-report.entity.js';
import { CollectionRow } from './entities/collection.entity.js';

/** The collection has been deleted, or never existed. */
export class CollectionNotFoundError extends Error {
  constructor(readonly collectionId: string) {
    super(`No collection ${collectionId}`);
    this.name = 'CollectionNotFoundError';
  }
}

export interface NewCollection {
  readonly ownerId: string;
  readonly kind: CollectionKind;
  readonly name: string;
  readonly description: string | null;
  readonly visibility: CollectionVisibility;
  readonly shareSlug: string | null;
}

export interface CollectionPatch {
  readonly name?: string;
  readonly description?: string | null;
  readonly visibility?: CollectionVisibility;
  readonly shareSlug?: string | null;
}

/** One row of "which of my collections already hold this entity". */
export interface CollectionMembership {
  readonly collectionId: string;
  readonly kind: CollectionKind;
}

@Injectable()
export class CollectionStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /** A fresh, unguessable share slug. See the header for why it is not derived. */
  static mintShareSlug(): string {
    return randomUUID().replaceAll('-', '');
  }

  /* ------------------------------------------------------------- collections */

  async findById(collectionId: string, manager?: EntityManager): Promise<CollectionRow | null> {
    return this.repository(CollectionRow, manager).findOne({ where: { id: collectionId } });
  }

  async require(collectionId: string, manager?: EntityManager): Promise<CollectionRow> {
    const row = await this.findById(collectionId, manager);
    if (row === null) throw new CollectionNotFoundError(collectionId);
    return row;
  }

  async findBySlug(shareSlug: string): Promise<CollectionRow | null> {
    return this.repository(CollectionRow).findOne({ where: { shareSlug } });
  }

  /** Every collection an account owns, defaults first, then newest. */
  async listOwned(ownerId: string): Promise<CollectionRow[]> {
    return (
      this.repository(CollectionRow)
        .createQueryBuilder('c')
        .where('c.owner_id = :ownerId', { ownerId })
        // The two defaults pin to the top: `custom` sorts after both of the
        // others, so a single expression orders them without a CASE per kind.
        .orderBy(`CASE WHEN c.kind = 'custom' THEN 1 ELSE 0 END`, 'ASC')
        .addOrderBy('c.created_at', 'DESC')
        .getMany()
    );
  }

  /** One account's default collection of a kind, or null if it was never made. */
  async findDefault(ownerId: string, kind: CollectionKind): Promise<CollectionRow | null> {
    return this.repository(CollectionRow).findOne({ where: { ownerId, kind } });
  }

  /** How many `custom` collections an account holds — the `collection.max_per_user` check. */
  async countCustom(ownerId: string): Promise<number> {
    return this.repository(CollectionRow)
      .createQueryBuilder('c')
      .where('c.owner_id = :ownerId AND c.kind = :kind', { ownerId, kind: 'custom' })
      .getCount();
  }

  /**
   * Create the two default collections, if they are not already there.
   *
   * Idempotent by construction: `ON CONFLICT DO NOTHING` against
   * `collections_owner_default_key`. Answers how many rows it created, which is
   * what the `user.registered` handler logs and what the tests assert on a
   * redelivery.
   */
  async ensureDefaults(
    ownerId: string,
    visibility: CollectionVisibility,
    manager?: EntityManager,
  ): Promise<number> {
    const executor = manager ?? this.dataSource.manager;

    const result: unknown = await executor.query(
      `INSERT INTO collections (owner_id, kind, name, visibility)
       SELECT $1, kind, name, $4
         FROM unnest($2::text[], $3::text[]) AS t(kind, name)
       ON CONFLICT DO NOTHING
       RETURNING id`,
      [
        ownerId,
        [...DEFAULT_COLLECTION_KINDS],
        DEFAULT_COLLECTION_KINDS.map((kind) => DEFAULT_COLLECTION_NAMES[kind]),
        visibility,
      ],
    );

    return Array.isArray(result) ? result.length : 0;
  }

  async create(input: NewCollection, manager?: EntityManager): Promise<CollectionRow> {
    const repository = this.repository(CollectionRow, manager);
    const row = repository.create({
      ownerId: input.ownerId,
      kind: input.kind,
      name: input.name,
      description: input.description,
      visibility: input.visibility,
      shareSlug: input.shareSlug,
    });
    return repository.save(row);
  }

  async update(
    collectionId: string,
    patch: CollectionPatch,
    manager?: EntityManager,
  ): Promise<CollectionRow> {
    const repository = this.repository(CollectionRow, manager);
    // `updated_at` explicitly: `@UpdateDateColumn` fires on `save`, and this is
    // an `update`, which would otherwise leave the timestamp behind.
    await repository.update({ id: collectionId }, { ...patch, updatedAt: new Date() });
    return this.require(collectionId, manager);
  }

  async delete(collectionId: string, manager?: EntityManager): Promise<void> {
    // Items, collaborators, follows, reports and editorial slots all cascade.
    await this.repository(CollectionRow, manager).delete({ id: collectionId });
  }

  /* ------------------------------------------------------------------ items */

  async listItems(collectionId: string): Promise<CollectionItemRow[]> {
    return this.repository(CollectionItemRow).find({
      where: { collectionId },
      order: { position: 'ASC', createdAt: 'ASC' },
    });
  }

  async findItem(
    collectionId: string,
    entityType: CollectionEntityType,
    entityId: string,
    manager?: EntityManager,
  ): Promise<CollectionItemRow | null> {
    return this.repository(CollectionItemRow, manager).findOne({
      where: { collectionId, entityType, entityId },
    });
  }

  async itemById(itemId: string, manager?: EntityManager): Promise<CollectionItemRow | null> {
    return this.repository(CollectionItemRow, manager).findOne({ where: { id: itemId } });
  }

  /*
   * TASK-294 · the combination a Wishlist entry names. Raw SQL by column name:
   * `CollectionItemRow` maps neither column, so the suites that hand-list the
   * collection migrations keep loading it unchanged.
   */

  /** Set (or clear) the combination an entry names. */
  async setItemVariant(
    itemId: string,
    variant: { readonly id: string; readonly label: string } | null,
    manager?: EntityManager,
  ): Promise<void> {
    await (manager ?? this.dataSource.manager).query(
      `UPDATE collection_items SET variant_id = $2, variant_label = $3, updated_at = now()
        WHERE id = $1`,
      [itemId, variant?.id ?? null, variant?.label ?? null],
    );
  }

  /** The combinations a page of entries name, by item id; entries naming none are absent. */
  async itemVariants(
    itemIds: readonly string[],
    manager?: EntityManager,
  ): Promise<Map<string, { variantId: string; variantLabel: string }>> {
    if (itemIds.length === 0) return new Map();
    const rows = (await (manager ?? this.dataSource.manager).query(
      `SELECT id, variant_id, variant_label FROM collection_items
        WHERE id = ANY($1::uuid[]) AND variant_id IS NOT NULL`,
      [itemIds],
    )) as { id: string; variant_id: string; variant_label: string }[];
    return new Map(
      rows.map((row) => [row.id, { variantId: row.variant_id, variantLabel: row.variant_label }]),
    );
  }

  async countItems(collectionId: string, manager?: EntityManager): Promise<number> {
    return this.repository(CollectionItemRow, manager).countBy({ collectionId });
  }

  /**
   * Add one entry, or leave the existing one alone.
   *
   * `ON CONFLICT DO NOTHING` against `collection_items_entity_key`, so the
   * masonry's wishlist tap is idempotent without a read first — the same
   * arrangement `ensureDefaults` uses and for the same reason. `null` means the
   * entry was already there, which the caller reports as "saved" rather than as
   * an error: the user's intent is satisfied either way.
   *
   * The position is `MAX(position) + 1` inside the caller's transaction. There
   * is no unique index on `(collection_id, position)` — unlike a media gallery,
   * where the order is the product — so two racing appends may share a
   * position and are then ordered by `created_at`, which the read's `ORDER BY`
   * already does.
   */
  async addItem(
    input: {
      readonly collectionId: string;
      readonly entityType: CollectionEntityType;
      readonly entityId: string;
      readonly note: string | null;
      readonly addedBy: string;
    },
    manager: EntityManager,
  ): Promise<CollectionItemRow | null> {
    const inserted: unknown = await manager.query(
      `INSERT INTO collection_items (collection_id, entity_type, entity_id, note, added_by, position)
       SELECT $1, $2, $3, $4, $5,
              COALESCE((SELECT MAX(position) + 1 FROM collection_items WHERE collection_id = $1), 0)
       ON CONFLICT (collection_id, entity_type, entity_id) DO NOTHING
       RETURNING id`,
      [input.collectionId, input.entityType, input.entityId, input.note, input.addedBy],
    );

    const id = Array.isArray(inserted)
      ? (inserted[0] as { id?: string } | undefined)?.id
      : undefined;
    if (id === undefined) return null;

    await this.bumpCounter(input.collectionId, 'item_count', 1, manager);
    return this.itemById(id, manager);
  }

  async updateItem(
    itemId: string,
    patch: { readonly note?: string | null; readonly position?: number },
    manager?: EntityManager,
  ): Promise<void> {
    await this.repository(CollectionItemRow, manager).update(
      { id: itemId },
      { ...patch, updatedAt: new Date() },
    );
  }

  /** Remove one entry. Answers whether there was one, so a repeat is not a 404 by accident. */
  async removeItem(itemId: string, manager: EntityManager): Promise<CollectionItemRow | null> {
    const row = await this.itemById(itemId, manager);
    if (row === null) return null;

    await manager.getRepository(CollectionItemRow).delete({ id: itemId });
    await this.bumpCounter(row.collectionId, 'item_count', -1, manager);
    return row;
  }

  /**
   * Which of an account's own collections already hold this entity.
   *
   * The state the masonry card's wishlist icon renders, and what `COL-2` will
   * ask to find a gift's origin. One join rather than a query per collection.
   */
  async membershipsFor(
    ownerId: string,
    entityType: CollectionEntityType,
    entityId: string,
  ): Promise<CollectionMembership[]> {
    const rows = await this.repository(CollectionItemRow)
      .createQueryBuilder('i')
      .innerJoin(CollectionRow, 'c', 'c.id = i.collection_id')
      .select(['i.collection_id AS "collectionId"', 'c.kind AS kind'])
      .where('c.owner_id = :ownerId', { ownerId })
      .andWhere('i.entity_type = :entityType AND i.entity_id = :entityId', { entityType, entityId })
      .getRawMany<CollectionMembership>();
    return rows;
  }

  /**
   * Of these entities, the ones this collection holds — the viewer-state page's
   * Wishlist column (TASK-181 · q1292), one query for a feed page.
   */
  async entityIdsIn(
    collectionId: string,
    entityType: CollectionEntityType,
    entityIds: readonly string[],
  ): Promise<Set<string>> {
    if (entityIds.length === 0) return new Set();
    const rows = await this.repository(CollectionItemRow).find({
      select: { entityId: true },
      where: { collectionId, entityType, entityId: In([...entityIds]) },
    });
    return new Set(rows.map((row) => row.entityId));
  }

  /**
   * How many **people** hold this entity in their Wishlist (q1292): the
   * distinct owners of a `wishlist` collection with it, not the taps
   * `product_stats.wishlists` counts.
   */
  async wishlistOwnerCount(entityType: CollectionEntityType, entityId: string): Promise<number> {
    const row = await this.repository(CollectionItemRow)
      .createQueryBuilder('i')
      .innerJoin(CollectionRow, 'c', 'c.id = i.collection_id')
      .select('count(DISTINCT c.owner_id)::int', 'count')
      .where("c.kind = 'wishlist'")
      .andWhere('i.entity_type = :entityType AND i.entity_id = :entityId', { entityType, entityId })
      .getRawOne<{ count: number }>();
    return row?.count ?? 0;
  }

  /* ---------------------------------------------------------- collaborators */

  async findCollaborator(
    collectionId: string,
    userId: string,
    manager?: EntityManager,
  ): Promise<CollectionCollaboratorRow | null> {
    return this.repository(CollectionCollaboratorRow, manager).findOne({
      where: { collectionId, userId },
    });
  }

  async listCollaborators(collectionId: string): Promise<CollectionCollaboratorRow[]> {
    return this.repository(CollectionCollaboratorRow).find({
      where: { collectionId },
      order: { invitedAt: 'ASC' },
    });
  }

  /** How many have accepted — the `collection.max_collaborators` check. */
  async countAcceptedCollaborators(collectionId: string, manager?: EntityManager): Promise<number> {
    return this.repository(CollectionCollaboratorRow, manager).countBy({
      collectionId,
      status: 'accepted',
    });
  }

  /**
   * Invite, or re-invite somebody who declined.
   *
   * An upsert rather than an insert: the row survives a `declined` or `revoked`
   * answer so the owner can see it, and inviting again has to be possible
   * without deleting the history first.
   */
  async upsertCollaborator(
    input: {
      readonly collectionId: string;
      readonly userId: string;
      readonly invitedBy: string;
    },
    manager: EntityManager,
  ): Promise<void> {
    await manager.query(
      `INSERT INTO collection_collaborators (collection_id, user_id, status, invited_by, invited_at, responded_at)
       VALUES ($1, $2, 'pending', $3, now(), NULL)
       ON CONFLICT (collection_id, user_id)
       DO UPDATE SET status = 'pending', invited_by = $3, invited_at = now(), responded_at = NULL`,
      [input.collectionId, input.userId, input.invitedBy],
    );
  }

  /**
   * Record an answer, and move the counter when the membership actually changes.
   *
   * The counter counts `accepted` rows, so it moves on the transition into and
   * out of that status and on nothing else — which is why the previous status
   * is read rather than assumed.
   */
  async setCollaboratorStatus(
    collectionId: string,
    userId: string,
    status: CollectionInviteStatus,
    manager: EntityManager,
  ): Promise<void> {
    const before = await this.findCollaborator(collectionId, userId, manager);
    if (before === null) return;

    await manager
      .getRepository(CollectionCollaboratorRow)
      .update(
        { collectionId, userId },
        { status, respondedAt: status === 'pending' ? null : new Date() },
      );

    const delta = Number(status === 'accepted') - Number(before.status === 'accepted');
    if (delta !== 0) await this.bumpCounter(collectionId, 'collaborator_count', delta, manager);
  }

  /** Remove the row outright — the owner's "remove", as distinct from an answer. */
  async deleteCollaborator(
    collectionId: string,
    userId: string,
    manager: EntityManager,
  ): Promise<boolean> {
    const before = await this.findCollaborator(collectionId, userId, manager);
    if (before === null) return false;

    await manager.getRepository(CollectionCollaboratorRow).delete({ collectionId, userId });
    if (before.status === 'accepted') {
      await this.bumpCounter(collectionId, 'collaborator_count', -1, manager);
    }
    return true;
  }

  /** Collections somebody has been invited to or has joined. */
  async listCollaborations(
    userId: string,
    status?: CollectionInviteStatus,
  ): Promise<CollectionCollaboratorRow[]> {
    return this.repository(CollectionCollaboratorRow).find({
      where: status === undefined ? { userId } : { userId, status },
      order: { invitedAt: 'DESC' },
    });
  }

  async collectionsByIds(ids: readonly string[]): Promise<CollectionRow[]> {
    if (ids.length === 0) return [];
    return this.repository(CollectionRow).find({ where: { id: In([...ids]) } });
  }

  /* --------------------------------------------------------------- follows */

  async isFollowing(collectionId: string, userId: string): Promise<boolean> {
    return this.repository(CollectionFollowRow).existsBy({ collectionId, userId });
  }

  /** Follow, idempotently. Answers whether this call created the row. */
  async follow(collectionId: string, userId: string, manager: EntityManager): Promise<boolean> {
    const inserted: unknown = await manager.query(
      `INSERT INTO collection_follows (collection_id, user_id)
       VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING user_id`,
      [collectionId, userId],
    );
    const created = Array.isArray(inserted) && inserted.length > 0;
    if (created) await this.bumpCounter(collectionId, 'follower_count', 1, manager);
    return created;
  }

  /** Unfollow, idempotently. Answers whether this call removed a row. */
  async unfollow(collectionId: string, userId: string, manager: EntityManager): Promise<boolean> {
    const result = await manager
      .getRepository(CollectionFollowRow)
      .delete({ collectionId, userId });
    const removed = (result.affected ?? 0) > 0;
    if (removed) await this.bumpCounter(collectionId, 'follower_count', -1, manager);
    return removed;
  }

  async listFollows(userId: string): Promise<CollectionFollowRow[]> {
    return this.repository(CollectionFollowRow).find({
      where: { userId },
      order: { createdAt: 'DESC' },
    });
  }

  /* --------------------------------------------------------------- reports */

  /**
   * Record a report, or refresh the one this person already made.
   *
   * `updated_at` moving is the record of "reported again after the last
   * review", which a `DO NOTHING` would throw away.
   */
  async upsertReport(
    input: {
      readonly collectionId: string;
      readonly reporterId: string;
      readonly reason: string;
      readonly detail: string | null;
    },
    manager?: EntityManager,
  ): Promise<void> {
    const executor = manager ?? this.dataSource.manager;
    await executor.query(
      `INSERT INTO collection_reports (collection_id, reporter_id, reason, detail)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (collection_id, reporter_id)
       DO UPDATE SET reason = $3, detail = $4, updated_at = now()`,
      [input.collectionId, input.reporterId, input.reason, input.detail],
    );
  }

  /* ------------------------------------------------------- editorial slots */

  async listSlots(kind?: string): Promise<CollectionEditorialSlotRow[]> {
    return this.repository(CollectionEditorialSlotRow).find({
      where: kind === undefined ? {} : { kind: kind as CollectionEditorialSlotRow['kind'] },
      order: { position: 'ASC', createdAt: 'ASC' },
    });
  }

  async slotById(
    slotId: string,
    manager?: EntityManager,
  ): Promise<CollectionEditorialSlotRow | null> {
    return this.repository(CollectionEditorialSlotRow, manager).findOne({ where: { id: slotId } });
  }

  /**
   * The slots a viewer should see for a place, right now.
   *
   * A slot with no location is global and matches every place, which is what
   * `locationId IS NULL OR locationId = :locationId` says; the window is open
   * at either end. Raw SQL rather than TypeORM's `Or(IsNull(), …)` because
   * `FeaturedSlotService` had exactly this predicate and the P21 self-review
   * found that a unit test over a fake repository cannot tell a predicate that
   * matches everything from one that matches nothing — see
   * `search-featured-slots.integration.test.ts`.
   */
  async liveSlots(
    kind: string,
    locationId: string | null,
    now: Date,
  ): Promise<CollectionEditorialSlotRow[]> {
    return this.repository(CollectionEditorialSlotRow)
      .createQueryBuilder('s')
      .where('s.kind = :kind', { kind })
      .andWhere('(s.location_id IS NULL OR s.location_id = :locationId)', { locationId })
      .andWhere('(s.starts_at IS NULL OR s.starts_at <= :now)', { now })
      .andWhere('(s.ends_at IS NULL OR s.ends_at > :now)', { now })
      .orderBy('s.position', 'ASC')
      .addOrderBy('s.created_at', 'ASC')
      .getMany();
  }

  async createSlot(
    input: Omit<CollectionEditorialSlotRow, 'id' | 'createdAt' | 'updatedAt'>,
    manager: EntityManager,
  ): Promise<CollectionEditorialSlotRow> {
    const repository = manager.getRepository(CollectionEditorialSlotRow);
    return repository.save(repository.create(input));
  }

  async deleteSlot(slotId: string, manager: EntityManager): Promise<void> {
    await manager.getRepository(CollectionEditorialSlotRow).delete({ id: slotId });
  }

  /* ------------------------------------------------------------- erasure */

  /** Every collection an account owns — the erasure sweep and the export. */
  async ownedRaw(ownerId: string, manager?: EntityManager): Promise<CollectionRow[]> {
    return this.repository(CollectionRow, manager).find({ where: { ownerId } });
  }

  /**
   * Delete everything one account holds, in the order the foreign keys allow.
   *
   * Their own collections go with everything hanging off them (cascade). Their
   * *contributions* to other people's collections — items they added, follows,
   * collaborator rows, reports — are removed separately, and the counters on
   * the surviving collections are corrected from the rows rather than
   * decremented: an erasure is the one place where "how many did we remove" is
   * not known in advance.
   */
  async eraseFor(userId: string, manager: EntityManager): Promise<Record<string, number>> {
    const owned = await this.ownedRaw(userId, manager);
    const ownedIds = owned.map((row) => row.id);

    // Rows in *other* people's collections, gathered before anything is deleted
    // so the counter correction knows which collections to fix.
    const foreignItems = await manager
      .getRepository(CollectionItemRow)
      .createQueryBuilder('i')
      .where('i.added_by = :userId', { userId })
      .andWhere(ownedIds.length === 0 ? '1 = 1' : 'i.collection_id NOT IN (:...ownedIds)', {
        ownedIds: ownedIds.length === 0 ? [''] : ownedIds,
      })
      .getMany();

    const collaborations = await manager
      .getRepository(CollectionCollaboratorRow)
      .find({ where: { userId } });
    const follows = await manager.getRepository(CollectionFollowRow).find({ where: { userId } });
    const reports = await manager
      .getRepository(CollectionReportRow)
      .find({ where: { reporterId: userId } });

    if (foreignItems.length > 0) {
      await manager
        .getRepository(CollectionItemRow)
        .delete({ id: In(foreignItems.map((i) => i.id)) });
    }
    if (collaborations.length > 0)
      await manager.getRepository(CollectionCollaboratorRow).delete({ userId });
    if (follows.length > 0) await manager.getRepository(CollectionFollowRow).delete({ userId });
    if (reports.length > 0)
      await manager.getRepository(CollectionReportRow).delete({ reporterId: userId });

    const touched = new Set<string>([
      ...foreignItems.map((item) => item.collectionId),
      ...collaborations.map((row) => row.collectionId),
      ...follows.map((row) => row.collectionId),
    ]);
    for (const collectionId of touched) {
      if (ownedIds.includes(collectionId)) continue;
      await this.recountFromRows(collectionId, manager);
    }

    if (ownedIds.length > 0) {
      await manager.getRepository(CollectionRow).delete({ id: In(ownedIds) });
    }

    return {
      collections: owned.length,
      collection_items: foreignItems.length,
      collection_collaborators: collaborations.length,
      collection_follows: follows.length,
      collection_reports: reports.length,
    };
  }

  /**
   * Recompute all three counters for one collection from the rows themselves.
   *
   * Used by erasure, where the deltas are not known in advance, and available
   * to a repair job. Everywhere else the counters move by a delta inside the
   * transaction that moved the rows, which is cheaper and equally exact.
   */
  async recountFromRows(collectionId: string, manager: EntityManager): Promise<void> {
    await manager.query(
      `UPDATE collections SET
         item_count = (SELECT count(*) FROM collection_items WHERE collection_id = $1),
         follower_count = (SELECT count(*) FROM collection_follows WHERE collection_id = $1),
         collaborator_count = (SELECT count(*) FROM collection_collaborators
                                WHERE collection_id = $1 AND status = 'accepted'),
         updated_at = now()
       WHERE id = $1`,
      [collectionId],
    );
  }

  /* -------------------------------------------------------------- internals */

  /**
   * Move one denormalised counter.
   *
   * The column name is not a parameter and never comes from a request — it is
   * one of three literals this file supplies, which is why interpolating it is
   * safe here and would not be if it were reachable from a payload.
   */
  private async bumpCounter(
    collectionId: string,
    column: 'item_count' | 'follower_count' | 'collaborator_count',
    delta: number,
    manager: EntityManager,
  ): Promise<void> {
    await manager.query(
      `UPDATE collections SET ${column} = ${column} + $2, updated_at = now() WHERE id = $1`,
      [collectionId, delta],
    );
  }

  private repository<TEntity extends ObjectLiteral>(
    entity: new () => TEntity,
    manager?: EntityManager,
  ): Repository<TEntity> {
    return (manager ?? this.dataSource.manager).getRepository(entity);
  }
}
