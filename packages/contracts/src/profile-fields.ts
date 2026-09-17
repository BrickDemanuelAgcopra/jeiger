/**
 * The profile field catalogue (`PROF-3`, PDD §5.2 `profile_fields`).
 *
 * `PROF-3`: "Every field is catalog-driven from Super Admin: options,
 * visibility, required/optional, region availability, premium/filterable
 * flags." So the dating profile is **not** a set of columns. It is thirty rows
 * in `profile_fields`, and P18's `profile_field_values` stores an answer
 * against one of them. Adding "star sign" to the product is an administrator
 * writing a row, not a migration.
 *
 * This file is the *schema* of that table plus its seed, the same arrangement
 * `config-keys.ts` has for `config` and `notification-templates.ts` for
 * `notification_templates`. Four rules keep it honest.
 *
 * 1. **Every field here is named by feature map §2.** Thirty rows across its
 *    structured, lifestyle, orientation, interests, ethnicity, prompts, Spotify
 *    and Opening Moves rows, and nothing else. Display name, bio, home location
 *    and language are `profiles` columns in PDD §5.2, not catalogue rows.
 *
 * 2. **The limits are the requirement, so they are seeded.** `PROF-2` states
 *    four: intentions **2**, prompts **3**, Opening Moves **3**, Spotify **10**.
 *    They are `maxSelections` on their rows and a test asserts all four.
 *
 * 3. **Option *lists* are not seeded, because no document writes one.** There
 *    is no canonical list of genders, drinking habits or ethnicities in the PRD,
 *    the PDD or the feature map, and inventing one would ship a product — and,
 *    for several of these fields, a legal — decision as behaviour. A field's
 *    options are either a content catalogue (`interests`, `prompts`,
 *    `opening_moves`, `qualities`, `causes`, `looking_to`) or an inline list an
 *    administrator writes; both arrive empty. See `ProfileFieldOptionsSchema`.
 *
 * 4. **`premium` and most of `required` are administrator decisions, and they
 *    ship off — except where a document states them.** The precedent is
 *    `entitlements`, which PRD §12 question 33 settles by seeding nothing:
 *    which fields cost money to filter on is a pricing decision, and a
 *    catalogue that guessed would be a price nobody agreed. The exceptions are
 *    what the documents *do* state — `birthdate` is required because age
 *    gating is enforced server-side (CLAUDE.md), `opening_moves` is required
 *    in `CA` because feature map §2 says so, and the nine fields feature map
 *    §15 lists as "advanced/premium" filters (`PREMIUM_FILTER_FIELD_KEYS`, P65)
 *    ship `premium: true` because that row *is* the pricing decision, written
 *    down. An administrator can still change any of them.
 */

import { z } from 'zod';
import { CONTENT_CATALOGS, ContentCatalogSchema, type ContentCatalog } from './content-catalogs.js';
import { CountryCodeSchema, IdSchema, IsoDateTimeSchema } from './primitives.js';
import { TaxonomyKeySchema, TaxonomyStatusSchema } from './taxonomy.js';

/*
 * ---------------------------------------------------------------------------
 * The vocabulary
 * ---------------------------------------------------------------------------
 */

/**
 * How a field's answer is shaped — what P18 validates a value against.
 *
 * Nine types, each with a distinct validation rule, and the set is closed
 * because a tenth would need a tenth branch in the value validator and a tenth
 * control in every client.
 *
 * | Type | Answer | Example |
 * | --- | --- | --- |
 * | `date` | an ISO date | birthdate |
 * | `text` | one short string | occupation |
 * | `number` | one integer, in `unit` | height |
 * | `single_select` | one option key | gender |
 * | `multi_select` | up to `maxSelections` option keys | interests |
 * | `prompt_answers` | up to `maxSelections` `{prompt, answer}` pairs | prompts |
 * | `photo_prompt_answers` | the same, answered with a media id | photo prompts |
 * | `opening_moves` | up to `maxSelections` `{prompt, message}` pairs | Opening Moves |
 * | `external_list` | up to `maxSelections` items from a third party | Spotify artists |
 */
export const PROFILE_FIELD_TYPES = [
  'date',
  'text',
  'number',
  'single_select',
  'multi_select',
  'prompt_answers',
  'photo_prompt_answers',
  'opening_moves',
  'external_list',
] as const;
export const ProfileFieldTypeSchema = z.enum(PROFILE_FIELD_TYPES);
export type ProfileFieldType = z.infer<typeof ProfileFieldTypeSchema>;

/**
 * Who can see an answer, by default (PDD §5.2's `profile_field_values.visibility`).
 *
 * Three values, because `PROF-5` asks for "field-level privacy" and a scale
 * finer than this would be a set of audiences nobody has defined. `hidden`
 * means stored and shown to nobody — which is what a user turning ethnicity off
 * wants, and is different from never having answered.
 */
export const PROFILE_FIELD_VISIBILITIES = ['public', 'matches', 'hidden'] as const;
export const ProfileFieldVisibilitySchema = z.enum(PROFILE_FIELD_VISIBILITIES);
export type ProfileFieldVisibility = z.infer<typeof ProfileFieldVisibilitySchema>;

/**
 * The four fields the platform treats as sensitive (P18 · TASK-018).
 *
 * Feature map §2 singles ethnicity out with "(show/hide) … + regional
 * availability, field privacy" and lists religion and political views among the
 * lifestyle fields; `PROF-2` names orientation. These four are the ones a
 * jurisdiction may constrain the collection of, so they are marked here rather
 * than being a judgement each consumer makes for itself.
 *
 * It is **derived, not stored**: there is no `sensitive` column, and
 * `ProfileField.sensitive` is computed from the key. A column would be an
 * administrator-editable answer to a question that is not an administrator's —
 * and the same list has to be true in `apps/web` and `apps/mobile`, which read
 * this file rather than the table.
 *
 * Three things follow from being on this list, all of them enforced elsewhere
 * in this file or in `modules/profile`:
 *
 * 1. `visibilityDefault` is forced to `hidden` — see `defineField`.
 * 2. `recSignal` is never true. Silently ranking candidates on a protected
 *    characteristic is not something any document asks for.
 * 3. A field the caller's country hides is refused **on write**, not merely
 *    omitted from the form (`resolveProfileFieldForCountry` is the same rule
 *    both sides read).
 */
export const SENSITIVE_PROFILE_FIELD_KEYS = [
  'ethnicity',
  'orientation',
  'religion',
  'political_views',
] as const;

export type SensitiveProfileFieldKey = (typeof SENSITIVE_PROFILE_FIELD_KEYS)[number];

const SENSITIVE_KEYS: ReadonlySet<string> = new Set(SENSITIVE_PROFILE_FIELD_KEYS);

/** Whether a catalogue key is one of the four. Pure, so clients ask it too. */
export function isSensitiveProfileField(key: string): boolean {
  return SENSITIVE_KEYS.has(key);
}

/** One option of an inline-optioned field. */
export const ProfileFieldOptionSchema = z
  .object({
    key: TaxonomyKeySchema,
    label: z.string().trim().min(1).max(200),
    position: z.int().min(0),
  })
  .strict();
export type ProfileFieldOption = z.infer<typeof ProfileFieldOptionSchema>;

/**
 * `profile_fields.options_json` — where a field's choices come from.
 *
 * A discriminated union rather than two nullable columns, so "inline with no
 * options yet" and "backed by a catalogue that happens to be empty" cannot be
 * confused. `none` is the honest answer for a date, a number, free text and the
 * Spotify list, all of which have choices that are not a list JEIGER holds.
 *
 * A `catalog` field points at `catalog_items`; the taxonomy module serves those
 * and this module never reads that table, which is why the reference is a name
 * rather than a join.
 */
export const ProfileFieldOptionsSchema = z.discriminatedUnion('source', [
  z.strictObject({ source: z.literal('none') }),
  z.strictObject({
    source: z.literal('inline'),
    options: z.array(ProfileFieldOptionSchema).max(500),
  }),
  z.strictObject({ source: z.literal('catalog'), catalog: ContentCatalogSchema }),
]);
export type ProfileFieldOptions = z.infer<typeof ProfileFieldOptionsSchema>;

/**
 * `profile_fields.region_rules_json` — `PROF-3`'s "region availability".
 *
 * Three lists, each ISO-3166-1 alpha-2 and each shipping empty, which is why
 * the seed changes nothing outside the one row feature map §2 states a rule
 * for. `hiddenIn` is an exclusion, `visibleOnlyIn` an allow-list, `requiredIn`
 * the Opening Moves rule.
 */
export const ProfileFieldRegionRulesSchema = z
  .object({
    /** Countries the field is not offered in at all. */
    hiddenIn: z.array(CountryCodeSchema).max(250),
    /** When non-empty, the only countries the field is offered in. */
    visibleOnlyIn: z.array(CountryCodeSchema).max(250),
    /** Countries where answering is mandatory — `opening_moves` in `CA`. */
    requiredIn: z.array(CountryCodeSchema).max(250),
  })
  .strict()
  .refine((value) => !value.hiddenIn.some((country) => value.visibleOnlyIn.includes(country)), {
    message: 'A country cannot be both hidden and the only place a field is shown',
    path: ['hiddenIn'],
  });
export type ProfileFieldRegionRules = z.infer<typeof ProfileFieldRegionRulesSchema>;

/** The empty rule set every field but one ships with. */
export const NO_REGION_RULES: ProfileFieldRegionRules = Object.freeze({
  hiddenIn: [],
  visibleOnlyIn: [],
  requiredIn: [],
});

/*
 * ---------------------------------------------------------------------------
 * The row
 * ---------------------------------------------------------------------------
 */

/** One `profile_fields` row, as `/profile-fields` serves it. */
export const ProfileFieldSchema = z
  .object({
    id: IdSchema,
    key: TaxonomyKeySchema,
    type: ProfileFieldTypeSchema,
    label: z.string().trim().min(1).max(200),
    /** The group a client renders the field under — feature map §2's own rows. */
    section: z.string().trim().min(1).max(60),
    required: z.boolean(),
    filterable: z.boolean(),
    premium: z.boolean(),
    /** Whether the answer feeds recommendations (PDD §5.2 `rec_signal`). */
    recSignal: z.boolean(),
    /**
     * Derived from the key, never stored — see `SENSITIVE_PROFILE_FIELD_KEYS`.
     *
     * On the wire so a client can render the show/hide affordance feature map
     * §2 asks for without carrying its own copy of the list.
     */
    sensitive: z.boolean(),
    visibilityDefault: ProfileFieldVisibilitySchema,
    /** `1` for a single answer, `null` for "no cap the platform states". */
    maxSelections: z.int().positive().nullable(),
    /** Only meaningful for `number`: `cm`, `kg`. */
    unit: z.string().trim().min(1).max(20).nullable(),
    options: ProfileFieldOptionsSchema,
    regionRules: ProfileFieldRegionRulesSchema,
    position: z.int().min(0),
    status: TaxonomyStatusSchema,
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type ProfileField = z.infer<typeof ProfileFieldSchema>;

/**
 * What an administrator may change.
 *
 * Not `key` and not `type`. A stored `profile_field_values.value_json` is
 * shaped by the field's type, so changing the type would reinterpret every
 * answer already given — and changing the key would orphan them. Both are a
 * delete and a create, which is a decision somebody makes on purpose.
 */
export const ProfileFieldUpdateSchema = z
  .object({
    label: z.string().trim().min(1).max(200).optional(),
    section: z.string().trim().min(1).max(60).optional(),
    required: z.boolean().optional(),
    filterable: z.boolean().optional(),
    premium: z.boolean().optional(),
    recSignal: z.boolean().optional(),
    visibilityDefault: ProfileFieldVisibilitySchema.optional(),
    maxSelections: z.int().positive().nullish(),
    unit: z.string().trim().min(1).max(20).nullish(),
    options: ProfileFieldOptionsSchema.optional(),
    regionRules: ProfileFieldRegionRulesSchema.optional(),
    position: z.int().min(0).optional(),
    status: TaxonomyStatusSchema.optional(),
  })
  .strict();
export type ProfileFieldUpdate = z.infer<typeof ProfileFieldUpdateSchema>;

/*
 * ---------------------------------------------------------------------------
 * Region resolution
 * ---------------------------------------------------------------------------
 */

/** Whether this caller is offered the field, and whether they must answer it. */
export interface ResolvedProfileField {
  readonly visible: boolean;
  readonly required: boolean;
}

/**
 * Apply a field's region rules to one country.
 *
 * Both unknowns fail **closed**, in the direction that keeps the rule true:
 *
 * - **Visibility.** A field restricted to a set of countries is hidden from a
 *   caller whose country the request could not establish. `PROF-3` calls these
 *   "region availability" rules and several of the fields they will be written
 *   for — ethnicity above all — are ones a jurisdiction may forbid collecting.
 *   Showing the form because geolocation was briefly unavailable is the failure
 *   that cannot be undone once the answer is stored.
 *
 * - **Requiredness.** A field with any `requiredIn` entry is required of a
 *   caller with no country, because feature map §2 describes the Opening Moves
 *   rule as regulatory ("geo-regulatory rules"). The cost of being wrong is one
 *   extra prompt on a profile; the cost the other way is an obligation waived
 *   by an outage.
 *
 * Pure, so the admin console can preview a rule and P18 can enforce it from the
 * same three lines.
 */
export function resolveProfileFieldForCountry(
  field: Pick<ProfileField, 'required' | 'regionRules' | 'status'>,
  country: string | undefined,
): ResolvedProfileField {
  const rules = field.regionRules;
  const code = country?.toUpperCase();

  const visible =
    field.status === 'active' &&
    (code === undefined
      ? rules.visibleOnlyIn.length === 0
      : !rules.hiddenIn.includes(code) &&
        (rules.visibleOnlyIn.length === 0 || rules.visibleOnlyIn.includes(code)));

  const required =
    field.required ||
    (rules.requiredIn.length > 0 && (code === undefined || rules.requiredIn.includes(code)));

  // A field nobody is offered cannot be required of them; otherwise a rule pair
  // that hid a field in a country and required it everywhere would make the
  // profile unsaveable there, with nothing on screen to explain why.
  return { visible, required: visible && required };
}

/*
 * ---------------------------------------------------------------------------
 * The seed — feature map §2, row by row
 * ---------------------------------------------------------------------------
 */

/** A catalogue entry: every column of the row except its id and timestamps. */
export interface ProfileFieldSeed {
  readonly key: string;
  readonly type: ProfileFieldType;
  readonly label: string;
  readonly section: string;
  readonly required: boolean;
  readonly filterable: boolean;
  readonly premium: boolean;
  readonly recSignal: boolean;
  readonly visibilityDefault: ProfileFieldVisibility;
  readonly maxSelections: number | null;
  readonly unit: string | null;
  readonly options: ProfileFieldOptions;
  readonly regionRules: ProfileFieldRegionRules;
  /** Which feature-map row the field comes from — checked by review. */
  readonly source: string;
}

/** Options an administrator has yet to write. Every inline field starts here. */
const INLINE: ProfileFieldOptions = Object.freeze({ source: 'inline', options: [] });
const NONE: ProfileFieldOptions = Object.freeze({ source: 'none' });
const fromCatalog = (catalog: ContentCatalog): ProfileFieldOptions => ({
  source: 'catalog',
  catalog,
});

/**
 * `filterable` is derived, not chosen.
 *
 * A structured answer can be filtered on; free text, a prompt answer and a
 * third-party list cannot — `SRCH-3`'s filter panel has no control for them and
 * P65's candidate query has no clause. Deriving it means the rule is stated
 * once, and an administrator can still turn one off.
 */
const FILTERABLE_TYPES: ReadonlySet<ProfileFieldType> = new Set([
  'date',
  'number',
  'single_select',
  'multi_select',
]);

/**
 * The fields feature map §15 puts behind `filters.advanced`: "advanced/premium
 * (height, exercise, education, religion, politics, drinking, smoking,
 * children, intentions)". Seeded `premium: true` (rule 4's third exception),
 * and the migration that ships with P65 flips rows an administrator has not
 * touched. `ethnicity` is deliberately *not* here: §15 lists it beside the
 * tier with its own region, and it has its own key (`filters.ethnicity`).
 */
export const PREMIUM_FILTER_FIELD_KEYS = [
  'height',
  'exercise',
  'education',
  'religion',
  'political_views',
  'drinking',
  'smoking',
  'children',
  'intentions',
] as const;

function defineField(
  seed: Omit<ProfileFieldSeed, 'filterable' | 'premium' | 'regionRules'> &
    Partial<Pick<ProfileFieldSeed, 'filterable' | 'premium' | 'regionRules'>>,
): ProfileFieldSeed {
  const sensitive = isSensitiveProfileField(seed.key);

  return {
    filterable: FILTERABLE_TYPES.has(seed.type),
    // Rule 4: pricing is an administrator decision and ships off — except for
    // the nine fields feature map §15 prices itself.
    premium: (PREMIUM_FILTER_FIELD_KEYS as readonly string[]).includes(seed.key),
    regionRules: NO_REGION_RULES,
    ...seed,
    // The two consequences of `SENSITIVE_PROFILE_FIELD_KEYS` that are facts
    // about the *seed*, applied after the spread so a row cannot opt out of
    // them by stating its own value. An administrator may still turn a
    // sensitive field public on their own account's behalf — that is the
    // "(show/hide)" feature map §2 asks for — but the shipped default is off.
    ...(sensitive ? { recSignal: false, visibilityDefault: 'hidden' as const } : {}),
  };
}

const SECTION_BASICS = 'basics';
const SECTION_LIFESTYLE = 'lifestyle';
const SECTION_DATING = 'dating';
const SECTION_INTERESTS = 'interests';
const SECTION_EXPRESSION = 'expression';

const STRUCTURED_SOURCE =
  'Feature map §2 ("Structured attributes: birthdate, gender, pronouns, relationship status, ' +
  'life phase, job area, education, occupation, height, languages"); PRD PROF-2';
const LIFESTYLE_SOURCE =
  'Feature map §2 ("Lifestyle: drinking, smoking, exercise, star sign, children, religion, ' +
  'political views")';
const DATING_SOURCE =
  'Feature map §2 ("Sexual orientation / who I want to date / dating intentions (max 2)")';
const INTERESTS_SOURCE =
  'Feature map §2 ("Interests, favorite interest, qualities admired, causes & communities, ' +
  '\\"Looking to\\"")';

/**
 * Every field feature map §2 names, in the order it names them.
 *
 * `recSignal` marks the fields that express **taste or intent** — what two
 * people can have in common — and is deliberately false for every demographic
 * one. Ethnicity is the case worth stating: it is filterable, because the
 * feature map offers it as a field, and it is **not** a recommendation signal,
 * because silently ranking candidates on a protected characteristic is not
 * something any document asks for and is not something to arrive at by default.
 */
export const PROFILE_FIELDS: readonly ProfileFieldSeed[] = [
  /* --- Structured attributes ------------------------------------------- */
  defineField({
    key: 'birthdate',
    type: 'date',
    label: 'Date of birth',
    section: SECTION_BASICS,
    // The one field required by something other than an administrator: age
    // gating is enforced server-side (CLAUDE.md) and `can()` step 2 reads the
    // age this field establishes.
    required: true,
    recSignal: false,
    visibilityDefault: 'public',
    maxSelections: 1,
    unit: null,
    options: NONE,
    source: STRUCTURED_SOURCE,
  }),
  defineField({
    key: 'gender',
    type: 'single_select',
    label: 'Gender',
    section: SECTION_BASICS,
    required: false,
    recSignal: false,
    visibilityDefault: 'public',
    maxSelections: 1,
    unit: null,
    options: INLINE,
    source: STRUCTURED_SOURCE,
  }),
  defineField({
    key: 'pronouns',
    type: 'multi_select',
    label: 'Pronouns',
    section: SECTION_BASICS,
    required: false,
    recSignal: false,
    visibilityDefault: 'public',
    maxSelections: null,
    unit: null,
    options: INLINE,
    source: STRUCTURED_SOURCE,
  }),
  defineField({
    key: 'relationship_status',
    type: 'single_select',
    label: 'Relationship status',
    section: SECTION_BASICS,
    required: false,
    recSignal: true,
    visibilityDefault: 'public',
    maxSelections: 1,
    unit: null,
    options: INLINE,
    source: STRUCTURED_SOURCE,
  }),
  defineField({
    key: 'life_phase',
    type: 'single_select',
    label: 'Life phase',
    section: SECTION_BASICS,
    required: false,
    recSignal: true,
    visibilityDefault: 'public',
    maxSelections: 1,
    unit: null,
    options: INLINE,
    source: STRUCTURED_SOURCE,
  }),
  defineField({
    key: 'job_area',
    type: 'single_select',
    label: 'Job area',
    section: SECTION_BASICS,
    required: false,
    recSignal: false,
    visibilityDefault: 'public',
    maxSelections: 1,
    unit: null,
    options: INLINE,
    source: STRUCTURED_SOURCE,
  }),
  defineField({
    key: 'education',
    type: 'single_select',
    label: 'Education',
    section: SECTION_BASICS,
    required: false,
    recSignal: false,
    visibilityDefault: 'public',
    maxSelections: 1,
    unit: null,
    options: INLINE,
    source: STRUCTURED_SOURCE,
  }),
  defineField({
    key: 'occupation',
    type: 'text',
    label: 'Occupation',
    section: SECTION_BASICS,
    required: false,
    recSignal: false,
    visibilityDefault: 'public',
    maxSelections: 1,
    unit: null,
    options: NONE,
    source: STRUCTURED_SOURCE,
  }),
  defineField({
    key: 'height',
    type: 'number',
    label: 'Height',
    section: SECTION_BASICS,
    required: false,
    recSignal: false,
    visibilityDefault: 'public',
    maxSelections: 1,
    // Centimetres stored; a client renders feet and inches from its locale.
    // Storing the unit the user typed would make every filter a conversion.
    unit: 'cm',
    options: NONE,
    source: STRUCTURED_SOURCE,
  }),
  defineField({
    key: 'languages',
    type: 'multi_select',
    label: 'Languages',
    section: SECTION_BASICS,
    required: false,
    recSignal: true,
    visibilityDefault: 'public',
    maxSelections: null,
    unit: null,
    options: INLINE,
    source: STRUCTURED_SOURCE,
  }),

  /* --- Lifestyle -------------------------------------------------------- */
  ...(
    [
      ['drinking', 'Drinking'],
      ['smoking', 'Smoking'],
      ['exercise', 'Exercise'],
      ['star_sign', 'Star sign'],
      ['children', 'Children'],
      ['religion', 'Religion'],
      ['political_views', 'Political views'],
    ] as const
  ).map(([key, label]) =>
    defineField({
      key,
      type: 'single_select',
      label,
      section: SECTION_LIFESTYLE,
      required: false,
      // `religion` and `political_views` are in `SENSITIVE_PROFILE_FIELD_KEYS`,
      // so `defineField` overrides both of these to `false` and `hidden` for
      // those two rows. The other five keep what is written here.
      recSignal: true,
      visibilityDefault: 'public',
      maxSelections: 1,
      unit: null,
      options: INLINE,
      source: LIFESTYLE_SOURCE,
    }),
  ),

  /* --- Orientation, preference, intentions ------------------------------ */
  defineField({
    key: 'orientation',
    type: 'multi_select',
    label: 'Sexual orientation',
    section: SECTION_DATING,
    required: false,
    recSignal: false,
    // One of `SENSITIVE_PROFILE_FIELD_KEYS`, so `defineField` forces this to
    // `hidden` whatever is written here. Stated to match.
    visibilityDefault: 'hidden',
    // §2 states a limit for intentions and for nothing else here, so nothing
    // else here has one. An administrator can add one without a deploy.
    maxSelections: null,
    unit: null,
    options: INLINE,
    source: DATING_SOURCE,
  }),
  defineField({
    key: 'who_i_want_to_date',
    type: 'multi_select',
    label: 'Who I want to date',
    section: SECTION_DATING,
    required: false,
    recSignal: false,
    visibilityDefault: 'public',
    maxSelections: null,
    unit: null,
    options: INLINE,
    source: DATING_SOURCE,
  }),
  defineField({
    key: 'intentions',
    type: 'multi_select',
    label: 'Dating intentions',
    section: SECTION_DATING,
    required: false,
    recSignal: true,
    visibilityDefault: 'public',
    // PROF-2's first stated limit.
    maxSelections: 2,
    unit: null,
    options: INLINE,
    source: DATING_SOURCE,
  }),

  /* --- Interests and the catalogue-backed lists ------------------------- */
  defineField({
    key: 'interests',
    type: 'multi_select',
    label: 'Interests',
    section: SECTION_INTERESTS,
    required: false,
    recSignal: true,
    visibilityDefault: 'public',
    maxSelections: null,
    unit: null,
    options: fromCatalog('interests'),
    source: INTERESTS_SOURCE,
  }),
  defineField({
    key: 'favourite_interest',
    type: 'single_select',
    label: 'Favourite interest',
    section: SECTION_INTERESTS,
    required: false,
    recSignal: true,
    visibilityDefault: 'public',
    maxSelections: 1,
    unit: null,
    // The same catalogue as `interests`: it is one of them, singled out.
    options: fromCatalog('interests'),
    source: INTERESTS_SOURCE,
  }),
  defineField({
    key: 'qualities_admired',
    type: 'multi_select',
    label: 'Qualities I admire',
    section: SECTION_INTERESTS,
    required: false,
    recSignal: true,
    visibilityDefault: 'public',
    maxSelections: null,
    unit: null,
    options: fromCatalog('qualities'),
    source: INTERESTS_SOURCE,
  }),
  defineField({
    key: 'causes_communities',
    type: 'multi_select',
    label: 'Causes and communities',
    section: SECTION_INTERESTS,
    required: false,
    recSignal: true,
    visibilityDefault: 'public',
    maxSelections: null,
    unit: null,
    options: fromCatalog('causes'),
    source: INTERESTS_SOURCE,
  }),
  defineField({
    key: 'looking_to',
    type: 'multi_select',
    label: 'Looking to',
    section: SECTION_INTERESTS,
    required: false,
    recSignal: true,
    visibilityDefault: 'public',
    maxSelections: null,
    unit: null,
    options: fromCatalog('looking_to'),
    source: INTERESTS_SOURCE,
  }),

  /* --- Ethnicity -------------------------------------------------------- */
  defineField({
    key: 'ethnicity',
    type: 'multi_select',
    label: 'Ethnicity',
    section: SECTION_BASICS,
    required: false,
    // See the note on PROFILE_FIELDS: filterable because §2 offers it, never a
    // recommendation signal.
    recSignal: false,
    // §2's own words are "Ethnicity (show/hide) — Optional". Off until the user
    // turns it on is the only reading of that under which the default is safe.
    visibilityDefault: 'hidden',
    maxSelections: null,
    unit: null,
    options: INLINE,
    // §2 asks for "regional availability" and names no region, so the lists
    // ship empty and an administrator writes the jurisdictions.
    regionRules: NO_REGION_RULES,
    source: 'Feature map §2 ("Ethnicity (show/hide) … + regional availability, field privacy")',
  }),

  /* --- Prompts, Opening Moves, Spotify ---------------------------------- */
  defineField({
    key: 'prompts',
    type: 'prompt_answers',
    label: 'Profile prompts',
    section: SECTION_EXPRESSION,
    required: false,
    recSignal: false,
    visibilityDefault: 'public',
    // PROF-2's second stated limit.
    maxSelections: 3,
    unit: null,
    options: fromCatalog('prompts'),
    source: 'Feature map §2 ("Profile prompts (max 3) & photo prompts")',
  }),
  defineField({
    key: 'photo_prompts',
    type: 'photo_prompt_answers',
    label: 'Photo prompts',
    section: SECTION_EXPRESSION,
    required: false,
    recSignal: false,
    visibilityDefault: 'public',
    // §2 states a limit for the text prompts and none for the photo ones.
    maxSelections: null,
    unit: null,
    options: fromCatalog('photo_prompts'),
    source: 'Feature map §2 ("Profile prompts (max 3) & photo prompts")',
  }),
  defineField({
    key: 'opening_moves',
    type: 'opening_moves',
    label: 'Opening Moves',
    section: SECTION_EXPRESSION,
    required: false,
    recSignal: false,
    visibilityDefault: 'public',
    // PROF-2's third stated limit.
    maxSelections: 3,
    unit: null,
    options: fromCatalog('opening_moves'),
    // The one seeded region rule in the catalogue. `CA` is ISO-3166-1
    // alpha-2 — Canada — because that is the only alphabet the column speaks;
    // whether feature map §2 meant California is PRD §12 question 42.
    regionRules: { hiddenIn: [], visibleOnlyIn: [], requiredIn: ['CA'] },
    source: 'Feature map §2 ("Opening Moves (max 3, text/photo, mandatory in CA)")',
  }),
  defineField({
    key: 'spotify_artists',
    type: 'external_list',
    label: 'Spotify artists',
    section: SECTION_EXPRESSION,
    required: false,
    // Shared taste in the most literal sense the product has.
    recSignal: true,
    visibilityDefault: 'public',
    // PROF-2's fourth stated limit.
    maxSelections: 10,
    unit: null,
    options: NONE,
    source: 'Feature map §2 ("Spotify artists (max 10)")',
  }),
];

/** How many fields the seed writes — used in the `db:seed` log line. */
export const PROFILE_FIELD_COUNT = PROFILE_FIELDS.length;

const byKey = new Map(PROFILE_FIELDS.map((entry) => [entry.key, entry]));

/** Look one up. `undefined` for an uncatalogued key — callers refuse those. */
export function profileFieldSeed(key: string): ProfileFieldSeed | undefined {
  return byKey.get(key);
}

/** The catalogues the seed references, for the test that they all exist. */
export const PROFILE_FIELD_CATALOGS: readonly ContentCatalog[] = [
  ...new Set(
    PROFILE_FIELDS.flatMap((entry) =>
      entry.options.source === 'catalog' ? [entry.options.catalog] : [],
    ),
  ),
].filter((catalog): catalog is ContentCatalog => CONTENT_CATALOGS.includes(catalog));
