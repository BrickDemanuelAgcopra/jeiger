/**
 * Businesses ▸ Venues ▸ Venue types (TASK-240, PRD TAX-5, q1347): the editor's
 * vocabulary and its form reader, kept out of `'use server'` and `server-only`
 * so the client editor and the unit test import them too.
 *
 * ## A field list is edited as rows of boxes, sent as one JSON field
 *
 * Each list (facility fields, event fields) is React state in the editor, one
 * {@link VenueFieldDraft} per row holding every box **as typed**, posted whole
 * as a hidden JSON field — the P101j line-editor shape. {@link fieldOfDraft}
 * turns a row into the definition the contracts schema judges, leaving out
 * what its type does not use (options on a number, a range on a choice), so a
 * box left filled after the type changed is never a refusal about a box the
 * operator can no longer see.
 *
 * ## Refusals keep the schema's own paths
 *
 * `facilityFields.2.options` is both what `VenueTypeWriteSchema` reports and
 * what the API answers, and the editor draws every error whose path starts
 * `facilityFields.2` under the third row. Nothing is renumbered here.
 */

import {
  fieldErrorsFromZod,
  VENUE_FIELD_TYPES,
  VenueTypePatchSchema,
  VenueTypeWriteSchema,
  type FieldError,
  type VenueFieldDef,
  type VenueFieldOption,
  type VenueFieldType,
  type VenueType,
  type VenueTypePatch,
  type VenueTypeWrite,
} from '@jeiger/contracts';
import { z } from 'zod';

/** The venues console; the list of types is a panel on it. */
export const VENUES_PATH = '/businesses/venues';
export const NEW_VENUE_TYPE_PATH = '/businesses/venues/types/new';

export function venueTypePath(id: string): string {
  return `/businesses/venues/types/${encodeURIComponent(id)}`;
}

/** The two field lists, by the form field (and schema key) that carries each. */
export const VENUE_FIELD_LISTS = ['facilityFields', 'eventFields'] as const;
export type VenueFieldListName = (typeof VENUE_FIELD_LISTS)[number];

export const VENUE_FIELD_TYPE_LABELS: Readonly<Record<VenueFieldType, string>> = {
  boolean: 'Yes / no',
  single_select: 'One choice',
  multi_select: 'Several choices',
  number: 'Whole number',
  text: 'Text',
};

/** `?done=` outcomes a save redirects with, and what the page says for each. */
export const VENUE_TYPE_OUTCOMES = {
  venue_type_created: 'Venue type created.',
  venue_type_saved: 'Venue type saved.',
} as const;
export type VenueTypeOutcome = keyof typeof VENUE_TYPE_OUTCOMES;

export function venueTypeOutcomeOf(value: unknown): VenueTypeOutcome | undefined {
  return typeof value === 'string' && Object.hasOwn(VENUE_TYPE_OUTCOMES, value)
    ? (value as VenueTypeOutcome)
    : undefined;
}

/* ------------------------------------------------------------ field rows */

/** One row of a field-list editor, every box as typed. */
export interface VenueFieldDraft {
  readonly key: string;
  readonly label: string;
  readonly help: string;
  readonly type: VenueFieldType;
  readonly required: boolean;
  /** `key|label`, one option per line (choices only). */
  readonly options: string;
  readonly min: string;
  readonly max: string;
  readonly unit: string;
  readonly maxLength: string;
}

const VenueFieldDraftSchema = z.object({
  key: z.string(),
  label: z.string(),
  help: z.string(),
  type: z.enum(VENUE_FIELD_TYPES),
  required: z.boolean(),
  options: z.string(),
  min: z.string(),
  max: z.string(),
  unit: z.string(),
  maxLength: z.string(),
});

export function emptyFieldDraft(): VenueFieldDraft {
  return {
    key: '',
    label: '',
    help: '',
    type: 'boolean',
    required: false,
    options: '',
    min: '',
    max: '',
    unit: '',
    maxLength: '',
  };
}

/** A stored definition as the boxes that would write it back unchanged. */
export function draftOfField(field: VenueFieldDef): VenueFieldDraft {
  return {
    key: field.key,
    label: field.label,
    help: field.help ?? '',
    type: field.type,
    required: field.required,
    options: optionsText(field.options ?? []),
    min: field.min === undefined ? '' : String(field.min),
    max: field.max === undefined ? '' : String(field.max),
    unit: field.unit ?? '',
    maxLength: field.maxLength === undefined ? '' : String(field.maxLength),
  };
}

/** `key|label` per line. */
export function optionsText(options: readonly VenueFieldOption[]): string {
  return options.map((option) => `${option.key}|${option.label}`).join('\n');
}

/**
 * One option per non-empty line, `key|label`. A line with no `|` is its own
 * key and label, so the schema names a key that is not snake_case rather than
 * this inventing one.
 */
export function optionsOfText(lines: string): { key: string; label: string }[] {
  return lines
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => {
      const bar = line.indexOf('|');
      if (bar === -1) return { key: line, label: line };
      return { key: line.slice(0, bar).trim(), label: line.slice(bar + 1).trim() };
    });
}

/** A whole-number box: empty is absent, digits a number, anything else as typed. */
function wholeNumber(value: string): number | string | undefined {
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  return /^-?\d+$/u.test(trimmed) ? Number(trimmed) : trimmed;
}

function present(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

/** A row as the definition `VenueFieldDefSchema` judges, with only its type's boxes. */
export function fieldOfDraft(draft: VenueFieldDraft): Record<string, unknown> {
  const select = draft.type === 'single_select' || draft.type === 'multi_select';
  const out: Record<string, unknown> = {
    key: draft.key.trim(),
    label: draft.label.trim(),
    type: draft.type,
    required: draft.required,
  };
  const help = present(draft.help);
  if (help !== undefined) out['help'] = help;
  if (select) out['options'] = optionsOfText(draft.options);
  if (draft.type === 'number') {
    const min = wholeNumber(draft.min);
    const max = wholeNumber(draft.max);
    const unit = present(draft.unit);
    if (min !== undefined) out['min'] = min;
    if (max !== undefined) out['max'] = max;
    if (unit !== undefined) out['unit'] = unit;
  }
  if (draft.type === 'text') {
    const maxLength = wholeNumber(draft.maxLength);
    if (maxLength !== undefined) out['maxLength'] = maxLength;
  }
  return out;
}

/** The hidden field's JSON back into rows; anything malformed is `undefined`. */
export function draftsOfJson(value: FormDataEntryValue | null): VenueFieldDraft[] | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const parsed = z.array(VenueFieldDraftSchema).safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/* -------------------------------------------------------------- the form */

export type VenueTypeFormRead<T> =
  | { readonly ok: true; readonly input: T }
  | { readonly ok: false; readonly fieldErrors: readonly FieldError[] };

function text(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  return typeof value === 'string' ? present(value) : undefined;
}

/** Everything but the key, as boxes become values. */
function bodyOf(form: FormData): Record<string, unknown> | FieldError[] {
  const errors: FieldError[] = [];
  const lists: Record<string, unknown> = {};
  for (const list of VENUE_FIELD_LISTS) {
    const drafts = draftsOfJson(form.get(list));
    if (drafts === undefined) {
      errors.push({
        path: list,
        code: 'invalid_json',
        message: 'The field list could not be read.',
      });
    } else {
      lists[list] = drafts.map(fieldOfDraft);
    }
  }
  if (errors.length > 0) return errors;

  const position = wholeNumber(String(form.get('position') ?? ''));
  return {
    kind: text(form, 'kind'),
    name: text(form, 'name') ?? '',
    description: text(form, 'description') ?? null,
    unitNoun: text(form, 'unitNoun') ?? '',
    status: text(form, 'status'),
    ...(position === undefined ? {} : { position }),
    categoryIds: [...new Set(form.getAll('categoryIds').map(String))],
    ...lists,
  };
}

/** `POST /admin/venue-types`. */
export function readVenueTypeCreateForm(form: FormData): VenueTypeFormRead<VenueTypeWrite> {
  const body = bodyOf(form);
  if (Array.isArray(body)) return { ok: false, fieldErrors: body };
  const parsed = VenueTypeWriteSchema.safeParse({ key: text(form, 'key') ?? '', ...body });
  return parsed.success
    ? { ok: true, input: parsed.data }
    : { ok: false, fieldErrors: fieldErrorsFromZod(parsed.error) };
}

/**
 * `PATCH /admin/venue-types/:id`. The key is not sent: answers are stored
 * under field keys and the type is found by its key in searches, so a type's
 * key is fixed once created — a new key is a new type.
 */
export function readVenueTypePatchForm(form: FormData): VenueTypeFormRead<VenueTypePatch> {
  const body = bodyOf(form);
  if (Array.isArray(body)) return { ok: false, fieldErrors: body };
  const parsed = VenueTypePatchSchema.safeParse(body);
  return parsed.success
    ? { ok: true, input: parsed.data }
    : { ok: false, fieldErrors: fieldErrorsFromZod(parsed.error) };
}

/** The errors that belong to one row (`facilityFields.2…`). */
export function rowErrors(
  errors: readonly FieldError[],
  list: VenueFieldListName,
  index: number,
): FieldError[] {
  const prefix = `${list}.${index}`;
  return errors.filter((error) => error.path === prefix || error.path.startsWith(`${prefix}.`));
}

/** What the list counts for each type: its categories and its two field lists. */
export function venueTypeCounts(type: VenueType): {
  readonly categories: number;
  readonly facility: number;
  readonly event: number;
} {
  return {
    categories: type.categoryIds.length,
    facility: type.facilityFields.length,
    event: type.eventFields.length,
  };
}
