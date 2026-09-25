/**
 * The wire shapes of feature map §40's **Groups**, **Events** and
 * **RSVPs & Attendance** consoles (P55 · TASK-055).
 *
 * Five screens' worth of rows owned by five different modules — `group`,
 * `event`, `costshare`, `restaurant` and `rsvp` — read by one console. This
 * file is where their *admin* shapes live, for the same reason `admin-users.ts`
 * exists: `apps/admin` parses every response it renders, and a schema nothing
 * parses with drifts silently (the lesson P51 recorded when `GroupSchema` had
 * described the row rather than the response for nine prompts).
 *
 * ## Every row here is derived, never restated
 *
 * `AdminGroupSchema` extends `GroupSchema`; `AdminEventSchema` picks out of
 * `event-wire.ts`'s event shape; the proposal detail's rounds **are**
 * `ProposalRoundViewSchema`; a venue booking **is** `VenueBookingSchema` and an
 * RSVP **is** `RsvpViewSchema`. A restated object would be a second place for
 * `status` to stop being an enum, and the whole point of a console over five
 * modules is that it shows what those modules actually hold.
 *
 * ## What a list deliberately does not carry
 *
 * `AdminEventSchema` has no `online` bundle, no `onlineUrl`, no description and
 * no participant identifiers. P49's rule is that a value only some viewers may
 * see gets one decision service (`EventOnlineAccess`) and that **lists never
 * carry it**; being an administrator does not make a list the right place for a
 * meeting password. The same asymmetry `AdminUserSummary` applies to addresses
 * applies here: an operator who needs the detail opens the row.
 *
 * ## Reading is `permission.community.read`; deciding is not
 *
 * Every route these shapes come back from is `@AdminOnly()` +
 * `@RequiresPermission('permission.community.read')`, which is non-mutating —
 * so the Read-only Auditor holds it by derivation (PRD §12 q220). The two
 * consoles that *decide* something (a group's approval and status, a scheme
 * row) keep `permission.community.manage` and `permission.config.edit`
 * respectively, and their shapes live with their own modules.
 */

import { z } from 'zod';

import { CostShareEventTypeSchema, CostShareSchemeOptionSchema } from './cost-share.js';
import {
  costShareSchemeSchema,
  eventStateSchema,
  EventStatusSchema,
  EventTypeSchema,
} from './event.js';
import { EventFormRulesSchema, EventSchema } from './event-wire.js';
import { GroupSchema } from './group.js';
import { IdSchema, IsoDateTimeSchema } from './primitives.js';
import { ParticipantResponseSchema } from './proposals.js';
import { RsvpViewSchema } from './rsvp.js';
import { EventFormatSchema } from './search.js';
import { PolicyFindingSchema } from './trust.js';
import { VenueBookingSchema } from './venue-booking.js';

/*
 * ---------------------------------------------------------------------------
 * Groups — §40 "Groups ├ All ├ Pending Approval ├ Private ├ Roles ├
 * Discussions ├ Group Reviews" (`GRP-1`, `GRP-2`, `GRP-4`)
 * ---------------------------------------------------------------------------
 */

/**
 * A group as the reviewer is shown it: the row, plus what the policy scan and
 * the duplicate detector found when it was submitted, plus the decision.
 *
 * The evidence is the reason this is not simply `GroupSchema`. §10's approval
 * queue is a screen where somebody decides, and a decision made without the
 * findings in front of it is a rubber stamp.
 */
export const AdminGroupSchema = GroupSchema.extend({
  decisionNote: z.string().nullable(),
  decidedBy: IdSchema.nullable(),
  decidedAt: IsoDateTimeSchema.nullable(),
  duplicateOfId: IdSchema.nullable(),
  duplicateScore: z.number().nullable(),
  policyFindings: z.array(PolicyFindingSchema),
  createdBy: IdSchema.nullable(),
}).strict();
export type AdminGroup = z.infer<typeof AdminGroupSchema>;

export const AdminGroupListSchema = z
  .object({ items: z.array(AdminGroupSchema), total: z.int().min(0) })
  .strict();
export type AdminGroupList = z.infer<typeof AdminGroupListSchema>;

/*
 * ---------------------------------------------------------------------------
 * Events — §40 "Events ├ All ├ Meetup Events ├ Date Events ├ Community/Elite ├
 * Online/Hybrid/Recurring ├ Paid ├ Templates ├ Cost-Share Proposals ├ Venue
 * Bookings" (`EVT-1`..`EVT-8`)
 * ---------------------------------------------------------------------------
 */

/**
 * One event in an admin list.
 *
 * Both state columns, because they answer different questions and P43's header
 * says so: `status` is publication (what the indexer and the calendar read) and
 * `state` is PDD §8.1's negotiation machine (what cost-share drives). A console
 * that showed one of them would make "published but never confirmed" invisible.
 */
export const AdminEventSchema = EventSchema.pick({
  id: true,
  type: true,
  status: true,
  groupId: true,
  organizerUserId: true,
  title: true,
  startsAt: true,
  durationMin: true,
  timezone: true,
  format: true,
  isPaid: true,
  venueBusinessId: true,
  currency: true,
  createdFromProductId: true,
  seriesId: true,
  occurrenceStartsAt: true,
  publishedAt: true,
  cancelledAt: true,
  cancelReason: true,
  createdAt: true,
  updatedAt: true,
})
  .extend({
    /** PDD §8.1's negotiation state; `Draft` for every event that never sent one. */
    state: eventStateSchema,
    /** Null until a cost share is chosen. */
    costSchemeId: IdSchema.nullable(),
  })
  .strict();
export type AdminEvent = z.infer<typeof AdminEventSchema>;

export const AdminEventListSchema = z
  .object({ items: z.array(AdminEventSchema), total: z.int().min(0) })
  .strict();
export type AdminEventList = z.infer<typeof AdminEventListSchema>;

/**
 * One row of `EVENT_TYPE_RULES` with its flag resolved.
 *
 * Feature map §11's Super Admin column asks for "event type rules" and "flags",
 * and they are two halves of one answer: a kind is creatable when its feature
 * key is entitled **and** its flag is on. The catalogue is compiled in and the
 * flag is a row somebody edits, so only the server can say what the pair
 * currently amounts to — which is why this is a read rather than a table the
 * console restates.
 *
 * `flagOn` is `true` for a kind whose `flagKey` is `null`: nothing gates it, so
 * nothing can turn it off.
 */
export const EventTypeRuleStateSchema = z
  .object({
    type: EventTypeSchema,
    featureKey: z.string().min(1),
    flagKey: z.string().min(1).nullable(),
    flagOn: z.boolean(),
    /** True when this kind may not belong to a group (`STANDALONE_ONLY_EVENT_TYPES`). */
    standaloneOnly: z.boolean(),
    /** True when this kind never enters `event_index` (`UNINDEXED_EVENT_TYPES`). */
    unindexed: z.boolean(),
  })
  .strict();
export type EventTypeRuleState = z.infer<typeof EventTypeRuleStateSchema>;

/**
 * `GET /admin/events/rules` — §11's "event type rules/flags" and "editor /
 * character limits" on one read.
 *
 * `limits` is exactly `EventFormRulesSchema`'s five numbers, resolved through
 * the same `formRules(config)` helper `GET /events/form-rules` uses, so the
 * console cannot state a limit the form does not enforce. `attributeFeatureKeys`
 * is `EVENT_ATTRIBUTE_FEATURE_KEYS` — the capabilities an online, hybrid or
 * paid event needs *on top of* its kind (ADR-051), which is the half of §11's
 * "types" that is not a kind at all.
 */
export const AdminEventRulesSchema = z
  .object({
    types: z.array(EventTypeRuleStateSchema),
    attributeFeatureKeys: z
      .object({ online: z.string(), hybrid: z.string(), paid: z.string() })
      .strict(),
    limits: EventFormRulesSchema,
  })
  .strict();
export type AdminEventRules = z.infer<typeof AdminEventRulesSchema>;

/**
 * `GET /admin/community/events/rules` — what the staff console may make an
 * official community event (P88c · `SOC-4`; ADR-114).
 *
 * An official event is asked of **switches, never of a staff member's plan**,
 * so what the console can offer is three flag resolutions and three fixed
 * refusals. Resolved at the **global** scope, like `AdminEventRulesSchema`'s
 * flags: a per-country rollout is System ▸ Feature Flags' to show, and the
 * create asks again for the event's own country.
 *
 * - `flagOn` — `community_events`: off stops new official events (create and
 *   publish) and nothing already running.
 * - `formats` — the formats whose switch is on (`in_person` always is).
 * - `paid`, `venueBooking` — always `false`: nothing names who is paid for an
 *   official event's tickets or charged a venue's deposit (PRD §12 q701).
 * - `standalone` — always `true`: an official event is not a group's (q702).
 * - `limits` — the editor's limits, from the same helper as the consumer form.
 */
export const AdminOfficialEventRulesSchema = z
  .object({
    featureKey: z.literal('event.create.community'),
    flagKey: z.literal('community_events'),
    flagOn: z.boolean(),
    permission: z.literal('permission.community.manage'),
    formats: z.array(EventFormatSchema),
    paid: z.literal(false),
    venueBooking: z.literal(false),
    standalone: z.literal(true),
    limits: EventFormRulesSchema,
  })
  .strict();
export type AdminOfficialEventRules = z.infer<typeof AdminOfficialEventRulesSchema>;

/**
 * Which events an admin list asks for.
 *
 * Every field is a column of `events`, which is what lets the six §40 screens
 * be six query strings over one route rather than six routes: *Meetup Events*
 * is `?type=meetup`, *Community/Elite* is `?type=community&type=elite_only`,
 * *Online/Hybrid/Recurring* is `?format=online&format=hybrid` or
 * `?recurring=true`, and *All* is no filter at all.
 */
export const AdminEventQuerySchema = z
  .object({
    type: z.array(EventTypeSchema).optional(),
    status: z.array(EventStatusSchema).optional(),
    state: eventStateSchema.optional(),
    format: z.array(EventFormatSchema).optional(),
    isPaid: z.boolean().optional(),
    /** `true` selects occurrences of a series; `false` selects events with no series. */
    recurring: z.boolean().optional(),
    groupId: IdSchema.optional(),
    organizerUserId: IdSchema.optional(),
    /** Matched against the title. */
    q: z.string().trim().min(1).max(200).optional(),
    limit: z.int().min(1).max(100).optional(),
    offset: z.int().min(0).optional(),
  })
  .strict();
export type AdminEventQuery = z.infer<typeof AdminEventQuerySchema>;

/*
 * ---------------------------------------------------------------------------
 * Cost-Share Proposals — §40 "Events ├ Cost-Share Proposals" (`CS-1`..`CS-7`,
 * `CS-9`'s tables; its charts are P89's)
 * ---------------------------------------------------------------------------
 */

/**
 * One negotiation in the list.
 *
 * The counts are PDD §8.1's four participant statuses, which together are the
 * acceptance and counter-proposal rates `CS-9` asks to visualize — this task
 * ships the rows they are computed from, and P89 the charts.
 */
export const AdminProposalSchema = z
  .object({
    eventId: IdSchema,
    eventTitle: z.string().nullable(),
    eventType: CostShareEventTypeSchema,
    organizerUserId: IdSchema.nullable(),
    state: eventStateSchema,
    scheme: costShareSchemeSchema.nullable(),
    startsAt: IsoDateTimeSchema.nullable(),
    inviteExpiresAt: IsoDateTimeSchema.nullable(),
    maxRounds: z.int().positive().nullable(),
    /** The highest round number any participant has reached. */
    roundsUsed: z.int().min(0),
    counts: z
      .object({
        Invited: z.int().min(0),
        Accepted: z.int().min(0),
        Rejected: z.int().min(0),
        CounterProposed: z.int().min(0),
      })
      .strict(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type AdminProposal = z.infer<typeof AdminProposalSchema>;

export const AdminProposalListSchema = z
  .object({ items: z.array(AdminProposalSchema), total: z.int().min(0) })
  .strict();
export type AdminProposalList = z.infer<typeof AdminProposalListSchema>;

/** One `event_state_transitions` row — PDD §8.1's machine, as it actually ran. */
export const AdminStateTransitionSchema = z
  .object({
    id: IdSchema,
    fromState: eventStateSchema.nullable(),
    toState: eventStateSchema,
    trigger: z.string(),
    occurredAt: IsoDateTimeSchema,
  })
  .strict();
export type AdminStateTransition = z.infer<typeof AdminStateTransitionSchema>;

/**
 * `GET /admin/cost-share/proposals/:eventId` — the round history `CS-6`'s loop
 * produced, and the state machine that carried it.
 *
 * `participants` is `ParticipantResponseSchema`, the organizer console's own
 * shape, rounds and all. An administrator looking at a disputed negotiation and
 * the organizer looking at their own should be reading the same thing; two
 * shapes would be two chances for one of them to be wrong.
 */
export const AdminProposalDetailSchema = z
  .object({
    proposal: AdminProposalSchema,
    participants: z.array(ParticipantResponseSchema),
    transitions: z.array(AdminStateTransitionSchema),
  })
  .strict();
export type AdminProposalDetail = z.infer<typeof AdminProposalDetailSchema>;

/*
 * ---------------------------------------------------------------------------
 * Venue Bookings — §40 "Events ├ Venue Bookings" (`EVT-4`, `RST-4`)
 * ---------------------------------------------------------------------------
 */

/**
 * The platform-wide bookings list.
 *
 * The row **is** `VenueBookingSchema` — the same object the venue itself reads
 * on its own console (P54) — because a booking looked at from the Super Admin
 * is the same booking. The only addition is the venue's name, which the
 * business console never needs (it is always looking at one venue) and this one
 * cannot do without (it is looking at all of them).
 */
export const AdminVenueBookingSchema = VenueBookingSchema.extend({
  businessName: z.string().nullable(),
}).strict();
export type AdminVenueBooking = z.infer<typeof AdminVenueBookingSchema>;

export const AdminVenueBookingListSchema = z
  .object({ items: z.array(AdminVenueBookingSchema), total: z.int().min(0) })
  .strict();
export type AdminVenueBookingList = z.infer<typeof AdminVenueBookingListSchema>;

/*
 * ---------------------------------------------------------------------------
 * RSVPs & Attendance — §40's section (`RSVP-1`; its other four children are
 * P86's waitlist, tickets, QR check-in and no-shows)
 * ---------------------------------------------------------------------------
 */

/**
 * One RSVP in the admin list.
 *
 * `RsvpViewSchema` is the attendee's own view of their answer and carries no
 * identity — it does not need to, because the person reading it is the person
 * who wrote it. A console list does, so the account is added here and nowhere
 * else, and the display name comes through `PROFILE_ATTRIBUTES`/`PROFILE_NAMES`
 * exactly as the group member list's does (P48, P51): a directory of user ids
 * is not a directory.
 */
export const AdminRsvpSchema = RsvpViewSchema.extend({
  userId: IdSchema,
  displayName: z.string().nullable(),
}).strict();
export type AdminRsvp = z.infer<typeof AdminRsvpSchema>;

export const AdminRsvpListSchema = z
  .object({ items: z.array(AdminRsvpSchema), total: z.int().min(0) })
  .strict();
export type AdminRsvpList = z.infer<typeof AdminRsvpListSchema>;

/*
 * ---------------------------------------------------------------------------
 * The cost-share scheme catalogue — feature map §12's "scheme catalog CRUD,
 * % step list" and "RPS toggle per region/plan" (`CS-1`, `CS-2`)
 * ---------------------------------------------------------------------------
 */

/**
 * One catalogue row as the editor shows it.
 *
 * `CostShareSchemeOptionSchema` is what an *organizer* is offered — the row
 * filtered to what they may choose. This is the row itself: whether it is
 * offered at all, where, and behind which capability.
 *
 * **`featureKey` is a capability, never a plan** (ADR-053 §2). Which plans
 * carry `rps.challenge` is the entitlement matrix, edited on its own console;
 * no column here names a plan and no country is written in code — a region list
 * is data an administrator types, matched against a country the server
 * established.
 */
export const AdminCostShareSchemeSchema = CostShareSchemeOptionSchema.extend({
  enabled: z.boolean(),
  /** Empty offers it everywhere. A non-empty list is matched against the caller's country. */
  enabledRegions: z.array(z.string()),
  featureKey: z.string().nullable(),
  updatedAt: IsoDateTimeSchema,
}).strict();
export type AdminCostShareScheme = z.infer<typeof AdminCostShareSchemeSchema>;

export const AdminCostShareSchemeListSchema = z
  .object({ items: z.array(AdminCostShareSchemeSchema) })
  .strict();
export type AdminCostShareSchemeList = z.infer<typeof AdminCostShareSchemeListSchema>;
