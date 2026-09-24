/**
 * Event templates (P87b · TASK-087b; `EVT-10` "Pro templates", feature map §11
 * row 13 "Event templates (Pro) — Create/apply — Template versioning,
 * availability", §27 row 2 "Pro event templates"; ADR-107).
 *
 * ## A template is not an event
 *
 * `template` is in `EVENT_TYPES` as a **capability name** — the row of
 * `EVENT_TYPE_RULES` that pairs `event.create.template` with the
 * `event_templates` flag. It is not a kind of `events` row, and P87b narrows
 * `events_type_check` to `CREATABLE_EVENT_TYPES` to say so in the database. A
 * template has no date, no participants, no status and no place in anybody's
 * calendar; it is a saved set of answers to the event form, and applying it
 * produces an ordinary event of the kind it names.
 *
 * ## The content is exactly what `POST /events/:id/copy` carries
 *
 * `EventService.copy`'s own summary is *"Kind, format, place, themes and hosts
 * are copied; participants and the date are not"* — which is already this
 * repository's answer to "what carries over from one event to the next". A
 * template is that answer, saved and named, so `EventTemplateContentSchema`
 * holds that field set and nothing else. Two deliberate differences:
 *
 * - **the kind is not in the content.** It is `event_templates.produces_type`,
 *   a column, because the apply route has to resolve `event.create.<kind>`
 *   before it parses anything.
 * - **the group is not in the content.** `copy` reads a live event, so its
 *   `group_id` is a group that exists; a blueprint saved in March and applied
 *   in September would carry a group the organizer may have left or that may
 *   have been removed. The group is chosen when the template is applied.
 *
 * `eventTemplateEventFields` is the one place the content becomes create-event
 * input. `EventTemplateService.apply` spreads its result straight into
 * `EventService.create`, whose parameter is `CreateEventInput` — so a field a
 * template could hold and `create` would refuse is a compile error rather than
 * a 400 somebody meets.
 *
 * ## Versioning
 *
 * `notification_templates` carries a `version` **counter** and no history, and
 * its entity says why: `CFG-2` already writes an `admin_audit` row carrying
 * `before` and `after` for every administrator's edit, and *"a second table
 * would be a copy of it that can disagree with it"*. That argument does not
 * reach here. An event template is edited by the **organizer**, which writes no
 * audit row and should not — so a counter alone would name versions nobody can
 * read. `ai_prompts` is the precedent that applies: an immutable row per
 * version, `UNIQUE (key, version)`, never rewritten.
 *
 * So `event_template_versions` holds every saved body, `event_templates.version`
 * is the current one, and `event_template_applications` records which version
 * produced which event. The version number is a column on the parent bumped
 * under the lock every writer takes (P58), not a count of children.
 */

import { z } from 'zod';

import { EventHostSchema } from './event-wire.js';
import { CreatableEventTypeSchema } from './event.js';
import { CurrencyCodeSchema, IdSchema, IsoDateTimeSchema } from './primitives.js';
import { EventFormatSchema } from './search.js';

/* ------------------------------------------------------------------ content */

/**
 * One saved set of answers to the event form.
 *
 * Total rather than partial: every field is present, `null` where the template
 * says nothing, so a `.strict()` parse of the stored `jsonb` is exact and a
 * field added later cannot be silently absent from half the rows.
 */
export const EventTemplateContentSchema = z
  .object({
    title: z.string().nullable(),
    description: z.string().nullable(),
    durationMin: z.int().min(1).nullable(),
    /** IANA zone. `null` leaves it to the event. */
    timezone: z.string().nullable(),
    format: EventFormatSchema,
    isPaid: z.boolean(),
    onlineLinkHidden: z.boolean(),
    venueBusinessId: IdSchema.nullable(),
    locationId: IdSchema.nullable(),
    address: z.string().nullable(),
    /** Feature map §11's "how to find us". */
    directions: z.string().nullable(),
    categoryId: IdSchema.nullable(),
    /** `null` resolves from the location when the template is applied. */
    currency: CurrencyCodeSchema.nullable(),
    themeProductIds: z.array(IdSchema),
    topicIds: z.array(IdSchema),
    hosts: z.array(EventHostSchema),
  })
  .strict();
export type EventTemplateContent = z.infer<typeof EventTemplateContentSchema>;

/**
 * What a writer sends. Everything is optional; the gaps become the defaults
 * below.
 *
 * `hosts` is its own shape rather than `EventHostSchema.partial()`: a host's
 * `userId` is absent on the wire (a speaker who is not an account) and `null`
 * in the stored body, and `eventTemplateContent` is where the one becomes the
 * other. `AddParticipantDto` and `EventHostDto` make the same distinction.
 */
export const EventTemplateHostInputSchema = z
  .object({
    userId: IdSchema.nullish(),
    name: z.string(),
    role: EventHostSchema.shape.role,
  })
  .strict();

export const EventTemplateContentInputSchema = EventTemplateContentSchema.partial()
  .extend({ hosts: z.array(EventTemplateHostInputSchema).optional() })
  .strict();
export type EventTemplateContentInput = z.infer<typeof EventTemplateContentInputSchema>;

/**
 * The shape an empty template has: an in-person, free event with a hidden
 * online link and nothing else said.
 *
 * The same three defaults `EventService.create` applies when a field is absent
 * (`format: 'in_person'`, `isPaid: false`, `onlineLinkHidden: true`), so a
 * template that says nothing about them produces the event an organizer would
 * have got by leaving the form alone.
 */
export function eventTemplateContent(input: EventTemplateContentInput): EventTemplateContent {
  return {
    title: input.title ?? null,
    description: input.description ?? null,
    durationMin: input.durationMin ?? null,
    timezone: input.timezone ?? null,
    format: input.format ?? 'in_person',
    isPaid: input.isPaid ?? false,
    onlineLinkHidden: input.onlineLinkHidden ?? true,
    venueBusinessId: input.venueBusinessId ?? null,
    locationId: input.locationId ?? null,
    address: input.address ?? null,
    directions: input.directions ?? null,
    categoryId: input.categoryId ?? null,
    currency: input.currency ?? null,
    themeProductIds: input.themeProductIds ?? [],
    topicIds: input.topicIds ?? [],
    hosts: (input.hosts ?? []).map((host) => ({
      userId: host.userId ?? null,
      name: host.name,
      role: host.role,
    })),
  };
}

/** What `eventTemplateEventFields` produces: the content with its nulls dropped. */
export interface EventTemplateEventFields {
  readonly title?: string;
  readonly description?: string;
  readonly durationMin?: number;
  readonly timezone?: string;
  readonly format: z.infer<typeof EventFormatSchema>;
  readonly isPaid: boolean;
  readonly onlineLinkHidden: boolean;
  readonly venueBusinessId?: string;
  readonly locationId?: string;
  readonly address?: string;
  readonly directions?: string;
  readonly categoryId?: string;
  readonly currency?: string;
  readonly themeProductIds: string[];
  readonly topicIds: string[];
  readonly hosts: {
    readonly userId?: string;
    readonly name: string;
    readonly role: EventTemplateContent['hosts'][number]['role'];
  }[];
}

/**
 * The content as create-event input.
 *
 * `CreateEventInput` spells an absent field `?:` rather than `| null`, and the
 * difference matters: `create` reads `input.venueBusinessId !== undefined` to
 * decide whether to check a venue at all. So a `null` here has to *disappear*,
 * not be passed through, or an empty template would ask the service to verify
 * a venue that is not there.
 */
export function eventTemplateEventFields(content: EventTemplateContent): EventTemplateEventFields {
  return {
    ...(content.title === null ? {} : { title: content.title }),
    ...(content.description === null ? {} : { description: content.description }),
    ...(content.durationMin === null ? {} : { durationMin: content.durationMin }),
    ...(content.timezone === null ? {} : { timezone: content.timezone }),
    format: content.format,
    isPaid: content.isPaid,
    onlineLinkHidden: content.onlineLinkHidden,
    ...(content.venueBusinessId === null ? {} : { venueBusinessId: content.venueBusinessId }),
    ...(content.locationId === null ? {} : { locationId: content.locationId }),
    ...(content.address === null ? {} : { address: content.address }),
    ...(content.directions === null ? {} : { directions: content.directions }),
    ...(content.categoryId === null ? {} : { categoryId: content.categoryId }),
    ...(content.currency === null ? {} : { currency: content.currency }),
    themeProductIds: [...content.themeProductIds],
    topicIds: [...content.topicIds],
    hosts: content.hosts.map((host) =>
      host.userId === null
        ? { name: host.name, role: host.role }
        : { userId: host.userId, name: host.name, role: host.role },
    ),
  };
}

/* --------------------------------------------------------------------- wire */

/** One saved version. Immutable: an edit writes the next one. */
export const EventTemplateVersionSchema = z
  .object({
    version: z.int().positive(),
    content: EventTemplateContentSchema,
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type EventTemplateVersion = z.infer<typeof EventTemplateVersionSchema>;

/** One template as its owner reads it. `versions` only on a single-template read. */
export const EventTemplateSchema = z
  .object({
    id: IdSchema,
    name: z.string(),
    producesType: CreatableEventTypeSchema,
    version: z.int().positive(),
    content: EventTemplateContentSchema,
    /** Events made from it that still exist. Recomputed, never incremented. */
    appliedCount: z.int().min(0),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
    versions: z.array(EventTemplateVersionSchema).optional(),
  })
  .strict();
export type EventTemplate = z.infer<typeof EventTemplateSchema>;

export const EventTemplatePageSchema = z
  .object({
    items: z.array(EventTemplateSchema),
    total: z.int().min(0),
    /** How many this account may keep (`event.max_templates`), for the form. */
    max: z.int().min(1),
  })
  .strict();
export type EventTemplatePage = z.infer<typeof EventTemplatePageSchema>;

/* -------------------------------------------------------------------- admin */

/**
 * §11's Super Admin column, "availability".
 *
 * Every part of it is owned by another console — the flag by System ▸ Feature
 * Flags, the capability by Subscriptions ▸ Entitlements, the cap by Central
 * Settings — so this is resolved and *explained*, never edited here (P54).
 */
export const EventTemplateAvailabilitySchema = z
  .object({
    featureKey: z.literal('event.create.template'),
    flagKey: z.literal('event_templates'),
    /** Resolved globally, with no country and no plan — `/admin/events/rules`' posture. */
    flagOn: z.boolean(),
    maxPerOwner: z.int().min(1),
  })
  .strict();
export type EventTemplateAvailability = z.infer<typeof EventTemplateAvailabilitySchema>;

/** One template on §40's Events ▸ Templates. */
export const AdminEventTemplateSchema = z
  .object({
    id: IdSchema,
    name: z.string(),
    producesType: CreatableEventTypeSchema,
    version: z.int().positive(),
    /** `null` once the owner's account is erased. */
    ownerUserId: IdSchema.nullable(),
    appliedCount: z.int().min(0),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
    versions: z.array(EventTemplateVersionSchema).optional(),
  })
  .strict();
export type AdminEventTemplate = z.infer<typeof AdminEventTemplateSchema>;

export const AdminEventTemplatesSchema = z
  .object({
    items: z.array(AdminEventTemplateSchema),
    total: z.int().min(0),
    availability: EventTemplateAvailabilitySchema,
  })
  .strict();
export type AdminEventTemplates = z.infer<typeof AdminEventTemplatesSchema>;
