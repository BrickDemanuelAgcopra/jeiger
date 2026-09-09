/**
 * `profile_field_values.value_json` — what an answer to a catalogue field looks
 * like, and the one function that decides whether a given answer is legal
 * (`PROF-2`, `PROF-3`, PDD §5.2).
 *
 * P16 built the catalogue; this is the other half. `profile_fields` says a
 * field is a `multi_select` backed by the `interests` catalogue with no cap;
 * this file says what a *value* for such a field is and refuses everything else.
 *
 * Four rules shape it.
 *
 * 1. **One validator, not two.** `apps/web` and `apps/mobile` render the form
 *    and `apps/api` stores the answer, and a form that permits what the server
 *    refuses is a broken save button with no message on it. So the rule is a
 *    pure function here rather than a `class-validator` DTO in `apps/api` —
 *    the same reason `resolveProfileFieldForCountry` lives in
 *    `profile-fields.ts`.
 *
 * 2. **Nothing the field cannot answer for is decided here.** Which option keys
 *    a `catalog`-backed field allows lives in `catalog_items`, and which media
 *    ids a user owns lives in `media` — both in other modules. They arrive as
 *    context, so this file needs no database and no imports beyond the
 *    catalogue it is validating against.
 *
 * 3. **Every limit comes from the row or the caller, never from a constant
 *    here.** `maxSelections` is the catalogue's, the text ceiling is
 *    `profile.field_text_max_length`, and the region rules are the field's.
 *    CLAUDE.md puts product rules in the `config` table, and a cap written into
 *    this file would be the one nobody could change.
 *
 * 4. **An empty answer is a deletion, not a value.** `[]`, `''` and `null` all
 *    mean "I have not answered this", so they are refused here and handled by
 *    the caller as a delete — otherwise a profile would hold rows that are
 *    indistinguishable from absence but count differently in the completion
 *    engine.
 */

import { z } from 'zod';
import type { FieldError } from './errors.js';
import { fieldErrorsFromZod } from './errors.js';
import { IdSchema } from './primitives.js';
import { resolveProfileFieldForCountry, type ProfileField } from './profile-fields.js';

/*
 * ---------------------------------------------------------------------------
 * The nine value shapes
 * ---------------------------------------------------------------------------
 */

/** An ISO calendar date, no time and no zone — a birthdate is not an instant. */
export const ProfileDateValueSchema = z.iso.date();

/** One `{prompt, answer}` pair. `prompt` is a catalogue key, not the question text. */
export const PromptAnswerSchema = z
  .object({
    prompt: z.string().trim().min(1).max(120),
    answer: z.string().trim().min(1).max(500),
  })
  .strict();
export type PromptAnswer = z.infer<typeof PromptAnswerSchema>;

/** A photo prompt: the answer is a media id this module never resolves itself. */
export const PhotoPromptAnswerSchema = z
  .object({
    prompt: z.string().trim().min(1).max(120),
    mediaId: IdSchema,
  })
  .strict();
export type PhotoPromptAnswer = z.infer<typeof PhotoPromptAnswerSchema>;

/**
 * An Opening Move: a prompt and the message it sends (feature map §2).
 *
 * `message` rather than `answer`, because it is not a statement about the user
 * — it is the first thing their match receives, which is why the field is
 * mandatory in `CA` and why the two shapes are not merged.
 */
export const OpeningMoveSchema = z
  .object({
    prompt: z.string().trim().min(1).max(120),
    message: z.string().trim().min(1).max(500),
  })
  .strict();
export type OpeningMove = z.infer<typeof OpeningMoveSchema>;

/**
 * One item of an `external_list` field — today, a Spotify artist.
 *
 * `id` is the third party's, and it is stored so a re-connect can tell "the
 * same artist" from "a different artist with the same name". Nothing here is a
 * credential: see `modules/profile/spotify`.
 */
export const ExternalListItemSchema = z
  .object({
    id: z.string().trim().min(1).max(120),
    name: z.string().trim().min(1).max(200),
    url: z.url().max(2000).optional(),
    imageUrl: z.url().max(2000).optional(),
  })
  .strict();
export type ExternalListItem = z.infer<typeof ExternalListItemSchema>;

/** Every legal `value_json`, as a union of the nine types' shapes. */
export type ProfileFieldValue =
  | string
  | number
  | readonly string[]
  | readonly PromptAnswer[]
  | readonly PhotoPromptAnswer[]
  | readonly OpeningMove[]
  | readonly ExternalListItem[];

/*
 * ---------------------------------------------------------------------------
 * Validation
 * ---------------------------------------------------------------------------
 */

/** What the validator has to be told, because the catalogue cannot say it. */
export interface ProfileFieldValueContext {
  /**
   * ISO-3166-1 alpha-2, as `request.geo` established it.
   *
   * `undefined` is a caller whose country the request could not resolve, and it
   * fails closed exactly as it does on the read side: a field restricted to a
   * set of countries is refused.
   */
  readonly country?: string | undefined;
  /**
   * The legal option keys when `field.options.source === 'catalog'`.
   *
   * Supplied by whoever read `catalog_items`; this file never does. An empty
   * array is a catalogue an administrator has not written yet, and every answer
   * against it is refused — which is correct: there is nothing to choose.
   */
  readonly catalogKeys?: readonly string[] | undefined;
  /**
   * Media ids the answering user may reference (`photo_prompt_answers`).
   *
   * Absent means "not checked here" — the caller is asserting it checked
   * elsewhere. `modules/profile` always supplies it.
   */
  readonly ownedMediaIds?: readonly string[] | undefined;
  /** `profile.field_text_max_length`. Required, so no ceiling is written here. */
  readonly textMaxLength: number;
  /** `profile.field_number_min` / `_max`. The bounds a `number` field accepts. */
  readonly numberMin: number;
  readonly numberMax: number;
}

export type ProfileFieldValueResult =
  | { readonly ok: true; readonly value: ProfileFieldValue }
  | { readonly ok: false; readonly errors: readonly FieldError[] };

/**
 * Codes for the refusals this file makes itself.
 *
 * Distinct from zod's, and enumerated here for the reason `ERROR_CODES` gives:
 * a client branches on the code and only ever renders `message`, so "you may
 * not answer this here" and "that is not one of the options" have to be
 * different strings a form can key off.
 */
export const PROFILE_VALUE_ERROR_CODES = [
  'region_unavailable',
  'field_disabled',
  'too_many',
  'unknown_option',
  'no_options',
  'media_not_owned',
  'duplicate_choice',
] as const;
export type ProfileValueErrorCode = (typeof PROFILE_VALUE_ERROR_CODES)[number];

const fail = (
  path: string,
  code: ProfileValueErrorCode,
  message: string,
): ProfileFieldValueResult => ({
  ok: false,
  errors: [{ path, code, message }],
});

/**
 * Is this a legal answer to this field, for this caller?
 *
 * The order matters and is deliberate: **the field first, the shape second, the
 * contents third**. A field this caller is not offered is refused before its
 * value is even parsed, so an answer to a jurisdictionally-hidden field can
 * never be stored by a client that sent it anyway — which is the whole point of
 * `region_rules_json` being more than a hint to a form.
 */
export function validateProfileFieldValue(
  field: ProfileField,
  value: unknown,
  context: ProfileFieldValueContext,
): ProfileFieldValueResult {
  const path = `fields.${field.key}`;

  // 1. The field. `status: 'disabled'` keeps existing answers readable and
  //    accepts no new ones; a region rule that hides it refuses it outright.
  const resolved = resolveProfileFieldForCountry(field, context.country);
  if (!resolved.visible) {
    return field.status === 'active'
      ? fail(path, 'region_unavailable', 'This field is not available in your region.')
      : fail(path, 'field_disabled', 'This field is no longer offered.');
  }

  // 2. The shape.
  const parsed = shapeOf(field, context).safeParse(value);
  if (!parsed.success) {
    return { ok: false, errors: fieldErrorsFromZod(parsed.error).map(prefixed(path)) };
  }
  const parsedValue = parsed.data as ProfileFieldValue;

  // 3. The contents — the three checks a zod schema alone cannot make, because
  //    each of them reads something the field's own row does not carry.
  //
  //    `maxSelections` is `1` for a single answer and `null` for "no cap the
  //    platform states", so it is only a *list* cap for the multi-valued types.
  //    The `Array.isArray` guard is what keeps it from claiming a `date` may
  //    have at most one of itself. This is where `PROF-2`'s four stated limits
  //    — intentions 2, prompts 3, Opening Moves 3, Spotify 10 — are enforced.
  const cap = field.maxSelections;
  if (Array.isArray(parsedValue) && cap !== null && parsedValue.length > cap) {
    return fail(path, 'too_many', `Choose at most ${cap}.`);
  }

  const options = checkOptions(field, parsedValue, context);
  if (options !== null) return fail(path, options.code, options.message);

  if (checkMedia(field, parsedValue, context)) {
    return fail(path, 'media_not_owned', 'That photo is not in your media library.');
  }

  if (hasDuplicates(field, parsedValue)) {
    return fail(path, 'duplicate_choice', 'The same choice appears twice.');
  }

  return { ok: true, value: parsedValue };
}

/** The zod schema for one field's type. */
function shapeOf(field: ProfileField, context: ProfileFieldValueContext): z.ZodType {
  switch (field.type) {
    case 'date':
      return ProfileDateValueSchema;
    case 'text':
      return z.string().trim().min(1).max(context.textMaxLength);
    case 'number':
      return z.int().min(context.numberMin).max(context.numberMax);
    case 'single_select':
      return z.string().trim().min(1).max(200);
    case 'multi_select':
      return z.array(z.string().trim().min(1).max(200)).min(1);
    case 'prompt_answers':
      return z.array(PromptAnswerSchema).min(1);
    case 'photo_prompt_answers':
      return z.array(PhotoPromptAnswerSchema).min(1);
    case 'opening_moves':
      return z.array(OpeningMoveSchema).min(1);
    case 'external_list':
      return z.array(ExternalListItemSchema).min(1);
  }
}

/**
 * Every chosen key exists in whatever the field's options come from.
 *
 * `source: 'none'` is a date, a number, free text or the Spotify list — fields
 * whose choices are not a list JEIGER holds, so there is nothing to check
 * against and nothing is checked. `inline` and `catalog` both are.
 */
function checkOptions(
  field: ProfileField,
  value: ProfileFieldValue,
  context: ProfileFieldValueContext,
): { code: ProfileValueErrorCode; message: string } | null {
  const allowed = allowedKeys(field, context);
  if (allowed === null) return null;

  const chosen = chosenKeys(field, value);
  if (chosen === null) return null;

  const unknown = chosen.filter((key) => !allowed.has(key));
  if (unknown.length === 0) return null;

  // An empty option set is its own message: on a fresh installation every
  // inline field and every catalogue ships empty (ADR-023), so "not an option"
  // would be true and useless. "There are no options yet" is the actionable
  // half — an administrator has to write them.
  return allowed.size === 0
    ? { code: 'no_options', message: 'This field has no options yet.' }
    : { code: 'unknown_option', message: `Not an option of this field: ${unknown.join(', ')}.` };
}

function allowedKeys(
  field: ProfileField,
  context: ProfileFieldValueContext,
): ReadonlySet<string> | null {
  switch (field.options.source) {
    case 'none':
      return null;
    case 'inline':
      return new Set(field.options.options.map((option) => option.key));
    case 'catalog':
      return new Set(context.catalogKeys ?? []);
  }
}

/** The option keys an answer selects, or `null` for a type that selects none. */
function chosenKeys(field: ProfileField, value: ProfileFieldValue): readonly string[] | null {
  switch (field.type) {
    case 'single_select':
      return [value as string];
    case 'multi_select':
      return value as readonly string[];
    // A prompt is chosen from a catalogue too — `prompts`, `photo_prompts`,
    // `opening_moves` — so the prompt half of each pair is checked and the
    // written half is not.
    case 'prompt_answers':
      return (value as readonly PromptAnswer[]).map((entry) => entry.prompt);
    case 'photo_prompt_answers':
      return (value as readonly PhotoPromptAnswer[]).map((entry) => entry.prompt);
    case 'opening_moves':
      return (value as readonly OpeningMove[]).map((entry) => entry.prompt);
    default:
      return null;
  }
}

/**
 * A photo prompt may only point at media the answering user owns.
 *
 * Without it, an id guessed or copied from someone else's gallery would render
 * on this profile — and the gallery route would not stop it, because the item
 * is being read through a *profile*, not through its own owner's.
 */
function checkMedia(
  field: ProfileField,
  value: ProfileFieldValue,
  context: ProfileFieldValueContext,
): boolean {
  if (field.type !== 'photo_prompt_answers') return false;
  if (context.ownedMediaIds === undefined) return false;

  const owned = new Set(context.ownedMediaIds);
  return (value as readonly PhotoPromptAnswer[]).some((entry) => !owned.has(entry.mediaId));
}

/**
 * The same option, or the same prompt, twice.
 *
 * Refused rather than de-duplicated: silently dropping half of what somebody
 * sent makes a form that appears to accept an edit and does not.
 */
function hasDuplicates(field: ProfileField, value: ProfileFieldValue): boolean {
  const keys = chosenKeys(field, value);
  if (keys === null || keys.length < 2) return false;
  return new Set(keys).size !== keys.length;
}

/** Re-root a zod path under the field, so a client can attach the message. */
function prefixed(path: string): (error: FieldError) => FieldError {
  return (error) => ({
    ...error,
    path: error.path.length === 0 ? path : `${path}.${error.path}`,
  });
}
