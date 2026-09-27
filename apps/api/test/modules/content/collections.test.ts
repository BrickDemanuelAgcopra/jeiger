/**
 * Collections — `COL-1`, and two of TASK-022's four acceptance criteria.
 *
 * **"Default collections created on registration"** is asserted twice, because
 * it is two mechanisms: `CollectionDefaultsService` handles `user.registered`,
 * and `CollectionService.listMine` calls the same idempotent insert so a client
 * that registers and lists in the next breath is not looking at an empty page.
 * The redelivery case is the one that matters — the bus is at-least-once, so
 * the handler *will* run twice.
 *
 * **"Collaborative permissions"** is the table in `CollectionService`'s header,
 * asserted row by row: an owner, a collaborator and a viewer against every
 * operation, plus the two directions of "remove a collaborator" and the refusal
 * that keeps a collaborator from deleting somebody else's list.
 *
 * The rest covers the rules that are easy to get subtly wrong and impossible to
 * see from a green build: that a private collection is a 404 rather than a 403,
 * that revoking a share link mints a new one rather than restoring the old, and
 * that a limit is checked against what is not already saved.
 */

import { beforeEach, describe, expect, it } from 'vitest';

import { CollectionDefaultsService } from '../../../src/modules/content/collections/collection-defaults.service.js';
import {
  CollectionRejectedError,
  CollectionService,
} from '../../../src/modules/content/collections/collection.service.js';
import { ContentSubjectRegistry } from '../../../src/modules/content/subjects/content-subject.registry.js';
import { fakeConfig } from '../business/support/fakes.js';
import {
  COLLABORATOR,
  FakeCollectionEvents,
  FakeCollectionStore,
  FakeNotifications,
  FakeSubject,
  OWNER,
  PRODUCT,
  STRANGER,
  collectionRow,
  fakeDataSource,
  principal,
} from './support/content-fakes.js';

const owner = principal(OWNER);
const collaborator = principal(COLLABORATOR);
const stranger = principal(STRANGER);

function build(configOverrides: Record<string, unknown> = {}) {
  const store = new FakeCollectionStore();
  const registry = new ContentSubjectRegistry();
  const product = new FakeSubject('product');
  registry.register(product);

  const notifications = new FakeNotifications();
  const events = new FakeCollectionEvents();

  const service = new CollectionService(
    fakeDataSource(),
    store as never,
    fakeConfig(configOverrides),
    registry,
    notifications as never,
    events as never,
  );

  return { store, registry, product, notifications, events, service };
}

/** A collection owned by `OWNER`, already in the store. */
function owned(store: FakeCollectionStore, overrides = {}) {
  return store.put(collectionRow({ ownerId: OWNER, ...overrides }));
}

describe('the two default collections', () => {
  it('are created on user.registered', async () => {
    const { service, store } = build();
    const handler = new CollectionDefaultsService(service);

    await handler.onUserRegistered({ subject: { type: 'user', id: OWNER } } as never);

    const kinds = (await store.listOwned(OWNER)).map((row) => row.kind);
    expect(kinds).toEqual(['want_to_go', 'wishlist']);
    expect((await store.findDefault(OWNER, 'wishlist'))?.name).toBe('Wishlist');
    expect((await store.findDefault(OWNER, 'want_to_go'))?.name).toBe('Want to go');
  });

  it('are not duplicated when the event is redelivered', async () => {
    // The whole reason the insert is `ON CONFLICT DO NOTHING` against a partial
    // unique index rather than a SELECT-then-INSERT: ADR-003 makes every
    // consumer at-least-once, so this happens.
    const { service, store } = build();
    const handler = new CollectionDefaultsService(service);
    const envelope = { subject: { type: 'user', id: OWNER } } as never;

    await handler.onUserRegistered(envelope);
    await handler.onUserRegistered(envelope);
    await handler.onUserRegistered(envelope);

    expect(await store.listOwned(OWNER)).toHaveLength(2);
  });

  it('are created on the first read, for an account whose event was lost', async () => {
    // An at-least-once bus is also an at-*eventually* bus. A client that
    // registers and lists in the next breath has to see them.
    const { service, store } = build();

    const views = await service.listMine(OWNER);

    expect(views.map((view) => view.collection.kind)).toEqual(['want_to_go', 'wishlist']);
    expect(views.every((view) => view.relation === 'owner')).toBe(true);
    expect(store.collections.size).toBe(2);
  });

  it('are created at collection.default_visibility', async () => {
    // Private by default: a saved-places list that is public the moment it is
    // created is the surprise the default exists to prevent.
    const { service, store } = build();
    await service.listMine(OWNER);
    expect([...store.collections.values()].map((row) => row.visibility)).toEqual([
      'private',
      'private',
    ]);
  });

  it('cannot be deleted', async () => {
    const { service, store } = build();
    await service.listMine(OWNER);
    const wishlist = await store.findDefault(OWNER, 'wishlist');

    await expect(service.delete(wishlist?.id ?? '', owner)).rejects.toMatchObject({
      reason: 'forbidden',
    });
  });

  it('can be renamed, and are still found by kind afterwards', async () => {
    // `COL-2` gifts from "the Wishlist", and finds it by kind rather than by a
    // name the owner may have changed.
    const { service, store } = build();
    await service.listMine(OWNER);
    const wishlist = await store.findDefault(OWNER, 'wishlist');

    await service.update(wishlist?.id ?? '', owner, { name: 'Things I want' });

    const after = await store.findDefault(OWNER, 'wishlist');
    expect(after?.name).toBe('Things I want');
    expect(after?.kind).toBe('wishlist');
  });
});

describe('collaborative permissions', () => {
  let harness: ReturnType<typeof build>;
  let collection: ReturnType<typeof collectionRow>;

  beforeEach(async () => {
    harness = build();
    collection = owned(harness.store, { visibility: 'public' });
    await harness.store.upsertCollaborator({
      collectionId: collection.id,
      userId: COLLABORATOR,
      invitedBy: OWNER,
    });
    await harness.store.setCollaboratorStatus(collection.id, COLLABORATOR, 'accepted');
  });

  it('names the three relations', async () => {
    expect((await harness.service.get(collection.id, owner)).relation).toBe('owner');
    expect((await harness.service.get(collection.id, collaborator)).relation).toBe('collaborator');
    expect((await harness.service.get(collection.id, stranger)).relation).toBe('viewer');
    // Logged out, on a public collection.
    expect((await harness.service.get(collection.id, null)).relation).toBe('viewer');
  });

  it('lets the owner and the collaborator add items, and refuses a viewer', async () => {
    await expect(
      harness.service.addItem(collection.id, owner, { entityType: 'product', entityId: PRODUCT }),
    ).resolves.toMatchObject({ addedBy: OWNER });

    const second = await harness.service.addItem(collection.id, collaborator, {
      entityType: 'product',
      entityId: '99999999-9999-4999-8999-999999999999',
    });
    expect(second.addedBy).toBe(COLLABORATOR);

    await expect(
      harness.service.addItem(collection.id, stranger, {
        entityType: 'product',
        entityId: PRODUCT,
      }),
    ).rejects.toMatchObject({ reason: 'forbidden' });
  });

  it('lets a collaborator remove an item the owner added', async () => {
    // The point of a collaborative list: a collaborator manages its *contents*.
    const item = await harness.service.addItem(collection.id, owner, {
      entityType: 'product',
      entityId: PRODUCT,
    });

    await harness.service.removeItem(collection.id, item.id, collaborator);
    expect(await harness.store.listItems(collection.id)).toHaveLength(0);
  });

  it('refuses a collaborator the collection itself', async () => {
    // §18 names "invite/remove" and nothing that would let a collaborator hand
    // somebody else's list away.
    await expect(
      harness.service.update(collection.id, collaborator, { name: 'Mine now' }),
    ).rejects.toMatchObject({ reason: 'forbidden' });
    await expect(harness.service.delete(collection.id, collaborator)).rejects.toMatchObject({
      reason: 'forbidden',
    });
    await expect(
      harness.service.invite(collection.id, collaborator, STRANGER),
    ).rejects.toMatchObject({ reason: 'forbidden' });
    await expect(harness.service.share(collection.id, collaborator)).rejects.toMatchObject({
      reason: 'forbidden',
    });
  });

  it('shows the collaborator list to the owner and the collaborator, and not to a viewer', async () => {
    await expect(harness.service.collaborators(collection.id, owner)).resolves.toHaveLength(1);
    await expect(harness.service.collaborators(collection.id, collaborator)).resolves.toHaveLength(
      1,
    );
    await expect(harness.service.collaborators(collection.id, stranger)).rejects.toMatchObject({
      reason: 'forbidden',
    });
  });

  it('lets the owner remove a collaborator, and the collaborator leave', async () => {
    await harness.service.removeCollaborator(collection.id, owner, COLLABORATOR);
    expect(await harness.store.findCollaborator(collection.id, COLLABORATOR)).toBeNull();

    await harness.store.upsertCollaborator({
      collectionId: collection.id,
      userId: COLLABORATOR,
      invitedBy: OWNER,
    });
    await harness.service.removeCollaborator(collection.id, collaborator, COLLABORATOR);
    expect(await harness.store.findCollaborator(collection.id, COLLABORATOR)).toBeNull();
  });

  it('refuses a stranger removing somebody, with a 404 rather than a 403', async () => {
    // A 403 would confirm the collection exists and that this person is on it.
    await expect(
      harness.service.removeCollaborator(collection.id, stranger, COLLABORATOR),
    ).rejects.toMatchObject({ reason: 'not_found' });
  });

  it('counts only accepted collaborators', async () => {
    const pending = owned(harness.store);
    await harness.service.invite(pending.id, owner, STRANGER);
    expect((await harness.store.require(pending.id)).collaboratorCount).toBe(0);

    await harness.service.respondToInvite(pending.id, stranger, true);
    expect((await harness.store.require(pending.id)).collaboratorCount).toBe(1);

    // And declining takes it back down.
    await harness.service.removeCollaborator(pending.id, owner, STRANGER);
    expect((await harness.store.require(pending.id)).collaboratorCount).toBe(0);
  });

  it('lets an invitee see what they are being invited to, before accepting', async () => {
    const hidden = owned(harness.store, { visibility: 'private' });
    await harness.service.invite(hidden.id, owner, STRANGER);

    const view = await harness.service.get(hidden.id, stranger);
    expect(view.relation).toBe('viewer');
    // But not change it.
    await expect(
      harness.service.addItem(hidden.id, stranger, { entityType: 'product', entityId: PRODUCT }),
    ).rejects.toMatchObject({ reason: 'forbidden' });
  });

  it('notifies the invitee, and does not fail the invitation when it cannot', async () => {
    const target = owned(harness.store);
    await harness.service.invite(target.id, owner, STRANGER);

    expect(harness.notifications.triggers).toHaveLength(1);
    expect(harness.notifications.triggers[0]?.templateKey).toBe(
      'reviews_content.collection_invite',
    );
    expect(harness.notifications.triggers[0]?.idempotencyKey).toBe(
      `collection-invite:${target.id}:${STRANGER}`,
    );

    // The row is the invitation; the message is how somebody finds out about it.
    harness.notifications.fail = true;
    const second = owned(harness.store);
    await expect(harness.service.invite(second.id, owner, STRANGER)).resolves.toBeUndefined();
    expect(await harness.store.findCollaborator(second.id, STRANGER)).not.toBeNull();
  });

  it('refuses to invite the owner to their own collection', async () => {
    await expect(harness.service.invite(collection.id, owner, OWNER)).rejects.toMatchObject({
      reason: 'invalid',
    });
  });

  it('refuses an invitation past collection.max_collaborators, and 0 turns it off', async () => {
    const { service, store } = build({ 'collection.max_collaborators': 1 });
    const target = owned(store, { visibility: 'public' });
    await service.invite(target.id, owner, COLLABORATOR);
    await service.respondToInvite(target.id, collaborator, true);

    await expect(service.invite(target.id, owner, STRANGER)).rejects.toMatchObject({
      reason: 'limit',
    });

    const off = build({ 'collection.max_collaborators': 0 });
    const disabled = owned(off.store);
    await expect(off.service.invite(disabled.id, owner, STRANGER)).rejects.toMatchObject({
      reason: 'disabled',
    });
  });

  it('re-inviting somebody who already accepted changes nothing and is not a limit failure', async () => {
    const { service, store } = build({ 'collection.max_collaborators': 1 });
    const target = owned(store, { visibility: 'public' });
    await service.invite(target.id, owner, COLLABORATOR);
    await service.respondToInvite(target.id, collaborator, true);

    await expect(service.invite(target.id, owner, COLLABORATOR)).resolves.toBeUndefined();
    expect((await store.require(target.id)).collaboratorCount).toBe(1);
  });

  it('refuses an answer to an invitation that was never sent', async () => {
    await expect(
      harness.service.respondToInvite(collection.id, stranger, true),
    ).rejects.toMatchObject({ reason: 'not_found' });
  });
});

describe('visibility', () => {
  it('answers a private collection with a 404 to everyone else', async () => {
    const { service, store } = build();
    const collection = owned(store, { visibility: 'private' });

    await expect(service.get(collection.id, stranger)).rejects.toMatchObject({
      reason: 'not_found',
    });
    await expect(service.get(collection.id, null)).rejects.toMatchObject({ reason: 'not_found' });
    // And to its owner it is simply theirs.
    await expect(service.get(collection.id, owner)).resolves.toMatchObject({ relation: 'owner' });
  });

  it('reaches an unlisted collection by its link and not by its id', async () => {
    // Treating an id as equivalent to a link would make the slug decorative.
    const { service, store } = build();
    const collection = owned(store, { visibility: 'unlisted', shareSlug: 'abcdef0123456789' });

    await expect(service.get(collection.id, stranger)).rejects.toMatchObject({
      reason: 'not_found',
    });
    await expect(service.getByShareSlug('abcdef0123456789', stranger)).resolves.toMatchObject({
      relation: 'viewer',
    });
  });

  it('reads what an unlisted collection holds by its link, never by its id (P94d)', async () => {
    // Before P94d the contents were only readable by id, so everybody holding
    // a share link was refused them — a gift registry nobody could gift from.
    const { service, store } = build();
    const collection = owned(store, { visibility: 'unlisted', shareSlug: 'abcdef0123456789' });
    await service.addItem(collection.id, owner, { entityType: 'product', entityId: PRODUCT });

    await expect(service.items(collection.id, stranger)).rejects.toMatchObject({
      reason: 'not_found',
    });
    const read = await Promise.all(
      [stranger, null].map((reader) => service.itemsByShareSlug('abcdef0123456789', reader)),
    );
    expect(read.map((items) => items.map((item) => item.entityId))).toEqual([[PRODUCT], [PRODUCT]]);
    await expect(service.itemsByShareSlug('0000000000000000', stranger)).rejects.toMatchObject({
      reason: 'not_found',
    });
    // A revoked link reads nothing, as the collection itself does.
    await service.revokeShare(collection.id, owner);
    await expect(service.itemsByShareSlug('abcdef0123456789', stranger)).rejects.toMatchObject({
      reason: 'not_found',
    });
  });

  it('mints a link on share, and a *new* one after a revoke', async () => {
    // Restoring the old slug would let somebody who kept the URL back in, which
    // is exactly what revoking is for.
    const { service, store } = build();
    const collection = owned(store, { visibility: 'private' });

    const first = (await service.share(collection.id, owner)).collection;
    expect(first.visibility).toBe('unlisted');
    expect(first.shareSlug).not.toBeNull();

    const revoked = (await service.revokeShare(collection.id, owner)).collection;
    expect(revoked.visibility).toBe('private');
    expect(revoked.shareSlug).toBeNull();
    await expect(service.getByShareSlug(first.shareSlug ?? '', stranger)).rejects.toMatchObject({
      reason: 'not_found',
    });

    const second = (await service.share(collection.id, owner)).collection;
    expect(second.shareSlug).not.toBe(first.shareSlug);
  });

  it('promotes a private collection only as far as unlisted', async () => {
    const { service, store } = build();
    const collection = owned(store, { visibility: 'private' });
    expect((await service.share(collection.id, owner)).collection.visibility).toBe('unlisted');
  });

  it('leaves a public collection public when a link is minted', async () => {
    const { service, store } = build();
    const collection = owned(store, { visibility: 'public', shareSlug: 'aaaaaaaa11111111' });
    expect((await service.share(collection.id, owner)).collection.visibility).toBe('public');
  });

  it('nulls the slug when an edit makes a collection private', async () => {
    const { service, store } = build();
    const collection = owned(store, { visibility: 'public', shareSlug: 'aaaaaaaa11111111' });

    const updated = await service.update(collection.id, owner, { visibility: 'private' });
    expect(updated.collection.shareSlug).toBeNull();
  });

  it('keeps the link when only the name changes', async () => {
    // Renaming a shared list must not invalidate the URL somebody was sent.
    const { service, store } = build();
    const collection = owned(store, { visibility: 'unlisted', shareSlug: 'aaaaaaaa11111111' });

    const updated = await service.update(collection.id, owner, { name: 'Renamed' });
    expect(updated.collection.shareSlug).toBe('aaaaaaaa11111111');
  });

  it('refuses to mint a link where collection.sharing_enabled is off', async () => {
    const { service, store } = build({ 'collection.sharing_enabled': false });
    const collection = owned(store, { visibility: 'private' });

    await expect(service.share(collection.id, owner)).rejects.toMatchObject({
      reason: 'disabled',
    });
  });

  it('creates a collection with no slug where sharing is off, even when asked for public', async () => {
    const { service } = build({ 'collection.sharing_enabled': false });
    const created = await service.create(OWNER, { name: 'Open list', visibility: 'public' });
    expect(created.collection.shareSlug).toBeNull();
  });

  it('tells only the owner the share slug', async () => {
    // A collaborator can already reach the collection; handing them the link
    // would let them re-share something the owner shared with them alone. The
    // rule is in the presenter, so it is asserted through the controller's own
    // test — here we only pin that the service still carries it on the row.
    const { service, store } = build();
    const collection = owned(store, { visibility: 'public', shareSlug: 'aaaaaaaa11111111' });
    expect((await service.get(collection.id, owner)).collection.shareSlug).toBe('aaaaaaaa11111111');
  });
});

describe('items', () => {
  it('refuses an entity the registry says is invisible', async () => {
    const { service, store, product } = build();
    const collection = owned(store);
    product.visible = false;

    await expect(
      service.addItem(collection.id, owner, { entityType: 'product', entityId: PRODUCT }),
    ).rejects.toMatchObject({ reason: 'not_found' });
  });

  it('refuses an entity type nobody has claimed', async () => {
    // `event` has no contributor until P43. The registry fails closed, so this
    // is a 404 rather than a row nothing can render.
    const { service, store } = build();
    const collection = owned(store);

    await expect(
      service.addItem(collection.id, owner, { entityType: 'event', entityId: PRODUCT }),
    ).rejects.toMatchObject({ reason: 'not_found' });
  });

  it('is idempotent: saving twice answers with the existing entry', async () => {
    const { service, store } = build();
    const collection = owned(store);

    const first = await service.addItem(collection.id, owner, {
      entityType: 'product',
      entityId: PRODUCT,
    });
    const second = await service.addItem(collection.id, owner, {
      entityType: 'product',
      entityId: PRODUCT,
    });

    expect(second.id).toBe(first.id);
    expect(await store.countItems(collection.id)).toBe(1);
    expect((await store.require(collection.id)).itemCount).toBe(1);
  });

  it('checks the item limit only against something not already saved', async () => {
    // Re-saving an entry in a full collection is not a refusal — the user's
    // intent is already satisfied.
    const { service, store } = build({ 'collection.max_items': 1 });
    const collection = owned(store);
    await service.addItem(collection.id, owner, { entityType: 'product', entityId: PRODUCT });

    await expect(
      service.addItem(collection.id, owner, { entityType: 'product', entityId: PRODUCT }),
    ).resolves.toBeDefined();

    await expect(
      service.addItem(collection.id, owner, {
        entityType: 'product',
        entityId: '99999999-9999-4999-8999-999999999999',
      }),
    ).rejects.toMatchObject({ reason: 'limit' });
  });

  it('trims a note to nothing and refuses one past the configured length', async () => {
    const { service, store } = build({ 'collection.note_max_length': 5 });
    const collection = owned(store);

    const blank = await service.addItem(collection.id, owner, {
      entityType: 'product',
      entityId: PRODUCT,
      note: '   ',
    });
    expect(blank.note).toBeNull();

    await expect(
      service.addItem(collection.id, owner, {
        entityType: 'product',
        entityId: '99999999-9999-4999-8999-999999999999',
        note: 'far too long',
      }),
    ).rejects.toMatchObject({ reason: 'invalid' });
  });

  it('refuses an item from another collection', async () => {
    const { service, store } = build();
    const mine = owned(store);
    const other = owned(store);
    const item = await service.addItem(other.id, owner, {
      entityType: 'product',
      entityId: PRODUCT,
    });

    await expect(service.removeItem(mine.id, item.id, owner)).rejects.toMatchObject({
      reason: 'not_found',
    });
  });

  it('answers which of my collections already hold an entity', async () => {
    const { service, store } = build();
    await service.listMine(OWNER);
    const wishlist = await store.findDefault(OWNER, 'wishlist');
    await service.addItem(wishlist?.id ?? '', owner, { entityType: 'product', entityId: PRODUCT });

    const memberships = await service.membershipsFor(OWNER, 'product', PRODUCT);
    expect(memberships).toEqual([{ collectionId: wishlist?.id, kind: 'wishlist' }]);
  });
});

describe('creating', () => {
  it('refuses past collection.max_per_user, counting only custom collections', async () => {
    // The two defaults are the platform's and do not count against the limit —
    // otherwise a limit of 2 would leave no room for a collection at all.
    const { service } = build({ 'collection.max_per_user': 1 });
    await service.listMine(OWNER);

    await expect(service.create(OWNER, { name: 'First' })).resolves.toBeDefined();
    await expect(service.create(OWNER, { name: 'Second' })).rejects.toMatchObject({
      reason: 'limit',
    });
  });

  it('refuses a name past collection.name_max_length', async () => {
    const { service } = build({ 'collection.name_max_length': 4 });
    await expect(service.create(OWNER, { name: 'Weekend' })).rejects.toMatchObject({
      reason: 'invalid',
    });
  });

  it('always creates a custom collection', async () => {
    const { service } = build();
    expect((await service.create(OWNER, { name: 'Anything' })).collection.kind).toBe('custom');
  });
});

describe('following', () => {
  it('follows a public collection and refuses everything else', async () => {
    const { service, store } = build();
    const listed = owned(store, { visibility: 'public' });
    const unlisted = owned(store, { visibility: 'unlisted', shareSlug: 'aaaaaaaa11111111' });

    await service.follow(listed.id, stranger);
    expect((await store.require(listed.id)).followerCount).toBe(1);

    await expect(service.follow(unlisted.id, stranger)).rejects.toMatchObject({
      reason: 'not_found',
    });
  });

  it('refuses the owner following their own collection', async () => {
    // A follow is a subscription to somebody else's changes; counting the owner
    // would make every follower count start at one.
    const { service, store } = build();
    const collection = owned(store, { visibility: 'public' });

    await expect(service.follow(collection.id, owner)).rejects.toMatchObject({
      reason: 'invalid',
    });
  });

  it('is idempotent in both directions', async () => {
    const { service, store } = build();
    const collection = owned(store, { visibility: 'public' });

    await service.follow(collection.id, stranger);
    await service.follow(collection.id, stranger);
    expect((await store.require(collection.id)).followerCount).toBe(1);

    await service.unfollow(collection.id, stranger);
    await service.unfollow(collection.id, stranger);
    expect((await store.require(collection.id)).followerCount).toBe(0);
  });

  it('refuses where collection.follow_enabled is off', async () => {
    const { service, store } = build({ 'collection.follow_enabled': false });
    const collection = owned(store, { visibility: 'public' });
    await expect(service.follow(collection.id, stranger)).rejects.toMatchObject({
      reason: 'disabled',
    });
  });
});

describe('reporting', () => {
  it('lets anyone who can see it report it, once', async () => {
    const { service, store } = build();
    const collection = owned(store, { visibility: 'public' });

    await service.report(collection.id, stranger, { reason: 'spam' });
    await service.report(collection.id, stranger, { reason: 'off-topic' });

    expect(store.reports).toHaveLength(1);
    expect(store.reports[0]?.reason).toBe('off-topic');
  });

  it('refuses a report of something the reporter cannot see', async () => {
    const { service, store } = build();
    const collection = owned(store, { visibility: 'private' });
    await expect(service.report(collection.id, stranger, { reason: 'spam' })).rejects.toMatchObject(
      { reason: 'not_found' },
    );
  });
});

describe('the editorial browse', () => {
  it('drops a slot whose collection is no longer public', async () => {
    // An editor pinned something public; a link that 404s to everyone who
    // follows it is worse than an empty section.
    const { service, store } = build();
    const listed = owned(store, { visibility: 'public' });
    const gone = owned(store, { visibility: 'private' });

    for (const [position, collection] of [listed, gone].entries()) {
      store.slots.set(collection.id, {
        id: collection.id,
        kind: 'featured',
        collectionId: collection.id,
        locationId: null,
        position,
        reason: 'Editors’ pick',
        startsAt: null,
        endsAt: null,
        createdBy: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    }

    const views = await service.editorial('featured', null);
    expect(views.map((view) => view.collection.id)).toEqual([listed.id]);
  });

  it('is empty when nothing is pinned', async () => {
    const { service } = build();
    expect(await service.editorial('city', null)).toEqual([]);
  });
});

describe('collection.updated', () => {
  it('is published for every write, naming which part moved', async () => {
    const { service, store, events } = build();
    const collection = await service.create(OWNER, { name: 'Lisbon' });
    const item = await service.addItem(collection.collection.id, owner, {
      entityType: 'product',
      entityId: PRODUCT,
    });
    await service.removeItem(collection.collection.id, item.id, owner);
    await service.delete(collection.collection.id, owner);

    expect(events.published.map((event) => event.change)).toEqual([
      'created',
      'item_added',
      'item_removed',
      'deleted',
    ]);
    expect(new Set(events.published.map((event) => event.actorId))).toEqual(new Set([OWNER]));
    expect(store.collections.size).toBe(0);
  });
});

describe('CollectionRejectedError', () => {
  it('carries a reason the controller maps by, not a message it matches on', () => {
    const error = new CollectionRejectedError('limit', 'That collection is full.');
    expect(error.reason).toBe('limit');
    expect(error.name).toBe('CollectionRejectedError');
  });
});
