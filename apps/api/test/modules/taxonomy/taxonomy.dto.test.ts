/**
 * The Nest boundary for `modules/taxonomy`.
 *
 * `geo.dto.test.ts` states the division of labour and this file tests the same
 * half of it: `class-validator` checks the envelope — types, ranges, enums,
 * array bounds — while the cross-field rules live in the zod schemas and are
 * tested in `packages/contracts`. Three things here are load-bearing rather
 * than decoration:
 *
 * 1. **`forbidNonWhitelisted`** — every DTO is closed, so a payload naming
 *    `kind` on an update (the field that would re-file a subtree) is a 400
 *    rather than a silently ignored key.
 * 2. **`@ArrayMaxSize` on `topicIds`** is what bounds the merge-resolution work
 *    `TopicService.assign` does before it checks the configured limit.
 * 3. **The eligibility body accepts only the five keys `TAX-4` names**, so a
 *    rule can never name a capability its hook does not claim.
 */

import { describe, expect, it } from 'vitest';
import { plainToInstance } from 'class-transformer';
import { validateSync, type ValidationError } from 'class-validator';

import {
  AttributeWriteDto,
  CategoryCreateDto,
  CategoryEligibilityBodyDto,
  CategoryUpdateDto,
  ListCategoriesQueryDto,
  TopicAssignDto,
  TopicMergeDto,
} from '../../../src/modules/taxonomy/dto/taxonomy.dto.js';
import {
  CatalogItemCreateDto,
  CatalogItemsQueryDto,
} from '../../../src/modules/taxonomy/dto/catalog.dto.js';

const UUID = '5b000000-0000-4000-8000-00000000000b';

/**
 * Every message an error tree carries.
 *
 * Nested errors are flattened rather than dropped: a `@ValidateNested()` failure
 * carries its messages under `children`, and a helper that only read the top
 * level would report a bad `filterMapping.kind` as valid.
 */
function messagesOf(errors: readonly ValidationError[]): string[] {
  return errors.flatMap((error) => [
    ...Object.values(error.constraints ?? {}),
    ...messagesOf(error.children ?? []),
  ]);
}

/** The global pipe's settings, so a DTO is tested the way it is used. */
function check<T extends object>(cls: new () => T, payload: unknown): string[] {
  const instance = plainToInstance(cls, payload, { enableImplicitConversion: false });

  return messagesOf(
    validateSync(instance, {
      whitelist: true,
      forbidNonWhitelisted: true,
      forbidUnknownValues: true,
    }),
  );
}

describe('categories', () => {
  it('accepts a root and a child', () => {
    expect(check(CategoryCreateDto, { kind: 'business', name: 'Food', slug: 'food' })).toEqual([]);
    expect(check(CategoryCreateDto, { parentId: UUID, name: 'Cafés', slug: 'cafes' })).toEqual([]);
  });

  it('refuses an uncatalogued kind and a non-uuid parent', () => {
    expect(check(CategoryCreateDto, { kind: 'venue', name: 'x', slug: 'x' })).not.toEqual([]);
    expect(check(CategoryCreateDto, { parentId: 'nope', name: 'x', slug: 'x' })).not.toEqual([]);
  });

  it('closes the update DTO against the two fields that would move a subtree', () => {
    // Property 1. `forbidNonWhitelisted` turns "silently ignored" into a 400.
    expect(check(CategoryUpdateDto, { kind: 'product' })).not.toEqual([]);
    expect(check(CategoryUpdateDto, { parentId: UUID })).not.toEqual([]);
    expect(check(CategoryUpdateDto, { name: 'Food & Drink' })).toEqual([]);
  });

  it('caps the synonym list, which P21 expands every query against', () => {
    const synonyms = Array.from({ length: 51 }, (_value, index) => `s${String(index)}`);
    expect(
      check(CategoryCreateDto, { kind: 'business', name: 'x', slug: 'x', synonyms }),
    ).not.toEqual([]);
  });

  it('reads `tree` off a query string, where a boolean arrives as text', () => {
    const query = plainToInstance(ListCategoriesQueryDto, { tree: 'true', kind: 'group' });
    expect(query.tree).toBe(true);
    expect(validateSync(query)).toEqual([]);

    expect(plainToInstance(ListCategoriesQueryDto, { tree: 'false' }).tree).toBe(false);
    // A boolean that is already one is left alone.
    expect(plainToInstance(ListCategoriesQueryDto, { tree: true }).tree).toBe(true);
  });

  it('refuses anything else in that slot rather than guessing what it meant', () => {
    // The transform passes an unrecognised string through, and `@IsBoolean()`
    // is what turns it into a 400 — a coercion that answered `false` for
    // `tree=yes` would silently serve the wrong shape.
    expect(check(ListCategoriesQueryDto, { tree: 'yes' })).not.toEqual([]);
  });
});

describe('topics', () => {
  it('requires a uuid target for a merge', () => {
    expect(check(TopicMergeDto, { targetId: UUID })).toEqual([]);
    expect(check(TopicMergeDto, { targetId: 'nope' })).not.toEqual([]);
  });

  it('bounds how many topic ids one assignment may ask to be resolved', () => {
    // Property 2. The configured limit is checked on the *resolved* set; this
    // is the bound on the work that resolution can be asked to do.
    const topicIds = Array.from({ length: 51 }, () => UUID);
    expect(check(TopicAssignDto, { entityType: 'event', entityId: UUID, topicIds })).not.toEqual(
      [],
    );
    expect(
      check(TopicAssignDto, { entityType: 'event', entityId: UUID, topicIds: [UUID] }),
    ).toEqual([]);
  });

  it('refuses an entity type nothing can carry a topic on', () => {
    expect(
      check(TopicAssignDto, { entityType: 'business', entityId: UUID, topicIds: [] }),
    ).not.toEqual([]);
  });
});

describe('attributes', () => {
  it('refuses an uncatalogued type and a filter kind that is not one', () => {
    expect(check(AttributeWriteDto, { key: 'wifi', label: 'Wi-Fi', type: 'colour' })).not.toEqual(
      [],
    );
    expect(
      check(AttributeWriteDto, {
        key: 'wifi',
        label: 'Wi-Fi',
        type: 'boolean',
        filterMapping: { field: 'attributes.wifi', kind: 'nonsense', control: 'toggle' },
      }),
    ).not.toEqual([]);
  });

  it('accepts a well-formed attribute with a mapping', () => {
    expect(
      check(AttributeWriteDto, {
        key: 'wifi',
        label: 'Wi-Fi',
        type: 'boolean',
        filterMapping: { field: 'attributes.wifi', kind: 'boolean', control: 'toggle' },
      }),
    ).toEqual([]);
  });

  it('refuses a `groupId` on a create, because the path already names the group', () => {
    // A body that could name a different group would be a payload able to
    // contradict its own URL.
    expect(
      check(AttributeWriteDto, { groupId: UUID, key: 'wifi', label: 'Wi-Fi', type: 'boolean' }),
    ).toEqual(['property groupId should not exist']);
  });
});

describe('category eligibility', () => {
  it('accepts only the five capabilities TAX-4 names', () => {
    // Property 3. A category has an opinion about what kind of business it is,
    // not about whether somebody's plan includes unlimited likes.
    for (const featureKey of ['raq', 'reservations', 'portfolio', 'receptionist', 'venue.book']) {
      expect(
        check(CategoryEligibilityBodyDto, { categoryId: UUID, featureKey, enabled: true }),
        featureKey,
      ).toEqual([]);
    }

    expect(
      check(CategoryEligibilityBodyDto, {
        categoryId: UUID,
        featureKey: 'dating.superswipe',
        enabled: true,
      }),
    ).not.toEqual([]);
  });
});

describe('catalog items', () => {
  it('requires a BCP-47 locale', () => {
    expect(
      check(CatalogItemCreateDto, {
        catalog: 'interests',
        key: 'rock_climbing',
        locale: 'en-GB',
        label: 'Rock climbing',
      }),
    ).toEqual([]);
    expect(
      check(CatalogItemCreateDto, {
        catalog: 'interests',
        key: 'rock_climbing',
        locale: 'EN_GB',
        label: 'Rock climbing',
      }),
    ).not.toEqual([]);
  });

  it('refuses an uncatalogued catalogue', () => {
    expect(
      check(CatalogItemCreateDto, {
        catalog: 'hobbies',
        key: 'x',
        locale: 'en',
        label: 'x',
      }),
    ).not.toEqual([]);
  });

  it('lets the consumer route omit the locale, which then falls back', () => {
    expect(check(CatalogItemsQueryDto, {})).toEqual([]);
    expect(check(CatalogItemsQueryDto, { locale: 'pt-BR' })).toEqual([]);
  });
});
