/**
 * The content catalogs (feature map §35, `PROF-3`).
 *
 * Two properties are worth asserting and the rest is schema plumbing:
 *
 * 1. **The discriminator is closed**, which is what makes "one table, nine
 *    catalogues" safe rather than a `catalog` column anybody can type into.
 * 2. **`catalog`, `key` and `locale` cannot be edited.** They are the row's
 *    identity, and a stored `interests: ['hiking']` would start meaning
 *    something else if any of the three could move.
 */

import { describe, expect, it } from 'vitest';

import {
  CONTENT_CATALOGS,
  CatalogItemCreateSchema,
  CatalogItemUpdateSchema,
  CatalogLocaleSchema,
  ContentCatalogSchema,
  isContentCatalog,
} from '../src/content-catalogs.js';

describe('the content catalogs', () => {
  it('holds every list feature map §35 names, plus the two §16 asks for, and nothing else', () => {
    expect(CONTENT_CATALOGS).toEqual([
      'prompts',
      'photo_prompts',
      'interests',
      'opening_moves',
      'qualities',
      'causes',
      'looking_to',
      'question_game',
      'snooze_statuses',
      'report_reasons',
      // P22 · `REV-1`. Feature map §16 gives the Super Admin the "feedback
      // taxonomy" for "what people liked / went wrong"; that is a curated,
      // localised, ordered list of labels, which is what this table is.
      'review_liked',
      'review_went_wrong',
    ]);

    expect(ContentCatalogSchema.safeParse('interests').success).toBe(true);
    expect(ContentCatalogSchema.safeParse('hobbies').success).toBe(false);
    expect(isContentCatalog('report_reasons')).toBe(true);
    expect(isContentCatalog('nope')).toBe(false);
  });

  it('takes a BCP-47 tag as the locale', () => {
    for (const tag of ['en', 'en-GB', 'pt-BR', 'zh-Hant-TW']) {
      expect(CatalogLocaleSchema.safeParse(tag).success, tag).toBe(true);
    }
    expect(CatalogLocaleSchema.safeParse('EN_GB').success).toBe(false);
  });

  it('accepts an item with the metadata one catalogue needs and the others do not', () => {
    const parsed = CatalogItemCreateSchema.safeParse({
      catalog: 'snooze_statuses',
      key: 'travelling',
      locale: 'en',
      label: 'Travelling',
      metadata: { durationHours: 72 },
    });

    expect(parsed.success).toBe(true);
  });

  it('refuses a key that is not snake_case, so a URL rename cannot become a value rename', () => {
    expect(
      CatalogItemCreateSchema.safeParse({
        catalog: 'interests',
        key: 'Rock Climbing',
        locale: 'en',
        label: 'Rock climbing',
      }).success,
    ).toBe(false);
  });

  it('will not let an update move an item between catalogues, keys or locales', () => {
    expect(CatalogItemUpdateSchema.safeParse({ catalog: 'causes' }).success).toBe(false);
    expect(CatalogItemUpdateSchema.safeParse({ key: 'other' }).success).toBe(false);
    expect(CatalogItemUpdateSchema.safeParse({ locale: 'de' }).success).toBe(false);
    expect(
      CatalogItemUpdateSchema.safeParse({ label: 'Rock climbing', status: 'disabled' }).success,
    ).toBe(true);
  });
});
