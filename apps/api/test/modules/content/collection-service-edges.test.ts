/**
 * `CollectionService` — the paths `collections.test.ts` leaves: the invitee's
 * inbox, editing an item, a strangers' 404 on a private list, declining an
 * invitation, removing somebody who is not there, the save that loses a race,
 * and an invitation notice that fails without failing the invite.
 */

import { describe, expect, it, vi } from 'vitest';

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

function build() {
  const store = new FakeCollectionStore();
  const registry = new ContentSubjectRegistry();
  registry.register(new FakeSubject('product'));
  const notifications = new FakeNotifications();
  const events = new FakeCollectionEvents();
  const service = new CollectionService(
    fakeDataSource(),
    store as never,
    fakeConfig(),
    registry,
    notifications as never,
    events as never,
  );
  return { store, notifications, events, service };
}

async function reasonOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    if (error instanceof CollectionRejectedError) return error.reason;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('invitations', () => {
  it('lists the invitee’s pending invitations only', async () => {
    const h = build();
    const collection = h.store.put(collectionRow({ ownerId: OWNER, visibility: 'private' }));
    await h.service.invite(collection.id, owner, COLLABORATOR);
    const pending = await h.service.pendingInvitations(COLLABORATOR);
    expect(pending.map((row) => row.collectionId)).toEqual([collection.id]);

    await h.service.respondToInvite(collection.id, collaborator, true);
    expect(await h.service.pendingInvitations(COLLABORATOR)).toEqual([]);
  });

  it('declines without announcing a join', async () => {
    const h = build();
    const collection = h.store.put(collectionRow({ ownerId: OWNER, visibility: 'private' }));
    await h.service.invite(collection.id, owner, COLLABORATOR);
    await h.service.respondToInvite(collection.id, collaborator, false);
    expect(h.events.published.some((e) => e.change === 'collaborator_joined')).toBe(false);
    expect(
      await reasonOf(async () => h.service.respondToInvite(collection.id, collaborator, true)),
    ).toBe('not_found');
  });

  it('keeps the invitation when the notice cannot be sent', async () => {
    const h = build();
    h.notifications.fail = true;
    const collection = h.store.put(collectionRow({ ownerId: OWNER, visibility: 'private' }));
    await h.service.invite(collection.id, owner, COLLABORATOR);
    expect(await h.service.pendingInvitations(COLLABORATOR)).toHaveLength(1);
  });

  it('refuses to remove somebody who is not on the collection', async () => {
    const h = build();
    const collection = h.store.put(collectionRow({ ownerId: OWNER }));
    expect(
      await reasonOf(async () => h.service.removeCollaborator(collection.id, owner, STRANGER)),
    ).toBe('not_found');
  });
});

describe('private lists', () => {
  it('is a 404, not a 403, to a stranger changing or adding to it', async () => {
    const h = build();
    const collection = h.store.put(collectionRow({ ownerId: OWNER, visibility: 'private' }));
    expect(
      await reasonOf(async () => h.service.update(collection.id, stranger, { name: 'x' })),
    ).toBe('not_found');
    expect(
      await reasonOf(async () =>
        h.service.addItem(collection.id, stranger, { entityType: 'product', entityId: PRODUCT }),
      ),
    ).toBe('not_found');
  });

  it('updates the description alone and leaves the share link when visibility is unchanged', async () => {
    const h = build();
    const collection = h.store.put(
      collectionRow({ ownerId: OWNER, visibility: 'public', shareSlug: 'keep' }),
    );
    const view = await h.service.update(collection.id, owner, {
      description: null,
      visibility: 'public',
    });
    expect(view.collection.shareSlug).toBe('keep');
    expect(view.collection.description).toBeNull();
  });
});

describe('items', () => {
  it('annotates and moves an entry', async () => {
    const h = build();
    const collection = h.store.put(collectionRow({ ownerId: OWNER }));
    const item = await h.service.addItem(collection.id, owner, {
      entityType: 'product',
      entityId: PRODUCT,
    });

    const noted = await h.service.updateItem(collection.id, item.id, owner, { note: '  gift  ' });
    expect(noted.note).toBe('gift');
    const moved = await h.service.updateItem(collection.id, item.id, owner, { position: 3 });
    expect(moved.position).toBe(3);
    expect(moved.note).toBe('gift');
    expect(h.events.published.filter((e) => e.change === 'item_updated')).toHaveLength(2);
  });

  it('refuses an entry that is missing or in another collection', async () => {
    const h = build();
    const collection = h.store.put(collectionRow({ ownerId: OWNER }));
    const other = h.store.put(collectionRow({ ownerId: OWNER }));
    const item = await h.service.addItem(other.id, owner, {
      entityType: 'product',
      entityId: PRODUCT,
    });
    expect(
      await reasonOf(async () => h.service.updateItem(collection.id, 'missing', owner, {})),
    ).toBe('not_found');
    expect(
      await reasonOf(async () => h.service.updateItem(collection.id, item.id, owner, {})),
    ).toBe('not_found');
  });

  it('answers the row the winner wrote when a racing save beats this one', async () => {
    const h = build();
    const collection = h.store.put(collectionRow({ ownerId: OWNER }));
    const winner = await h.service.addItem(collection.id, owner, {
      entityType: 'product',
      entityId: PRODUCT,
    });
    // The read before the insert saw nothing; the insert then conflicted.
    const findItem = vi.spyOn(h.store, 'findItem');
    findItem.mockResolvedValueOnce(null);

    const answer = await h.service.addItem(collection.id, owner, {
      entityType: 'product',
      entityId: PRODUCT,
    });

    expect(answer.id).toBe(winner.id);
  });
});
