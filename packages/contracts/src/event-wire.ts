/**
 * P52 · the event as a client reads it (`EVT-1`..`EVT-9`, feature map §11).
 *
 * `event.ts` holds the aggregate's vocabulary and the write shapes; this file
 * holds what `apps/api` **sends**, so `apps/web` (and later `apps/mobile`) parse
 * every response rather than casting it. Each schema is written against the
 * mapper that builds the body — `toEventResponse`, `toOrganizerEventResponse`,
 * `toParticipantResponse` in `modules/event/dto/event-response.dto.ts` — and
 * `test/event-wire.test.ts` holds the two in step. P51 found a schema that had
 * described a row for months because nothing parsed with it; these are parsed
 * on every page.
 *
 * Plus the one read P52 added (`GET /events/form-rules`): the limits the form
 * enforces, resolved from `config` for this caller, so the form states the same
 * numbers the service applies instead of restating defaults.
 */

import { z } from 'zod';

import { INTEGRATION_CONNECTION_STATUSES } from './event-calendar.js';
import { ONLINE_ACCESS_REASONS } from './event-online.js';
import {
  EventHostRoleSchema,
  EventParticipantStatusSchema,
  EventStatusSchema,
  EventTypeSchema,
  eventStateSchema,
} from './event.js';
import { EventAlbumSummarySchema, ReviewComposerSchema } from './event-comments.js';
import { CurrencyCodeSchema, IdSchema, IsoDateTimeSchema } from './primitives.js';
import { EventFormatSchema } from './search.js';

export const EventHostSchema = z
  .object({ userId: IdSchema.nullable(), name: z.string(), role: EventHostRoleSchema })
  .strict();
export type EventHost = z.infer<typeof EventHostSchema>;

/** What a viewer sees of an online or hybrid event. `reason` is `null` on a list. */
export const OnlineAccessSchema = z
  .object({
    provider: z.string().nullable(),
    linkHidden: z.boolean(),
    reason: z.enum(ONLINE_ACCESS_REASONS).nullable(),
    url: z.string().nullable(),
    password: z.string().nullable(),
    instructions: z.string().nullable(),
  })
  .strict();
export type OnlineAccess = z.infer<typeof OnlineAccessSchema>;

const eventShape = {
  id: IdSchema,
  type: EventTypeSchema,
  status: EventStatusSchema,
  groupId: IdSchema.nullable(),
  /**
   * `NET-1` (P100b): a network event's Pro Network, `groupId` then being its
   * home group. The API has sent both since P100b; they were missing here, so
   * this strict schema refused **every** event read and create on the web and
   * the phone until TASK-100j found it. Defaulted so a view from the release
   * before still parses.
   */
  networkId: IdSchema.nullable().default(null),
  /** P100b: the groups a network event runs in, the home group first. */
  networkGroupIds: z.array(IdSchema).nullable().default(null),
  organizerUserId: IdSchema.nullable(),
  title: z.string().nullable(),
  description: z.string().nullable(),
  startsAt: IsoDateTimeSchema.nullable(),
  durationMin: z.int().min(0).nullable(),
  timezone: z.string().nullable(),
  format: EventFormatSchema,
  isPaid: z.boolean(),
  venueBusinessId: IdSchema.nullable(),
  locationId: IdSchema.nullable(),
  address: z.string().nullable(),
  directions: z.string().nullable(),
  categoryId: IdSchema.nullable(),
  coverMediaId: IdSchema.nullable(),
  currency: CurrencyCodeSchema,
  createdFromProductId: IdSchema.nullable(),
  themeProductIds: z.array(IdSchema),
  topicIds: z.array(IdSchema),
  hosts: z.array(EventHostSchema),
  publishedAt: IsoDateTimeSchema.nullable(),
  cancelledAt: IsoDateTimeSchema.nullable(),
  cancelReason: z.string().nullable(),
  online: OnlineAccessSchema.nullable(),
  seriesId: IdSchema.nullable(),
  occurrenceStartsAt: IsoDateTimeSchema.nullable(),
  /** Single-event reads only. */
  saved: z.boolean().optional(),
  album: EventAlbumSummarySchema.optional(),
  reviewComposer: ReviewComposerSchema.optional(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
};

/** `GET /events/:eventId` for somebody who may see it but not change it; every list row. */
export const EventSchema = z.object(eventShape).strict();
export type PublicEvent = z.infer<typeof EventSchema>;

/** The same event for somebody who may change it (`EventAccess.canEdit`). */
export const OrganizerEventSchema = z
  .object({
    ...eventShape,
    onlineUrl: z.string().nullable(),
    onlinePassword: z.string().nullable(),
    onlineInstructions: z.string().nullable(),
    onlineLinkHidden: z.boolean(),
    hasManagedMeeting: z.boolean(),
    seriesDetached: z.boolean(),
    /** PDD §8.1's negotiation state. */
    state: eventStateSchema,
  })
  .strict();
export type OrganizerEvent = z.infer<typeof OrganizerEventSchema>;

/**
 * Either view. The organizer view is tried first because it is the strict
 * superset: a public body fails it on the missing keys and falls through.
 */
export const EventViewSchema = z.union([OrganizerEventSchema, EventSchema]);
export type EventView = z.infer<typeof EventViewSchema>;

export function isOrganizerEvent(view: EventView): view is OrganizerEvent {
  return 'state' in view;
}

/** `GET /me/events?list=` — feature map §11's personal calendar. */
export const EventPageSchema = z
  .object({
    items: z.array(EventSchema),
    total: z.int().min(0),
    pending: z.string().optional(),
  })
  .strict();
export type EventPage = z.infer<typeof EventPageSchema>;

/** `GET /events/:eventId/participants` — organizer only, because it carries addresses. */
export const EventParticipantSchema = z
  .object({
    id: IdSchema,
    userId: IdSchema.nullable(),
    name: z.string(),
    email: z.string().nullable(),
    phone: z.string().nullable(),
    status: EventParticipantStatusSchema,
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type EventParticipant = z.infer<typeof EventParticipantSchema>;

export const EventParticipantListSchema = z.array(EventParticipantSchema);

/** `PUT /events/:eventId/save`. */
export const SavedEventSchema = z
  .object({ saved: z.boolean(), savedAt: IsoDateTimeSchema })
  .strict();

/** `GET /me/calendar/feed`. */
export const CalendarFeedStatusSchema = z
  .object({
    active: z.boolean(),
    createdAt: IsoDateTimeSchema.nullable(),
    lastUsedAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type CalendarFeedStatus = z.infer<typeof CalendarFeedStatusSchema>;

/** `POST /me/calendar/feed` — the subscription URL, shown once. */
export const CalendarFeedIssuedSchema = z.object({ url: z.url() }).strict();

/** `GET /me/integrations` rows. */
export const IntegrationConnectionSchema = z
  .object({
    provider: z.string(),
    available: z.boolean(),
    connected: z.boolean(),
    status: z.enum(INTEGRATION_CONNECTION_STATUSES).nullable(),
    connectedAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type IntegrationConnection = z.infer<typeof IntegrationConnectionSchema>;

export const IntegrationStartSchema = z
  .object({ authorizationUrl: z.url(), expiresAt: IsoDateTimeSchema })
  .strict();

/*
 * ---------------------------------------------------------------------------
 * `GET /events/form-rules` (P52)
 * ---------------------------------------------------------------------------
 */

/**
 * The limits the event form states, resolved for the caller from `config`
 * (`event.max_theme_products`, `taxonomy.max_topics_per_event`,
 * `event.max_participants`, `event.title_max_length`,
 * `event.description_max_length`). A display of the rules, never their
 * enforcement: the service applies the same rows on every write.
 */
export const EventFormRulesSchema = z
  .object({
    maxThemeProducts: z.int().min(0),
    /** TASK-240: `event.min_theme_products`. Defaulted for the release before. */
    minThemeProducts: z.int().min(0).default(0),
    maxTopics: z.int().min(0),
    maxParticipants: z.int().min(0),
    titleMaxLength: z.int().min(1),
    descriptionMaxLength: z.int().min(1),
  })
  .strict();
export type EventFormRules = z.infer<typeof EventFormRulesSchema>;
