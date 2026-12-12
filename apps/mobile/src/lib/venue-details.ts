/**
 * Venue types on the event form, the phone's own half (TASK-240, `EVT-21`,
 * PRD §12 q1347).
 *
 * What a venue type asks and what counts as a valid answer are the contracts'
 * (`VenueFieldDef`, `venueDetailsProblems`, `compactVenueDetails`), shared with
 * the API and the web, so a field an administrator adds is drawn and checked
 * here with no store release. What is left for this file is what only a phone
 * has to decide: how a number typed into a text box becomes an answer, how a
 * problem's `details.<key>` path finds its control, and the sentences.
 */

import type {
  VenueDetailProblem,
  VenueDetailValue,
  VenueFieldDef,
  VenueHoldRefusal,
  VenuePromoRefusal,
  VenueResult,
  VenueSlotQuote,
  VenueTier,
  VenueTypeSummary,
} from '@jeiger/contracts';

/** The answers as the form holds them; a blank answer is an absent key. */
export type VenueDetailsDraft = Readonly<Record<string, VenueDetailValue>>;

/**
 * A number box's text as an answer. Digits are a whole number; empty is no
 * answer; anything else is kept as typed so `venueDetailsProblems` names it
 * ("Expected a whole number.") rather than the box silently dropping it —
 * `venueDetailsFromForm`'s rule, for a control that hands over one string.
 */
export function numberAnswerOf(text: string): VenueDetailValue | undefined {
  const trimmed = text.trim();
  if (trimmed === '') return undefined;
  return /^\d+$/u.test(trimmed) ? Number(trimmed) : trimmed;
}

/** The draft with one answer set, or removed when `value` is blank. */
export function withAnswer(
  draft: VenueDetailsDraft,
  key: string,
  value: VenueDetailValue | undefined,
): VenueDetailsDraft {
  const { [key]: _previous, ...rest } = draft;
  if (
    value === undefined ||
    (typeof value === 'string' && value.length === 0) ||
    (Array.isArray(value) && value.length === 0)
  ) {
    return rest;
  }
  return { ...rest, [key]: value };
}

/**
 * Problems, and the API's field errors, keyed by the field they name.
 * `details.players_per_side` → `players_per_side`; anything else (the type
 * itself, `venueTypeId`) keeps its path.
 */
export function problemsByField(
  problems: readonly Pick<VenueDetailProblem, 'path' | 'message'>[],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const problem of problems) {
    const key = problem.path.startsWith('details.')
      ? problem.path.slice('details.'.length)
      : problem.path;
    out[key] ??= problem.message;
  }
  return out;
}

/** The same, from the `{ path: message }` map `fieldErrorsOf` answers. */
export function fieldErrorsByField(
  errors: Readonly<Record<string, string>>,
): Record<string, string> {
  return problemsByField(Object.entries(errors).map(([path, message]) => ({ path, message })));
}

/** "Whole number, 2 to 6 players": what a number box takes, under its label. */
export function numberHint(field: VenueFieldDef): string {
  const unit = field.unit === undefined ? '' : ` ${field.unit}`;
  if (field.min !== undefined && field.max !== undefined) {
    return `Whole number, ${String(field.min)} to ${String(field.max)}${unit}`;
  }
  if (field.min !== undefined) return `Whole number, at least ${String(field.min)}${unit}`;
  if (field.max !== undefined) return `Whole number, at most ${String(field.max)}${unit}`;
  return field.unit === undefined ? 'Whole number' : `Whole number of ${field.unit}`;
}

/** A field's label as drawn: required ones say so in words, not only a mark. */
export function fieldLabel(field: Pick<VenueFieldDef, 'label' | 'required'>): string {
  return field.required ? `${field.label} (required)` : field.label;
}

/** "2 courts", "1 room": how many of a type a venue offers. */
export function unitsText(summary: Pick<VenueTypeSummary, 'units' | 'unitNoun'>): string {
  return `${String(summary.units)} ${summary.unitNoun}${summary.units === 1 ? '' : 's'}`;
}

/** A venue search row's line under its name: "Pickleball court (4 courts) · Function room (1 room)". */
export function venueTypesHint(
  types: readonly Pick<VenueTypeSummary, 'name' | 'units' | 'unitNoun'>[],
): string | undefined {
  if (types.length === 0) return undefined;
  return types.map((type) => `${type.name} (${unitsText(type)})`).join(' · ');
}

/** The Themes rule, as the section states it and as the send checklist names it. */
export function themesRuleText(minThemeProducts: number): string {
  return `Add at least ${String(minThemeProducts)} Theme product${minThemeProducts === 1 ? '' : 's'}`;
}

/* ---------------------------------------------------- TASK-241c–f, the phone */

/** The web's words for a tier (`events.venue.tiers`), word for word. */
export const VENUE_TIER_WORDS = {
  listed: 'Listed (unclaimed)',
  claimed: 'Claimed',
  verified: 'Verified',
  licensed: 'Verified licence',
} as const satisfies Record<VenueTier, string>;

/** A venue search row's hint: its types, its tier, and whether it is only a place. */
export function venueResultHint(
  venue: Pick<VenueResult, 'venueTypes' | 'tier' | 'bookable'>,
  withTypes: boolean,
): string | undefined {
  const parts = [
    withTypes ? venueTypesHint(venue.venueTypes) : undefined,
    venue.tier === undefined ? undefined : VENUE_TIER_WORDS[venue.tier],
    venue.bookable === false ? 'Location only — no booking' : undefined,
  ].filter((part): part is string => part !== undefined);
  return parts.length === 0 ? undefined : parts.join(' · ');
}

/** The web's sentences for a refused hold (`events.venueHold.refusals`), word for word. */
export const VENUE_HOLD_REFUSAL_TEXT = {
  off: 'Instant booking is not available.',
  no_venue: 'Choose a venue first.',
  no_slot: 'Set the date, start time and duration first; the courts are held for that slot.',
  no_setup: 'Choose what the venue is used as in Venue details first.',
  not_instant: 'This venue takes requests: it is asked when you send, and answers in its inbox.',
  tier: 'This venue is not verified for instant booking yet, so it is asked when you send.',
  notice: 'This is too soon for instant booking at this venue, so it is asked when you send.',
  unit_taken:
    'Not enough courts are free for this slot. Change the time, or the venue is asked when you send.',
  already_booked: 'This event already has a request or booking at the venue.',
  no_tee_time:
    'This start is not one of the course’s tee times. Move the start to a tee time, or the course is asked when you send.',
  tee_full:
    'Not enough places are free at this tee time. Change the time, or the course is asked when you send.',
  extra_unavailable:
    'Not enough of an extra you asked for are free for this time. Ask for fewer, or the venue is asked when you send.',
  outing:
    'More golfers than one tee time takes is an outing: send the invitations and the course is asked by request, then answers with a quote.',
  external:
    'This venue takes bookings on its own site, not through JEIGER: nothing is held or charged here, and the event keeps the venue as its place. Book there, then send your invitations.',
  // TASK-290: the hold section draws these two beside the switch and the code box instead.
  rules: 'Agree to the court rules first.',
  promo: 'That promo code does not apply.',
} as const satisfies Record<VenueHoldRefusal, string>;

/** Why a promo code did not apply (`events.venueHold.promo.refusals`), word for word. */
export const VENUE_PROMO_REFUSAL_TEXT = {
  unknown: 'This venue has no such promo code.',
  inactive: 'That promo code is not in use.',
  not_started: 'That promo code is not valid yet.',
  ended: 'That promo code has ended.',
  other_offer: 'That promo code is for another of the venue’s offers.',
  used_up: 'That promo code has been used up.',
} as const satisfies Record<VenuePromoRefusal, string>;

/** The sentence for a 409's `details.promoRefusal`; anything unreadable reads as "no such code", as on the web. */
export function venuePromoRefusalText(refusal: unknown): string {
  return typeof refusal === 'string' && refusal in VENUE_PROMO_REFUSAL_TEXT
    ? VENUE_PROMO_REFUSAL_TEXT[refusal as VenuePromoRefusal]
    : VENUE_PROMO_REFUSAL_TEXT.unknown;
}

/** "7:05" left of a hold, from the clock captured when the screen read it. */
export function holdTimeLeft(expiresAt: string, now: number): string {
  const left = Math.max(0, Math.floor((Date.parse(expiresAt) - now) / 1000));
  return `${String(Math.floor(left / 60))}:${String(left % 60).padStart(2, '0')}`;
}

/**
 * TASK-243p (`RST-6`, `RST-7`, `MON-3`): the lines the hold section shows for
 * the slot's price, which the API priced by the one contracts rule — the
 * amount, each run of minutes at one price in the venue's own time, any demand
 * multiplier, and whether it may still change. Nothing here computes a price.
 */
export function venueSlotPriceLines(
  price: VenueSlotQuote,
  money: (minor: number) => string,
): string[] {
  const units = `${String(price.units)} unit${price.units === 1 ? '' : 's'}`;
  const hours = String(Math.round((price.durationMin / 60) * 100) / 100);
  const lines = [
    price.locked
      ? `${money(price.amountMinor)} for ${units} × ${hours} h — the price is fixed now that they are held.`
      : `${money(price.amountMinor)} for ${units} × ${hours} h at this time.`,
  ];
  if (price.segments.length > 1 || price.multiplierBp !== 10_000) {
    for (const segment of price.segments) {
      lines.push(`${String(segment.minutes)} min at ${money(segment.priceMinor)} an hour`);
    }
  }
  if (price.multiplierBp !== 10_000) {
    lines.push(`× ${String(price.multiplierBp / 10_000)} for demand: this slot is filling up.`);
  }
  if (price.demand && !price.locked) {
    lines.push('This venue prices by demand, so the price may change until you hold it.');
  }
  return lines;
}
