/**
 * The cost-share vocabulary P45 adds (`CS-1`, `CS-2`, `CS-3`, `CS-7`, `EVT-7`;
 * PDD §5.2 `cost_share_schemes`, §8.1–8.3; feature map §12; ADR-053).
 *
 * `event.ts` has carried PDD §8.1's six states and §8.3's five scheme codes
 * since P01. What this file adds is what turns them into rules:
 *
 * - **the scheme catalogue** — which scheme a Meetup Event and a Date Event
 *   offer, in which order, and which capability a scheme needs;
 * - **both machines as data** — every trigger, the states it leaves from and
 *   the state it lands on — so the API enforces, the UI renders and the tests
 *   walk the same table;
 * - **the wire shapes** of the cost-share form, the apportionment table and
 *   the structured field errors PDD §8.3 asks for ("so the form can highlight
 *   rows").
 *
 * The engine itself is server-side (`apps/api/src/modules/costshare/engine`):
 * a client never computes a share it could then be trusted about.
 */

import { z } from 'zod';

import {
  costShareSchemeSchema,
  eventStateSchema,
  EventParticipantStatusSchema,
  type CostShareScheme,
  type EventParticipantStatus,
  type EventState,
  type EventType,
} from './event.js';
import { FeatureKeySchema, type FeatureKey } from './feature-keys.js';
import {
  CountryCodeSchema,
  CurrencyCodeSchema,
  IdSchema,
  IsoDateTimeSchema,
  MinorUnitsSchema,
} from './primitives.js';

/*
 * ---------------------------------------------------------------------------
 * The scheme catalogue (CS-1, CS-2, PDD §5.2 `cost_share_schemes`)
 * ---------------------------------------------------------------------------
 */

/** The two kinds that negotiate a cost (feature map §12). Every other kind has no scheme. */
export const COST_SHARE_EVENT_TYPES = ['meetup', 'date'] as const satisfies readonly EventType[];
export const CostShareEventTypeSchema = z.enum(COST_SHARE_EVENT_TYPES);
export type CostShareEventType = z.infer<typeof CostShareEventTypeSchema>;

export function isCostShareEventType(type: string): type is CostShareEventType {
  return (COST_SHARE_EVENT_TYPES as readonly string[]).includes(type);
}

export interface CostShareSchemeDefault {
  readonly eventType: CostShareEventType;
  readonly code: CostShareScheme;
  readonly label: string;
  readonly position: number;
  /**
   * The capability the scheme needs beyond the event kind, asked through
   * `can()`. PDD §5.2's abridged `plan_required` column, expressed as a feature
   * key because no row or line of code may name a plan (ADR-053 §2): which plans
   * hold `rps.challenge` is the entitlement matrix's answer.
   */
  readonly featureKey: FeatureKey | null;
}

/**
 * The seeded rows, in PRD order: CS-1's three Meetup schemes and CS-2's four
 * Date schemes. `enabled_regions` starts empty (everywhere) and every row
 * enabled; an administrator narrows them (feature map §12, "RPS toggle per
 * region/plan").
 */
export const COST_SHARE_SCHEME_DEFAULTS: readonly CostShareSchemeDefault[] = [
  {
    eventType: 'meetup',
    code: 'ORGANIZER_ALL',
    label: 'Organizer covers all',
    position: 0,
    featureKey: null,
  },
  { eventType: 'meetup', code: 'EQUAL', label: 'Equal split', position: 1, featureKey: null },
  { eventType: 'meetup', code: 'CUSTOM', label: 'Custom %', position: 2, featureKey: null },
  {
    eventType: 'date',
    code: 'RPS_CHALLENGE',
    label: 'Rock-Paper-Scissors Challenge',
    position: 0,
    featureKey: 'rps.challenge',
  },
  {
    eventType: 'date',
    code: 'ORGANIZER_ALL',
    label: 'Organizer covers all',
    position: 1,
    featureKey: null,
  },
  { eventType: 'date', code: 'FIFTY_FIFTY', label: '50-50', position: 2, featureKey: null },
  { eventType: 'date', code: 'CUSTOM', label: 'Custom %', position: 3, featureKey: null },
];

/** CS-2: "Date Event schemes (2 persons)". The organizer and one invitee. */
export const DATE_EVENT_PARTY_SIZE = 2;

/**
 * CS-2: RPS Challenge "hides other cost inputs". The server refuses a
 * percentage or a cost override under it rather than ignoring one.
 */
export function schemeHidesCostInputs(scheme: CostShareScheme): boolean {
  return scheme === 'RPS_CHALLENGE';
}

/** Only `CUSTOM` takes percentages from the organizer; every other scheme computes them. */
export function schemeTakesPercentages(scheme: CostShareScheme): boolean {
  return scheme === 'CUSTOM';
}

/*
 * ---------------------------------------------------------------------------
 * PDD §8.1 — the event machine, as triggers
 * ---------------------------------------------------------------------------
 */

export const EVENT_STATE_TRIGGERS = [
  'send',
  'first_accept',
  'all_accepted',
  'rps_resolved',
  'all_rejected',
  'organizer_cancel',
  'invite_expired',
] as const;
export const EventStateTriggerSchema = z.enum(EVENT_STATE_TRIGGERS);
export type EventStateTrigger = z.infer<typeof EventStateTriggerSchema>;

/**
 * Every trigger, where it may fire from and where it lands (PDD §8.1).
 *
 * - `all_accepted` lands on `Confirmed` from `Sent` (a single invitee's accept is
 *   also the last) or `PartiallyAccepted`. Under `RPS_CHALLENGE` the service does
 *   not fire it: an accepted challenge waits for `rps_resolved` (RPS-5, q236).
 * - `all_rejected` leaves only `Sent`: an accepted participant cannot become
 *   rejected, so a `PartiallyAccepted` event never has everyone rejecting.
 * - `organizer_cancel` reaches back to `Confirmed` — §8.1 draws that arrow.
 * - `invite_expired` also leaves `PartiallyAccepted`, so one silent invitee
 *   cannot hold an event open forever (PRD §12 q235).
 */
export const EVENT_STATE_TRIGGER_RULES: Readonly<
  Record<EventStateTrigger, { readonly from: readonly EventState[]; readonly to: EventState }>
> = {
  send: { from: ['Draft'], to: 'Sent' },
  first_accept: { from: ['Sent'], to: 'PartiallyAccepted' },
  all_accepted: { from: ['Sent', 'PartiallyAccepted'], to: 'Confirmed' },
  rps_resolved: { from: ['PartiallyAccepted'], to: 'Confirmed' },
  all_rejected: { from: ['Sent'], to: 'Cancelled' },
  organizer_cancel: { from: ['Sent', 'PartiallyAccepted', 'Confirmed'], to: 'Cancelled' },
  invite_expired: { from: ['Sent', 'PartiallyAccepted'], to: 'Expired' },
};

/** The same table, read as `from → to[]`. Derived, so the two can never disagree. */
export const EVENT_STATE_TRANSITIONS: Readonly<Record<EventState, readonly EventState[]>> = (() => {
  const table: Record<EventState, EventState[]> = {
    Draft: [],
    Sent: [],
    PartiallyAccepted: [],
    Confirmed: [],
    Cancelled: [],
    Expired: [],
  };
  for (const rule of Object.values(EVENT_STATE_TRIGGER_RULES)) {
    for (const from of rule.from) {
      if (!table[from].includes(rule.to)) table[from].push(rule.to);
    }
  }
  return table;
})();

export function canTransitionEventState(from: EventState, to: EventState): boolean {
  return EVENT_STATE_TRANSITIONS[from].includes(to);
}

/*
 * ---------------------------------------------------------------------------
 * PDD §8.2 — the participant machine, as triggers
 * ---------------------------------------------------------------------------
 */

export const PARTICIPANT_TRIGGERS = [
  'approve',
  'reject',
  'counter',
  'organizer_approve',
  'organizer_reject',
  // P47 · CS-6. Neither is drawn in PDD §8.2; ADR-055 and PRD §12 q250, q251.
  'terms_changed',
  'round_expired',
] as const;
export const ParticipantTriggerSchema = z.enum(PARTICIPANT_TRIGGERS);
export type ParticipantTrigger = z.infer<typeof ParticipantTriggerSchema>;

/**
 * Every participant trigger. `organizer_reject` has two landings: back to
 * `Invited` for a new round while rounds remain, `Rejected` once they do not
 * ("until max_rounds → Rejected"). The service picks with `nextParticipantState`.
 *
 * P47 adds the two moves the loop needs that §8.2 does not draw:
 *
 * - `terms_changed` — an organizer approved somebody else's counter-proposal and
 *   this participant's share moved, so an acceptance of the old share is not an
 *   acceptance of the new one: back to `Invited`, with a fresh link (q250).
 * - `round_expired` — the organizer let a counter-proposal's window pass without
 *   deciding it: the participant's conditional answer lapses to `Rejected` (q251).
 */
export const PARTICIPANT_TRIGGER_RULES: Readonly<
  Record<
    ParticipantTrigger,
    {
      readonly from: readonly EventParticipantStatus[];
      readonly to: readonly EventParticipantStatus[];
    }
  >
> = {
  approve: { from: ['Invited'], to: ['Accepted'] },
  reject: { from: ['Invited'], to: ['Rejected'] },
  counter: { from: ['Invited'], to: ['CounterProposed'] },
  organizer_approve: { from: ['CounterProposed'], to: ['Accepted'] },
  organizer_reject: { from: ['CounterProposed'], to: ['Invited', 'Rejected'] },
  terms_changed: { from: ['Accepted'], to: ['Invited'] },
  round_expired: { from: ['CounterProposed'], to: ['Rejected'] },
};

export const PARTICIPANT_STATUS_TRANSITIONS: Readonly<
  Record<EventParticipantStatus, readonly EventParticipantStatus[]>
> = (() => {
  const table: Record<EventParticipantStatus, EventParticipantStatus[]> = {
    Invited: [],
    Accepted: [],
    Rejected: [],
    CounterProposed: [],
  };
  for (const rule of Object.values(PARTICIPANT_TRIGGER_RULES)) {
    for (const from of rule.from) {
      for (const to of rule.to) if (!table[from].includes(to)) table[from].push(to);
    }
  }
  return table;
})();

export function canTransitionParticipantStatus(
  from: EventParticipantStatus,
  to: EventParticipantStatus,
): boolean {
  return PARTICIPANT_STATUS_TRANSITIONS[from].includes(to);
}

/** Who moved a state, as the transition log records it. Never an account id. */
export const TRANSITION_ACTOR_KINDS = ['organizer', 'participant', 'system'] as const;
export type TransitionActorKind = (typeof TRANSITION_ACTOR_KINDS)[number];

/*
 * ---------------------------------------------------------------------------
 * PDD §8.3 — the form, the errors and the table
 * ---------------------------------------------------------------------------
 */

/** The apportionment row that is the organizer, who has no `event_participants` row. */
export const ORGANIZER_PARTY = 'organizer' as const;
export const CostSharePartySchema = z.union([z.literal(ORGANIZER_PARTY), IdSchema]);
export type CostShareParty = z.infer<typeof CostSharePartySchema>;

export const CostShareInputSchema = z
  .object({ party: CostSharePartySchema, pct: z.int().min(0).max(100) })
  .strict();
export type CostShareInput = z.infer<typeof CostShareInputSchema>;

/** The smallest planned headcount: the organizer and one other person (TASK-143). */
export const PLANNED_HEADCOUNT_MIN = 2;

/**
 * `PUT /events/:eventId/cost-share`.
 *
 * `eventType` restates the event's kind so the route's `@Requires` can resolve
 * `event.create.<type>` from the body; the service refuses a body whose kind is
 * not the event's (the `POST /events/:id/copy` precedent).
 */
export const CostShareWriteSchema = z
  .object({
    eventType: CostShareEventTypeSchema,
    scheme: costShareSchemeSchema,
    shares: z.array(CostShareInputSchema).max(101).optional(),
    /** `null` clears an override. Refused under `RPS_CHALLENGE`. */
    estimatedCostOverrideMinor: MinorUnitsSchema.min(0).nullable().optional(),
    /**
     * TASK-143 (PRD §12 q1237). How many people the organizer expects, themself
     * included, for the per-person estimate before anybody is invited. A
     * planning figure: nothing is billed from it. The service holds it to
     * `event.max_participants`; `null` clears it, absent keeps what was saved.
     */
    plannedHeadcount: z.int().min(PLANNED_HEADCOUNT_MIN).max(10_000).nullable().optional(),
    /**
     * TASK-230 (PRD §12 q1343). What the organizer expects to spend beyond the
     * venue and the Theme products, added to the computed total. `null` clears
     * it, absent keeps what was saved. Refused under `RPS_CHALLENGE`.
     */
    otherCostMinor: MinorUnitsSchema.min(0).nullable().optional(),
  })
  .strict();
export type CostShareWrite = z.infer<typeof CostShareWriteSchema>;

/** `POST /events/:eventId/participants/send` (P46 moved it under the list it sends to). */
export const CostShareSendSchema = z.object({ eventType: CostShareEventTypeSchema }).strict();
export type CostShareSend = z.infer<typeof CostShareSendSchema>;

export const COST_SHARE_ERROR_CODES = [
  'not_in_steps',
  'sum_not_100',
  'party_count',
  'unexpected_input',
  'missing_share',
  'unknown_party',
  'duplicate_share',
  'scheme_unavailable',
  'no_cost',
  // P46 · a counter-proposal's fields (`CS-5`).
  'empty_proposal',
  'not_in_future',
  'venue_unavailable',
  // P47 · an approved counter-proposal whose share cannot be balanced (`CS-6`).
  'share_unbalanced',
  // P61 · a challenge is played by two accounts (`RPS-1`), and PDD §21's
  // `date_event.require_match` restricts a Date Event's invitees to matches.
  'invitee_needs_account',
  'invitee_not_a_match',
  // TASK-143 · a planned headcount above `event.max_participants`.
  'headcount_too_large',
  // TASK-222 · a venueless Meetup pays its organizer, who must be payable first (q1342).
  'payout_account_required',
] as const;
export type CostShareErrorCode = (typeof COST_SHARE_ERROR_CODES)[number];

/**
 * One structured field error (PDD §8.3). `field` is a path the form resolves to
 * a control: `shares[2].pct`, `shares`, `participants`, `scheme`,
 * `estimatedCostOverrideMinor`. `party` names the row when there is one.
 */
export const CostShareFieldErrorSchema = z
  .object({
    field: z.string().min(1),
    code: z.enum(COST_SHARE_ERROR_CODES),
    message: z.string().min(1),
    party: CostSharePartySchema.optional(),
  })
  .strict();
export type CostShareFieldError = z.infer<typeof CostShareFieldErrorSchema>;

export const ESTIMATE_LINE_KINDS = ['venue', 'product'] as const;
export const ESTIMATE_EXCLUSIONS = ['currency_mismatch', 'unpriced', 'unavailable'] as const;

export const EstimateLineSchema = z
  .object({
    kind: z.enum(ESTIMATE_LINE_KINDS),
    refId: IdSchema,
    quantity: z.int().min(0),
    unitMinor: MinorUnitsSchema.nullable(),
    subtotalMinor: MinorUnitsSchema.nullable(),
    currency: CurrencyCodeSchema.nullable(),
    /** Why a line is not in the total. `null` when it is. */
    excluded: z.enum(ESTIMATE_EXCLUSIONS).nullable(),
  })
  .strict();
export type EstimateLine = z.infer<typeof EstimateLineSchema>;

export const CostEstimateSchema = z
  .object({
    currency: CurrencyCodeSchema,
    computedMinor: MinorUnitsSchema.min(0),
    /** Every line priced in the event's currency. `false` means the total understates. */
    complete: z.boolean(),
    overrideMinor: MinorUnitsSchema.min(0).nullable(),
    /**
     * TASK-230 (PRD §12 q1343): the organizer's other costs, beyond the venue
     * and the Theme products. Defaulted so a view from the release before
     * still parses.
     */
    otherCostMinor: MinorUnitsSchema.min(0).nullable().default(null),
    /**
     * What the shares apply to: the override when there is one, else the
     * computed total plus the other costs (`estimateTotalMinor`).
     */
    effectiveMinor: MinorUnitsSchema.min(0),
    lines: z.array(EstimateLineSchema),
  })
  .strict();
export type CostEstimate = z.infer<typeof CostEstimateSchema>;

export const ApportionmentRowSchema = z
  .object({
    party: CostSharePartySchema,
    name: z.string(),
    role: z.enum(['organizer', 'participant']),
    /** `null` for the organizer, who is not invited. */
    status: EventParticipantStatusSchema.nullable(),
    /** `null` under `RPS_CHALLENGE` until the game binds it. */
    pct: z.int().min(0).max(100).nullable(),
    amountMinor: MinorUnitsSchema.min(0).nullable(),
  })
  .strict();
export type ApportionmentRow = z.infer<typeof ApportionmentRowSchema>;

export const CostShareSchemeOptionSchema = z
  .object({
    id: IdSchema,
    eventType: CostShareEventTypeSchema,
    code: costShareSchemeSchema,
    label: z.string(),
    position: z.int(),
    hidesCostInputs: z.boolean(),
    takesPercentages: z.boolean(),
    partySize: z.int().positive().nullable(),
  })
  .strict();
export type CostShareSchemeOption = z.infer<typeof CostShareSchemeOptionSchema>;

/** `GET /events/:eventId/cost-share` — the apportionment table read model (CS-3). */
export const CostShareViewSchema = z
  .object({
    eventId: IdSchema,
    eventType: CostShareEventTypeSchema,
    state: eventStateSchema,
    scheme: costShareSchemeSchema.nullable(),
    estimate: CostEstimateSchema,
    rows: z.array(ApportionmentRowSchema),
    /** The saved terms re-validated now. Empty means the event may be sent. */
    errors: z.array(CostShareFieldErrorSchema),
    inviteExpiresAt: IsoDateTimeSchema.nullable(),
    maxRounds: z.int().positive().nullable(),
    /**
     * P52. `costshare.pct_steps` for this event: the percentages a CUSTOM share
     * may take. On the view so the form offers and checks the configured steps
     * rather than the documented default (PDD §21).
     */
    pctSteps: z.array(z.int().min(0).max(100)),
    /** TASK-143. The organizer's planned headcount, when one was saved. */
    plannedHeadcount: z.int().min(PLANNED_HEADCOUNT_MIN).nullable(),
  })
  .strict();
export type CostShareView = z.infer<typeof CostShareViewSchema>;

/*
 * ---------------------------------------------------------------------------
 * P52 · what the form does with the view
 * ---------------------------------------------------------------------------
 */

/**
 * Split an amount in minor units by whole percentages, exactly: the parts sum to
 * `total` to the cent. Each part is `⌊total × pct / 100⌋`, and the cents that
 * floor leaves over go to the largest fractional remainders, ties to the earlier
 * row. No floating point touches money (CLAUDE.md).
 *
 * Moved here from the API's engine in P52 so the form's live preview and the
 * server's table can never disagree by a cent; the engine re-exports it.
 */
export function allocateMinor(total: number, pcts: readonly number[]): number[] {
  if (!Number.isSafeInteger(total) || total < 0 || !Number.isSafeInteger(total * 100)) {
    throw new RangeError(`allocateMinor: ${total} is not a safe non-negative amount`);
  }
  const sum = pcts.reduce((acc, pct) => acc + pct, 0);
  if (sum !== 100) throw new RangeError(`allocateMinor: percentages sum to ${sum}, not 100`);

  const parts = pcts.map((pct) => Math.floor((total * pct) / 100));
  let leftover = total - parts.reduce((acc, part) => acc + part, 0);
  const order = pcts.map((pct, index) => ({ index, remainder: (total * pct) % 100 }));
  // `.sort()` on the copy `map` made: the phone's Hermes has no `toSorted`
  // (q856), and the phone's live table calls this (TASK-230).
  order.sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (const { index } of order) {
    if (leftover === 0) break;
    parts[index] = (parts[index] ?? 0) + 1;
    leftover -= 1;
  }
  return parts;
}

/**
 * `n` whole percentages, as equal as integers allow, summing to 100; the
 * leftover points to the first rows — the organizer's, which is first.
 *
 * `EQUAL`'s split (PDD §8.3). Moved here from the API's engine in TASK-143 so
 * the per-person estimate uses the rounding the bill will; the engine
 * re-exports it.
 */
export function equalSplit(n: number): number[] {
  if (n <= 0) return [];
  const base = Math.floor(100 / n);
  const leftover = 100 - base * n;
  return Array.from({ length: n }, (_, index) => base + (index < leftover ? 1 : 0));
}

/*
 * ---------------------------------------------------------------------------
 * TASK-230 · the estimate's parts and the live table (PRD §12 q1343)
 * ---------------------------------------------------------------------------
 */

/** The most of one Theme product an event may count (`event_themes.quantity`). */
export const THEME_QUANTITY_MAX = 999;

/** One Theme product's quantity, as `PATCH /events/:eventId` takes it. */
export const ThemeQuantitySchema = z
  .object({ productId: IdSchema, quantity: z.int().min(1).max(THEME_QUANTITY_MAX) })
  .strict();
export type ThemeQuantity = z.infer<typeof ThemeQuantitySchema>;

/**
 * The total the shares apply to: the venue and the Theme products as priced,
 * plus the organizer's other costs. An override, from the release before
 * TASK-230, still replaces the whole total.
 */
export function estimateTotalMinor(
  computedMinor: number,
  otherCostMinor: number | null,
  overrideMinor: number | null = null,
): number {
  return overrideMinor ?? computedMinor + (otherCostMinor ?? 0);
}

/** The estimate's priced lines, summed by kind, for the breakdown above the total. */
export interface EstimateParts {
  readonly venueMinor: number;
  readonly productsMinor: number;
}

export function estimatePartsOf(lines: readonly EstimateLine[]): EstimateParts {
  let venueMinor = 0;
  let productsMinor = 0;
  for (const line of lines) {
    if (line.kind === 'venue') venueMinor += line.subtotalMinor ?? 0;
    else productsMinor += line.subtotalMinor ?? 0;
  }
  return { venueMinor, productsMinor };
}

/** Each Theme product's quantity, read off the estimate's product lines. */
export function themeQuantitiesOf(lines: readonly EstimateLine[]): ReadonlyMap<string, number> {
  return new Map(
    lines.filter((line) => line.kind === 'product').map((line) => [line.refId, line.quantity]),
  );
}

/**
 * The percentages a scheme gives `partyCount` rows (the organizer first), the
 * way the engine's `apportion` will once the terms are saved, so the form can
 * draw Share and Owes as the scheme is chosen. `custom` is the typed CUSTOM
 * percentages, row by row. `null` when the scheme cannot split this table
 * (nobody but the organizer under a split, a two-person scheme for another
 * count, CUSTOM not adding to 100) or decides nothing until later (RPS).
 */
export function previewSharePcts(
  scheme: CostShareScheme,
  partyCount: number,
  custom: readonly number[] = [],
): number[] | null {
  if (partyCount < 1) return null;
  switch (scheme) {
    case 'ORGANIZER_ALL': {
      return Array.from({ length: partyCount }, (_, index) => (index === 0 ? 100 : 0));
    }
    case 'EQUAL': {
      return equalSplit(partyCount);
    }
    case 'FIFTY_FIFTY': {
      return partyCount === DATE_EVENT_PARTY_SIZE ? [50, 50] : null;
    }
    case 'CUSTOM': {
      if (custom.length !== partyCount) return null;
      const sum = custom.reduce((total, pct) => total + pct, 0);
      return sum === 100 && custom.every((pct) => Number.isInteger(pct) && pct >= 0)
        ? [...custom]
        : null;
    }
    case 'RPS_CHALLENGE': {
      return null;
    }
  }
}

/** What a planned headcount comes to per person (TASK-143). */
export interface PerPersonEstimate {
  /** What each invited person would pay. */
  readonly perPersonMinor: number;
  /** The organizer's row, which takes whatever the equal parts leave over. */
  readonly organizerMinor: number;
}

/**
 * An `EQUAL` split of `totalMinor` over `headcount` people, the organizer
 * included, before anybody is invited (PRD §12 q1237).
 *
 * The engine's own rounding, not a new one: `equalSplit` for the percentages
 * and `allocateMinor` for the cents, exactly what Send will bill. Every invited
 * person is quoted the smallest of their parts, and the organizer's row takes
 * the rest, so `perPersonMinor × (headcount − 1) + organizerMinor` is the total
 * to the cent. `null` below two people, where there is nobody to share with.
 */
export function perPersonEstimate(totalMinor: number, headcount: number): PerPersonEstimate | null {
  if (!Number.isSafeInteger(headcount) || headcount < PLANNED_HEADCOUNT_MIN) return null;
  const parts = allocateMinor(totalMinor, equalSplit(headcount));
  const perPersonMinor = Math.min(...parts.slice(1));
  return { perPersonMinor, organizerMinor: totalMinor - perPersonMinor * (headcount - 1) };
}

/**
 * The structured errors (PDD §8.3) that belong to one row of the table, and
 * the ones that belong to the table as a whole. `sum_not_100` names no party:
 * no single row is wrong when the total is.
 */
export function splitCostShareErrors(errors: readonly CostShareFieldError[]): {
  readonly byParty: ReadonlyMap<string, readonly CostShareFieldError[]>;
  readonly general: readonly CostShareFieldError[];
} {
  const byParty = new Map<string, CostShareFieldError[]>();
  const general: CostShareFieldError[] = [];
  for (const error of errors) {
    if (error.party === undefined) {
      general.push(error);
      continue;
    }
    const list = byParty.get(error.party) ?? [];
    list.push(error);
    byParty.set(error.party, list);
  }
  return { byParty, general };
}

/** The engine's and the form's wording for `not_in_steps`, so the two cannot drift. */
export function notInStepsMessage(steps: readonly number[]): string {
  return `A share must be one of ${[...new Set(steps)].toSorted((a, b) => a - b).join(', ')}%.`;
}

/**
 * What a CUSTOM table entered so far would be refused for, checked the way the
 * engine checks it, so the form can mark a row before the round trip. The
 * server's answer on save is still the one that counts.
 */
export function previewCustomShareErrors(
  shares: readonly CostShareInput[],
  steps: readonly number[],
): CostShareFieldError[] {
  const allowed = new Set(steps);
  const errors: CostShareFieldError[] = [];
  for (const [index, share] of shares.entries()) {
    if (!allowed.has(share.pct)) {
      errors.push({
        field: `shares[${index}].pct`,
        code: 'not_in_steps',
        message: notInStepsMessage(steps),
        party: share.party,
      });
    }
  }
  const total = shares.reduce((sum, share) => sum + share.pct, 0);
  if (total !== 100) {
    errors.push({
      field: 'shares',
      code: 'sum_not_100',
      message: `The shares add up to ${total}%; they must add up to 100%.`,
    });
  }
  return errors;
}

/**
 * How many people an organizer may invite to an event of this kind: a Date
 * Event is exactly two people (CS-2), so one invitee; any other kind is capped
 * by `event.max_participants`.
 */
export function participantCapFor(type: EventType, maxParticipants: number): number {
  return type === 'date' ? DATE_EVENT_PARTY_SIZE - 1 : maxParticipants;
}

/** `PATCH /admin/cost-share/schemes/:schemeId` (feature map §12, "scheme catalog CRUD"). */
export const CostShareSchemeAdminPatchSchema = z
  .object({
    label: z.string().trim().min(1).max(80).optional(),
    enabled: z.boolean().optional(),
    enabledRegions: z.array(CountryCodeSchema).max(250).optional(),
    position: z.int().min(0).max(100).optional(),
    featureKey: FeatureKeySchema.nullable().optional(),
  })
  .strict();
export type CostShareSchemeAdminPatch = z.infer<typeof CostShareSchemeAdminPatchSchema>;
