/**
 * Event, cost-share and feed shapes shared by every surface (`EVT-*`, `CS-*`,
 * `HOME-*`).
 *
 * These began life in `packages/ui` when only the web existed. `packages/ui`
 * and `packages/ui-native` now both render an event badge, an apportionment
 * table and a product card, and `apps/api` will validate the same values — so
 * they belong here, where a change is reviewed as a change to the wire
 * contract.
 *
 * Nothing in this file is invented: every value is named in PDD §8.1 (event
 * state), §8.3 (apportionment) or feature map §6 (the masonry card).
 */

import { z } from 'zod';

import type { Decision } from './entitlement.js';
import type { FeatureKey } from './feature-keys.js';
import type { FlagKey } from './flag-keys.js';
import { PhoneNumberSchema } from './identity.js';
import { CurrencyCodeSchema, IdSchema, IsoDateTimeSchema } from './primitives.js';
import { EventFormatSchema } from './search.js';

/*
 * ---------------------------------------------------------------------------
 * PDD §8.1 — Event state
 *
 *   Draft ──submit──▶ Sent ──first accept──▶ PartiallyAccepted ──▶ Confirmed
 *     │                 ├─ all reject ─────▶ Cancelled ◀── organizer cancel
 *     │                 └─ invite_expiry_hours ─▶ Expired
 *     └─ delete ──▶ (removed)
 * ---------------------------------------------------------------------------
 */

/**
 * The six states, spelled as PDD §8.1 spells them.
 *
 * Order is the happy path, so a UI that renders the machine as a progress rail
 * can iterate this array rather than restating the sequence.
 */
export const EVENT_STATES = [
  'Draft',
  'Sent',
  'PartiallyAccepted',
  'Confirmed',
  'Cancelled',
  'Expired',
] as const;

export const eventStateSchema = z.enum(EVENT_STATES);
export type EventState = z.infer<typeof eventStateSchema>;

/** Human-readable labels. `PartiallyAccepted` is the only one that is not its own label. */
export const EVENT_STATE_LABELS: Readonly<Record<EventState, string>> = {
  Draft: 'Draft',
  Sent: 'Sent',
  PartiallyAccepted: 'Partially accepted',
  Confirmed: 'Confirmed',
  Cancelled: 'Cancelled',
  Expired: 'Expired',
};

/** States after which no further participant response is accepted. */
export const TERMINAL_EVENT_STATES = [
  'Confirmed',
  'Cancelled',
  'Expired',
] as const satisfies readonly EventState[];

export function isTerminalEventState(state: EventState): boolean {
  return (TERMINAL_EVENT_STATES as readonly EventState[]).includes(state);
}

/*
 * ---------------------------------------------------------------------------
 * PDD §8.3 — Apportionment
 * ---------------------------------------------------------------------------
 */

/**
 * The five cost-share schemes.
 *
 * Which of them a given event may offer is a `can()` decision and an event-type
 * rule, never a UI choice: `FIFTY_FIFTY` and `RPS_CHALLENGE` are two-person
 * schemes, so they belong to Date Events (PDD §8.3, feature map §12).
 */
export const COST_SHARE_SCHEMES = [
  'ORGANIZER_ALL',
  'EQUAL',
  'CUSTOM',
  'FIFTY_FIFTY',
  'RPS_CHALLENGE',
] as const;

export const costShareSchemeSchema = z.enum(COST_SHARE_SCHEMES);
export type CostShareScheme = z.infer<typeof costShareSchemeSchema>;

/** Schemes that require exactly two participants (PDD §8.3 `assert(participants.length === 2)`). */
export const TWO_PARTY_SCHEMES = [
  'FIFTY_FIFTY',
  'RPS_CHALLENGE',
] as const satisfies readonly CostShareScheme[];

/**
 * `RPS_CHALLENGE` leaves `share_pct` null until the game resolves (PDD §8.3),
 * so a table rendered under it has nothing to sum and no 100% rule to enforce.
 */
export function schemeDefersApportionment(scheme: CostShareScheme): boolean {
  return scheme === 'RPS_CHALLENGE';
}

/**
 * One row of the apportionment table.
 *
 * `percent` is a whole number: PDD §8.3 requires custom shares to move in steps
 * (`all(pct % 10 === 0)` at the documented default) and to total 100.
 */
export const costShareRowSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  /** Defaults to "Organizer" for the first row and "Participant" for the rest. */
  role: z.string().optional(),
  percent: z.int().min(0).max(100),
  /** Invitation status, e.g. `Accepted` (feature map §12). */
  status: z.string().optional(),
});
export type CostShareRow = z.infer<typeof costShareRowSchema>;

/*
 * ---------------------------------------------------------------------------
 * Feature map §6 — the masonry product card
 * ---------------------------------------------------------------------------
 */

/**
 * A product as the home feed renders it (`HOME-*`).
 *
 * `priceMinor` is an integer in the currency's minor unit — cents, pence, yen.
 * CLAUDE.md forbids floating-point money anywhere in JEIGER, and a feed payload
 * that carried `48.5` would be where the rule first broke.
 */
export const feedProductSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  business: z.string().min(1),
  priceMinor: z.int().nonnegative(),
  /** ISO 4217. */
  currency: z
    .string()
    .length(3)
    .regex(/^[A-Z]{3}$/),
  imageUrl: z.url().optional(),
  /** Height ÷ width. Drives the card's aspect box, which is what makes the feed masonry. */
  aspect: z.number().positive().optional(),
  featured: z.boolean().optional(),
  sponsored: z.boolean().optional(),
  /**
   * q996 · an enterprise unit's creative, drawn under the product: its
   * headline and body, and the co-brand line already worded by the surface
   * ("With Corner Café"), because this shape carries no locale.
   */
  promotion: z
    .object({
      headline: z.string().min(1),
      body: z.string().nullable(),
      coBrandLabel: z.string().min(1).optional(),
      /** TASK-101o (q998) · the co-brand partner's logo, drawn beside the label. */
      coBrandLogoUrl: z.url().optional(),
    })
    .optional(),
  /** q987 · a `tel:` link to a sponsored card's call-tracking number (`trackingPhoneHref`). */
  callHref: z.string().startsWith('tel:').optional(),
});
export type FeedProduct = z.infer<typeof feedProductSchema>;

/**
 * Everything a product card can emit (feature map §6).
 *
 * Create Event is two members rather than one action plus an argument, so a
 * caller cannot handle "create an event" while forgetting which kind — the two
 * take different forms, different entitlements and, for a Date Event, Date Mode.
 */
export const PRODUCT_CARD_ACTIONS = [
  'open',
  'share',
  'visit',
  'like',
  'wishlist',
  'rate',
  'gift',
  'create-meetup-event',
  'create-date-event',
] as const;

export const productCardActionSchema = z.enum(PRODUCT_CARD_ACTIONS);
export type ProductCardAction = z.infer<typeof productCardActionSchema>;

/**
 * The feature key each gated card action resolves against.
 *
 * The card never reads this — a component does not decide entitlement. It is
 * here so the *caller* has one place to look up which `can()` decision an
 * action needs, and so a typo is a compile error rather than a silently
 * ungated action. Actions absent from the map are ungated (`open`, `share`).
 */
export const PRODUCT_CARD_ACTION_FEATURE_KEYS: Readonly<
  Partial<Record<ProductCardAction, FeatureKey>>
> = {
  gift: 'gift.send',
  'create-meetup-event': 'event.create.meetup',
  'create-date-event': 'event.create.date',
};

/**
 * The quota an action's own key does not cover but its outcome spends
 * (TASK-127, PRD `HOME-3`).
 *
 * A Meetup Event is free to draft and spends `events.per_month` when it is
 * published (`POST /events/:id/publish`). The owner's rule: the menu entry
 * shows normally until that allowance is used up, and only then is it marked
 * Upgrade. So the feed asks this key beside the action's own one (`canAll`
 * peeks; nothing is spent by rendering) and `productCardActionDecision`
 * combines the two answers.
 */
export const PRODUCT_CARD_ACTION_QUOTA_KEYS: Readonly<
  Partial<Record<ProductCardAction, FeatureKey>>
> = {
  'create-meetup-event': 'events.per_month',
};

/**
 * One card action's decision, from its own key's and its quota key's
 * (`PRODUCT_CARD_ACTION_QUOTA_KEYS`).
 *
 * The action's own refusal wins: a person who may not create Meetups at all is
 * told that, not that their allowance ran out. Allowed, the quota's refusal is
 * the answer: `quota` once the allowance is used, and `plan` when the plan
 * grants the action but no allowance, because publishing would be refused.
 * Both render as Upgrade.
 */
export function productCardActionDecision(own: Decision, quota: Decision | undefined): Decision {
  if (!own.allowed || quota === undefined || quota.allowed) return own;
  return quota;
}

/*
 * ---------------------------------------------------------------------------
 * PDD §7 step 5 — the pre-filled draft a card's Create Event opens (`HOME-4`)
 * ---------------------------------------------------------------------------
 */

/**
 * The two kinds of event a product card can start.
 *
 * The same split `PRODUCT_CARD_ACTIONS` makes, spelled as the type the draft
 * carries: they take different forms, different entitlements
 * (`event.create.meetup` / `event.create.date`) and, for a Date Event, Date
 * Mode. `HOME-3`'s meatball menu is a dropdown for exactly this reason.
 */
export const EVENT_DRAFT_TYPES = ['meetup', 'date'] as const;
export const eventDraftTypeSchema = z.enum(EVENT_DRAFT_TYPES);
export type EventDraftType = z.infer<typeof eventDraftTypeSchema>;

/** The feature key each draft type resolves against. Total, so a new type must state one. */
export const EVENT_DRAFT_FEATURE_KEYS = {
  meetup: 'event.create.meetup',
  date: 'event.create.date',
} as const satisfies Record<EventDraftType, FeatureKey>;

/**
 * `POST /events/drafts` — `HOME-4`, PDD §7 step 5.
 *
 * > "`create_event` returns a pre-filled draft: `POST /events/drafts
 * > { fromProductId, type }` → server seeds `event_themes` and returns the
 * > draft ID; client navigates to the event form."
 *
 * Two fields and no more. Everything else on the draft is *derived* from the
 * product — its business becomes the candidate venue, its category narrows the
 * form's Theme picker, its currency is the one any cost share is expressed in —
 * and a client that could send those instead would be filling in a form the
 * server is supposed to be filling in for it.
 */
export const EventDraftWriteSchema = z
  .object({
    /**
     * The masonry card the draft is seeded from. P69 makes it optional: a draft
     * from *Suggest a Date* names a match and may name no product. At least one
     * of the two is required.
     */
    fromProductId: IdSchema.optional(),
    type: eventDraftTypeSchema,
    /**
     * P43. A venue chosen instead of the product's own business — *Create Event
     * here* reached from a business page (`BIZ-5`). Checked with
     * `VenueService.isEligibleVenue` exactly as the derived one is; booking it
     * is P44's.
     */
    venueBusinessId: IdSchema.optional(),
    /**
     * P69 · `DATE-6`. *Suggest a Date*: the match the date is for. The server
     * resolves the other person from it (an **active** match the caller holds
     * a seat in) and seeds them as the Date Event's participant on conversion.
     * Only a `date` draft may carry one.
     */
    matchId: IdSchema.optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.fromProductId === undefined && value.matchId === undefined) {
      context.addIssue({
        code: 'custom',
        path: ['fromProductId'],
        message: 'A draft starts from a product, a match, or both.',
      });
    }
    if (value.matchId !== undefined && value.type !== 'date') {
      context.addIssue({
        code: 'custom',
        path: ['matchId'],
        message: 'Only a Date Event is suggested from a match.',
      });
    }
  });
export type EventDraftWrite = z.infer<typeof EventDraftWriteSchema>;

/**
 * What the server seeded, and what the event form opens with.
 *
 * **Not an `events` row.** PDD §5.2's `events` table and the whole §8.1 state
 * machine are P43's; a `Draft`-state row written by the feed would be a state
 * P43 has to inherit without having designed it, and `event_themes` is keyed by
 * an event that does not exist yet. So the pre-fill is its own small row, and
 * P43 converts one into an event and its themes when the form is submitted —
 * which is the point at which `EVT-2`'s validation runs.
 *
 * `themeProductIds` is an array of one today. It is an array because PDD §5.3
 * writes the relationship as many-to-many (`Event 1..* EventTheme *..1
 * Product`) and `EVT-5` lets an organiser add more themes in the form; making
 * it scalar here would mean P43 migrating the column rather than reading it.
 */
export const EventDraftSchema = z
  .object({
    id: IdSchema,
    type: eventDraftTypeSchema,
    /**
     * `events.created_from_product_id` — the card the draft came from. Null for
     * a *Suggest a Date* draft that names a match and no product (P69).
     */
    fromProductId: IdSchema.nullable(),
    /** Seeds `event_themes` when P43 converts the draft. Empty on a match-only draft. */
    themeProductIds: z.array(IdSchema),
    /** The product's business, offered as the venue. Null when it is not venue-capable. */
    venueBusinessId: IdSchema.nullable(),
    /** The theme's category, so the form's Theme picker opens narrowed to it. */
    categoryId: IdSchema.nullable(),
    /** The product's currency, which any cost share is expressed in. */
    currency: CurrencyCodeSchema,
    /**
     * P69 · `DATE-6`. The match a *Suggest a Date* draft is for, and the person
     * it seeds as the participant. `displayName` is null when the profile has
     * none; the client then says "your match".
     */
    match: z
      .object({
        id: IdSchema,
        userId: IdSchema,
        displayName: z.string().nullable(),
      })
      .strict()
      .nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type EventDraft = z.infer<typeof EventDraftSchema>;

/*
 * ---------------------------------------------------------------------------
 * P43 · `EVT-1`, `EVT-2`, `EVT-3`, `EVT-5`, `EVT-6` — the event aggregate
 * ---------------------------------------------------------------------------
 */

/**
 * An event's primary kind (`EVT-1`, feature map §11).
 *
 * Feature map §11 lists thirteen "types", and they are not one dimension: an
 * event can be in person **and** paid **and** a Meetup Event. So the list is
 * split along the lines that are actually exclusive (ADR-051):
 *
 * - **the kind**, here: one value per event, and the one `@Requires` gates on;
 * - **the format**: `EVENT_FORMATS` (`in_person | online | hybrid`), a column
 *   of its own, gated on `event.online` / `event.hybrid` when not in person;
 * - **paid / free**: `is_paid`, gated on `event.ticketing` when true;
 * - **repeating**: P49's recurrence engine, gated on `event.recurring` there.
 *
 * `standard` is the one name no document uses. It is the ordinary event (a
 * group's Tuesday meet-up with RSVPs and no cost share), which §11 describes
 * but never labels. PRD §12 q223 carries the name.
 */
export const EVENT_TYPES = [
  'standard',
  'meetup',
  'date',
  'network',
  'fundraising',
  'template',
  'community',
  'elite_only',
] as const;
export const EventTypeSchema = z.enum(EVENT_TYPES);
export type EventType = z.infer<typeof EventTypeSchema>;

/**
 * The kinds an `events` row may actually be — P87b · `EVT-10`, ADR-107.
 *
 * `template` is in `EVENT_TYPES` because it is a **capability name**:
 * `EVENT_TYPE_RULES` is what pairs `event.create.template` with the
 * `event_templates` flag, and `event_type_rules` is the row an administrator
 * and an auditor read. It is not a kind of event. A template is a blueprint
 * with no date, no participants and no status, stored in `event_templates`;
 * what it produces is an ordinary event of one of the kinds below.
 *
 * Leaving `events.type` able to hold it was not harmless. `eventTypeTakesRsvps`
 * admits every kind but `date` and `meetup`, so a `template` row would have
 * been an event that takes RSVPs, has a capacity and can be checked into,
 * and has no start. P87b narrows `events_type_check` to this list in a
 * migration of its own (a CHECK is written once; every test database is fresh,
 * so only a long-lived one would ever have shown the difference — P75's rule),
 * and `RSVP_EVENT_TYPES` is derived from it.
 */
export type CreatableEventType = Exclude<EventType, 'template'>;
export const CREATABLE_EVENT_TYPES = EVENT_TYPES.filter(
  (type): type is CreatableEventType => type !== 'template',
);
export const CreatableEventTypeSchema = z.enum(
  CREATABLE_EVENT_TYPES as unknown as [CreatableEventType, ...CreatableEventType[]],
);

export function isCreatableEventType(type: EventType): type is CreatableEventType {
  return type !== 'template';
}

/**
 * The kind an **official** event is — one the platform itself runs (P88c ·
 * `SOC-4`, ADR-114). The name is P43's (`community`); what it means since P88c
 * is that the community team runs it, so a surface labels it "Official" and
 * never presents `organizerUserId` — which names whichever staff member
 * created it (PRD §12 q703) — as its host.
 */
export const OFFICIAL_EVENT_TYPE = 'community' as const satisfies CreatableEventType;

export function isOfficialEventType(type: EventType): type is typeof OFFICIAL_EVENT_TYPE {
  return type === OFFICIAL_EVENT_TYPE;
}

/**
 * The kinds a **consumer** may create (P88f). The API's create, copy and
 * template apply refuse the official kind with 403 `not_permitted` whatever the
 * caller's plan grants — it is created only through the staff console — so a
 * consumer form built from {@link CREATABLE_EVENT_TYPES} offers a choice whose
 * every submit fails. `can()` still filters this list per viewer.
 */
export type ConsumerCreatableEventType = Exclude<CreatableEventType, typeof OFFICIAL_EVENT_TYPE>;
export const CONSUMER_CREATABLE_EVENT_TYPES = CREATABLE_EVENT_TYPES.filter(
  (type): type is ConsumerCreatableEventType => !isOfficialEventType(type),
);

/** One row of `event_type_rules`: which capability and which flag a kind needs. */
export interface EventTypeRule {
  readonly type: EventType;
  readonly featureKey: FeatureKey;
  /** `null` where the kind ships without a rollout flag. */
  readonly flagKey: FlagKey | null;
}

/**
 * `event_type_rules(type, flag_key, feature_key)`: the catalogue the table is
 * upserted from on every deploy, the arrangement `roles` has (ADR-051).
 *
 * The flag is recorded here for the admin console and for an auditor; the
 * *enforcement* does not read it. `can()` step 1 already asks
 * `FlagsService.allowsFeature(featureKey)`, which finds every flag that gates
 * the key. A flag listed here but whose `gates` omit the key would be a rule
 * that reads as enforced and is not, so `event.test.ts` holds the two in step.
 *
 * `standard` and `meetup` have no flag: P23's Meetup draft has worked unflagged
 * since it shipped, and a flag seeded off would switch off the most basic thing
 * an organizer does. Every kind P43 adds ships behind one, off, as CLAUDE.md
 * requires of a new capability.
 */
export const EVENT_TYPE_RULES = [
  { type: 'standard', featureKey: 'event.create.standard', flagKey: null },
  { type: 'meetup', featureKey: 'event.create.meetup', flagKey: null },
  { type: 'date', featureKey: 'event.create.date', flagKey: 'date_events' },
  { type: 'network', featureKey: 'event.create.network', flagKey: 'network_events' },
  { type: 'fundraising', featureKey: 'event.create.fundraising', flagKey: 'fundraising' },
  { type: 'template', featureKey: 'event.create.template', flagKey: 'event_templates' },
  { type: 'community', featureKey: 'event.create.community', flagKey: 'community_events' },
  { type: 'elite_only', featureKey: 'event.create.elite_only', flagKey: 'elite_events' },
] as const satisfies readonly EventTypeRule[];

/** The capability a kind is created under. */
export function featureKeyForEventType(type: EventType): FeatureKey {
  const rule = EVENT_TYPE_RULES.find((entry) => entry.type === type);
  /* c8 ignore next -- unreachable while the catalogue is total; the test asserts it is. */
  if (rule === undefined) throw new Error(`No event type rule for "${type}".`);
  return rule.featureKey;
}

/** Every key an event-create route may gate on: `@Requires`' `anyOf`. */
export const EVENT_CREATE_FEATURE_KEYS: readonly FeatureKey[] = EVENT_TYPE_RULES.map(
  (rule) => rule.featureKey,
);

/**
 * The capability a non-default *attribute* of an event needs on top of its kind
 * (ADR-051). Checked in the service, because a route gates on one key.
 */
export const EVENT_ATTRIBUTE_FEATURE_KEYS = {
  online: 'event.online',
  hybrid: 'event.hybrid',
  paid: 'event.ticketing',
} as const satisfies Record<string, FeatureKey>;

/** The capabilities this event's format and pricing need beyond its kind. */
export function attributeFeatureKeysFor(event: {
  readonly format: z.infer<typeof EventFormatSchema>;
  readonly isPaid: boolean;
}): FeatureKey[] {
  const keys: FeatureKey[] = [];
  if (event.format === 'online') keys.push(EVENT_ATTRIBUTE_FEATURE_KEYS.online);
  if (event.format === 'hybrid') keys.push(EVENT_ATTRIBUTE_FEATURE_KEYS.hybrid);
  if (event.isPaid) keys.push(EVENT_ATTRIBUTE_FEATURE_KEYS.paid);
  return keys;
}

/**
 * Kinds that may not belong to a group (`EVT-2`).
 *
 * > "Events may belong to a group or be standalone (required for Date Events
 * > and product-card events)"
 *
 * A product-card event is not a kind (it is a Meetup or Date Event with
 * `created_from_product_id` set), so that half is enforced on draft conversion
 * rather than here.
 */
export const STANDALONE_ONLY_EVENT_TYPES: readonly EventType[] = ['date'];

/**
 * A **network event** — one a Pro Network runs across several of its groups
 * (P100b · `NET-1`, `EVT-1`; feature map §27 "network/cross-group events";
 * ADR-136).
 *
 * The row names its network (`events.network_id`) and the groups it runs in
 * (`events.network_group_ids`, first the **home** group, which is also
 * `events.group_id`). The home group is what keeps every surface that asks
 * only "which group is this event in?" at least as private as that group.
 *
 * "Several" is at least two: an event in one group is a group event, and a
 * network admin already runs every group of the network (ADR-135). The upper
 * bound is a wire bound, not a product rule — a network has "unlimited
 * groups" (§27), and a list this long is a network-wide event.
 */
export const NETWORK_EVENT_TYPE = 'network' as const satisfies CreatableEventType;
export const NETWORK_EVENT_GROUPS_MIN = 2;
export const NETWORK_EVENT_GROUPS_MAX = 100;

/** What {@link networkEventAudience} needs to know about one participating group. */
export interface NetworkEventGroupFacts {
  /** The group is `approved` (not pending, closed, suspended or deleted). */
  readonly approved: boolean;
  /** The group's visibility is `public`. */
  readonly isPublic: boolean;
}

/**
 * Who may see a published network event, from its network and its groups — the
 * private-group rule (`EventAccess.canView`) **applied per participating
 * group**:
 *
 * - `nobody` — the network is not approved (a suspension is a Trust & Safety
 *   decision, and the network's events staying live would be the decision
 *   not taking effect), or no participating group is approved;
 * - `everyone` — some approved participating group is public: a public group's
 *   events are anybody's to see, and this is one of them;
 * - `members` — otherwise: the active members of an approved participating
 *   group, and nobody else.
 *
 * The event's editors and hosts are answered before this is asked. The search
 * index lists exactly the `everyone` events.
 */
export type NetworkEventAudience = 'nobody' | 'members' | 'everyone';

export function networkEventAudience(
  networkApproved: boolean,
  groups: readonly NetworkEventGroupFacts[],
): NetworkEventAudience {
  if (!networkApproved) return 'nobody';
  const approved = groups.filter((group) => group.approved);
  if (approved.length === 0) return 'nobody';
  return approved.some((group) => group.isPublic) ? 'everyone' : 'members';
}

/**
 * Kinds that never enter `event_index`, whatever their status (ADR-051, PRD §12 q225).
 *
 * A Date Event is two people and a table for two; an Elite-only event is open to
 * a closed audience. Neither is a directory entry, and a search result somebody
 * cannot attend is a disclosure rather than a listing.
 */
export const UNINDEXED_EVENT_TYPES: readonly EventType[] = ['date', 'elite_only'];

/**
 * Whether an event is visible, and to whom (ADR-051).
 *
 * **Not PDD §8.1.** `EVENT_STATES` above is the cost-share negotiation machine
 * (`Sent`, `PartiallyAccepted`, `Confirmed`), which P45 and P46 drive and which a
 * group's RSVP event never enters at all. Publication is a different question
 * with different answers, so it is a different column: `status` is P43's and
 * `state` is P45's.
 *
 * `deleted` is not a status. PDD §8.1 writes "delete ▶ (removed)", so a draft is
 * removed for real; a published event is cancelled instead, because other people
 * were told about it.
 */
export const EVENT_STATUSES = ['draft', 'published', 'cancelled', 'archived'] as const;
export const EventStatusSchema = z.enum(EVENT_STATUSES);
export type EventStatus = z.infer<typeof EventStatusSchema>;

/**
 * Every legal publication move, as data (the shape `GROUP_STATUS_TRANSITIONS` has).
 *
 * `archived → published | cancelled` is *restore*, which returns an event to the
 * status it was archived from; the service reads that from the row, and this
 * table only says the move is legal. A cancelled event cannot be republished:
 * everyone who held a place was told it was off, and "it is back on" is a new
 * event with a new announcement.
 */
export const EVENT_STATUS_TRANSITIONS: Readonly<Record<EventStatus, readonly EventStatus[]>> = {
  draft: ['published'],
  published: ['cancelled', 'archived'],
  cancelled: ['archived'],
  archived: ['published', 'cancelled'],
};

export function canTransitionEventStatus(from: EventStatus, to: EventStatus): boolean {
  return EVENT_STATUS_TRANSITIONS[from].includes(to);
}

/** Speaker or host (feature map §11, "speakers, hosts"). */
export const EVENT_HOST_ROLES = ['host', 'speaker'] as const;
export const EventHostRoleSchema = z.enum(EVENT_HOST_ROLES);
export type EventHostRole = z.infer<typeof EventHostRoleSchema>;

/** PDD §8.2's participant statuses. P43 writes only `Invited`. */
export const EVENT_PARTICIPANT_STATUSES = [
  'Invited',
  'Accepted',
  'Rejected',
  'CounterProposed',
] as const;
export const EventParticipantStatusSchema = z.enum(EVENT_PARTICIPANT_STATUSES);
export type EventParticipantStatus = z.infer<typeof EventParticipantStatusSchema>;

/**
 * Human-readable participant statuses (PRD §12 q459).
 *
 * The web words them through its message catalogue and the phone has none, so
 * the phone printed the raw enum ("CounterProposed"). These are the web's
 * English, and `apps/web/test/unit/status-labels.test.ts` holds `en.json` to
 * them so the two cannot drift.
 */
export const EVENT_PARTICIPANT_STATUS_LABELS: Readonly<Record<EventParticipantStatus, string>> = {
  Invited: 'Invited',
  Accepted: 'Accepted',
  Rejected: 'Rejected',
  CounterProposed: 'Counter-proposed',
};

/** Feature map §11's personal calendar. */
export const EVENT_CALENDAR_LISTS = ['attending', 'hosting', 'saved', 'past'] as const;
export const EventCalendarListSchema = z.enum(EVENT_CALENDAR_LISTS);
export type EventCalendarList = z.infer<typeof EventCalendarListSchema>;

/**
 * One participant as the organizer enters them (`EVT-6`).
 *
 * > "Participant list with names, emails, phone numbers; non-members invitable"
 *
 * An account, or a contact, or both, never neither: a participant with no way to
 * be reached is a row P46 can never send an invitation to.
 */
export const EventParticipantWriteSchema = z
  .object({
    userId: IdSchema.optional(),
    name: z.string().trim().min(1).max(120),
    email: z.email().max(254).optional(),
    phone: PhoneNumberSchema.optional(),
  })
  .strict()
  .refine(
    (value) => value.userId !== undefined || value.email !== undefined || value.phone !== undefined,
    {
      message: 'A participant needs an account, an email address or a phone number.',
      path: ['email'],
    },
  );
export type EventParticipantWrite = z.infer<typeof EventParticipantWriteSchema>;

/**
 * Why a Date Event invitee was refused under `date_event.require_match`
 * (PDD §21, PRD §12.1 question 1; P61).
 *
 * - `not_an_account` — a match is between two accounts, so a name with an
 *   address cannot be one.
 * - `no_match_check` — nothing in this deployment can answer "are these two a
 *   match?" (the dating module registers the check at P67). The rule fails
 *   closed: an unanswerable safety default refuses rather than waves through.
 * - `not_a_match` — a check answered no, or could not answer.
 */
export const DATE_EVENT_INVITEE_REFUSALS = [
  'not_an_account',
  'no_match_check',
  'not_a_match',
] as const;
export type DateEventInviteeRefusal = (typeof DATE_EVENT_INVITEE_REFUSALS)[number];

/** One sentence per refusal, shared by the API's error and the form. */
export const DATE_EVENT_INVITEE_REFUSAL_MESSAGES: Readonly<
  Record<DateEventInviteeRefusal, string>
> = {
  not_an_account: 'A Date Event invitee must be somebody you have matched with on JEIGER.',
  no_match_check:
    'Date Event invitations are limited to your matches, which cannot be checked yet.',
  not_a_match: 'You can only invite somebody you have matched with to a Date Event.',
};

/**
 * One host or speaker. A host runs the day and needs an account to do it; a
 * speaker may be a name on the page.
 */
export const EventHostWriteSchema = z
  .object({
    userId: IdSchema.optional(),
    name: z.string().trim().min(1).max(120),
    role: EventHostRoleSchema,
  })
  .strict()
  .refine((value) => value.role === 'speaker' || value.userId !== undefined, {
    message: 'A host must be an account; only a speaker may be a name alone.',
    path: ['userId'],
  });
export type EventHostWrite = z.infer<typeof EventHostWriteSchema>;

/*
 * ---------------------------------------------------------------------------
 * A group's events (P51 · `GRP-1`, feature map §10 "group page with events")
 * ---------------------------------------------------------------------------
 */

/** Which half of a group's calendar a page shows. */
export const GROUP_EVENT_WINDOWS = ['upcoming', 'past'] as const;
export const GroupEventWindowSchema = z.enum(GROUP_EVENT_WINDOWS);
export type GroupEventWindow = z.infer<typeof GroupEventWindowSchema>;

/**
 * One event on a group page — `GET /groups/:groupId/events`.
 *
 * A **summary**, not `EventResponse`: a list is exactly where a per-viewer
 * value (the online link, `EventOnlineAccess`) must not travel, so the list
 * carries nothing the event page has to decide per viewer.
 */
export const GroupEventSummarySchema = z
  .object({
    id: IdSchema,
    type: EventTypeSchema,
    status: EventStatusSchema,
    title: z.string().nullable(),
    startsAt: IsoDateTimeSchema.nullable(),
    durationMin: z.int().min(0).nullable(),
    timezone: z.string().nullable(),
    format: EventFormatSchema,
    isPaid: z.boolean(),
  })
  .strict();
export type GroupEventSummary = z.infer<typeof GroupEventSummarySchema>;

export const GroupEventPageSchema = z
  .object({ items: z.array(GroupEventSummarySchema), total: z.int().min(0) })
  .strict();
export type GroupEventPage = z.infer<typeof GroupEventPageSchema>;

/**
 * TASK-132b · the keyset of a product's events (q1293, the owner's ruling):
 * `u` (upcoming) or `p` (past), the start in epoch milliseconds, and the id of
 * the last row of the page. Clients hand it back as they got it.
 */
export const PRODUCT_EVENT_CURSOR_PATTERN =
  /^[up]\.\d{1,15}\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
export const ProductEventCursorSchema = z.string().regex(PRODUCT_EVENT_CURSOR_PATTERN);

/**
 * TASK-132b · `HOME-8`: the events that use a product as their Theme, a keyset
 * page — upcoming first, the soonest start first, then past, the most recent
 * first. The group page's summary, for the same reason — nothing in it is
 * decided per viewer (no online link). A page can hold fewer than `limit`
 * items: rows this viewer may not see are dropped after the page is cut, and
 * `nextAfter` is what says whether there is more.
 */
export const ProductEventPageSchema = z
  .object({
    items: z.array(GroupEventSummarySchema),
    nextAfter: ProductEventCursorSchema.nullable(),
  })
  .strict();
export type ProductEventPage = z.infer<typeof ProductEventPageSchema>;

/*
 * ---------------------------------------------------------------------------
 * Where an event lives (P86a)
 * ---------------------------------------------------------------------------
 */

/**
 * The path an event page is at.
 *
 * Here rather than in the app that serves it, for the reason
 * `businessPostPath` is: the seeded notification copy, `apps/web`'s route and
 * (at TASK-094) the phone's deep link are three things that never import each
 * other, and a second spelling would break exactly one of them.
 */
export function eventPagePath(eventId: string): string {
  return `/events/${encodeURIComponent(eventId)}`;
}

/**
 * The same path as a Handlebars template, for a seeded `deep_link_tpl`.
 *
 * A **path with the id in it**, never a variable holding a whole URL:
 * `DeepLinkTemplateSchema` reads `{{eventUrl}}` as *no link at all*, which is
 * the state sixty-eight seeded rows are in (PRD §12 q541). Asserted equal to
 * {@link eventPagePath} in `seed-and-dto.test.ts`.
 */
export const EVENT_DEEP_LINK_TEMPLATE = '/events/{{eventId}}';

/**
 * `/events/:id/money` — the organizer Money page.
 *
 * Here for `eventPagePath`'s reason, and one prompt later than it should have
 * been: `rsvp-ticket-copy.ts`'s payout notice puts this path in a sentence
 * (`{{moneyUrl}}`), so the seeded copy and the route `apps/web` serves are two
 * spellings of one fact held by two things that never import each other. It
 * lived in `modules/rsvp/rsvp.types.ts` until the page it names was built
 * (P86c), which is when the second speller appeared.
 */
export function eventMoneyPagePath(eventId: string): string {
  return `${eventPagePath(eventId)}/money`;
}
