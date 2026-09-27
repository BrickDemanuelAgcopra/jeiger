/**
 * The two consumer controllers and the two admin ones (`COL-1`, `REV-1`).
 *
 * Controllers are thin here, so what is worth asserting is the part that is
 * *not* delegation:
 *
 * - **`translate`** maps a domain refusal by its `reason`, not by matching its
 *   message. A limit is a 403 carrying a reason the client can render, not a
 *   400 that reads as a malformed request; and an error it does not recognise
 *   is rethrown untouched, so the filter reports a 500 rather than the mapper
 *   guessing.
 * - **The share slug is answered to the owner alone.** A collaborator can
 *   already reach the collection; handing them the link would let them
 *   re-share something the owner shared with them alone. That rule lives in the
 *   presenter and nowhere else.
 * - **`viewer()`**, which is why the public routes use `@Req()` rather than
 *   `@CurrentUser()`: the latter throws a 401 when `request.user` is absent,
 *   which is exactly the ordinary case for a logged-out reader.
 * - **Route declaration order**, because `POST /reviews/:reviewId/helpful` and
 *   `POST /reviews/:entityType/:entityId` are both two segments and the wrong
 *   order turns a vote into a 400 that looks like a client bug.
 */

import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { describe, expect, it } from 'vitest';
import { CollectionItemSchema } from '@jeiger/contracts';

import {
  CollectionsController,
  toCollectionResponse,
  toItemResponse,
  translate as translateCollection,
} from '../../../src/modules/content/collections/collections.controller.js';
import type { CollectionItemRow } from '../../../src/modules/content/collections/entities/collection-item.entity.js';
import { CollectionRejectedError } from '../../../src/modules/content/collections/collection.service.js';
import {
  ReviewsController,
  translate as translateReview,
} from '../../../src/modules/content/reviews/reviews.controller.js';
import { ReviewRejectedError } from '../../../src/modules/content/reviews/review.service.js';
import { AdminCollectionsController } from '../../../src/modules/content/collections/admin-collections.controller.js';
import { AdminReviewsController } from '../../../src/modules/content/reviews/admin-reviews.controller.js';
import { ADMIN_ONLY_KEY, PERMISSIONS_KEY } from '../../../src/modules/config/rbac/roles.guard.js';
import { collectionRow } from './support/content-fakes.js';

/** Every handler on a controller, with the path and method Nest recorded. */
function routes(controller: new (...args: never[]) => unknown) {
  const prototype = controller.prototype as object;
  return Object.getOwnPropertyNames(prototype)
    .filter((name) => name !== 'constructor')
    .map((name) => {
      const handler = (prototype as Record<string, unknown>)[name];
      return {
        name,
        path: String(Reflect.getMetadata(PATH_METADATA, handler as object) ?? ''),
        method: Number(Reflect.getMetadata(METHOD_METADATA, handler as object) ?? -1),
        permissions: Reflect.getMetadata(PERMISSIONS_KEY, handler as object) as
          string[] | undefined,
      };
    })
    .filter((route) => route.method >= 0);
}

const POST = 1;

describe('translate — collections', () => {
  it('maps every reason to the status the client can act on', async () => {
    const cases = [
      ['not_found', 404],
      ['forbidden', 403],
      // A ceiling answers like every other ceiling in this codebase.
      ['limit', 403],
      ['disabled', 403],
      ['invalid', 400],
    ] as const;

    await Promise.all(
      cases.map(async ([reason, status]) =>
        expect(
          translateCollection(async () => {
            throw new CollectionRejectedError(reason, 'no');
          }),
        ).rejects.toMatchObject({ status }),
      ),
    );
  });

  it('carries a machine-readable reason on the two 403s a client renders differently', async () => {
    // `quota` is an upsell; `flag` is "not available here". A client that had
    // to read the prose would be a client that breaks when the prose changes.
    await expect(
      translateCollection(async () => {
        throw new CollectionRejectedError('limit', 'full');
      }),
    ).rejects.toMatchObject({ response: { reason: 'quota' } });

    await expect(
      translateCollection(async () => {
        throw new CollectionRejectedError('disabled', 'off');
      }),
    ).rejects.toMatchObject({ response: { reason: 'flag' } });
  });

  it('rethrows an error it does not recognise, rather than guessing', async () => {
    const boom = new Error('the database is on fire');
    await expect(
      translateCollection(async () => {
        throw boom;
      }),
    ).rejects.toBe(boom);
  });

  it('passes a success straight through', async () => {
    await expect(translateCollection(async () => 'ok')).resolves.toBe('ok');
  });
});

describe('translate — reviews', () => {
  it('maps every reason, including the 409 two tabs racing produce', async () => {
    const cases = [
      ['not_found', 404],
      ['forbidden', 403],
      ['conflict', 409],
      ['limit', 403],
      ['invalid', 400],
    ] as const;

    await Promise.all(
      cases.map(async ([reason, status]) =>
        expect(
          translateReview(async () => {
            throw new ReviewRejectedError(reason, 'no');
          }),
        ).rejects.toMatchObject({ status }),
      ),
    );
  });

  it('rethrows an error it does not recognise', async () => {
    const boom = new Error('the index is unreachable');
    await expect(
      translateReview(async () => {
        throw boom;
      }),
    ).rejects.toBe(boom);
  });
});

describe('the collection item presenter', () => {
  it('answers exactly the contracts wire shape (P94d)', () => {
    // The response omitted `updatedAt` until P94d, so every phone parse of a
    // collection's items failed — P51's drift, found by the first device run.
    const row = {
      id: '0b7a3f64-1c1e-4f3a-9d2b-2f6f3b8a0c11',
      collectionId: '6f1d2a9e-3b4c-4d5e-8f60-718293a4b5c6',
      entityType: 'product',
      entityId: 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d',
      note: null,
      addedBy: '9a111111-0000-4000-8000-000000000001',
      position: 0,
      createdAt: new Date('2026-09-01T00:00:00.000Z'),
      updatedAt: new Date('2026-09-02T00:00:00.000Z'),
    } as CollectionItemRow;
    const parsed = CollectionItemSchema.safeParse(toItemResponse(row));
    expect(parsed.error?.issues ?? []).toEqual([]);
  });
});

describe('the collection presenter', () => {
  const collection = collectionRow({ visibility: 'public', shareSlug: 'aaaaaaaa11111111' });

  it('tells the owner the share slug', () => {
    expect(toCollectionResponse({ collection, relation: 'owner' }).shareSlug).toBe(
      'aaaaaaaa11111111',
    );
  });

  it('tells nobody else', () => {
    // A collaborator can already reach it; handing them the link would let them
    // re-share something the owner shared with them alone.
    for (const relation of ['collaborator', 'viewer'] as const) {
      expect(toCollectionResponse({ collection, relation }).shareSlug, relation).toBeNull();
    }
  });

  it('answers the relation, so a client renders affordances from it', () => {
    expect(toCollectionResponse({ collection, relation: 'collaborator' }).relation).toBe(
      'collaborator',
    );
  });

  it('serialises the timestamps as ISO strings', () => {
    const response = toCollectionResponse({ collection, relation: 'owner' });
    expect(response.createdAt).toBe(collection.createdAt.toISOString());
    expect(response.updatedAt).toBe(collection.updatedAt.toISOString());
  });
});

describe('route declaration order', () => {
  it('declares every literal-suffixed review route before the entity write', () => {
    // `path-to-regexp` matches in declaration order. Reversed, a vote would be
    // read as a review of an entity whose type is a uuid — a 400 that looks
    // like a client bug and is not one.
    const posts = routes(ReviewsController).filter((route) => route.method === POST);
    const names = posts.map((route) => route.path);

    const write = names.indexOf(':entityType/:entityId');
    expect(write).toBeGreaterThan(-1);
    for (const literal of [':reviewId/helpful', ':reviewId/replies', ':reviewId/reports']) {
      expect(names.indexOf(literal), literal).toBeLessThan(write);
    }
  });

  it('declares the three literal collection routes before the id one', () => {
    const gets = routes(CollectionsController).filter((route) => route.method === 0);
    const names = gets.map((route) => route.path);

    const byId = names.indexOf(':collectionId');
    expect(byId).toBeGreaterThan(-1);
    for (const literal of ['invitations', 'saved', 'editorial', 'shared/:shareSlug']) {
      expect(names.indexOf(literal), literal).toBeLessThan(byId);
    }
  });
});

describe('the admin surface', () => {
  it.each([
    ['AdminCollectionsController', AdminCollectionsController, 'permission.content.moderate'],
    ['AdminReviewsController', AdminReviewsController, 'permission.review.moderate'],
  ])(
    '%s is @AdminOnly() and names a permission on every route',
    (_name, controller, permission) => {
      // `@AdminOnly()` alone is sixteen roles wide, and the Read-only Auditor is
      // derived as every non-mutating internal permission. The shipped-router
      // sweep in `test/admin-routes.e2e.test.ts` asserts the same thing across
      // every controller; this one fails faster and names the file.
      expect(Reflect.getMetadata(ADMIN_ONLY_KEY, controller)).toBe(true);

      const found = routes(controller as never);
      expect(found.length).toBeGreaterThan(0);
      for (const route of found) {
        expect(route.permissions, `${_name}.${route.name}`).toEqual([permission]);
      }
    },
  );
});
