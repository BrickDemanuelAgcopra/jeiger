/**
 * Venue types (TASK-240, PRD §12 q1347, ADR-179): what kind of place a venue
 * is, and the details an event held there needs.
 *
 * A venue (`BIZ-4`) used to be a capacity and a price and nothing else, so a
 * Meetup at a pickleball club could not say "two courts, doubles, round robin".
 * An administrator now keeps a **registry of venue types** (volleyball court,
 * pickleball court, function room, hotel, beach resort…), each with two lists
 * of fields written as data rather than code:
 *
 * - **`facilityFields`**: what the venue states once about its facility (the
 *   surface, the lights, paddle rental), answered on the business dashboard;
 * - **`eventFields`**: what an organizer chooses for one event (singles or
 *   doubles, how many courts, a banquet or theatre layout), answered in the
 *   Create Event form when the venue (or, with no venue, the place) is of that
 *   type.
 *
 * A type names the business **categories** it belongs to. A business in one of
 * them (or beneath one) may offer the type; a type with no category is open to
 * every venue. That is what lets a hotel or a basketball gym be classified as a
 * venue by what it is, and what the Create Event venue search filters on.
 *
 * Both field lists are validated here, by one pure function the API and every
 * form share (`venueDetailsProblems`), so a field the console adds is rendered,
 * required and checked everywhere with no release.
 *
 * What is deliberately **not** here (q1347): instant booking against live
 * inventory, shared-space conflicts between court configurations, and a second
 * payment for the facility. The venue still accepts or declines each request
 * (`RST-4`), and the details travel with the request so it can.
 */

import { z } from 'zod';

import { IdSchema, IsoDateTimeSchema } from './primitives.js';
import { TaxonomySlugSchema, TaxonomyStatusSchema } from './taxonomy.js';

/** Sport facilities and hospitality spaces read differently in a search list. */
export const VENUE_TYPE_KINDS = ['sport', 'hospitality'] as const;
export const VenueTypeKindSchema = z.enum(VENUE_TYPE_KINDS);
export type VenueTypeKind = z.infer<typeof VenueTypeKindSchema>;

/**
 * How a type's inventory is sold (TASK-243a, ADR-181, PRD §12 q1350):
 *
 * - `exclusive`: one resource for a defined interval — a court, a lane, a room.
 *   Units over cells, held exclusively (`RST-5`).
 * - `places`: a number of participant places at a scheduled start — a golf tee
 *   time. Never an exclusive rental of the whole course: until tee sheets ship
 *   (TASK-243c), a `places` type takes requests only — no units are assigned and
 *   no instant hold is made.
 */
export const VENUE_BOOKING_MODELS = ['exclusive', 'places'] as const;
export const VenueBookingModelSchema = z.enum(VENUE_BOOKING_MODELS);
export type VenueBookingModel = z.infer<typeof VenueBookingModelSchema>;

/** A type's booking model; absent (a reader's fixture from before TASK-243a) is `exclusive`. */
export function venueBookingModelOf(type: {
  readonly bookingModel?: VenueBookingModel | undefined;
}): VenueBookingModel {
  return type.bookingModel ?? 'exclusive';
}

/** The control a field renders as; the same five `TAX-3` attributes use. */
export const VENUE_FIELD_TYPES = [
  'boolean',
  'single_select',
  'multi_select',
  'number',
  'text',
] as const;
export const VenueFieldTypeSchema = z.enum(VENUE_FIELD_TYPES);
export type VenueFieldType = z.infer<typeof VenueFieldTypeSchema>;

/** At most this many fields per list, options per select, and units per offer. */
export const VENUE_FIELDS_MAX = 30;
export const VENUE_FIELD_OPTIONS_MAX = 30;
export const VENUE_UNITS_MAX = 999;
export const VENUE_TEXT_MAX = 500;

/** `players_per_side`: what a stored answer is keyed by. */
export const VenueFieldKeySchema = z
  .string()
  .min(1)
  .max(40)
  .regex(/^[a-z][a-z0-9_]*$/u, 'Expected a lower-case snake_case key');

export const VenueFieldOptionSchema = z
  .object({
    key: VenueFieldKeySchema,
    label: z.string().trim().min(1).max(80),
  })
  .strict();
export type VenueFieldOption = z.infer<typeof VenueFieldOptionSchema>;

export const VenueFieldDefSchema = z
  .object({
    key: VenueFieldKeySchema,
    label: z.string().trim().min(1).max(80),
    help: z.string().trim().max(200).optional(),
    type: VenueFieldTypeSchema,
    required: z.boolean(),
    /** `single_select` and `multi_select` only, and then at least two. */
    options: z.array(VenueFieldOptionSchema).max(VENUE_FIELD_OPTIONS_MAX).optional(),
    /** `number` only: whole numbers between them. */
    min: z.int().min(0).max(1_000_000).optional(),
    max: z.int().min(0).max(1_000_000).optional(),
    /** `number` only: "m", "players". */
    unit: z.string().trim().min(1).max(20).optional(),
    /** `text` only; `VENUE_TEXT_MAX` when absent. */
    maxLength: z.int().min(1).max(VENUE_TEXT_MAX).optional(),
  })
  .strict()
  .superRefine((field, ctx) => {
    const select = field.type === 'single_select' || field.type === 'multi_select';
    if (select && (field.options?.length ?? 0) < 2) {
      ctx.addIssue({ code: 'custom', path: ['options'], message: 'A choice needs two options.' });
    }
    if (!select && field.options !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['options'], message: 'Only a choice has options.' });
    }
    if (field.options !== undefined) {
      const keys = new Set(field.options.map((option) => option.key));
      if (keys.size !== field.options.length) {
        ctx.addIssue({ code: 'custom', path: ['options'], message: 'An option key is repeated.' });
      }
    }
    if (field.type !== 'number' && (field.min !== undefined || field.max !== undefined)) {
      ctx.addIssue({ code: 'custom', path: ['min'], message: 'Only a number has a range.' });
    }
    if (field.type !== 'number' && field.unit !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['unit'], message: 'Only a number has a unit.' });
    }
    if (field.min !== undefined && field.max !== undefined && field.min > field.max) {
      ctx.addIssue({ code: 'custom', path: ['max'], message: 'The maximum is below the minimum.' });
    }
    if (field.type !== 'text' && field.maxLength !== undefined) {
      ctx.addIssue({ code: 'custom', path: ['maxLength'], message: 'Only text has a length.' });
    }
  });
export type VenueFieldDef = z.infer<typeof VenueFieldDefSchema>;

export const VenueFieldListSchema = z
  .array(VenueFieldDefSchema)
  .max(VENUE_FIELDS_MAX)
  .superRefine((fields, ctx) => {
    const seen = new Set<string>();
    fields.forEach((field, index) => {
      if (seen.has(field.key)) {
        ctx.addIssue({ code: 'custom', path: [index, 'key'], message: 'A field key is repeated.' });
      }
      seen.add(field.key);
    });
  });
export type VenueFieldList = z.infer<typeof VenueFieldListSchema>;

/** One answer: `true`, `"doubles"`, `["indoor","beach"]`, `4`, `"3.0–3.5"`. */
export const VenueDetailValueSchema = z.union([
  z.boolean(),
  z.number(),
  z.string().max(VENUE_TEXT_MAX),
  z.array(VenueFieldKeySchema).max(VENUE_FIELD_OPTIONS_MAX),
]);
export type VenueDetailValue = z.infer<typeof VenueDetailValueSchema>;

export const VenueDetailsSchema = z.record(VenueFieldKeySchema, VenueDetailValueSchema);
export type VenueDetails = z.infer<typeof VenueDetailsSchema>;

/* ------------------------------------------------------------- the registry */

export const VenueTypeSchema = z
  .object({
    id: IdSchema,
    key: TaxonomySlugSchema,
    kind: VenueTypeKindSchema,
    name: z.string(),
    description: z.string().nullable(),
    /** "court", "table", "field", "room": what one bookable unit is called. */
    unitNoun: z.string(),
    /** TASK-243a: how its inventory is sold; the API always sends it, absent reads `exclusive`. */
    bookingModel: VenueBookingModelSchema.optional(),
    status: TaxonomyStatusSchema,
    position: z.int(),
    categoryIds: z.array(IdSchema),
    facilityFields: VenueFieldListSchema,
    eventFields: VenueFieldListSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type VenueType = z.infer<typeof VenueTypeSchema>;

export const VenueTypeListSchema = z.object({ items: z.array(VenueTypeSchema) }).strict();
export type VenueTypeList = z.infer<typeof VenueTypeListSchema>;

/** `POST /admin/venue-types` and, every field optional, `PATCH …/:id`. */
export const VenueTypeWriteSchema = z
  .object({
    key: TaxonomySlugSchema.max(60),
    kind: VenueTypeKindSchema,
    name: z.string().trim().min(1).max(80),
    description: z.string().trim().max(500).nullable().optional(),
    unitNoun: z.string().trim().min(1).max(30),
    bookingModel: VenueBookingModelSchema.optional(),
    status: TaxonomyStatusSchema.optional(),
    position: z.int().min(0).max(10_000).optional(),
    categoryIds: z.array(IdSchema).max(50).optional(),
    facilityFields: VenueFieldListSchema.optional(),
    eventFields: VenueFieldListSchema.optional(),
  })
  .strict();
export type VenueTypeWrite = z.infer<typeof VenueTypeWriteSchema>;

export const VenueTypePatchSchema = VenueTypeWriteSchema.partial().strict();
export type VenueTypePatch = z.infer<typeof VenueTypePatchSchema>;

/**
 * May a business filed under `categoryPath` (each of its categories and every
 * ancestor of each) offer this type? A type with no category is open to all.
 */
export function venueTypeOpenTo(
  type: Pick<VenueType, 'categoryIds' | 'status'>,
  categoryPath: readonly string[],
): boolean {
  if (type.status !== 'active') return false;
  if (type.categoryIds.length === 0) return true;
  return type.categoryIds.some((id) => categoryPath.includes(id));
}

/* --------------------------------------------------------- a venue's offer */

/**
 * TASK-243b: whether the units of one multi-unit booking must neighbour each
 * other — one contiguous run of cells in one space (lanes 5–7). `preferred`
 * takes a run when one is free and any free units otherwise.
 */
export const VENUE_UNIT_ADJACENCIES = ['none', 'preferred', 'required'] as const;
export const VenueUnitAdjacencySchema = z.enum(VENUE_UNIT_ADJACENCIES);
export type VenueUnitAdjacency = z.infer<typeof VenueUnitAdjacencySchema>;

/**
 * TASK-243g (`BIZ-10`, ADR-181 §5): a venue's own booking site, vetted. Only
 * `https:`, a host name (never an address, `localhost` or a single label), no
 * user name or password before the host, no space or control character, at most
 * {@link VENUE_BOOKING_URL_MAX} characters. Written as string work rather than
 * `URL`, because the phone's runtime parses URLs differently.
 */
export const VENUE_BOOKING_URL_MAX = 500;
const VENUE_BOOKING_URL =
  /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}(?::\d{1,5})?(?:[/?#][^\s]*)?$/iu;
const RESERVED_TLDS = new Set(['localhost', 'local', 'internal', 'invalid', 'test', 'example']);

/** The link as it is stored (trimmed), or `null` when it is not one a venue may send organizers to. */
export function vetVenueBookingUrl(raw: string): string | null {
  const url = raw.trim();
  if (url.length === 0 || url.length > VENUE_BOOKING_URL_MAX) return null;
  // A control character never belongs in a link (checked by code, not a regex class,
  // so the phone's engine parses this module whatever it supports).
  for (let index = 0; index < url.length; index += 1) {
    const code = url.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return null;
  }
  if (!VENUE_BOOKING_URL.test(url)) return null;
  const authority = url.slice('https://'.length).split(/[/?#]/u)[0] ?? '';
  const [host = '', port] = authority.split(':');
  if (port !== undefined && Number(port) > 65_535) return null;
  const tld = host.split('.').pop()?.toLowerCase() ?? '';
  return RESERVED_TLDS.has(tld) ? null : url;
}

export const VenueBookingUrlSchema = z
  .string()
  .max(VENUE_BOOKING_URL_MAX)
  .refine((value) => vetVenueBookingUrl(value) === value, {
    message: 'Give the venue’s booking page as a full https:// address.',
  });

/** The longest turnaround an offer may state, and the most people per unit. */
/**
 * TASK-279 (`BIZ-11`; PRD §12 q1497): what an organizer's withdrawal refunds.
 * `final_resale` is the owner's default for a new sport offer (after
 * OpenCourt.ph: bookings are final, the slot is released for others to book).
 */
export const VENUE_CANCELLATION_POLICIES = ['cutoff', 'final_resale'] as const;
export const VenueCancellationPolicySchema = z.enum(VENUE_CANCELLATION_POLICIES);
export type VenueCancellationPolicy = z.infer<typeof VenueCancellationPolicySchema>;

/** The policy a new offer of this kind proposes (q1497): courts are final, with resale. */
export function defaultVenueCancellationPolicy(kind: VenueTypeKind): VenueCancellationPolicy {
  return kind === 'sport' ? 'final_resale' : 'cutoff';
}

export const VENUE_TURNAROUND_MAX = 240;
export const VENUE_MAX_PER_UNIT_MAX = 100;

/** One type a venue offers: how many units, and its facility answers. */
export const VenueOfferSchema = z
  .object({
    venueTypeId: IdSchema,
    units: z.int().min(1).max(VENUE_UNITS_MAX),
    details: VenueDetailsSchema,
    /**
     * TASK-241c (`EVT-22`): an organizer may book this type's free units at once,
     * with no decision, at least `minNoticeHours` ahead (Peerspace's rule; inside
     * it the booking is a request). Only a venue at `venue.instant_book_min_tier`
     * may turn it on. Absent: off, 24 hours.
     */
    instantBook: z.boolean().optional(),
    minNoticeHours: z.int().min(0).max(720).optional(),
    /**
     * TASK-241d (`EVT-22`): the price of one unit for one hour, in the minor
     * units of the venue's pricing currency. Set, the organizer prepays the
     * court (units × hours × price) before players are invited. Null: no price,
     * the settlement pays the venue as before.
     */
    unitPriceMinor: z.int().min(0).max(100_000_000).nullable().optional(),
    /**
     * TASK-241d: an organizer who cancels this many hours or more before the
     * start is refunded in full; later, nothing. Null: always refunded.
     */
    cancelCutoffHours: z.int().min(0).max(720).nullable().optional(),
    /**
     * TASK-243b (`RST-6`, ADR-181 §1): the units stay taken this many minutes
     * after a booking's slot ends (a lane's turnaround). Absent: 0.
     */
    turnaroundMinutes: z.int().min(0).max(VENUE_TURNAROUND_MAX).optional(),
    /**
     * TASK-243b: the most people one unit takes (bowlers per lane); a booking
     * then needs at least ⌈party ÷ this⌉ units. Null or absent: no cap.
     */
    maxPerUnit: z.int().min(1).max(VENUE_MAX_PER_UNIT_MAX).nullable().optional(),
    /** TASK-243b: must a multi-unit booking take neighbouring units? Absent: `none`. */
    adjacency: VenueUnitAdjacencySchema.optional(),
    /**
     * TASK-243g (`BIZ-10`): set, organizers book this type on the venue's own
     * site — JEIGER takes no hold, sends no request and charges nothing, and the
     * event keeps the venue as its place. Null or absent: booked through JEIGER.
     */
    externalBookingUrl: VenueBookingUrlSchema.nullable().optional(),
    /**
     * TASK-243g: the venue's booking system is down. While set, instant booking
     * is withdrawn (organizers' bookings become requests); clearing it brings
     * instant booking back as it was. Absent: false.
     */
    integrationUnavailable: z.boolean().optional(),
    /**
     * TASK-279 (`BIZ-11`; PRD §12 q1497): `final_resale` — an organizer's
     * withdrawal is never refunded and the units go back on sale; `cutoff` —
     * refunded before `cancelCutoffHours`, as before. Absent: `cutoff`.
     */
    cancellationPolicy: VenueCancellationPolicySchema.optional(),
  })
  .strict();
export type VenueOffer = z.infer<typeof VenueOfferSchema>;

/** `PUT /businesses/:businessId/venue-types`: the whole set, replaced. */
export const VenueOffersWriteSchema = z
  .object({ items: z.array(VenueOfferSchema).max(50) })
  .strict()
  .superRefine((body, ctx) => {
    const seen = new Set<string>();
    body.items.forEach((item, index) => {
      if (seen.has(item.venueTypeId)) {
        ctx.addIssue({
          code: 'custom',
          path: ['items', index, 'venueTypeId'],
          message: 'A venue type is listed twice.',
        });
      }
      seen.add(item.venueTypeId);
    });
  });
export type VenueOffersWrite = z.infer<typeof VenueOffersWriteSchema>;

/** What a venue offers, as the dashboard reads it: its offers plus the types it may add. */
export const VenueOffersViewSchema = z
  .object({
    items: z.array(VenueOfferSchema),
    /** Every active type open to this listing's categories, offered or not. */
    available: z.array(VenueTypeSchema),
  })
  .strict();
export type VenueOffersView = z.infer<typeof VenueOffersViewSchema>;

/** A venue search result's summary of one offer. */
export const VenueTypeSummarySchema = z
  .object({
    id: IdSchema,
    key: TaxonomySlugSchema,
    kind: VenueTypeKindSchema,
    name: z.string(),
    unitNoun: z.string(),
    units: z.int().min(1),
  })
  .strict();
export type VenueTypeSummary = z.infer<typeof VenueTypeSummarySchema>;

/* ------------------------------------------------------- an event's set-up */

/**
 * `PUT /events/:eventId/venue-setup`. `venueTypeId: null` clears it. With a
 * venue, the type must be one the venue offers; with none (an address), any
 * active type.
 */
export const EventVenueSetupWriteSchema = z
  .object({
    venueTypeId: IdSchema.nullable(),
    details: VenueDetailsSchema.default({}),
  })
  .strict();
export type EventVenueSetupWrite = z.infer<typeof EventVenueSetupWriteSchema>;

/** `GET /events/:eventId/venue-setup`, with the type it was answered against. */
export const EventVenueSetupSchema = z
  .object({
    venueTypeId: IdSchema.nullable(),
    details: VenueDetailsSchema,
    type: VenueTypeSchema.nullable(),
    /** The types the organizer may choose from now: the venue's, or every active one. */
    choices: z.array(VenueTypeSummarySchema.extend({ units: z.int().min(0) })),
  })
  .strict();
export type EventVenueSetup = z.infer<typeof EventVenueSetupSchema>;

/* ----------------------------------------------------------- the validator */

export interface VenueDetailProblem {
  /** `details.players_per_side`. */
  readonly path: string;
  readonly code: 'required' | 'unknown' | 'type' | 'option' | 'range' | 'length';
  readonly message: string;
}

function blank(value: VenueDetailValue | undefined): boolean {
  return (
    value === undefined ||
    (typeof value === 'string' && value.trim().length === 0) ||
    (Array.isArray(value) && value.length === 0)
  );
}

/**
 * Every problem with `details` answered against `fields`, each naming its field.
 *
 * An unknown key is refused rather than dropped, so a form cannot save an
 * answer to a question the type no longer asks and believe it was kept. A
 * required `boolean` is satisfied by `false` — it asks for a decision.
 */
export function venueDetailsProblems(
  fields: readonly VenueFieldDef[],
  details: Readonly<Record<string, VenueDetailValue>>,
): VenueDetailProblem[] {
  const problems: VenueDetailProblem[] = [];
  const byKey = new Map(fields.map((field) => [field.key, field]));

  for (const key of Object.keys(details)) {
    if (!byKey.has(key)) {
      problems.push({
        path: `details.${key}`,
        code: 'unknown',
        message: 'Not a field of this type.',
      });
    }
  }

  for (const field of fields) {
    const path = `details.${field.key}`;
    const value = details[field.key];
    if (blank(value)) {
      if (field.required)
        problems.push({ path, code: 'required', message: `${field.label} is required.` });
      continue;
    }
    switch (field.type) {
      case 'boolean':
        if (typeof value !== 'boolean')
          problems.push({ path, code: 'type', message: 'Expected yes or no.' });
        break;
      case 'number':
        if (typeof value !== 'number' || !Number.isInteger(value)) {
          problems.push({ path, code: 'type', message: 'Expected a whole number.' });
        } else if (
          (field.min !== undefined && value < field.min) ||
          (field.max !== undefined && value > field.max)
        ) {
          problems.push({
            path,
            code: 'range',
            message: `Between ${field.min ?? 0} and ${field.max ?? 1_000_000}.`,
          });
        }
        break;
      case 'text':
        if (typeof value !== 'string')
          problems.push({ path, code: 'type', message: 'Expected text.' });
        else if (value.length > (field.maxLength ?? VENUE_TEXT_MAX)) {
          problems.push({
            path,
            code: 'length',
            message: `At most ${field.maxLength ?? VENUE_TEXT_MAX} characters.`,
          });
        }
        break;
      case 'single_select':
        if (typeof value !== 'string')
          problems.push({ path, code: 'type', message: 'Expected one option.' });
        else if (!(field.options ?? []).some((option) => option.key === value)) {
          problems.push({ path, code: 'option', message: 'Not one of the options.' });
        }
        break;
      case 'multi_select': {
        if (!Array.isArray(value)) {
          problems.push({ path, code: 'type', message: 'Expected a list of options.' });
          break;
        }
        const keys = new Set((field.options ?? []).map((option) => option.key));
        if (value.some((item) => !keys.has(item)) || new Set(value).size !== value.length) {
          problems.push({ path, code: 'option', message: 'Not one of the options.' });
        }
        break;
      }
    }
  }
  return problems;
}

/** `details` without blank answers: what is stored once `venueDetailsProblems` is empty. */
export function compactVenueDetails(
  details: Readonly<Record<string, VenueDetailValue>>,
): VenueDetails {
  return Object.fromEntries(Object.entries(details).filter(([, value]) => !blank(value)));
}

/**
 * A form's string answers as typed values for `fields`: "4" → 4, "on" → true,
 * repeated names → a list. Whatever cannot be read is passed through as typed
 * so `venueDetailsProblems` names it.
 */
export function venueDetailsFromForm(
  fields: readonly VenueFieldDef[],
  read: (name: string) => string[],
  prefix = 'detail.',
): Record<string, VenueDetailValue> {
  const out: Record<string, VenueDetailValue> = {};
  for (const field of fields) {
    const raw = read(`${prefix}${field.key}`);
    switch (field.type) {
      case 'boolean': {
        const value = raw[0];
        if (value === 'yes' || value === 'on' || value === 'true') out[field.key] = true;
        else if (value === 'no' || value === 'false') out[field.key] = false;
        break;
      }
      case 'number': {
        const value = raw[0]?.trim() ?? '';
        if (value !== '') out[field.key] = /^-?\d+$/u.test(value) ? Number(value) : value;
        break;
      }
      case 'multi_select':
        if (raw.length > 0) out[field.key] = raw;
        break;
      default: {
        const value = raw[0]?.trim() ?? '';
        if (value !== '') out[field.key] = value;
      }
    }
  }
  return out;
}

/** "Doubles", "Yes", "Indoor, Beach", "4 players": one answer as a reader sees it. */
export function venueDetailLabel(field: VenueFieldDef, value: VenueDetailValue): string {
  const optionLabel = (key: string): string =>
    field.options?.find((option) => option.key === key)?.label ?? key;
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (Array.isArray(value)) return value.map(optionLabel).join(', ');
  if (field.type === 'single_select' && typeof value === 'string') return optionLabel(value);
  if (typeof value === 'number' && field.unit !== undefined) {
    return `${value} ${value === 1 ? singularUnit(field.unit) : field.unit}`;
  }
  return String(value);
}

/**
 * "court" for one of "courts" (prod walk, 2026-11-23: "1 courts"). A unit is a
 * plural noun the seed or a venue typed; one that does not end in a plain "s"
 * ("kg", "glass") is kept as it is.
 */
function singularUnit(unit: string): string {
  return /[^s]s$/u.test(unit) ? unit.slice(0, -1) : unit;
}

/* --------------------------------------------------------------- the seed */

/** One seeded type, its categories by slug (a slug nothing carries is skipped). */
export interface VenueTypeSeed {
  readonly key: string;
  readonly kind: VenueTypeKind;
  readonly name: string;
  readonly description: string;
  readonly unitNoun: string;
  /** TASK-243a: absent is `exclusive`. */
  readonly bookingModel?: VenueBookingModel;
  readonly categorySlugs: readonly string[];
  readonly facilityFields: readonly VenueFieldDef[];
  readonly eventFields: readonly VenueFieldDef[];
}

const yesNo = (key: string, label: string, help?: string): VenueFieldDef => ({
  key,
  label,
  type: 'boolean',
  required: false,
  ...(help === undefined ? {} : { help }),
});
const choice = (
  key: string,
  label: string,
  options: readonly (readonly [string, string])[],
  required = false,
  multi = false,
): VenueFieldDef => ({
  key,
  label,
  type: multi ? 'multi_select' : 'single_select',
  required,
  options: options.map(([optionKey, optionLabel]) => ({ key: optionKey, label: optionLabel })),
});
const count = (
  key: string,
  label: string,
  min: number,
  max: number,
  required = false,
  unit?: string,
): VenueFieldDef => ({
  key,
  label,
  type: 'number',
  required,
  min,
  max,
  ...(unit === undefined ? {} : { unit }),
});
const note = (key: string, label: string, maxLength = 120): VenueFieldDef => ({
  key,
  label,
  type: 'text',
  required: false,
  maxLength,
});

const SETTING = [
  ['indoor', 'Indoor'],
  ['outdoor', 'Outdoor'],
  ['covered', 'Covered'],
] as const;
const SPORT_SITES = ['sports-clubs', 'recreation-centers'] as const;

/** TASK-286: the most court rules an organizer is shown and agrees to (OpenCourt allows 8). */
export const VENUE_COURT_RULES_MAX = 8;

/**
 * TASK-286 (`BIZ-11`; PRD §12 q1498 (8)): a venue's `court_rules` note as the
 * rules an organizer agrees to — one per non-empty line, a leading bullet or
 * number dropped, at most `VENUE_COURT_RULES_MAX`. Anything but text is none.
 */
export function venueCourtRulesOf(text: unknown): string[] {
  if (typeof text !== 'string') return [];
  return text
    .split(/\r?\n/u)
    .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/u, '').trim())
    .filter((line) => line.length > 0)
    .slice(0, VENUE_COURT_RULES_MAX);
}

const COURT_RULES = (): VenueFieldDef =>
  note('court_rules', 'Court rules (shoes, arrival, extra players…)', VENUE_TEXT_MAX);

/**
 * TASK-279 (`BIZ-11`; PRD §12 q1497): the facility fields court owners list
 * on OpenCourt.ph (2026-12-12) that the launch registry lacked — the surface,
 * the house rules and how many may play on one court. A migration appends
 * each to the seeded type where no field of that key exists yet.
 */
export const VENUE_COURT_DETAIL_FIELDS: Readonly<Record<string, readonly VenueFieldDef[]>> = {
  'pickleball-court': [
    choice('surface', 'Surface', [
      ['acrylic', 'Acrylic hard court'],
      ['concrete', 'Concrete'],
      ['cushioned', 'Cushioned'],
      ['sport_tiles', 'Sport tiles'],
      ['wood', 'Wood'],
    ]),
    count('max_players_per_court', 'Most players per court', 1, 8, false, 'players'),
    COURT_RULES(),
  ],
  'basketball-court': [
    choice('surface', 'Surface', [
      ['wood', 'Wood'],
      ['concrete', 'Concrete'],
      ['sport_tiles', 'Sport tiles'],
      ['rubber', 'Rubber'],
    ]),
    COURT_RULES(),
  ],
  'tennis-court': [
    count('max_players_per_court', 'Most players per court', 1, 6, false, 'players'),
    COURT_RULES(),
  ],
  'volleyball-court': [COURT_RULES()],
  'table-tennis': [COURT_RULES()],
};

/**
 * The launch registry (q1347): the facilities the owner named — volleyball,
 * basketball, pickleball, table tennis, soccer (futsal its own type),
 * billiards, tennis beside the seeded tennis-court category — and the
 * hospitality spaces: function room, restaurant, hotel, beach resort. Every
 * label, option and field is an administrator's to change afterwards.
 */
export const VENUE_TYPE_SEED: readonly VenueTypeSeed[] = [
  {
    key: 'volleyball-court',
    kind: 'sport',
    name: 'Volleyball court',
    description: 'Indoor, beach or grass volleyball.',
    unitNoun: 'court',
    categorySlugs: SPORT_SITES,
    facilityFields: [
      choice(
        'settings',
        'Court settings',
        [
          ['indoor', 'Indoor'],
          ['beach', 'Beach / sand'],
          ['grass', 'Grass'],
        ],
        true,
        true,
      ),
      count('ceiling_height_m', 'Ceiling height (indoor)', 3, 30, false, 'm'),
      yesNo('adjustable_nets', 'Nets adjust in height'),
      yesNo('lighting', 'Lights for evening play'),
      yesNo('balls_available', 'Balls available'),
    ],
    eventFields: [
      choice(
        'format',
        'Format',
        [
          ['indoor', 'Indoor'],
          ['beach', 'Beach'],
          ['grass', 'Grass'],
        ],
        true,
      ),
      count('players_per_side', 'Players per side', 2, 6, true, 'players'),
      choice(
        'session',
        'Session',
        [
          ['recreational', 'Recreational'],
          ['training', 'Training'],
          ['competitive', 'Competitive'],
        ],
        true,
      ),
      count('teams', 'Teams', 2, 32),
      choice('net_height', 'Net height', [
        ['men', 'Men (2.43 m)'],
        ['women', 'Women (2.24 m)'],
        ['mixed', 'Mixed'],
        ['junior', 'Junior'],
      ]),
      yesNo('balls_needed', 'Balls needed from the venue'),
      yesNo('referee_needed', 'Referee needed'),
    ],
  },
  {
    key: 'basketball-court',
    kind: 'sport',
    name: 'Basketball court',
    description: 'Full or half courts.',
    unitNoun: 'court',
    categorySlugs: ['basketball-courts', ...SPORT_SITES],
    facilityFields: [
      choice('setting', 'Setting', SETTING, true),
      choice(
        'court_sizes',
        'Court sizes',
        [
          ['full', 'Full court'],
          ['half', 'Half court'],
        ],
        true,
        true,
      ),
      yesNo('adjustable_hoops', 'Adjustable hoops'),
      yesNo('scoreboard', 'Scoreboard and shot clock'),
      yesNo('lighting', 'Lights for evening play'),
    ],
    eventFields: [
      choice(
        'court',
        'Court',
        [
          ['full', 'Full court'],
          ['half', 'Half court'],
        ],
        true,
      ),
      choice(
        'format',
        'Format',
        [
          ['three_on_three', '3 on 3'],
          ['five_on_five', '5 on 5'],
          ['custom', 'Custom'],
        ],
        true,
      ),
      count('teams', 'Teams', 2, 32),
      count('substitutes_per_team', 'Substitutes per team', 0, 10),
      yesNo('referee_needed', 'Referee needed'),
      yesNo('scorer_needed', 'Scorer / scoreboard operator needed'),
      yesNo('balls_needed', 'Balls needed from the venue'),
    ],
  },
  {
    key: 'pickleball-court',
    kind: 'sport',
    name: 'Pickleball court',
    description: 'Dedicated or shared pickleball courts.',
    unitNoun: 'court',
    categorySlugs: ['pickleball-courts', 'tennis-courts', ...SPORT_SITES],
    facilityFields: [
      choice('setting', 'Setting', SETTING, true),
      choice(
        'lines',
        'Court lines',
        [
          ['permanent', 'Permanent'],
          ['temporary', 'Temporary / shared'],
        ],
        true,
      ),
      choice('nets', 'Nets', [
        ['permanent', 'Permanent'],
        ['portable', 'Portable'],
      ]),
      yesNo('paddle_rental', 'Paddle and ball rental'),
      yesNo('lighting', 'Lights for evening play'),
    ],
    eventFields: [
      count('courts', 'Courts needed', 1, 50, true, 'courts'),
      choice(
        'play',
        'Play',
        [
          ['singles', 'Singles'],
          ['doubles', 'Doubles'],
        ],
        true,
      ),
      choice(
        'session',
        'Session',
        [
          ['open_play', 'Open play'],
          ['round_robin', 'Round robin'],
          ['match_play', 'Match play'],
          ['clinic', 'Clinic'],
        ],
        true,
      ),
      note('skill_range', 'Skill range (e.g. 3.0–3.5)', 40),
      choice('partners', 'Partners', [
        ['fixed', 'Fixed'],
        ['rotating', 'Rotating'],
      ]),
      yesNo('paddle_rental', 'Paddles needed from the venue'),
    ],
  },
  {
    key: 'tennis-court',
    kind: 'sport',
    name: 'Tennis court',
    description: 'Hard, clay or grass tennis courts.',
    unitNoun: 'court',
    categorySlugs: ['tennis-courts', ...SPORT_SITES],
    facilityFields: [
      choice(
        'surface',
        'Surface',
        [
          ['hard', 'Hard'],
          ['clay', 'Clay'],
          ['grass', 'Grass'],
          ['synthetic', 'Synthetic'],
        ],
        true,
      ),
      choice('setting', 'Setting', SETTING, true),
      yesNo('lighting', 'Lights for evening play'),
      yesNo('racket_rental', 'Racket rental'),
    ],
    eventFields: [
      count('courts', 'Courts needed', 1, 50, true, 'courts'),
      choice(
        'play',
        'Play',
        [
          ['singles', 'Singles'],
          ['doubles', 'Doubles'],
        ],
        true,
      ),
      choice(
        'session',
        'Session',
        [
          ['casual', 'Casual'],
          ['training', 'Training'],
          ['match', 'Match'],
          ['tournament', 'Tournament'],
        ],
        true,
      ),
      yesNo('ball_machine', 'Ball machine needed'),
    ],
  },
  {
    key: 'table-tennis',
    kind: 'sport',
    name: 'Table tennis',
    description: 'Table tennis tables.',
    unitNoun: 'table',
    categorySlugs: SPORT_SITES,
    facilityFields: [
      choice('setting', 'Setting', SETTING, true),
      yesNo('barriers', 'Barriers between tables'),
      yesNo('paddles_available', 'Paddles and balls available'),
    ],
    eventFields: [
      count('tables', 'Tables needed', 1, 100, true, 'tables'),
      choice(
        'play',
        'Play',
        [
          ['singles', 'Singles'],
          ['doubles', 'Doubles'],
        ],
        true,
      ),
      choice(
        'session',
        'Session',
        [
          ['practice', 'Practice'],
          ['matches', 'Matches'],
          ['tournament', 'Tournament'],
        ],
        true,
      ),
      choice('skill', 'Skill level', [
        ['beginner', 'Beginner'],
        ['intermediate', 'Intermediate'],
        ['advanced', 'Advanced'],
        ['mixed', 'Mixed'],
      ]),
      yesNo('paddles_needed', 'Paddles needed from the venue'),
    ],
  },
  {
    key: 'soccer-field',
    kind: 'sport',
    name: 'Soccer field',
    description: 'Full fields and subfields for 5- to 11-a-side.',
    unitNoun: 'field',
    categorySlugs: SPORT_SITES,
    facilityFields: [
      choice(
        'surface',
        'Surface',
        [
          ['natural_grass', 'Natural grass'],
          ['artificial_turf', 'Artificial turf'],
          ['other', 'Other'],
        ],
        true,
      ),
      choice(
        'formats',
        'Formats the field takes',
        [
          ['five_a_side', '5-a-side'],
          ['seven_a_side', '7-a-side'],
          ['nine_a_side', '9-a-side'],
          ['eleven_a_side', '11-a-side'],
        ],
        true,
        true,
      ),
      choice('footwear', 'Footwear allowed', [
        ['any', 'Any'],
        ['turf_shoes', 'Turf shoes only'],
        ['moulded_studs', 'Moulded studs'],
      ]),
      yesNo('floodlights', 'Floodlights'),
      yesNo('changing_rooms', 'Changing rooms'),
    ],
    eventFields: [
      choice(
        'format',
        'Format',
        [
          ['five_a_side', '5-a-side'],
          ['seven_a_side', '7-a-side'],
          ['nine_a_side', '9-a-side'],
          ['eleven_a_side', '11-a-side'],
          ['custom', 'Custom'],
        ],
        true,
      ),
      choice(
        'field',
        'Field',
        [
          ['full', 'Full field'],
          ['subfield', 'Subfield'],
        ],
        true,
      ),
      choice(
        'use',
        'Use',
        [
          ['match', 'Match'],
          ['training', 'Training'],
        ],
        true,
      ),
      count('substitutes_per_team', 'Substitutes per team', 0, 12),
      yesNo('referee_needed', 'Referee needed'),
      yesNo('bibs_needed', 'Bibs needed'),
      yesNo('balls_needed', 'Balls needed from the venue'),
    ],
  },
  {
    key: 'futsal-court',
    kind: 'sport',
    name: 'Futsal court',
    description: 'Indoor five-a-side on a hard court, with futsal goals and a low-bounce ball.',
    unitNoun: 'court',
    categorySlugs: SPORT_SITES,
    facilityFields: [
      choice(
        'surface',
        'Surface',
        [
          ['hardwood', 'Hardwood'],
          ['sports_tile', 'Sports tile'],
          ['concrete', 'Concrete'],
          ['other', 'Other'],
        ],
        true,
      ),
      yesNo('futsal_goals', 'Futsal goals (3 × 2 m)'),
      yesNo('balls_available', 'Futsal balls available'),
    ],
    eventFields: [
      count('players_per_side', 'Players per side', 3, 5, true, 'players'),
      choice(
        'use',
        'Use',
        [
          ['match', 'Match'],
          ['training', 'Training'],
        ],
        true,
      ),
      count('teams', 'Teams', 2, 32),
      yesNo('referee_needed', 'Referee needed'),
      yesNo('balls_needed', 'Futsal balls needed from the venue'),
    ],
  },
  {
    key: 'billiards-table',
    kind: 'sport',
    name: 'Billiards table',
    description: 'Pool, snooker and carom tables.',
    unitNoun: 'table',
    categorySlugs: [],
    facilityFields: [
      choice(
        'table_kinds',
        'Tables',
        [
          ['pool_8ft', 'Pool (8 ft)'],
          ['pool_9ft', 'Pool (9 ft)'],
          ['snooker', 'Snooker'],
          ['carom', 'Carom'],
        ],
        true,
        true,
      ),
      yesNo('cues_available', 'House cues available'),
    ],
    eventFields: [
      count('tables', 'Tables needed', 1, 50, true, 'tables'),
      choice(
        'game',
        'Game',
        [
          ['eight_ball', '8-ball'],
          ['nine_ball', '9-ball'],
          ['snooker', 'Snooker'],
          ['carom', 'Carom'],
        ],
        true,
      ),
      choice('format', 'Format', [
        ['casual', 'Casual'],
        ['round_robin', 'Round robin'],
        ['knockout', 'Knockout'],
      ]),
      yesNo('cues_needed', 'Cues needed from the venue'),
    ],
  },
  {
    key: 'function-room',
    kind: 'hospitality',
    name: 'Function room',
    description: 'A room for a party, meeting, seminar or banquet.',
    unitNoun: 'room',
    categorySlugs: ['event-venues', 'conference-facilities', 'banquet-halls', 'hotels'],
    facilityFields: [
      count('max_seated', 'Largest seated layout', 1, 5000, true, 'guests'),
      count('max_standing', 'Largest standing layout', 1, 10000, false, 'guests'),
      choice(
        'catering',
        'Catering',
        [
          ['in_house', 'In-house only'],
          ['outside_allowed', 'Outside caterers allowed'],
          ['none', 'No catering'],
        ],
        true,
      ),
      yesNo('av_equipment', 'Projector and sound system'),
      yesNo('stage', 'Stage'),
    ],
    eventFields: [
      choice(
        'layout',
        'Layout',
        [
          ['banquet', 'Banquet'],
          ['theatre', 'Theatre'],
          ['classroom', 'Classroom'],
          ['cocktail', 'Cocktail / standing'],
          ['u_shape', 'U-shape'],
        ],
        true,
      ),
      count('seated_guests', 'Seated guests', 1, 5000, true, 'guests'),
      choice('catering', 'Catering', [
        ['in_house', 'Venue menu'],
        ['outside', 'Outside caterer'],
        ['none', 'None'],
      ]),
      yesNo('av_needed', 'Projector and sound needed'),
      count('setup_minutes', 'Set-up time before the start', 0, 600, false, 'min'),
    ],
  },
  {
    key: 'restaurant',
    kind: 'hospitality',
    name: 'Restaurant',
    description: 'A table, a private room or an area of a restaurant.',
    unitNoun: 'area',
    categorySlugs: ['restaurants'],
    facilityFields: [
      yesNo('private_room', 'Private dining room'),
      yesNo('outdoor_seating', 'Outdoor seating'),
      yesNo('set_menus', 'Set menus for groups'),
    ],
    eventFields: [
      choice(
        'seating',
        'Seating',
        [
          ['regular', 'Regular tables'],
          ['private_room', 'Private room'],
          ['outdoor', 'Outdoor'],
          ['exclusive', 'Whole restaurant'],
        ],
        true,
      ),
      choice(
        'menu',
        'Menu',
        [
          ['a_la_carte', 'À la carte'],
          ['set_menu', 'Set menu'],
          ['buffet', 'Buffet'],
        ],
        true,
      ),
      choice('occasion', 'Occasion', [
        ['casual', 'Casual'],
        ['birthday', 'Birthday'],
        ['business', 'Business'],
        ['date', 'Date'],
        ['celebration', 'Celebration'],
      ]),
      note('dietary_notes', 'Dietary needs', 200),
    ],
  },
  {
    key: 'hotel',
    kind: 'hospitality',
    name: 'Hotel',
    description: 'Ballroom, poolside, garden or rooms at a hotel.',
    unitNoun: 'space',
    categorySlugs: ['hotels'],
    facilityFields: [
      count('function_rooms', 'Function rooms', 0, 100),
      yesNo('room_block', 'Room blocks for guests'),
      yesNo('pool', 'Pool'),
      yesNo('garden', 'Garden'),
    ],
    eventFields: [
      choice(
        'space',
        'Space',
        [
          ['function_room', 'Function room'],
          ['ballroom', 'Ballroom'],
          ['poolside', 'Poolside'],
          ['garden', 'Garden'],
          ['restaurant', 'Restaurant'],
        ],
        true,
      ),
      count('overnight_rooms', 'Overnight rooms', 0, 500, false, 'rooms'),
      yesNo('catering', 'Catering needed'),
      yesNo('av_needed', 'Projector and sound needed'),
    ],
  },
  {
    key: 'beach-resort',
    kind: 'hospitality',
    name: 'Beach resort',
    description: 'Beachfront, cottages and halls at a resort.',
    unitNoun: 'area',
    categorySlugs: ['beach-resorts'],
    facilityFields: [
      yesNo('beachfront', 'Beachfront'),
      count('cottages', 'Cottages', 0, 500),
      yesNo('day_use', 'Day use without an overnight stay'),
      yesNo('function_hall', 'Function hall'),
    ],
    eventFields: [
      choice(
        'area',
        'Area',
        [
          ['beachfront', 'Beachfront'],
          ['cottage', 'Cottage'],
          ['function_hall', 'Function hall'],
          ['poolside', 'Poolside'],
        ],
        true,
      ),
      choice(
        'stay',
        'Stay',
        [
          ['day_use', 'Day use'],
          ['overnight', 'Overnight'],
        ],
        true,
      ),
      count('cottages_needed', 'Cottages needed', 0, 100),
      choice(
        'activities',
        'Water activities',
        [
          ['kayak', 'Kayak'],
          ['snorkeling', 'Snorkelling'],
          ['island_hopping', 'Island hopping'],
          ['jet_ski', 'Jet ski'],
        ],
        false,
        true,
      ),
    ],
  },
];

/**
 * TASK-243a (`RST-6`, `RST-7`; PRD §12 q1350, ADR-181 §2): the golf course and
 * the bowling center, from the owner's research. A list of its own, inserted by
 * its own migration once their categories exist, so the TASK-240 migration never
 * writes them on a fresh database open to every venue. Every field stays the
 * administrator's to change.
 */
export const VENUE_TYPE_SEED_GOLF_BOWLING: readonly VenueTypeSeed[] = [
  {
    key: 'golf-course',
    kind: 'sport',
    name: 'Golf course',
    description:
      'Sold by player place at scheduled tee times, never as an exclusive rental of the whole course.',
    unitNoun: 'course',
    bookingModel: 'places',
    categorySlugs: ['golf-courses'],
    facilityFields: [
      choice(
        'access',
        'Access',
        [
          ['public', 'Public'],
          ['semi_private', 'Semi-private'],
          ['private', 'Private (members and guests)'],
          ['resort', 'Resort'],
        ],
        true,
      ),
      choice(
        'holes',
        'Rounds offered',
        [
          ['nine', '9 holes'],
          ['eighteen', '18 holes'],
        ],
        true,
        true,
      ),
      count('par', 'Par (18 holes)', 27, 80),
      count('players_per_tee_time', 'Players per tee time', 1, 6, true, 'players'),
      count('tee_interval_min', 'Minutes between tee times', 5, 30, false, 'min'),
      choice(
        'pairing',
        'Pairing',
        [
          ['open', 'Open places may be sold to other golfers'],
          ['exclusive_option', 'Groups may reserve the whole tee time'],
          ['exclusive_only', 'Every tee time is one group'],
        ],
        true,
      ),
      choice(
        'carts',
        'Carts',
        [
          ['walking_ok', 'Walking allowed, carts optional'],
          ['cart_required', 'Cart required'],
          ['cart_included', 'Cart included in the green fee'],
          ['no_carts', 'Walking only'],
        ],
        true,
      ),
      choice('cart_price_basis', 'Cart price', [
        ['per_cart', 'Per cart'],
        ['per_rider', 'Per rider sharing a cart'],
      ]),
      choice('caddies', 'Caddies', [
        ['none', 'None'],
        ['optional', 'Optional'],
        ['required', 'Required'],
      ]),
      yesNo('rental_clubs', 'Rental club sets (left and right handed)'),
      choice(
        'facilities',
        'Facilities',
        [
          ['driving_range', 'Driving range'],
          ['practice_green', 'Practice green'],
          ['pro_shop', 'Pro shop'],
          ['restaurant', 'Restaurant'],
          ['lockers', 'Lockers and showers'],
          ['meeting_room', 'Meeting room'],
        ],
        false,
        true,
      ),
      count('check_in_lead_min', 'Check in before the tee time', 0, 120, false, 'min'),
      note('dress_code', 'Dress code and footwear', 200),
      note('weather_policy', 'Weather, frost and rain-check policy', 300),
      yesNo('handicap_required', 'Handicap required to play'),
    ],
    eventFields: [
      count('players', 'Players', 1, 200, true, 'players'),
      choice(
        'holes',
        'Holes',
        [
          ['nine', '9 holes'],
          ['eighteen', '18 holes'],
        ],
        true,
      ),
      choice(
        'group',
        'Booking',
        [
          ['places', 'Book player places (open places may be paired)'],
          ['exclusive', 'Reserve an exclusive group, where the course offers it'],
          ['outing', 'Request an outing or tournament'],
        ],
        true,
      ),
      count('tee_times', 'Tee times needed', 1, 40, false, 'tee times'),
      choice('carts', 'Carts', [
        ['walking', 'Walking'],
        ['shared', 'Shared carts'],
        ['private', 'One cart each'],
      ]),
      count('rental_sets', 'Rental club sets', 0, 40, false, 'sets'),
      yesNo('caddie_wanted', 'Caddie wanted'),
      choice('format', 'Format', [
        ['casual', 'Casual round'],
        ['scramble', 'Scramble'],
        ['stroke_play', 'Stroke play'],
        ['match_play', 'Match play'],
        ['custom', 'Custom'],
      ]),
      choice('start', 'Start', [
        ['standard', 'Standard tee times'],
        ['shotgun', 'Shotgun start (outings)'],
      ]),
      note('outing_services', 'Outing services (catering, signage, scoring, room)', 300),
    ],
  },
  {
    key: 'bowling-center',
    kind: 'sport',
    name: 'Bowling center',
    description: 'Lanes booked by time, side by side for a group, with shoes, bumpers and parties.',
    unitNoun: 'lane',
    categorySlugs: ['bowling-alleys'],
    facilityFields: [
      choice(
        'variant',
        'Bowling',
        [
          ['ten_pin', 'Ten-pin'],
          ['duckpin', 'Duckpin'],
          ['candlepin', 'Candlepin'],
          ['nine_pin', 'Nine-pin'],
        ],
        true,
      ),
      count('max_bowlers_per_lane', 'Most bowlers per lane', 1, 10, true, 'bowlers'),
      yesNo('vip_lanes', 'VIP or private-area lanes'),
      yesNo('bumpers', 'Bumpers'),
      yesNo('ramps', 'Ball ramps for accessibility'),
      choice(
        'shoes',
        'Shoes',
        [
          ['included', 'Rental shoes included'],
          ['extra', 'Rental shoes extra'],
          ['own_only', 'Own bowling shoes only'],
        ],
        true,
      ),
      yesNo('lightweight_balls', 'Lightweight and children’s balls'),
      yesNo('party_room', 'Party room'),
      choice('food', 'Food and drink', [
        ['menu', 'Menu and packages'],
        ['snacks', 'Snacks only'],
        ['none', 'None'],
      ]),
      yesNo('outside_food', 'Outside food or cake allowed'),
      choice('booking_products', 'Sold as', [
        ['lane_hour', 'Lane by the hour'],
        ['per_game', 'Per person per game'],
        ['package', 'Packages'],
      ]),
      note('late_policy', 'Late arrival and time-limit policy', 300),
    ],
    eventFields: [
      count('bowlers', 'Bowlers', 1, 300, true, 'bowlers'),
      count('lanes', 'Lanes needed', 1, 60, false, 'lanes'),
      count('spectators', 'Spectators', 0, 300),
      count('children', 'Children among the bowlers', 0, 300),
      count('shoe_rentals', 'Shoe rentals', 0, 300),
      yesNo('bumpers_needed', 'Bumpers needed'),
      choice('visit', 'Visit', [
        ['casual', 'Casual bowling'],
        ['birthday', 'Birthday party'],
        ['corporate', 'Corporate event'],
        ['league', 'League night'],
        ['tournament', 'Tournament'],
        ['private_hire', 'Private hire'],
      ]),
      yesNo('party_room_needed', 'Party room needed'),
      note('food', 'Food and drink (package, cake, dietary needs)', 300),
    ],
  },
];
