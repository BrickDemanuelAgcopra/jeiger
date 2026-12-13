/**
 * `CollectionsController` below the guards (`COL-1`, feature map §18).
 *
 * `collections.test.ts` covers the service — the default collections, the limit,
 * the collaborator permissions. What only this controller decides:
 *
 * 1. **`shareSlug` is told to the owner and to nobody else.** A collaborator or
 *    a follower can already reach the collection, so handing them the link would
 *    let them re-share something the owner shared with them alone. It is the one
 *    field in `toCollectionResponse` that is conditional, and the only place in
 *    the codebase that decides it.
 * 2. **`viewer()` rather than `@CurrentUser()` on the four `@Public()` reads.**
 *    `@CurrentUser()` throws a 401 when `request.user` is absent, which is the
 *    ordinary case for a logged-out visitor reading a public list.
 * 3. **Optional body fields are omitted, not sent as `undefined`** — on create,
 *    update, addItem, updateItem and report — so a PATCH that sets only the name
 *    cannot blank the description.
 * 4. **`editorial` defaults to `featured` and a null place.** Landing-page
 *    furniture with no parameters has to answer something.
 * 5. **`translate()`'s five reasons**, two of which carry a machine-readable
 *    reason a client renders differently: `limit` as `quota` and `disabled` as
 *    `flag`.
 */

import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import type { Principal } from '../../../src/modules/identity/identity.types.js';

import { CollectionRejectedError } from '../../../src/modules/content/collections/collection.service.js';
import { CollectionsController } from '../../../src/modules/content/collections/collections.controller.js';

/** The operator taking every action below. A `Principal`, because the
 *  assertions read `ACTOR.id` — what `as never` would make unreadable. */
const ACTOR = { id: 'a0000000-0000-4000-8000-00000000000a' } as unknown as Principal;
const ID = { collectionId: 'c1' } as never;

const collectionRow = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'c1',
  ownerId: 'u1',
  kind: 'custom',
  name: 'Want to go',
  description: null,
  visibility: 'private',
  shareSlug: 'slug-abc',
  itemCount: 2,
  followerCount: 0,
  collaboratorCount: 1,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-02T00:00:00.000Z'),
  ...over,
});

const viewOf = (relation: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  collection: collectionRow(over),
  relation,
});

const itemRow = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'i1',
  collectionId: 'c1',
  entityType: 'product',
  entityId: 'p1',
  note: null,
  addedBy: 'u1',
  position: 0,
  createdAt: new Date('2026-01-03T00:00:00.000Z'),
  updatedAt: new Date('2026-01-04T00:00:00.000Z'),
  ...over,
});

const collaboratorRow = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  userId: 'u2',
  status: 'pending',
  invitedBy: 'u1',
  invitedAt: new Date('2026-01-04T00:00:00.000Z'),
  respondedAt: null,
  ...over,
});

// TASK-294: the item reads also ask which option each wish names; none here.
const controllerWith = (service: Record<string, unknown>): CollectionsController =>
  new CollectionsController({ itemVariants: async () => new Map(), ...service } as never);

describe('the share slug', () => {
  it('is told to the owner', async () => {
    const controller = controllerWith({ listMine: async () => [viewOf('owner')] });

    expect((await controller.listMine(ACTOR)).items[0]?.shareSlug).toBe('slug-abc');
  });

  it('is withheld from a collaborator, a follower and a stranger', async () => {
    await Promise.all(
      ['collaborator', 'follower', 'viewer'].map(async (relation) => {
        const controller = controllerWith({ get: async () => viewOf(relation) });

        const response = await controller.get(ID, {} as never);

        expect(response.shareSlug, relation).toBeNull();
        // The rest of the projection is unconditional, so the withholding is
        // visibly about this one field.
        expect(response.relation).toBe(relation);
        expect(response.itemCount).toBe(2);
      }),
    );
  });

  it('is null for an owner who has never minted one', async () => {
    const controller = controllerWith({ get: async () => viewOf('owner', { shareSlug: null }) });

    expect((await controller.get(ID, {} as never)).shareSlug).toBeNull();
  });
});

describe('the public reads', () => {
  it('pass null for an anonymous visitor and the principal for a signed-in one', async () => {
    const viewers: unknown[] = [];
    const controller = controllerWith({
      get: async (_id: unknown, who: unknown) => {
        viewers.push(who);
        return viewOf('viewer');
      },
      items: async (_id: unknown, who: unknown) => {
        viewers.push(who);
        return [itemRow()];
      },
      getByShareSlug: async (_slug: unknown, who: unknown) => {
        viewers.push(who);
        return viewOf('viewer');
      },
    });

    await controller.get(ID, {} as never);
    await controller.get(ID, { user: ACTOR } as never);
    await controller.items(ID, {} as never);
    await controller.getShared({ shareSlug: 'slug-abc' } as never, { user: ACTOR } as never);

    expect(viewers).toEqual([null, ACTOR, null, ACTOR]);
  });

  it('projects an item with its note and position', async () => {
    const controller = controllerWith({
      items: async () => [itemRow({ note: 'the corner table', position: 3 })],
    });

    expect((await controller.items(ID, {} as never)).items[0]).toEqual({
      id: 'i1',
      collectionId: 'c1',
      entityType: 'product',
      entityId: 'p1',
      note: 'the corner table',
      addedBy: 'u1',
      position: 3,
      createdAt: '2026-01-03T00:00:00.000Z',
      updatedAt: '2026-01-04T00:00:00.000Z',
    });
  });

  it('defaults the editorial kind to featured and the place to null', async () => {
    const calls: unknown[][] = [];
    const controller = controllerWith({
      editorial: async (...args: unknown[]) => {
        calls.push(args);
        return [viewOf('viewer')];
      },
    });

    await controller.editorial({} as never);
    await controller.editorial({ kind: 'city', locationId: 'l1' } as never);

    expect(calls[0]).toEqual(['featured', null]);
    expect(calls[1]).toEqual(['city', 'l1']);
  });

  it('projects the membership list down to the two fields the card needs', async () => {
    const controller = controllerWith({
      membershipsFor: async () => [
        { collectionId: 'c1', kind: 'wishlist', secret: 'dropped' },
        { collectionId: 'c2', kind: 'custom', secret: 'dropped' },
      ],
    });

    expect(
      (await controller.saved(ACTOR, { entityType: 'product', entityId: 'p1' } as never)).items,
    ).toEqual([
      { collectionId: 'c1', kind: 'wishlist' },
      { collectionId: 'c2', kind: 'custom' },
    ]);
  });

  it('projects an invitation’s dates, answered or not', async () => {
    const controller = controllerWith({
      pendingInvitations: async () => [
        collaboratorRow(),
        collaboratorRow({
          userId: 'u3',
          status: 'accepted',
          respondedAt: new Date('2026-01-05T00:00:00.000Z'),
        }),
      ],
    });

    const items = (await controller.invitations(ACTOR)).items;

    expect(items[0]).toEqual({
      userId: 'u2',
      status: 'pending',
      invitedBy: 'u1',
      invitedAt: '2026-01-04T00:00:00.000Z',
      respondedAt: null,
    });
    expect(items[1]?.respondedAt).toBe('2026-01-05T00:00:00.000Z');
  });
});

describe('writing', () => {
  it('creates with only the fields the body carried', async () => {
    const calls: unknown[][] = [];
    const controller = controllerWith({
      create: async (...args: unknown[]) => {
        calls.push(args);
        return viewOf('owner');
      },
    });

    await controller.create(ACTOR, { name: 'Lisbon' } as never);
    await controller.create(ACTOR, {
      name: 'Lisbon',
      description: 'for April',
      visibility: 'public',
    } as never);

    expect(calls[0]).toEqual([ACTOR.id, { name: 'Lisbon' }]);
    expect(calls[1]?.[1]).toEqual({
      name: 'Lisbon',
      description: 'for April',
      visibility: 'public',
    });
  });

  it('updates only what was sent, so a rename cannot blank the description', async () => {
    const calls: unknown[][] = [];
    const controller = controllerWith({
      update: async (...args: unknown[]) => {
        calls.push(args);
        return viewOf('owner');
      },
    });

    await controller.update(ACTOR, ID, { name: 'Porto' } as never);
    await controller.update(ACTOR, ID, {
      name: 'Porto',
      description: 'autumn',
      visibility: 'unlisted',
    } as never);

    expect(calls[0]).toEqual(['c1', ACTOR, { name: 'Porto' }]);
    expect(calls[1]?.[2]).toEqual({
      name: 'Porto',
      description: 'autumn',
      visibility: 'unlisted',
    });
  });

  it('sends an explicit null description when the caller asked to clear it', async () => {
    const calls: unknown[][] = [];
    const controller = controllerWith({
      update: async (...args: unknown[]) => {
        calls.push(args);
        return viewOf('owner');
      },
    });

    await controller.update(ACTOR, ID, { description: null } as never);

    expect(calls[0]?.[2]).toEqual({ description: null });
  });

  it('deletes and returns nothing', async () => {
    const calls: unknown[][] = [];
    const controller = controllerWith({
      delete: async (...args: unknown[]) => {
        calls.push(args);
      },
    });

    expect(await controller.remove(ACTOR, ID)).toBeUndefined();
    expect(calls[0]).toEqual(['c1', ACTOR]);
  });

  it('mints and revokes a share link, projecting the owner’s view each time', async () => {
    const controller = controllerWith({
      share: async () => viewOf('owner', { visibility: 'unlisted' }),
      revokeShare: async () => viewOf('owner', { visibility: 'private', shareSlug: null }),
    });

    expect(await controller.share(ACTOR, ID)).toMatchObject({
      visibility: 'unlisted',
      shareSlug: 'slug-abc',
    });
    expect(await controller.revokeShare(ACTOR, ID)).toMatchObject({
      visibility: 'private',
      shareSlug: null,
    });
  });
});

describe('items', () => {
  it('adds with the note omitted when there is none', async () => {
    const calls: unknown[][] = [];
    const controller = controllerWith({
      addItem: async (...args: unknown[]) => {
        calls.push(args);
        return itemRow();
      },
    });

    await controller.addItem(ACTOR, ID, { entityType: 'product', entityId: 'p1' } as never);
    await controller.addItem(ACTOR, ID, {
      entityType: 'business',
      entityId: 'b1',
      note: 'ask for the garden',
    } as never);

    expect(calls[0]?.[2]).toEqual({ entityType: 'product', entityId: 'p1' });
    expect(calls[1]?.[2]).toEqual({
      entityType: 'business',
      entityId: 'b1',
      note: 'ask for the garden',
    });
  });

  it('updates only the fields given, including position zero', async () => {
    const calls: unknown[][] = [];
    const controller = controllerWith({
      updateItem: async (...args: unknown[]) => {
        calls.push(args);
        return itemRow();
      },
    });

    await controller.updateItem(ACTOR, { collectionId: 'c1', itemId: 'i1' } as never, {} as never);
    await controller.updateItem(
      ACTOR,
      { collectionId: 'c1', itemId: 'i1' } as never,
      {
        note: 'moved up',
        position: 0,
      } as never,
    );

    expect(calls[0]).toEqual(['c1', 'i1', ACTOR, {}]);
    expect(calls[1]?.[3]).toEqual({ note: 'moved up', position: 0 });
  });

  it('removes one entry and returns nothing', async () => {
    const calls: unknown[][] = [];
    const controller = controllerWith({
      removeItem: async (...args: unknown[]) => {
        calls.push(args);
      },
    });

    expect(
      await controller.removeItem(ACTOR, { collectionId: 'c1', itemId: 'i1' } as never),
    ).toBeUndefined();
    expect(calls[0]).toEqual(['c1', 'i1', ACTOR]);
  });
});

describe('collaboration, follows and reports', () => {
  it('lists collaborators through the projection', async () => {
    const controller = controllerWith({
      collaborators: async () => [collaboratorRow({ status: 'accepted' })],
    });

    expect((await controller.collaborators(ACTOR, ID)).items[0]?.status).toBe('accepted');
  });

  it('invites by user id and responds with a boolean, both answering nothing', async () => {
    const calls: unknown[][] = [];
    const controller = controllerWith({
      invite: async (...args: unknown[]) => {
        calls.push(args);
      },
      respondToInvite: async (...args: unknown[]) => {
        calls.push(args);
      },
      removeCollaborator: async (...args: unknown[]) => {
        calls.push(args);
      },
    });

    expect(await controller.invite(ACTOR, ID, { userId: 'u2' } as never)).toBeUndefined();
    await controller.respond(ACTOR, ID, { accept: true } as never);
    await controller.respond(ACTOR, ID, { accept: false } as never);
    await controller.removeCollaborator(ACTOR, {
      collectionId: 'c1',
      userId: 'u2',
    } as never);

    expect(calls[0]).toEqual(['c1', ACTOR, 'u2']);
    expect(calls[1]).toEqual(['c1', ACTOR, true]);
    expect(calls[2]).toEqual(['c1', ACTOR, false]);
    // One route for "remove somebody" and "leave", because it is one row.
    expect(calls[3]).toEqual(['c1', ACTOR, 'u2']);
  });

  it('follows and unfollows', async () => {
    const calls: string[] = [];
    const controller = controllerWith({
      follow: async () => {
        calls.push('follow');
      },
      unfollow: async () => {
        calls.push('unfollow');
      },
    });

    await controller.follow(ACTOR, ID);
    await controller.unfollow(ACTOR, ID);

    expect(calls).toEqual(['follow', 'unfollow']);
  });

  it('omits an absent report detail', async () => {
    const calls: unknown[][] = [];
    const controller = controllerWith({
      report: async (...args: unknown[]) => {
        calls.push(args);
      },
    });

    await controller.report(ACTOR, ID, { reason: 'spam' } as never);
    await controller.report(ACTOR, ID, { reason: 'spam', detail: 'link farm' } as never);

    expect(calls[0]?.[2]).toEqual({ reason: 'spam' });
    expect(calls[1]?.[2]).toEqual({ reason: 'spam', detail: 'link farm' });
  });
});

describe('translate()', () => {
  const run = async (error: Error): Promise<unknown> =>
    controllerWith({
      get: async () => {
        throw error;
      },
    }).get(ID, {} as never);

  it('maps not_found to 404 and forbidden to 403', async () => {
    await expect(run(new CollectionRejectedError('not_found', 'gone'))).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(run(new CollectionRejectedError('forbidden', 'not yours'))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('maps a spent limit to a 403 carrying reason `quota`', async () => {
    await expect(
      run(new CollectionRejectedError('limit', 'Twenty collections.')),
    ).rejects.toMatchObject({
      status: 403,
      response: { reason: 'quota', message: 'Twenty collections.' },
    });
  });

  it('maps a switched-off capability to a 403 carrying reason `flag`', async () => {
    // A client renders `flag` as a hidden control and `quota` as an upgrade
    // prompt, which is why these are not the same refusal.
    await expect(
      run(new CollectionRejectedError('disabled', 'Collaboration is off here.')),
    ).rejects.toMatchObject({
      status: 403,
      response: { reason: 'flag', message: 'Collaboration is off here.' },
    });
  });

  it('maps anything else to 400 and rethrows a non-domain error', async () => {
    await expect(run(new CollectionRejectedError('invalid', 'bad'))).rejects.toBeInstanceOf(
      BadRequestException,
    );
    const boom = new TypeError('nope');
    await expect(run(boom)).rejects.toBe(boom);
  });
});
