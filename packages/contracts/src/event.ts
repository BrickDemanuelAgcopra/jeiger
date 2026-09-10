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

import type { FeatureKey } from './feature-keys.js';
import { CurrencyCodeSchema, IdSchema, IsoDateTimeSchema } from './primitives.js';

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
    fromProductId: IdSchema,
    type: eventDraftTypeSchema,
  })
  .strict();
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
    /** `events.created_from_product_id` — the card the draft came from. */
    fromProductId: IdSchema,
    /** Seeds `event_themes` when P43 converts the draft. */
    themeProductIds: z.array(IdSchema).min(1),
    /** The product's business, offered as the venue. Null when it is not venue-capable. */
    venueBusinessId: IdSchema.nullable(),
    /** The theme's category, so the form's Theme picker opens narrowed to it. */
    categoryId: IdSchema.nullable(),
    /** The product's currency, which any cost share is expressed in. */
    currency: CurrencyCodeSchema,
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type EventDraft = z.infer<typeof EventDraftSchema>;
