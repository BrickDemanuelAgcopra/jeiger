/**
 * The collection vocabulary and the two rules built on it (`COL-1`, feature
 * map §18).
 *
 * What is worth pinning here rather than in `apps/api`:
 *
 * - **The two defaults are a `kind`.** `COL-2` gifts from "a shared Wishlist",
 *   and it finds that collection by kind rather than by the name the owner may
 *   have changed. A test that lets `DEFAULT_COLLECTION_KINDS` drift from
 *   `COLLECTION_KINDS` would let the Wishlist become unfindable.
 * - **`isShareable` and `isListed` are one rule each.** Three surfaces decide
 *   whether to render a Copy Link button, and the interesting case — `unlisted`
 *   is shareable but not listed — is exactly the one a re-implementation gets
 *   wrong.
 * - **No payload may claim a `kind`.** A create that could say `wishlist` would
 *   produce a second one, and `COL-2` would have two to choose between.
 */

import { describe, expect, it } from 'vitest';

import {
  COLLECTION_EDITORIAL_KINDS,
  COLLECTION_ENTITY_TYPES,
  COLLECTION_INVITE_STATUSES,
  COLLECTION_KINDS,
  COLLECTION_NAME_CEILING,
  COLLECTION_RELATIONS,
  COLLECTION_ROLES,
  COLLECTION_VISIBILITIES,
  CollectionCreateSchema,
  CollectionEditorialSlotCreateSchema,
  CollectionItemAddSchema,
  CollectionUpdateSchema,
  DEFAULT_COLLECTION_KINDS,
  DEFAULT_COLLECTION_NAMES,
  isCollectionEntityType,
  isListed,
  isShareable,
} from '../src/collections.js';

const ID = '22222222-2222-4222-8222-222222222222';

describe('the collection vocabularies', () => {
  it('saves exactly the three entity types the P22 prompt names', () => {
    expect(COLLECTION_ENTITY_TYPES).toEqual(['business', 'product', 'event']);
    expect(isCollectionEntityType('product')).toBe(true);
    expect(isCollectionEntityType('group')).toBe(false);
  });

  it('names the two defaults as kinds, and both are kinds', () => {
    expect(COLLECTION_KINDS).toEqual(['want_to_go', 'wishlist', 'custom']);
    for (const kind of DEFAULT_COLLECTION_KINDS) {
      expect(COLLECTION_KINDS).toContain(kind);
      // Every default has copy to ship with. A kind with no name would create a
      // row on registration whose label was `undefined`.
      expect(DEFAULT_COLLECTION_NAMES[kind].length).toBeGreaterThan(0);
    }
    expect(DEFAULT_COLLECTION_NAMES).toEqual({ want_to_go: 'Want to go', wishlist: 'Wishlist' });
  });

  it('keeps `custom` out of the defaults', () => {
    // The partial unique index is `WHERE kind <> 'custom'`. If `custom` were
    // ever a default kind, a person could hold exactly one custom collection.
    expect(DEFAULT_COLLECTION_KINDS as readonly string[]).not.toContain('custom');
  });

  it('offers three visibilities, two roles, three relations and four invite states', () => {
    expect(COLLECTION_VISIBILITIES).toEqual(['private', 'unlisted', 'public']);
    expect(COLLECTION_ROLES).toEqual(['owner', 'collaborator']);
    expect(COLLECTION_RELATIONS).toEqual(['owner', 'collaborator', 'viewer']);
    expect(COLLECTION_INVITE_STATUSES).toEqual(['pending', 'accepted', 'declined', 'revoked']);
  });

  it('offers feature map §18’s three editorial slots', () => {
    expect(COLLECTION_EDITORIAL_KINDS).toEqual(['featured', 'city', 'explore_weekly']);
  });
});

describe('isShareable / isListed', () => {
  it('separates “anybody with the link” from “appears in a listing”', () => {
    expect(isShareable('private')).toBe(false);
    expect(isShareable('unlisted')).toBe(true);
    expect(isShareable('public')).toBe(true);

    expect(isListed('private')).toBe(false);
    // The interesting case, and the one a re-implementation gets wrong.
    expect(isListed('unlisted')).toBe(false);
    expect(isListed('public')).toBe(true);
  });

  it('never lists something that cannot be shared', () => {
    for (const visibility of COLLECTION_VISIBILITIES) {
      if (isListed(visibility)) expect(isShareable(visibility)).toBe(true);
    }
  });
});

describe('creating and editing a collection', () => {
  it('takes a name alone', () => {
    expect(CollectionCreateSchema.safeParse({ name: 'Weekend in Lisbon' }).success).toBe(true);
  });

  it('refuses a payload that claims a kind', () => {
    // A second Wishlist is one `COL-2` could not choose between.
    expect(
      CollectionCreateSchema.safeParse({ name: 'My wishlist', kind: 'wishlist' }).success,
    ).toBe(false);
    expect(CollectionUpdateSchema.safeParse({ kind: 'custom' }).success).toBe(false);
  });

  it('refuses an empty or over-long name', () => {
    expect(CollectionCreateSchema.safeParse({ name: '   ' }).success).toBe(false);
    expect(
      CollectionCreateSchema.safeParse({ name: 'x'.repeat(COLLECTION_NAME_CEILING + 1) }).success,
    ).toBe(false);
  });

  it('takes an empty update — a no-op is not an error', () => {
    expect(CollectionUpdateSchema.safeParse({}).success).toBe(true);
  });
});

describe('adding an item', () => {
  it('names what is being saved and may carry a note', () => {
    expect(
      CollectionItemAddSchema.safeParse({
        entityType: 'product',
        entityId: ID,
        note: 'Her size is M',
      }).success,
    ).toBe(true);
  });

  it('refuses an entity type collections do not hold', () => {
    expect(CollectionItemAddSchema.safeParse({ entityType: 'group', entityId: ID }).success).toBe(
      false,
    );
  });

  it('refuses an id that is not an id', () => {
    expect(
      CollectionItemAddSchema.safeParse({ entityType: 'business', entityId: 'the-corner-cafe' })
        .success,
    ).toBe(false);
  });
});

describe('an editorial slot', () => {
  it('requires a city for a city collection', () => {
    expect(
      CollectionEditorialSlotCreateSchema.safeParse({
        kind: 'city',
        collectionId: ID,
        reason: 'Best coffee in the city, curated by the editorial team',
      }).success,
    ).toBe(false);

    expect(
      CollectionEditorialSlotCreateSchema.safeParse({
        kind: 'city',
        collectionId: ID,
        locationId: ID,
        reason: 'Best coffee in the city, curated by the editorial team',
      }).success,
    ).toBe(true);
  });

  it('lets a featured or weekly slot be global', () => {
    for (const kind of ['featured', 'explore_weekly'] as const) {
      expect(
        CollectionEditorialSlotCreateSchema.safeParse({
          kind,
          collectionId: ID,
          reason: 'Editors’ pick',
        }).success,
        kind,
      ).toBe(true);
    }
  });

  it('requires a reason — an editorial decision with none is one nobody can review', () => {
    expect(
      CollectionEditorialSlotCreateSchema.safeParse({ kind: 'featured', collectionId: ID }).success,
    ).toBe(false);
  });

  it('refuses a window that ends before it starts', () => {
    expect(
      CollectionEditorialSlotCreateSchema.safeParse({
        kind: 'featured',
        collectionId: ID,
        reason: 'Editors’ pick',
        startsAt: '2026-03-02T00:00:00.000Z',
        endsAt: '2026-03-01T00:00:00.000Z',
      }).success,
    ).toBe(false);
  });

  it('takes an open-ended window', () => {
    expect(
      CollectionEditorialSlotCreateSchema.safeParse({
        kind: 'featured',
        collectionId: ID,
        reason: 'Editors’ pick',
        startsAt: '2026-03-01T00:00:00.000Z',
      }).success,
    ).toBe(true);
  });
});
