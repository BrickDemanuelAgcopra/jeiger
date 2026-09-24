/**
 * Instant Match at an event — `EVT-10` (P87c · TASK-087c; feature map §11 row
 * 14; ADR-108).
 *
 * > `| Instant Match at events via QR | Scan | Host event | QR identity
 * > service, event access rules | B |`
 *
 * That row is the whole specification. PDD says nothing, and §29's entitlement
 * matrix sells no tier of it — so there is **no feature key** (a key no plan
 * grants refuses everybody at `can()`'s `plan` step, PRD §12 q543) and the
 * capability is the `instant_match` flag, asked in the service.
 *
 * ## Showing the code is the consent, so the code is single-use
 *
 * A scan makes a **match**, not a like: nothing may put a like in somebody's
 * mouth (`dating_swipes` is untouched) and `matches.origin` records what it
 * actually was. The person whose code is scanned never presses anything, so
 * the credential has to carry the consent by itself — which is why it is
 * spent by the answer, one showing being one agreement to meet one person.
 * The alternative (a code several people may scan while the event runs) is
 * recorded as PRD §12 q670.
 *
 * ## The rule is pure, because two surfaces draw it
 *
 * The scanner screen has to say "not yet" and "closed" at the same instants
 * the API refuses at, and the holder's screen has to say when the code starts
 * working — P86a's argument for `checkInWindow`, which this window *is*, with
 * its own offsets (see {@link instantMatchWindow}).
 */

import { z } from 'zod';

import { checkInWindow, isWithinCheckInWindow, type CheckInWindow } from './event-attendance.js';
import { EVENT_TYPES, type EventStatus, type EventType } from './event.js';
import { InvitationTokenSchema } from './invitation.js';
import { IdSchema, IsoDateTimeSchema } from './primitives.js';
import { RSVP_EVENT_TYPES } from './rsvp.js';

/* --------------------------------------------------------------- the code */

/**
 * The shape a minted dating code has — anything else is refused before a
 * lookup, so a scanner pointed at somebody else's QR costs a regular
 * expression rather than a query.
 *
 * ADR-054's recipe, through the schema that already states it (`isShareToken`'s
 * arrangement): 256 bits from the CSPRNG, base64url, only the SHA-256 stored.
 */
export function looksLikeDatingCode(value: unknown): value is string {
  return InvitationTokenSchema.safeParse(value).success;
}

/* ------------------------------------------------------------ the rules */

/**
 * §11's "event access rules", as the one administered object they are.
 *
 * `eventTypes` defaults to `RSVP_EVENT_TYPES` — the kinds that have an
 * attendee list at all. A Date Event is two people who are already a couple
 * and a Meetup Event is an invited list negotiating a bill; neither is a room
 * of strangers, and neither takes an RSVP to be on (`eventTypeTakesRsvps`).
 * An administrator may narrow the list; nothing widens it past what the
 * catalogue holds.
 *
 * The two offsets have **no documented value anywhere**. They are the only
 * window this platform has ever stated around an event — `RSVP-3`'s scanner,
 * "1h before → 24h after", measured from the end for the reason ADR-103 §7
 * gives — rather than a number invented here, and they are region-scoped so
 * an operator who disagrees writes a row (PRD §12 q671).
 */
export const InstantMatchRulesSchema = z
  .object({
    eventTypes: z.array(z.enum(EVENT_TYPES)).max(EVENT_TYPES.length),
    opensBeforeMinutes: z.int().min(0).max(10_080),
    closesAfterMinutes: z.int().min(0).max(43_200),
  })
  .strict();
export type InstantMatchRules = z.infer<typeof InstantMatchRulesSchema>;

export const DEFAULT_INSTANT_MATCH_RULES: InstantMatchRules = {
  eventTypes: [...RSVP_EVENT_TYPES],
  opensBeforeMinutes: 60,
  closesAfterMinutes: 1_440,
};

/* ---------------------------------------------------------------- window */

export type InstantMatchWindow = CheckInWindow;

/**
 * When codes may be shown and scanned: `opensBeforeMinutes` before the event
 * starts until `closesAfterMinutes` after it **ends**.
 *
 * Deliberately `checkInWindow` itself rather than a second copy of the same
 * arithmetic (the P56 rule): a window around an event is one calculation, and
 * two of them could only ever disagree. What differs is the two numbers, which
 * are this feature's own config row — an operator moving the door scanner must
 * not silently move this.
 *
 * `null` for an event with no start: there is no window around nothing.
 */
export function instantMatchWindow(
  startsAt: Date | null,
  durationMin: number | null,
  rules: InstantMatchRules,
): InstantMatchWindow | null {
  return checkInWindow(startsAt, durationMin, rules.opensBeforeMinutes, rules.closesAfterMinutes);
}

/** Whether `now` is inside the window. Both ends are inclusive. */
export function isWithinInstantMatchWindow(window: InstantMatchWindow | null, now: Date): boolean {
  return isWithinCheckInWindow(window, now);
}

/* -------------------------------------------------------------- decision */

/**
 * Why a scan made no match — the *event* half. Date Mode, a block and the
 * pair's own state are the dating engine's existing refusals
 * (`assertSwipeable`), and are deliberately not restated here: a second
 * opinion on who may be shown to whom is the one that leaks.
 */
export const INSTANT_MATCH_REFUSALS = [
  /** The event's kind is not one `eventTypes` admits, or it is not published. */
  'event_not_eligible',
  /** The event has no start, so it has no window. */
  'no_window',
  'not_open',
  'closed',
  /** The person scanning is not on this event's attendee list. */
  'scanner_not_attending',
  /** The person whose code it is has left the attendee list since minting it. */
  'holder_not_attending',
] as const;
export const InstantMatchRefusalSchema = z.enum(INSTANT_MATCH_REFUSALS);
export type InstantMatchRefusal = z.infer<typeof InstantMatchRefusalSchema>;

/**
 * Is this an event Instant Match happens at at all? Published, and a kind the
 * administered list admits.
 *
 * Separate from the window because **minting a code ignores the window** and
 * this does not: the holder's screen has to be able to say "opens at 19:00",
 * which it cannot do if asking for a code is refused until then (P86a's
 * `mintQr`, which returns the window rather than enforcing it).
 */
export function instantMatchEventEligible(
  eventType: EventType,
  eventStatus: EventStatus,
  rules: InstantMatchRules,
): boolean {
  return eventStatus === 'published' && rules.eventTypes.includes(eventType);
}

export interface InstantMatchInput {
  readonly eventType: EventType;
  readonly eventStatus: EventStatus;
  readonly startsAt: Date | null;
  readonly durationMin: number | null;
  readonly rules: InstantMatchRules;
  /** Is the person scanning on the attendee list? */
  readonly scannerAttending: boolean;
  /**
   * Is the person whose code it is on the attendee list?
   *
   * **Absent means "not known yet"**, and the check is skipped — a scan asks
   * this before it has looked the code up, so that a closed window and a
   * scanner who is not on the list are answered without a lookup, and asks it
   * again once the code names somebody. One ordering, stated once.
   */
  readonly holderAttending?: boolean | undefined;
  readonly now: Date;
}

/**
 * `'match'`, or the first thing wrong with the event and the two people's
 * places at it.
 *
 * The scanner's own absence is reported before the holder's: it is a fact
 * about the person asking, and answering it first means a stranger's list
 * membership is never disclosed to somebody who had no business at the event
 * either.
 *
 * Date Mode, blocks and the pair's own state are **not** here. They are the
 * dating engine's existing refusals (`assertSwipeable`), asked after this, and
 * a second opinion on who may be shown to whom is the one that leaks.
 */
export function instantMatchDecision(input: InstantMatchInput): 'match' | InstantMatchRefusal {
  if (!instantMatchEventEligible(input.eventType, input.eventStatus, input.rules)) {
    return 'event_not_eligible';
  }

  const window = instantMatchWindow(input.startsAt, input.durationMin, input.rules);
  if (window === null) return 'no_window';
  if (input.now.getTime() < window.opensAt.getTime()) return 'not_open';
  if (input.now.getTime() > window.closesAt.getTime()) return 'closed';

  if (!input.scannerAttending) return 'scanner_not_attending';
  if (input.holderAttending === false) return 'holder_not_attending';
  return 'match';
}

/* ----------------------------------------------------------- wire shapes */

/**
 * The holder's own code, handed over once and replaced by the next ask.
 *
 * `AttendeeQrSchema`'s shape, and deliberately its own type: the two
 * credentials are different things at the same event — one admits you at the
 * door, the other introduces you — and a surface that could confuse them
 * would let an attendee check another attendee in.
 */
export const EventDatingCodeSchema = z
  .object({
    eventId: IdSchema,
    /** The code itself. Never stored in this shape and never logged. */
    code: z.string(),
    issuedAt: IsoDateTimeSchema,
    /** When a scan will be accepted; `null` when the event has no start. */
    opensAt: IsoDateTimeSchema.nullable(),
    closesAt: IsoDateTimeSchema.nullable(),
    /** Whether a scan would be accepted right now, so a screen can say "not yet". */
    open: z.boolean(),
  })
  .strict();
export type EventDatingCode = z.infer<typeof EventDatingCodeSchema>;

/** What a scan sends: the code off the other person's screen. */
export const InstantMatchScanSchema = z.object({ code: z.string().min(1).max(200) }).strict();
export type InstantMatchScan = z.infer<typeof InstantMatchScanSchema>;

/*
 * `InstantMatchResultSchema` — what a scan answers — lives in `dating.ts`
 * beside `DatingMatchSchema`, which it embeds: this file is imported *by*
 * that one (the admin console's rules block reads
 * `InstantMatchRulesSchema`), and a second edge back would be a cycle.
 */
