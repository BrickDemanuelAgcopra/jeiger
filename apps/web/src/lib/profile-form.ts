/**
 * `PROF-2`'s dating extension, as a form — generated, never written.
 *
 * Feature map §2 lists fourteen rows of profile attributes and `PROF-3` says
 * every one of them is "catalog-driven from Super Admin: options, visibility,
 * required/optional, region availability, premium/filterable flags". So this
 * app contains no list of dating fields and no idea of what any of them means.
 * `GET /profile-fields` answers with the catalogue, already resolved for the
 * caller's country, and this module turns each row into the one thing the
 * catalogue does not say: **which control renders it**.
 *
 * ## A field with nothing to choose renders as a note, not a control
 *
 * Every seeded field whose options are `inline` ships with an **empty** list,
 * and nothing seeds `catalog_items` either — so on a fresh installation the
 * only answerable fields are the four that need no options (`birthdate`,
 * `occupation`, `height`, and `spotify_artists`, which is filled by connecting
 * Spotify). That is the same empty-by-design arrangement `TAX-3`'s business
 * attributes have, and the same one `business.highlight_keys` has: the column,
 * the editor and the gate are all real, and nothing is selectable until an
 * administrator writes the list.
 *
 * An empty `<select>` would be a control that cannot be used and does not say
 * why, so `kind: 'uncatalogued'` is its own outcome and the form renders a line
 * explaining that the options have not been set up yet. The field is not
 * hidden: `PROF-3` gives the Super Admin the catalogue, and a profile screen
 * that silently omitted the fields they are expected to fill would make the
 * console look broken.
 *
 * ## Requiredness is reported, never enforced here
 *
 * `required` on the wire is already resolved against the caller's country, and
 * the API enforces it in exactly one place — refusing to *clear* an answer
 * while Date Mode is on. A form that refused to submit an unanswered required
 * field would make an empty profile unfillable, which is the reason the API
 * does not do it either.
 *
 * ## The limits come from the row
 *
 * `maxSelections` is a catalogue column (intentions 2, prompts 3, opening moves
 * 3, Spotify 10 — `PROF-2`'s own numbers), so none of them appears in this file.
 * `1` means a single answer and is what separates a radio group from a checkbox
 * list; `null` means the platform states no cap.
 */

import {
  type ProfileField,
  type ProfileFieldOption,
  type ProfileFieldType,
  type ProfileFieldVisibility,
} from '@jeiger/contracts';

/**
 * `GET /profile-fields` — a catalogue row with its region rules already applied.
 *
 * Mirrors `ProfileFieldForCountry` in `apps/api`: every `ProfileField` property
 * with `required` **resolved** for this caller, plus `visible`, which is always
 * `true` because the API omits the fields a country does not get rather than
 * flagging them.
 */
export interface CatalogueField extends ProfileField {
  readonly visible: boolean;
}

/**
 * Which control a field renders as.
 *
 * Derived from `type` and `options.source` together, because neither alone
 * decides it: a `multi_select` with two options is a checkbox list and the same
 * field with two hundred is a listbox, and both are unusable with none.
 */
export type ControlKind =
  | 'date'
  | 'text'
  | 'number'
  /** One of a few — radio group. */
  | 'choice'
  /** One of many — a `<select>`. */
  | 'choice-long'
  /** Several of a few — checkbox list. */
  | 'multi'
  /** Several of many — a listbox with a filter. */
  | 'multi-long'
  /** `prompts`, `photo_prompts`, `opening_moves` — a repeating pair of inputs. */
  | 'composite'
  /** `spotify_artists` — filled by connecting an account, not by typing. */
  | 'external'
  /** Catalogued, but an administrator has not written its options yet. */
  | 'uncatalogued';

/**
 * Above this many options a radio group or checkbox list stops being readable
 * and becomes a listbox.
 *
 * A rendering threshold rather than a product rule — it decides which control
 * shows the same choices, not what the choices are — so it is a constant here
 * rather than a config row. Seven is the point at which a vertical list of
 * radios stops fitting a phone screen beside its label.
 */
const LONG_LIST_THRESHOLD = 7;

/** One field, ready to render. */
export interface FormField {
  readonly field: CatalogueField;
  readonly kind: ControlKind;
  /** The choices, already sorted by `position`. Empty for every other kind. */
  readonly options: readonly ProfileFieldOption[];
  /** Where the choices come from, for the "not catalogued yet" message. */
  readonly catalog: string | null;
  /** `1` renders one answer; anything else renders many. `null` is no cap. */
  readonly maxSelections: number | null;
  /** Resolved for this caller's country by the API. Reported, never enforced. */
  readonly required: boolean;
}

/** One rendered group, in catalogue order. Feature map §2's own rows. */
export interface FormSection {
  readonly section: string;
  readonly fields: readonly FormField[];
}

/**
 * The catalogue as sections of fields.
 *
 * `catalogItems` maps a catalogue name to the items `GET /taxonomy/catalogs/:name`
 * answered with. A name absent from the map — or present and empty — makes its
 * fields `uncatalogued`, which is the fresh-installation case for all five
 * catalogue-backed fields.
 *
 * Disabled fields never arrive (the API drops them), but they are dropped again
 * here so this function is total over whatever it is handed.
 */
export function toSections(
  fields: readonly CatalogueField[],
  catalogItems: Readonly<Record<string, readonly ProfileFieldOption[]>> = {},
): readonly FormSection[] {
  const ordered = fields
    .filter((field) => field.status === 'active' && field.visible)
    .toSorted((left, right) => left.position - right.position || left.key.localeCompare(right.key));

  const sections: FormSection[] = [];
  for (const field of ordered) {
    const built = toFormField(field, catalogItems);
    const existing = sections.find((candidate) => candidate.section === field.section);
    if (existing === undefined) {
      sections.push({ section: field.section, fields: [built] });
    } else {
      (existing.fields as FormField[]).push(built);
    }
  }
  return sections;
}

/** One catalogue row as one control. Pure and total. */
export function toFormField(
  field: CatalogueField,
  catalogItems: Readonly<Record<string, readonly ProfileFieldOption[]>> = {},
): FormField {
  const options = optionsFor(field, catalogItems);
  const catalog = field.options.source === 'catalog' ? field.options.catalog : null;

  return {
    field,
    kind: controlKind(field, options.length),
    options,
    catalog,
    maxSelections: field.maxSelections,
    required: field.required,
  };
}

/** The choices, from wherever this field's options live, sorted by position. */
export function optionsFor(
  field: CatalogueField,
  catalogItems: Readonly<Record<string, readonly ProfileFieldOption[]>> = {},
): readonly ProfileFieldOption[] {
  const source =
    field.options.source === 'inline'
      ? field.options.options
      : field.options.source === 'catalog'
        ? (catalogItems[field.options.catalog] ?? [])
        : [];

  return source.toSorted(
    (left, right) => left.position - right.position || left.label.localeCompare(right.label),
  );
}

/**
 * Which control, given the type and how many choices there turned out to be.
 *
 * The three types that need no options are decided by type alone; the four that
 * do are `uncatalogued` until somebody writes them.
 */
function controlKind(field: CatalogueField, optionCount: number): ControlKind {
  const single = field.maxSelections === 1;

  switch (field.type) {
    case 'date':
      return 'date';
    case 'text':
      return 'text';
    case 'number':
      return 'number';
    case 'external_list':
      // `spotify_artists`. Filled by `POST /me/profile/spotify/connect`, which
      // reads the account's top artists once — there is nothing to type.
      return 'external';
    case 'prompt_answers':
    case 'photo_prompt_answers':
    case 'opening_moves':
      // Each answer is a *pair* — a prompt chosen from a catalogue and the
      // response — so an empty catalogue leaves nothing to choose from even
      // though the response half is free text.
      return optionCount === 0 ? 'uncatalogued' : 'composite';
    case 'single_select':
      if (optionCount === 0) return 'uncatalogued';
      return optionCount > LONG_LIST_THRESHOLD ? 'choice-long' : 'choice';
    case 'multi_select':
      if (optionCount === 0) return 'uncatalogued';
      // A `multi_select` capped at one is still one answer — `favourite_interest`
      // is typed that way — so it renders as a choice, not as a checkbox list
      // that refuses the second tick.
      if (single) return optionCount > LONG_LIST_THRESHOLD ? 'choice-long' : 'choice';
      return optionCount > LONG_LIST_THRESHOLD ? 'multi-long' : 'multi';
    default:
      return exhaustive(field.type);
  }
}

/**
 * A `ProfileFieldType` nobody handled.
 *
 * `never` rather than a fallback, so adding a tenth type to the catalogue is a
 * build error here rather than a field that silently renders as a text box.
 */
function exhaustive(type: never): never {
  throw new Error(`Unhandled profile field type: ${String(type)}`);
}

/**
 * Whether an answer counts as given.
 *
 * The API's rule, restated for the completion meter and the "required and
 * unanswered" marker: every array value is `.min(1)` and every string
 * `.min(1)`, so an empty array, an empty string and `null` all mean unanswered.
 * A `0` does **not** — `height` of zero is nonsense but it is an answer, and
 * treating a falsy number as absent is the bug this function exists to avoid.
 */
export function isAnswered(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === 'string') return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

/**
 * The visibility a first answer will get, for the control that shows it.
 *
 * Omitting `visibility` on a write means "leave it alone", and on a *first*
 * write that is the field's catalogued default — `hidden` for all four
 * sensitive fields, so answering ethnicity does not publish it. The form shows
 * what will happen rather than making the user discover it.
 */
export function initialVisibility(field: CatalogueField): ProfileFieldVisibility {
  return field.visibilityDefault;
}

/** Field types whose answers are a list of objects rather than scalars. */
const COMPOSITE_TYPES: ReadonlySet<ProfileFieldType> = new Set([
  'prompt_answers',
  'photo_prompt_answers',
  'opening_moves',
]);

export function isComposite(type: ProfileFieldType): boolean {
  return COMPOSITE_TYPES.has(type);
}
