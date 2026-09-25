/**
 * The content catalogs — feature map §35's "Prompts, interests, Opening Moves,
 * Question Game, report reasons, snooze/away statuses" (`TAX-2`, `PROF-3`).
 *
 * PDD §4 gives them to the `taxonomy` module in words ("catalogs (prompts,
 * interests, Opening Moves)"), and they are **one table with a discriminator**
 * rather than nine tables. Every one of them is the same shape — an ordered
 * list of localised labels an administrator curates and a client renders — and
 * nine identical schemas would mean nine migrations, nine services and nine
 * consoles for one concept. The discriminator is closed, so a tenth catalogue
 * is a line here and a review, not a string somebody typed into a payload.
 *
 * **They ship empty, and that is deliberate.** No design document enumerates a
 * single prompt, interest, quality or cause; seeding "What's your ideal Sunday?"
 * would be inventing product copy and shipping it as behaviour. The catalogue
 * of *catalogues* is code, the items in them are administrator content — the
 * same split `notification_templates` makes, where the template keys are
 * catalogued and the copy is written through `/admin/notifications/templates`.
 *
 * **Localisation is a column, not a table.** Feature map §35 says "Content CMS
 * + localization", so an item carries a `locale` and a catalogue holds one row
 * per locale per key. `(catalog, key, locale)` is unique; a client asks for its
 * locale and falls back to `notification.default_locale` the way the
 * notification renderer already does.
 */

import { z } from 'zod';
import { IdSchema, IsoDateTimeSchema } from './primitives.js';
import { TaxonomyKeySchema, TaxonomyStatusSchema } from './taxonomy.js';

/**
 * Every curated list JEIGER holds, and what reads it.
 *
 * | Catalogue | Read by | Source |
 * | --- | --- | --- |
 * | `prompts` | `profile_fields.prompts` | feature map §2, §35 |
 * | `photo_prompts` | `profile_fields.photo_prompts` | feature map §2 |
 * | `interests` | `profile_fields.interests`, `favourite_interest` | §2, §3, §35 |
 * | `opening_moves` | `profile_fields.opening_moves` | §2, §35 |
 * | `qualities` | `profile_fields.qualities_admired` | §2, §35 |
 * | `causes` | `profile_fields.causes_communities` | §2, §35 |
 * | `looking_to` | `profile_fields.looking_to` | §2, §35 |
 * | `question_game` | P71's chat extras | §35 |
 * | `snooze_statuses` | P71's Snooze & Away | §35 |
 * | `report_reasons` | P25's Trust & Safety intake, and P22's review/collection reports | §35, §16, §18 |
 * | `review_liked` | `REV-1` review feedback tags | §16 |
 * | `review_went_wrong` | `REV-1` review feedback tags | §16 |
 *
 * `report_reasons` is a stub in the sense the P16 prompt means it: the
 * catalogue exists and is writable, and nothing consumes it until P25 builds
 * the report intake on top. P22 is the first prompt to *write* a reason onto a
 * row (`review_reports.reason`, `collection_reports.reason`), and does so
 * without a foreign key for the same reason `media_reports` does: a constraint
 * against an empty catalogue would refuse every report.
 *
 * **The two review catalogues are feature map §16's "what people liked / went
 * wrong" taxonomy**, and they arrive here rather than as an enum in
 * `reviews.ts` because §16's Super Admin column owns the "feedback taxonomy" —
 * the same split every other catalogue makes. They ship empty: no document
 * names a single category, and seeding "Great music" would be writing product
 * copy and shipping it as behaviour. `REVIEW_FEEDBACK_CATALOGS` in `reviews.ts`
 * is the mapping from a tag's `kind` to the catalogue it must be drawn from.
 */
export const CONTENT_CATALOGS = [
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
  'review_liked',
  'review_went_wrong',
] as const;

export const ContentCatalogSchema = z.enum(CONTENT_CATALOGS);
export type ContentCatalog = z.infer<typeof ContentCatalogSchema>;

export function isContentCatalog(value: string): value is ContentCatalog {
  return (CONTENT_CATALOGS as readonly string[]).includes(value);
}

/**
 * A BCP-47 language tag, as `locale.default_language` already uses.
 *
 * Not imported from `geo.ts`'s `LanguageTagSchema` by accident: that one is the
 * *region's* language and this is the *item's*, and the two are compared rather
 * than shared — a `de` item is served to a viewer in Germany because the tags
 * match, not because one schema covers both.
 */
export const CatalogLocaleSchema = z
  .string()
  .min(2)
  .max(35)
  .regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/u, 'Expected a BCP-47 language tag');

/** The same tag as a pattern, for a `class-validator` `@Matches` at a Nest boundary (P90). */
export const CATALOG_LOCALE_PATTERN = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/u;

/**
 * One `catalog_items` row.
 *
 * `metadata` carries whatever one catalogue needs and the others do not — a
 * snooze status's duration, a report reason's severity, an Opening Move's
 * medium. It is deliberately loose: the alternative is ten optional columns of
 * which nine are null on any given row, and the consuming module (P25 for
 * reasons, P71 for statuses) is the one that knows the shape.
 */
export const CatalogItemSchema = z
  .object({
    id: IdSchema,
    catalog: ContentCatalogSchema,
    key: TaxonomyKeySchema,
    locale: CatalogLocaleSchema,
    label: z.string().trim().min(1).max(500),
    /** Longer copy where a catalogue has any — a report reason's guidance. */
    description: z.string().trim().min(1).max(2000).nullable(),
    position: z.int().min(0),
    status: TaxonomyStatusSchema,
    metadata: z.record(z.string(), z.unknown()),
    updatedBy: IdSchema.nullable(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type CatalogItem = z.infer<typeof CatalogItemSchema>;

export const CatalogItemCreateSchema = z
  .object({
    catalog: ContentCatalogSchema,
    key: TaxonomyKeySchema,
    locale: CatalogLocaleSchema,
    label: z.string().trim().min(1).max(500),
    description: z.string().trim().min(1).max(2000).nullish(),
    position: z.int().min(0).optional(),
    status: TaxonomyStatusSchema.optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();
export type CatalogItemCreate = z.infer<typeof CatalogItemCreateSchema>;

/**
 * What may change afterwards.
 *
 * Not `catalog`, `key` or `locale`: those three are the row's identity, and a
 * profile that stored `interests: ['hiking']` would silently start meaning
 * something else if `hiking` could be renamed into another catalogue. Moving an
 * item is a create and a delete, deliberately.
 */
export const CatalogItemUpdateSchema = z
  .object({
    label: z.string().trim().min(1).max(500).optional(),
    description: z.string().trim().min(1).max(2000).nullish(),
    position: z.int().min(0).optional(),
    status: TaxonomyStatusSchema.optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();
export type CatalogItemUpdate = z.infer<typeof CatalogItemUpdateSchema>;
