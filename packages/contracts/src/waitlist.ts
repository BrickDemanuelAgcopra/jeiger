/**
 * The restaurant remote waitlist and kiosk basics — `RST-1` (feature map §22
 * rows 2 and 4; P81, ADR-089).
 *
 * "Join remotely, party size, AI estimated wait, live status, place in line,
 * SMS updates, table-ready, cancel, no-show timeout, kiosk check-in." The
 * line, the next party a free table goes to and the fallback estimate are
 * pure functions here, because the dashboard draws the line the API keeps and
 * the kiosk shows the estimate the API quoted.
 *
 * Not to be confused with `RSVP-2`'s event waitlist (P86), which promotes
 * RSVPs into a capped event and weights `waitlist.priority`. A restaurant's
 * line is first come, first served: nothing here reads a plan.
 */

import { z } from 'zod';

import { ReservationStatusSchema, type ReservationBookingRules } from './reservations.js';
import type { SurveyRulesView } from './guest-surveys.js';
import type { OrderingMode } from './menus.js';
import { PhoneNumberSchema } from './identity.js';
import { IdSchema, IsoDateTimeSchema } from './primitives.js';

const MS_PER_MINUTE = 60_000;

export const WAITLIST_STATUSES = [
  'waiting',
  'notified',
  'seated',
  'no_show',
  'cancelled',
  'removed',
] as const;
export const WaitlistStatusSchema = z.enum(WAITLIST_STATUSES);
export type WaitlistStatus = z.infer<typeof WaitlistStatusSchema>;

/** Still in the venue's line: waiting, or told their table is ready. */
export const ACTIVE_WAITLIST_STATUSES = [
  'waiting',
  'notified',
] as const satisfies readonly WaitlistStatus[];

const WAITLIST_TRANSITIONS: Readonly<Record<WaitlistStatus, readonly WaitlistStatus[]>> = {
  waiting: ['notified', 'seated', 'cancelled', 'removed'],
  notified: ['seated', 'no_show', 'cancelled', 'removed'],
  seated: [],
  no_show: [],
  cancelled: [],
  removed: [],
};

export function canTransitionWaitlist(from: WaitlistStatus, to: WaitlistStatus): boolean {
  return WAITLIST_TRANSITIONS[from].includes(to);
}

export function isActiveWaitlistStatus(status: WaitlistStatus): boolean {
  return (ACTIVE_WAITLIST_STATUSES as readonly WaitlistStatus[]).includes(status);
}

/** `phone`: P99b's Host mode added the party on a call, on the caller's number. */
export const WAITLIST_SOURCES = ['app', 'kiosk', 'host', 'phone'] as const;
export const WaitlistSourceSchema = z.enum(WAITLIST_SOURCES);
export type WaitlistSource = z.infer<typeof WaitlistSourceSchema>;

/** What the front of house does to a waiting party. */
export const WAITLIST_HOST_ACTIONS = ['notify', 'seat', 'remove', 'no_show'] as const;
export const WaitlistHostActionNameSchema = z.enum(WAITLIST_HOST_ACTIONS);
export type WaitlistHostActionName = z.infer<typeof WaitlistHostActionNameSchema>;

export const WAITLIST_HOST_ACTION_STATUS: Readonly<Record<WaitlistHostActionName, WaitlistStatus>> =
  {
    notify: 'notified',
    seat: 'seated',
    remove: 'removed',
    no_show: 'no_show',
  };

/*
 * ---------------------------------------------------------------------------
 * The line
 * ---------------------------------------------------------------------------
 */

export interface WaitlistEntry {
  readonly id: string;
  readonly status: WaitlistStatus;
  readonly partySize: number;
  readonly joinedAt: Date;
}

/**
 * The parties still waiting, in the order a table goes to them: first come,
 * first served, ties by id so two parties joining in the same millisecond have
 * one order everywhere. A notified party has left the line — its table is ready.
 */
export function waitlistLine<T extends WaitlistEntry>(entries: readonly T[]): T[] {
  return entries
    .filter((entry) => entry.status === 'waiting')
    .toSorted(
      (left, right) =>
        left.joinedAt.getTime() - right.joinedAt.getTime() || left.id.localeCompare(right.id),
    );
}

/** A waiting party's place in line, from 1; null when it is not waiting. */
export function positionInLine(line: readonly WaitlistEntry[], id: string): number | null {
  const index = line.findIndex((entry) => entry.id === id);
  return index === -1 ? null : index + 1;
}

/**
 * Which party a free table goes to: the first in line that it seats. With no
 * table size, simply the first. Null when nobody it could seat is waiting.
 */
export function nextWaitlistParty<T extends WaitlistEntry>(
  line: readonly T[],
  tableSize: number | null,
): T | null {
  return line.find((entry) => tableSize === null || entry.partySize <= tableSize) ?? null;
}

/*
 * ---------------------------------------------------------------------------
 * The wait estimate
 * ---------------------------------------------------------------------------
 */

export const WaitEstimateRulesSchema = z
  .object({
    /** The minutes each party ahead is assumed to take when there is too little history. */
    defaultMinutesPerParty: z.int().min(1).max(240),
    /** How far back seatings are read to measure the real pace. */
    lookbackMinutes: z.int().min(15).max(1440),
    /** Fewest seatings in the lookback before the measured pace replaces the default. */
    minSamples: z.int().min(2).max(50),
    /** No estimate is longer than this. */
    maxMinutes: z.int().min(5).max(1440),
  })
  .strict();
export type WaitEstimateRules = z.infer<typeof WaitEstimateRulesSchema>;

/** PRD §12 q539 — working defaults. */
export const DEFAULT_WAIT_ESTIMATE_RULES: WaitEstimateRules = {
  defaultMinutesPerParty: 10,
  lookbackMinutes: 120,
  minSamples: 3,
  maxMinutes: 240,
};

export const WAIT_ESTIMATE_SOURCES = ['ai', 'heuristic'] as const;
export const WaitEstimateSourceSchema = z.enum(WAIT_ESTIMATE_SOURCES);
export type WaitEstimateSource = z.infer<typeof WaitEstimateSourceSchema>;

export interface WaitHeuristicInput {
  /** Parties that will be seated before this one. */
  readonly partiesAhead: number;
  /** When recent waitlist parties were seated, any order. */
  readonly recentSeatings: readonly Date[];
  readonly now: Date;
  readonly rules: WaitEstimateRules;
}

/** The minutes one party takes to clear, measured from the gaps between recent seatings. */
export function measuredMinutesPerParty(input: Omit<WaitHeuristicInput, 'partiesAhead'>): number {
  const since = input.now.getTime() - input.rules.lookbackMinutes * MS_PER_MINUTE;
  const times = input.recentSeatings
    .map((date) => date.getTime())
    .filter((time) => time >= since && time <= input.now.getTime())
    .toSorted((left, right) => left - right);
  if (times.length < input.rules.minSamples) return input.rules.defaultMinutesPerParty;
  const gaps = times
    .slice(1)
    .map((time, index) => (time - (times[index] as number)) / MS_PER_MINUTE);
  const sorted = gaps.toSorted((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 === 1
      ? (sorted[middle] as number)
      : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
  return Math.max(1, median);
}

/**
 * The fallback wait: one pace per party ahead plus this one's own turn, in
 * steps of five minutes, never past `maxMinutes`. Monotone in the parties
 * ahead — nobody further back is quoted less.
 */
export function heuristicWaitMinutes(input: WaitHeuristicInput): number {
  const pace = measuredMinutesPerParty(input);
  const raw = (Math.max(0, input.partiesAhead) + 1) * pace;
  const stepped = Math.ceil(raw / 5) * 5;
  return Math.min(input.rules.maxMinutes, stepped);
}

/**
 * A model's answer, `{"minutes": n}`, or null for anything else — prose, a
 * fence around it, a negative, a number past the ceiling. The model never
 * decides more than a number the heuristic could have.
 */
export function parseAiWaitEstimate(text: string, maxMinutes: number): number | null {
  const trimmed = text
    .trim()
    .replace(/^```(?:json)?\s*/u, '')
    .replace(/\s*```$/u, '');
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  const result = z.object({ minutes: z.number().finite() }).safeParse(parsed);
  if (!result.success) return null;
  const minutes = Math.round(result.data.minutes);
  if (minutes < 0 || minutes > maxMinutes) return null;
  return minutes;
}

/** When a notified party's claim window closes. */
export function claimDeadline(notifiedAt: Date, claimWindowMinutes: number): Date {
  return new Date(notifiedAt.getTime() + claimWindowMinutes * MS_PER_MINUTE);
}

/*
 * ---------------------------------------------------------------------------
 * Requests and wire shapes
 * ---------------------------------------------------------------------------
 */

/** Structured requests one party may make (the vocabulary is `kiosk.request_options`). */
export const GUEST_REQUESTS_MAX = 6;

export const GuestRequestKeySchema = z.string().regex(/^[a-z][a-z0-9_]{1,31}$/u);
export const GuestRequestsSchema = z
  .array(GuestRequestKeySchema)
  .max(GUEST_REQUESTS_MAX)
  .refine((keys) => new Set(keys).size === keys.length, { message: 'A request is listed twice.' });

export const WaitlistJoinSchema = z
  .object({
    partySize: z.int().min(1).max(100),
    guestName: z.string().trim().min(1).max(80),
    /** Where the SMS updates go. Without one there are none. */
    phone: PhoneNumberSchema.nullable().default(null),
    /** Seating requests in the guest's words (feature map §22 kiosk "requests"). */
    note: z.string().trim().min(1).max(300).nullable().default(null),
    /** P97b: structured requests from `kiosk.request_options`, readable in any language. */
    requests: GuestRequestsSchema.default([]),
  })
  .strict();
export type WaitlistJoin = z.infer<typeof WaitlistJoinSchema>;

export const WaitlistHostActionSchema = z.object({ action: WaitlistHostActionNameSchema }).strict();
export type WaitlistHostAction = z.infer<typeof WaitlistHostActionSchema>;

export const WaitlistNotifyNextSchema = z
  .object({ tableSize: z.int().min(1).max(100).nullable().default(null) })
  .strict();
export type WaitlistNotifyNext = z.infer<typeof WaitlistNotifyNextSchema>;

/** What the business page and the kiosk show before anybody joins. */
export const WaitlistSummarySchema = z
  .object({
    businessId: IdSchema,
    businessName: z.string(),
    open: z.boolean(),
    partiesWaiting: z.int().min(0),
    estimatedWaitMinutes: z.int().min(0).nullable(),
    maxPartySize: z.int(),
  })
  .strict();
export type WaitlistSummary = z.infer<typeof WaitlistSummarySchema>;

const WaitlistPartyCoreSchema = z.object({
  id: IdSchema,
  businessId: IdSchema,
  businessName: z.string().nullable(),
  status: WaitlistStatusSchema,
  source: WaitlistSourceSchema,
  partySize: z.int(),
  guestName: z.string().nullable(),
  /** From 1 while waiting; null once notified or gone. */
  position: z.int().min(1).nullable(),
  partiesAhead: z.int().min(0).nullable(),
  quotedWaitMinutes: z.int().min(0).nullable(),
  quotedSource: WaitEstimateSourceSchema.nullable(),
  /** The live heuristic from the current place in line. */
  estimatedWaitMinutes: z.int().min(0).nullable(),
  joinedAt: IsoDateTimeSchema,
  notifiedAt: IsoDateTimeSchema.nullable(),
  claimDeadline: IsoDateTimeSchema.nullable(),
  closedAt: IsoDateTimeSchema.nullable(),
});

/** The party's own live status. */
export const WaitlistPartySchema = WaitlistPartyCoreSchema.strict();
export type WaitlistParty = z.infer<typeof WaitlistPartySchema>;

/** A party as the front of house sees it. */
export const BusinessWaitlistPartySchema = WaitlistPartyCoreSchema.extend({
  guestPhone: z.string().nullable(),
  note: z.string().nullable(),
  requests: z.array(z.string()),
  hasAccount: z.boolean(),
}).strict();
export type BusinessWaitlistParty = z.infer<typeof BusinessWaitlistPartySchema>;

/** What joining answers: the party and, for a party with no account, its status link's token — once. */
export const WaitlistJoinResultSchema = z
  .object({
    party: WaitlistPartySchema,
    statusToken: z.string().nullable(),
  })
  .strict();
export type WaitlistJoinResult = z.infer<typeof WaitlistJoinResultSchema>;

/*
 * ---------------------------------------------------------------------------
 * Kiosk basics (feature map §22 row 4)
 * ---------------------------------------------------------------------------
 */

/** BCP-47, the language the kiosk's screens are drawn in (feature map §22 "language"). */
const LocaleSchema = z.string().regex(/^[a-z]{2,3}(?:-[A-Z]{2})?$/u);

/** What the kiosk may say about the floor: counts only, never a table or a party. */
export const KioskFloorSchema = z
  .object({
    /** Tables free now and not set aside within `kiosk.free_table_horizon_minutes`. */
    tablesFree: z.int().min(0),
    largestFreeCovers: z.int().min(1).nullable(),
  })
  .strict();
export type KioskFloor = z.infer<typeof KioskFloorSchema>;

export interface KioskFloorTable {
  readonly id: string;
  readonly status: string;
  readonly maxCovers: number;
}

export interface KioskFloorCommitment {
  readonly tableId: string;
  readonly start: Date;
  readonly end: Date;
}

/**
 * The floor as a walk-in may be told it: an `available` table counts unless a
 * booking has it set aside before `now + horizonMinutes`. `null` for a venue
 * with no tables, which the kiosk shows as nothing rather than "0 free".
 */
export function kioskFloorOf(
  tables: readonly KioskFloorTable[],
  commitments: readonly KioskFloorCommitment[],
  now: Date,
  horizonMinutes: number,
): KioskFloor | null {
  if (tables.length === 0) return null;
  const horizon = now.getTime() + horizonMinutes * MS_PER_MINUTE;
  const free = tables.filter(
    (table) =>
      table.status === 'available' &&
      !commitments.some(
        (commitment) =>
          commitment.tableId === table.id &&
          commitment.start.getTime() < horizon &&
          commitment.end.getTime() > now.getTime(),
      ),
  );
  return {
    tablesFree: free.length,
    largestFreeCovers: free.length === 0 ? null : Math.max(...free.map((table) => table.maxCovers)),
  };
}

/** The most further languages one kiosk offers beside its own. */
export const KIOSK_LANGUAGES_MAX = 5;

export const KioskWriteSchema = z
  .object({
    name: z.string().trim().min(1).max(60),
    locale: LocaleSchema.default('en'),
    /** P97b: languages a guest may switch the screen (and their texts) to, beside `locale`. */
    languages: z.array(LocaleSchema).max(KIOSK_LANGUAGES_MAX).default([]),
  })
  .strict()
  .refine(
    (kiosk) =>
      !kiosk.languages.includes(kiosk.locale) &&
      new Set(kiosk.languages).size === kiosk.languages.length,
    { message: 'A language is listed twice.', path: ['languages'] },
  );
export type KioskWrite = z.infer<typeof KioskWriteSchema>;

export const KioskSchema = z
  .object({
    id: IdSchema,
    businessId: IdSchema,
    name: z.string(),
    locale: z.string(),
    languages: z.array(z.string()),
    active: z.boolean(),
    lastSeenAt: IsoDateTimeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
    revokedAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type Kiosk = z.infer<typeof KioskSchema>;

/** The device token is shown here once and never again. */
export const KioskCreatedSchema = z.object({ kiosk: KioskSchema, token: z.string() }).strict();
export type KioskCreated = z.infer<typeof KioskCreatedSchema>;

export const KioskSessionSchema = z
  .object({
    kioskId: IdSchema,
    businessId: IdSchema,
    businessName: z.string(),
    locale: z.string(),
    /** P97b: every language the screen may be drawn in, `locale` first. */
    languages: z.array(z.string()),
    /** P97b: the structured requests a guest may tap (`kiosk.request_options`). */
    requestOptions: z.array(z.string()),
    waitlist: WaitlistSummarySchema,
    /** P97b host sync: free tables now, counts only; null for a venue with no floor. */
    floor: KioskFloorSchema.nullable(),
  })
  .strict();
export type KioskSession = z.infer<typeof KioskSessionSchema>;

export const KioskCheckInSchema = z
  .object({
    code: z.string().trim().min(4).max(12),
    /** P97b: requests made at check-in, added to the booking's. */
    requests: GuestRequestsSchema.default([]),
  })
  .strict();
export type KioskCheckIn = z.infer<typeof KioskCheckInSchema>;

/** What the kiosk shows after a check-in: no name, no contact — the screen is public. */
export const KioskCheckInResultSchema = z
  .object({
    reservationId: IdSchema,
    status: ReservationStatusSchema,
    partySize: z.int(),
    startsAt: IsoDateTimeSchema,
    areaName: z.string().nullable(),
  })
  .strict();
export type KioskCheckInResult = z.infer<typeof KioskCheckInResultSchema>;

export const KioskWaitlistResultSchema = z
  .object({
    partyId: IdSchema,
    position: z.int().min(1).nullable(),
    quotedWaitMinutes: z.int().min(0).nullable(),
    quotedSource: WaitEstimateSourceSchema.nullable(),
    smsUpdates: z.boolean(),
  })
  .strict();
export type KioskWaitlistResult = z.infer<typeof KioskWaitlistResultSchema>;

/**
 * Joining at a kiosk (P97b): the app's join plus the language the guest chose,
 * which their texts are sent in, and an address they may leave for the
 * restaurant with their consent (email capture). An address needs a number:
 * the guestbook knows a guest with no account by the number they gave.
 */
export const KioskWaitlistJoinSchema = WaitlistJoinSchema.extend({
  locale: LocaleSchema.nullable().default(null),
  email: z.email().max(254).nullable().default(null),
  emailConsent: z.boolean().default(false),
})
  .strict()
  .refine((join) => join.email === null || (join.emailConsent && join.phone !== null), {
    message: 'An address is kept only with the guest’s consent and a number.',
    path: ['email'],
  });
export type KioskWaitlistJoin = z.infer<typeof KioskWaitlistJoinSchema>;

/**
 * A party the kiosk just added, as the screen may keep showing it (P97b
 * "place in line", "sync with host"): no name, no number. The quoted wait is
 * the one given at joining — a public read never asks the model.
 */
export const KioskPartyStatusSchema = z
  .object({
    partyId: IdSchema,
    status: WaitlistStatusSchema,
    position: z.int().min(1).nullable(),
    quotedWaitMinutes: z.int().min(0).nullable(),
    estimatedWaitMinutes: z.int().min(0).nullable(),
    /** The host said the table is ready. */
    tableReady: z.boolean(),
  })
  .strict();
export type KioskPartyStatus = z.infer<typeof KioskPartyStatusSchema>;

/*
 * ---------------------------------------------------------------------------
 * The Super Admin's explained view
 * ---------------------------------------------------------------------------
 */

/** `guest_manager.texting` as the rules view carries it (the schema lives in `guest-operations.ts`). */
export interface GuestTextingRulesView {
  readonly windowHours: number;
  readonly replyWindowHours: number;
  readonly dailyCap: number;
}

export interface RestaurantRulesView {
  readonly bookingRules: ReservationBookingRules;
  readonly holdMinutes: number;
  readonly intervalMinutes: number;
  readonly maxPartySize: number;
  readonly reminderOffsetsMinutes: readonly number[];
  readonly noShowGraceMinutes: number;
  readonly partnerProviders: readonly string[];
  readonly waitlist: {
    readonly maxParties: number;
    readonly claimWindowMinutes: number;
    readonly statusLinkHours: number;
    readonly estimateRules: WaitEstimateRules;
    readonly estimatePromptKey: string;
    readonly estimateTimeoutMs: number;
  };
  /** P85d · `REV-3`: the survey's own rules, behind its own flag. */
  readonly survey: SurveyRulesView;
  /** P97a · `RST-2`: the courses a seated table moves through (`guest_manager.course_statuses`). */
  readonly guestManager: {
    readonly courseStatuses: readonly string[];
    /** P97b: `guest_manager.texting` and `guest_manager.pos_providers`. */
    readonly texting: GuestTextingRulesView;
    readonly posProviders: readonly string[];
  };
  /** P97b: the full kiosk's rows. */
  readonly kiosk: {
    readonly requestOptions: readonly string[];
    readonly freeTableHorizonMinutes: number;
  };
  /**
   * P98c · `RST-3`: menus, Menu Vision and the ordering integration registry,
   * resolved as the writes resolve them — the providers a restaurant may link
   * are `OrderingRegistry.catalogue()` (registered **and** configured), never
   * the config row alone.
   */
  readonly menus: RestaurantMenuRulesView;
  readonly flagKey: 'restaurant';
  readonly featureKeys: readonly ['reservations', 'kiosk', 'guest_manager'];
  readonly permission: 'permission.reservation.manage';
}

export interface RestaurantMenuRulesView {
  readonly visionPromptKey: string;
  readonly visionTimeoutMs: number;
  readonly visionImage: { readonly maxWidth: number; readonly maxBytes: number };
  /** `ordering.providers` as configured. */
  readonly configuredProviders: readonly string[];
  /** The configured providers registered in code — what a restaurant may link. */
  readonly availableProviders: readonly {
    readonly key: string;
    readonly modes: readonly OrderingMode[];
    readonly reportsOrders: boolean;
  }[];
  readonly attributionWindowHours: number;
  readonly limits: { readonly menus: number; readonly sections: number; readonly items: number };
  readonly featureKey: 'menu_vision';
  readonly permission: 'permission.menu.manage';
  readonly feeStream: 'commission_ordering';
}
