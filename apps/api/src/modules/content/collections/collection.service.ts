/**
 * Collections, Wishlist and saves — `COL-1`, feature map §18.
 *
 * ## Who may do what, in one place
 *
 * {@link CollectionService.relationFor} answers `owner | collaborator | viewer`
 * or refuses, and **every** method starts from it. That is deliberate: §18
 * gives a collection four operations with three different audiences, and a
 * codebase where each endpoint re-derives "is this mine" is a codebase where
 * one of them eventually gets it wrong on the private branch.
 *
 * The rungs, and the argument for each:
 *
 * | | owner | collaborator | viewer |
 * |---|---|---|---|
 * | read | ✓ | ✓ | ✓ (public, or unlisted with the link) |
 * | add / annotate / remove **items** | ✓ | ✓ | — |
 * | rename, describe, change visibility, delete | ✓ | — | — |
 * | invite, remove a collaborator, revoke the link | ✓ | — | — |
 * | follow | — | — | ✓ (public only) |
 * | report | ✓ | ✓ | ✓ |
 *
 * A collaborator manages **items** and not the collection, because §18 names
 * "collaborative (invite/remove)" and nothing that would let one hand somebody
 * else's list away. The owner cannot follow their own collection, because a
 * follow is a subscription to somebody else's changes and counting the owner
 * would make every follower count start at one.
 *
 * ## A 404, never a 403, for something you may not see
 *
 * A private collection you were not invited to answers the same as an id that
 * was never real. A 403 would confirm that a collection exists there, which for
 * a list of places somebody plans to go is exactly the thing the visibility
 * column protects.
 *
 * ## The share link
 *
 * `unlisted` is reachable by anybody holding the slug and appears in no
 * listing; `public` is listed and followable. Turning a collection private
 * **nulls the slug**, so revocation is real rather than cosmetic, and sharing
 * again mints a new one — somebody who kept the old URL does not get back in.
 * `collection.sharing_enabled` is the regional switch that refuses to mint one
 * at all.
 *
 * ## Limits fail *closed* in the ordinary sense and no other
 *
 * `collection.max_per_user`, `max_items` and `max_collaborators` are read from
 * `ConfigStore`, which itself refuses to serve a key with no value. A limit
 * that could not be read is a refusal, not an unbounded list.
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import {
  isListed,
  isShareable,
  type CollectionCreate,
  type CollectionEditorialKind,
  type CollectionEntityType,
  type CollectionRelation,
  type CollectionUpdate,
  type CollectionVisibility,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import type { Principal } from '../../identity/identity.types.js';
import { NotificationsService } from '../../notification/notifications.service.js';
import { ContentSubjectRegistry } from '../subjects/content-subject.registry.js';
import { CollectionEvents } from './collection.events.js';
import {
  CollectionNotFoundError,
  CollectionStore,
  type CollectionMembership,
} from './collection.store.js';
import type { CollectionCollaboratorRow } from './entities/collection-membership.entity.js';
import type { CollectionItemRow } from './entities/collection-item.entity.js';
import type { CollectionRow } from './entities/collection.entity.js';

/** A refusal the controller turns into a status code. */
export class CollectionRejectedError extends Error {
  constructor(
    readonly reason: 'not_found' | 'forbidden' | 'limit' | 'invalid' | 'disabled',
    message: string,
  ) {
    super(message);
    this.name = 'CollectionRejectedError';
  }
}

/** A collection plus what the asking principal may do with it. */
export interface CollectionView {
  readonly collection: CollectionRow;
  readonly relation: CollectionRelation;
}

@Injectable()
export class CollectionService {
  private readonly logger = new Logger(CollectionService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: CollectionStore,
    private readonly config: ConfigStore,
    private readonly subjects: ContentSubjectRegistry,
    private readonly notifications: NotificationsService,
    private readonly events: CollectionEvents,
  ) {}

  /* --------------------------------------------------------------- reading */

  /**
   * Every collection an account owns, with the two defaults guaranteed present.
   *
   * `ensureDefaults` runs here as well as on `user.registered`, and the second
   * call is not belt-and-braces for its own sake: the bus is at-least-once and
   * therefore also at-*most*-eventually, so a client that registers and lists
   * its collections in the next breath would otherwise see nothing. The insert
   * is idempotent, so calling it on every read costs one statement that
   * conflicts.
   */
  async listMine(userId: string): Promise<CollectionView[]> {
    await this.ensureDefaults(userId);
    const rows = await this.store.listOwned(userId);
    return rows.map((collection) => ({ collection, relation: 'owner' as const }));
  }

  /** Create the two default collections for an account that has none. */
  async ensureDefaults(userId: string, manager?: EntityManager): Promise<number> {
    const visibility = await this.config.get('collection.default_visibility');
    return this.store.ensureDefaults(userId, visibility, manager);
  }

  /** One collection, or a 404 for anything this principal may not see. */
  async get(collectionId: string, principal: Principal | null): Promise<CollectionView> {
    const collection = await this.load(collectionId);
    const relation = await this.relationFor(collection, principal);
    if (relation === null) throw notFound(collectionId);
    return { collection, relation };
  }

  /**
   * One collection by its share slug — the link somebody was sent.
   *
   * Reaching an `unlisted` collection this way is the whole point of the slug,
   * so the visibility check is "shareable", not "listed". A slug that names a
   * collection which has since been made private finds nothing, because the
   * column was nulled.
   */
  async getByShareSlug(shareSlug: string, principal: Principal | null): Promise<CollectionView> {
    const collection = await this.store.findBySlug(shareSlug);
    if (collection === null || !isShareable(collection.visibility)) {
      throw new CollectionRejectedError('not_found', 'No collection at that link.');
    }
    const relation = (await this.relationFor(collection, principal)) ?? 'viewer';
    return { collection, relation };
  }

  /**
   * TASK-294 · the combination each product entry names ("Navy / M"), by item
   * id, for the lists that show it. Asked only of product entries.
   */
  async itemVariants(
    items: readonly CollectionItemRow[],
  ): Promise<Map<string, { variantId: string; variantLabel: string }>> {
    const ids = items.filter((item) => item.entityType === 'product').map((item) => item.id);
    return this.store.itemVariants(ids);
  }

  async items(collectionId: string, principal: Principal | null): Promise<CollectionItemRow[]> {
    await this.get(collectionId, principal);
    return this.store.listItems(collectionId);
  }

  /**
   * What is saved in a collection reached by its share link (P94d · `COL-2`).
   *
   * `items` asks `get`, which answers by id — and an `unlisted` collection is
   * deliberately unreachable by id, so everybody holding the link was refused
   * its contents (a gift registry nobody could gift from). The slug is the
   * capability here exactly as it is for `getByShareSlug`, and a revoked link
   * finds nothing for the same reason.
   */
  async itemsByShareSlug(
    shareSlug: string,
    principal: Principal | null,
  ): Promise<CollectionItemRow[]> {
    const { collection } = await this.getByShareSlug(shareSlug, principal);
    return this.store.listItems(collection.id);
  }

  /** Who is on a collaborative collection. Owner and collaborators only. */
  async collaborators(
    collectionId: string,
    principal: Principal,
  ): Promise<CollectionCollaboratorRow[]> {
    const { relation } = await this.get(collectionId, principal);
    if (relation === 'viewer') {
      throw new CollectionRejectedError(
        'forbidden',
        'Only the people on this collection can see who is on it.',
      );
    }
    return this.store.listCollaborators(collectionId);
  }

  /**
   * Collaboration invitations waiting for an answer.
   *
   * The invitee's inbox for `COL-1`'s "invite/remove". Only `pending` rows: an
   * accepted one is a collection they already have, and a declined one is not
   * a decision to show them again.
   */
  async pendingInvitations(userId: string): Promise<CollectionCollaboratorRow[]> {
    return this.store.listCollaborations(userId, 'pending');
  }

  /** Which of my collections already hold this — the card's saved state. */
  async membershipsFor(
    userId: string,
    entityType: CollectionEntityType,
    entityId: string,
  ): Promise<CollectionMembership[]> {
    return this.store.membershipsFor(userId, entityType, entityId);
  }

  /**
   * The editorial slots live for a place right now, and the collections they
   * point at (feature map §18 row 3).
   *
   * A slot whose collection has since been made private is **dropped rather
   * than rendered**: an editor pinned something public, and a link that answers
   * 404 to everyone who follows it is worse than an empty section. The slot
   * itself is left alone so the editor can see and fix it in the console.
   */
  async editorial(
    kind: CollectionEditorialKind,
    locationId: string | null,
  ): Promise<CollectionView[]> {
    const slots = await this.store.liveSlots(kind, locationId, new Date());
    if (slots.length === 0) return [];

    const collections = await this.store.collectionsByIds(slots.map((slot) => slot.collectionId));
    const byId = new Map(collections.map((collection) => [collection.id, collection]));

    return slots.flatMap((slot) => {
      const collection = byId.get(slot.collectionId);
      if (collection === undefined || !isListed(collection.visibility)) return [];
      return [{ collection, relation: 'viewer' as const }];
    });
  }

  /* -------------------------------------------------------------- writing */

  async create(userId: string, input: CollectionCreate): Promise<CollectionView> {
    const [limit, defaultVisibility, nameMax, sharingEnabled] = await Promise.all([
      this.config.get('collection.max_per_user'),
      this.config.get('collection.default_visibility'),
      this.config.get('collection.name_max_length'),
      this.config.get('collection.sharing_enabled'),
    ]);

    this.assertName(input.name, nameMax);

    const held = await this.store.countCustom(userId);
    if (held >= limit) {
      throw new CollectionRejectedError(
        'limit',
        `That is every collection this account may hold. The limit is ${limit}.`,
      );
    }

    const visibility = input.visibility ?? defaultVisibility;
    const collection = await this.store.create({
      ownerId: userId,
      kind: 'custom',
      name: input.name,
      description: input.description ?? null,
      visibility,
      shareSlug: this.slugFor(visibility, sharingEnabled),
    });

    await this.events.updated(collection, 'created', userId);
    return { collection, relation: 'owner' };
  }

  /**
   * Rename, describe or change the visibility. Owner only.
   *
   * The visibility transition is where the share slug is minted and nulled, and
   * both directions matter: going private has to remove the link, and coming
   * back out has to mint a *new* one rather than restoring the old.
   */
  async update(
    collectionId: string,
    principal: Principal,
    input: CollectionUpdate,
  ): Promise<CollectionView> {
    const collection = await this.requireOwner(collectionId, principal);

    const [nameMax, sharingEnabled] = await Promise.all([
      this.config.get('collection.name_max_length'),
      this.config.get('collection.sharing_enabled'),
    ]);
    if (input.name !== undefined) this.assertName(input.name, nameMax);

    const visibility = input.visibility ?? collection.visibility;
    const patch = {
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.description === undefined ? {} : { description: input.description ?? null }),
      ...(input.visibility === undefined ? {} : { visibility }),
      // Only touched when the visibility actually moves, so an edit to the name
      // of a shared collection does not invalidate the link somebody sent.
      ...(input.visibility === undefined || input.visibility === collection.visibility
        ? {}
        : { shareSlug: this.slugFor(visibility, sharingEnabled) }),
    };

    const updated = await this.store.update(collectionId, patch);
    await this.events.updated(updated, 'updated', principal.id);
    return { collection: updated, relation: 'owner' };
  }

  /**
   * Mint a fresh share link, or refuse.
   *
   * Separate from `update` because "give me a link" and "make this public" are
   * different intentions: the first promotes a private collection to `unlisted`
   * and no further.
   */
  async share(collectionId: string, principal: Principal): Promise<CollectionView> {
    const collection = await this.requireOwner(collectionId, principal);

    if (!(await this.config.get('collection.sharing_enabled'))) {
      throw new CollectionRejectedError('disabled', 'Sharing collections is switched off here.');
    }

    const visibility: CollectionVisibility =
      collection.visibility === 'private' ? 'unlisted' : collection.visibility;

    const updated = await this.store.update(collectionId, {
      visibility,
      shareSlug: CollectionStore.mintShareSlug(),
    });
    await this.events.updated(updated, 'shared', principal.id);
    return { collection: updated, relation: 'owner' };
  }

  /** Take the link back: private, and the slug gone. */
  async revokeShare(collectionId: string, principal: Principal): Promise<CollectionView> {
    await this.requireOwner(collectionId, principal);
    const updated = await this.store.update(collectionId, {
      visibility: 'private',
      shareSlug: null,
    });
    await this.events.updated(updated, 'unshared', principal.id);
    return { collection: updated, relation: 'owner' };
  }

  /**
   * Delete a collection. Owner only, and never one of the two defaults.
   *
   * A person who deleted their Wishlist would be a person `COL-2` cannot gift
   * to, and the next read would silently make them a new empty one — which
   * looks like the list was lost rather than removed. Emptying it is what they
   * meant, and that is `removeItem`.
   */
  async delete(collectionId: string, principal: Principal): Promise<void> {
    const collection = await this.requireOwner(collectionId, principal);
    if (collection.kind !== 'custom') {
      throw new CollectionRejectedError(
        'forbidden',
        'The default collections cannot be deleted. Remove the items in it instead.',
      );
    }

    await this.store.delete(collectionId);
    await this.events.updated(collection, 'deleted', principal.id);
  }

  /* ----------------------------------------------------------------- items */

  /**
   * Save something. Owner or collaborator.
   *
   * The entity is checked through `ContentSubjectRegistry` **before** the row
   * is written, so a collection cannot become a way to discover that an
   * unpublished product exists at a given id — and an entity type nobody has
   * claimed refuses, which is what makes P43 forgetting to register `event` a
   * 404 rather than an item nothing can render.
   */
  async addItem(
    collectionId: string,
    principal: Principal,
    input: {
      readonly entityType: CollectionEntityType;
      readonly entityId: string;
      readonly note?: string | null;
    },
  ): Promise<CollectionItemRow> {
    const collection = await this.requireContributor(collectionId, principal);

    if (!(await this.subjects.isVisible(input.entityType, input.entityId, principal))) {
      throw new CollectionRejectedError('not_found', 'There is nothing to save at that id.');
    }

    const [maxItems, noteMax] = await Promise.all([
      this.config.get('collection.max_items'),
      this.config.get('collection.note_max_length'),
    ]);
    const note = normaliseNote(input.note, noteMax);

    return this.dataSource.transaction(async (manager) => {
      const held = await this.store.countItems(collectionId, manager);
      const existing = await this.store.findItem(
        collectionId,
        input.entityType,
        input.entityId,
        manager,
      );
      // The ceiling is checked only for something that is not already there, so
      // re-saving an entry in a full collection is not a refusal.
      if (existing === null && held >= maxItems) {
        throw new CollectionRejectedError(
          'limit',
          `That collection is full. The limit is ${maxItems} items.`,
        );
      }

      const created = await this.store.addItem(
        {
          collectionId,
          entityType: input.entityType,
          entityId: input.entityId,
          note,
          addedBy: principal.id,
        },
        manager,
      );
      // `null` means it was already saved. The caller's intent is satisfied, so
      // the existing row is the answer rather than a conflict.
      if (created === null)
        return existing ?? (await this.requireItem(collectionId, input, manager));

      await this.events.updated(collection, 'item_added', principal.id, manager);
      return created;
    });
  }

  /** Annotate or reorder one entry. Owner or collaborator. */
  async updateItem(
    collectionId: string,
    itemId: string,
    principal: Principal,
    patch: { readonly note?: string | null; readonly position?: number },
  ): Promise<CollectionItemRow> {
    const collection = await this.requireContributor(collectionId, principal);
    const noteMax = await this.config.get('collection.note_max_length');

    return this.dataSource.transaction(async (manager) => {
      const item = await this.store.itemById(itemId, manager);
      if (item === null || item.collectionId !== collectionId) {
        throw new CollectionRejectedError('not_found', 'No such item in this collection.');
      }

      await this.store.updateItem(
        itemId,
        {
          ...(patch.note === undefined ? {} : { note: normaliseNote(patch.note, noteMax) }),
          ...(patch.position === undefined ? {} : { position: patch.position }),
        },
        manager,
      );
      await this.events.updated(collection, 'item_updated', principal.id, manager);

      const updated = await this.store.itemById(itemId, manager);
      /* c8 ignore next -- the row was read and updated in this transaction. */
      if (updated === null) throw new CollectionRejectedError('not_found', 'No such item.');
      return updated;
    });
  }

  /** Remove one entry. Owner or collaborator. */
  async removeItem(collectionId: string, itemId: string, principal: Principal): Promise<void> {
    const collection = await this.requireContributor(collectionId, principal);

    await this.dataSource.transaction(async (manager) => {
      const item = await this.store.itemById(itemId, manager);
      if (item === null || item.collectionId !== collectionId) {
        throw new CollectionRejectedError('not_found', 'No such item in this collection.');
      }
      await this.store.removeItem(itemId, manager);
      await this.events.updated(collection, 'item_removed', principal.id, manager);
    });
  }

  /* --------------------------------------------------------- collaboration */

  /**
   * Invite somebody to collaborate. Owner only.
   *
   * The invitee is notified through `reviews_content.collection_invite`, which
   * is enqueued rather than awaited — the notification engine's contract — and
   * a failure to enqueue does **not** fail the invitation: the row is the
   * invitation, and the message is how somebody finds out about it. Losing the
   * message costs a collaborator who has to be told another way; losing the row
   * costs an invitation the owner believes they sent.
   */
  async invite(collectionId: string, principal: Principal, inviteeId: string): Promise<void> {
    const collection = await this.requireOwner(collectionId, principal);

    if (inviteeId === collection.ownerId) {
      throw new CollectionRejectedError('invalid', 'You already own this collection.');
    }

    const max = await this.config.get('collection.max_collaborators');
    if (max === 0) {
      throw new CollectionRejectedError(
        'disabled',
        'Collaborative collections are switched off here.',
      );
    }

    await this.dataSource.transaction(async (manager) => {
      const accepted = await this.store.countAcceptedCollaborators(collectionId, manager);
      const existing = await this.store.findCollaborator(collectionId, inviteeId, manager);
      // A re-invitation of somebody who already accepted changes nothing and
      // must not be refused for a limit their own row is part of.
      if (existing?.status !== 'accepted' && accepted >= max) {
        throw new CollectionRejectedError(
          'limit',
          `That collection already has ${max} collaborators.`,
        );
      }
      if (existing?.status === 'accepted') return;

      await this.store.upsertCollaborator(
        { collectionId, userId: inviteeId, invitedBy: principal.id },
        manager,
      );
    });

    await this.announceInvite(collection, principal, inviteeId);
  }

  /** Accept or decline an invitation. The invitee's own call. */
  async respondToInvite(
    collectionId: string,
    principal: Principal,
    accept: boolean,
  ): Promise<void> {
    const collection = await this.load(collectionId);

    await this.dataSource.transaction(async (manager) => {
      const invite = await this.store.findCollaborator(collectionId, principal.id, manager);
      if (invite === null || invite.status !== 'pending') {
        throw new CollectionRejectedError(
          'not_found',
          'There is no invitation waiting for you here.',
        );
      }
      await this.store.setCollaboratorStatus(
        collectionId,
        principal.id,
        accept ? 'accepted' : 'declined',
        manager,
      );
      if (accept) {
        await this.events.updated(collection, 'collaborator_joined', principal.id, manager);
      }
    });
  }

  /**
   * Remove a collaborator, or leave a collection yourself.
   *
   * One method for both because they are the same row: the owner removing
   * somebody and that person walking away differ only in who is asking, and two
   * endpoints would be two chances to get the authorisation wrong.
   */
  async removeCollaborator(
    collectionId: string,
    principal: Principal,
    userId: string,
  ): Promise<void> {
    const collection = await this.load(collectionId);
    const isOwner = collection.ownerId === principal.id;
    const isSelf = userId === principal.id;

    if (!isOwner && !isSelf) {
      // A 404 rather than a 403, for the reason the header gives: somebody who
      // is not on this collection learns nothing about it.
      throw notFound(collectionId);
    }

    await this.dataSource.transaction(async (manager) => {
      const removed = await this.store.deleteCollaborator(collectionId, userId, manager);
      if (!removed) {
        throw new CollectionRejectedError('not_found', 'That person is not on this collection.');
      }
      await this.events.updated(collection, 'collaborator_removed', principal.id, manager);
    });
  }

  /* --------------------------------------------------------------- follows */

  /** Follow a public collection. */
  async follow(collectionId: string, principal: Principal): Promise<void> {
    if (!(await this.config.get('collection.follow_enabled'))) {
      throw new CollectionRejectedError('disabled', 'Following collections is switched off here.');
    }

    const collection = await this.load(collectionId);
    if (!isListed(collection.visibility)) throw notFound(collectionId);
    if (collection.ownerId === principal.id) {
      throw new CollectionRejectedError('invalid', 'You already own this collection.');
    }

    await this.dataSource.transaction(async (manager) => {
      const created = await this.store.follow(collectionId, principal.id, manager);
      if (created) await this.events.updated(collection, 'follower_added', principal.id, manager);
    });
  }

  async unfollow(collectionId: string, principal: Principal): Promise<void> {
    const collection = await this.load(collectionId);
    await this.dataSource.transaction(async (manager) => {
      const removed = await this.store.unfollow(collectionId, principal.id, manager);
      if (removed) await this.events.updated(collection, 'follower_removed', principal.id, manager);
    });
  }

  /* --------------------------------------------------------------- reports */

  /**
   * Report a collection (feature map §18, "moderation").
   *
   * Anyone who can see it may report it, including a viewer holding an
   * unlisted link — a list you were sent is a list you can object to. P25 owns
   * the case; this is the raw report.
   */
  async report(
    collectionId: string,
    principal: Principal,
    input: { readonly reason: string; readonly detail?: string | null },
  ): Promise<void> {
    await this.get(collectionId, principal);
    await this.store.upsertReport({
      collectionId,
      reporterId: principal.id,
      reason: input.reason,
      detail: input.detail ?? null,
    });
  }

  /* ------------------------------------------------------------- relations */

  /**
   * What this principal is to this collection, or `null` if they may not see it.
   *
   * The one place the visibility rules are written. Order matters: ownership
   * first (an owner sees their own private list), then an accepted
   * collaboration, then the public/unlisted rules for everybody else.
   *
   * An `unlisted` collection is *not* visible to a principal who merely knows
   * its id — only through {@link getByShareSlug}, which is what "reachable by
   * the link" means. Treating an id as equivalent to a link would make the slug
   * decorative.
   */
  async relationFor(
    collection: CollectionRow,
    principal: Principal | null,
  ): Promise<CollectionRelation | null> {
    if (principal !== null) {
      if (collection.ownerId === principal.id) return 'owner';

      const collaborator = await this.store.findCollaborator(collection.id, principal.id);
      if (collaborator?.status === 'accepted') return 'collaborator';
      // A pending invitation is enough to look at what you are being invited to.
      if (collaborator?.status === 'pending') return 'viewer';
    }

    return isListed(collection.visibility) ? 'viewer' : null;
  }

  /* ------------------------------------------------------------- internals */

  private async load(collectionId: string): Promise<CollectionRow> {
    try {
      return await this.store.require(collectionId);
    } catch (error) {
      if (error instanceof CollectionNotFoundError) throw notFound(collectionId);
      /* c8 ignore next -- the store throws nothing else. */
      throw error;
    }
  }

  private async requireOwner(collectionId: string, principal: Principal): Promise<CollectionRow> {
    const collection = await this.load(collectionId);
    const relation = await this.relationFor(collection, principal);
    if (relation === null) throw notFound(collectionId);
    if (relation !== 'owner') {
      throw new CollectionRejectedError('forbidden', 'Only the owner can change this collection.');
    }
    return collection;
  }

  /** Owner or collaborator — the two rungs that may touch items. */
  private async requireContributor(
    collectionId: string,
    principal: Principal,
  ): Promise<CollectionRow> {
    const collection = await this.load(collectionId);
    const relation = await this.relationFor(collection, principal);
    if (relation === null) throw notFound(collectionId);
    if (relation === 'viewer') {
      throw new CollectionRejectedError(
        'forbidden',
        'Only the owner and its collaborators can change what is in this collection.',
      );
    }
    return collection;
  }

  private async requireItem(
    collectionId: string,
    ref: { readonly entityType: CollectionEntityType; readonly entityId: string },
    manager: EntityManager,
  ): Promise<CollectionItemRow> {
    const row = await this.store.findItem(collectionId, ref.entityType, ref.entityId, manager);
    /* c8 ignore next -- the insert conflicted, so the row exists. */
    if (row === null) throw new CollectionRejectedError('not_found', 'No such item.');
    return row;
  }

  private assertName(name: string, max: number): void {
    if (name.length > max) {
      throw new CollectionRejectedError(
        'invalid',
        `A collection name is at most ${max} characters.`,
      );
    }
  }

  /** A slug for a visibility, honouring the regional sharing switch. */
  private slugFor(visibility: CollectionVisibility, sharingEnabled: boolean): string | null {
    if (!sharingEnabled || !isShareable(visibility)) return null;
    return CollectionStore.mintShareSlug();
  }

  /**
   * Tell the invitee. Best-effort, and the header says why.
   */
  private async announceInvite(
    collection: CollectionRow,
    inviter: Principal,
    inviteeId: string,
  ): Promise<void> {
    try {
      await this.notifications.trigger({
        templateKey: 'reviews_content.collection_invite',
        recipients: [{ userId: inviteeId }],
        variables: {
          inviterName: inviter.id,
          collectionName: collection.name,
          collectionUrl: `/collections/${collection.id}`,
        },
        // One invitation per person per collection, however many times a
        // redelivered request or an impatient owner sends it.
        idempotencyKey: `collection-invite:${collection.id}:${inviteeId}`,
      });
    } catch (error) {
      this.logger.warn(
        `could not enqueue the collaboration invitation for ${collection.id}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}

function notFound(collectionId: string): CollectionRejectedError {
  // Deliberately the same message for "never existed" and "not yours".
  return new CollectionRejectedError('not_found', `No collection ${collectionId}.`);
}

/** Trim a note to nothing, or to at most the configured length. */
function normaliseNote(note: string | null | undefined, max: number): string | null {
  if (note === null || note === undefined) return null;
  const trimmed = note.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > max) {
    throw new CollectionRejectedError('invalid', `A note is at most ${max} characters.`);
  }
  return trimmed;
}
