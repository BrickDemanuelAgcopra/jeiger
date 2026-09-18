/**
 * Share Date (P69 · `DATE-6`; PDD §10; feature map §15).
 *
 * > "Share Date (send time/location/match to trusted contact, updatable link)
 * > — auto-populated from Date Event"
 *
 * A dater with a **confirmed** Date Event mints a link a friend can open
 * without an account. The page behind it is not a copy of the event: it is
 * read from the event every time it is opened, which is what makes the link
 * "updatable" — a venue or a time the two daters change is what the friend
 * sees next. The link expires a configured number of hours after the date
 * ends and its owner can revoke it at any moment.
 *
 * The rules here are pure so the API, the web page and a test agree:
 * who may share, which of the two is "the match", when the link stops
 * working, and the one sentence a contact is told when the date changes.
 */

import { z } from 'zod';

import type { BusinessAddress } from './business.js';
import type { EventParticipantStatus, EventState, EventStatus, EventType } from './event.js';
import { PhoneNumberSchema } from './identity.js';
import { IdSchema, IsoDateTimeSchema } from './primitives.js';

/* ------------------------------------------------------------------ facts */

/** What Share Date needs to know about an event (the event module's `EVENT_DATE_FACTS`). */
export interface ShareDateFacts {
  readonly eventId: string;
  readonly type: EventType;
  readonly status: EventStatus;
  readonly state: EventState;
  readonly title: string | null;
  readonly organizerUserId: string | null;
  /** Participants with an account, in list order. */
  readonly participants: readonly {
    readonly userId: string;
    readonly name: string;
    readonly status: EventParticipantStatus;
  }[];
  readonly startsAt: Date | null;
  readonly durationMin: number | null;
  readonly timezone: string | null;
  /** True when the date happens online; the online link itself is never shared. */
  readonly online: boolean;
  readonly address: string | null;
  readonly venue: { readonly name: string; readonly address: BusinessAddress | null } | null;
  readonly updatedAt: Date;
}

/* ------------------------------------------------------------ eligibility */

export const SHARE_DATE_REFUSALS = [
  'not_a_date',
  'not_confirmed',
  'not_a_dater',
  'unscheduled',
] as const;
export type ShareDateRefusal = (typeof SHARE_DATE_REFUSALS)[number];

export const SHARE_DATE_REFUSAL_MESSAGES: Readonly<Record<ShareDateRefusal, string>> = {
  not_a_date: 'Only a Date Event can be shared.',
  not_confirmed: 'A date can be shared once it is confirmed.',
  not_a_dater: 'Only the two people on a date can share it.',
  unscheduled: 'A date can be shared once it has a start time.',
};

export type ShareDateDecision =
  { readonly allowed: true } | { readonly allowed: false; readonly reason: ShareDateRefusal };

/**
 * May `userId` share this event?
 *
 * A **Date Event**, **confirmed** (PDD §8.1's `state`, and not cancelled or
 * archived since), with a **start time** (the expiry is measured from its end),
 * and the sharer is one of the two people on it: the organizer, or a
 * participant with an account who accepted.
 */
export function shareDateEligibility(facts: ShareDateFacts, userId: string): ShareDateDecision {
  if (facts.type !== 'date') return { allowed: false, reason: 'not_a_date' };
  if (!isDater(facts, userId)) return { allowed: false, reason: 'not_a_dater' };
  if (facts.state !== 'Confirmed' || facts.status === 'cancelled' || facts.status === 'archived') {
    return { allowed: false, reason: 'not_confirmed' };
  }
  if (facts.startsAt === null) return { allowed: false, reason: 'unscheduled' };
  return { allowed: true };
}

/** The organizer, or an accepted participant with an account. */
export function isDater(facts: ShareDateFacts, userId: string): boolean {
  if (facts.organizerUserId === userId) return true;
  return facts.participants.some(
    (participant) => participant.userId === userId && participant.status === 'Accepted',
  );
}

/**
 * "The match" from the sharer's side: the other dater's account, or `null`
 * when there is none (an erased organizer, a participant who never accepted).
 */
export function shareDateCounterpart(facts: ShareDateFacts, sharerId: string): string | null {
  if (facts.organizerUserId === sharerId) {
    return (
      facts.participants.find((participant) => participant.status === 'Accepted')?.userId ?? null
    );
  }
  return facts.organizerUserId;
}

/* ---------------------------------------------------------------- expiry */

const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 3_600_000;

/** When the date ends: its start plus its duration, or its start when it has none. */
export function shareDateEndsAt(startsAt: Date, durationMin: number | null): Date {
  return new Date(startsAt.getTime() + (durationMin ?? 0) * MS_PER_MINUTE);
}

/**
 * When a link to this date stops working: `share_date.expiry_hours_after_end`
 * after the date ends. Recomputed from the live event on every read, so a
 * rescheduled date moves it. `null` for an event with no start.
 */
export function shareDateExpiresAt(
  startsAt: Date | null,
  durationMin: number | null,
  hoursAfterEnd: number,
): Date | null {
  if (startsAt === null) return null;
  return new Date(shareDateEndsAt(startsAt, durationMin).getTime() + hoursAfterEnd * MS_PER_HOUR);
}

/* ---------------------------------------------------------- change notice */

/**
 * The `event.updated` change kinds a contact is told about: what the page
 * shows. A cancellation arrives as `event.cancelled` and is told on its own;
 * `status` (archive, restore) and the participant, theme and host lists are
 * not a friend's business.
 */
export const SHARE_DATE_NOTIFIED_CHANGES = ['details', 'schedule'] as const;

/**
 * The sentence `dating.share_date_updated` carries.
 *
 * `cancelled` wins: a cancelled date is the one thing a friend keeping watch
 * must not miss. A reschedule says so; anything else the event page shows
 * (a new venue, a new address) is "details".
 */
export function shareDateChangeText(input: {
  readonly cancelled: boolean;
  readonly change: string | null;
}): string {
  if (input.cancelled) return 'The date has been cancelled.';
  if (input.change === 'schedule') return 'The time or place of the date has changed.';
  return 'The details of the date have changed.';
}

/** One line for a venue's address, in the order a person reads one aloud. */
export function formatShareAddress(address: BusinessAddress | null): string | null {
  if (address === null) return null;
  const locality = [address.postalCode, address.locality].filter(Boolean).join(' ');
  return [address.line1, address.line2, locality, address.region, address.country]
    .filter((part): part is string => typeof part === 'string' && part.length > 0)
    .join(', ');
}

/* ------------------------------------------------------------------ wire */

/** One trusted contact, as the sharer names them: an address or a number, not both. */
export const DateShareContactWriteSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    email: z.email().max(254).optional(),
    phone: PhoneNumberSchema.optional(),
  })
  .strict()
  .refine((value) => (value.email === undefined) !== (value.phone === undefined), {
    message: 'A contact is an email address or a phone number.',
    path: ['email'],
  });
export type DateShareContactWrite = z.infer<typeof DateShareContactWriteSchema>;

/** `POST /events/:eventId/share-date`. The cap is `share_date.max_contacts`, checked by the API. */
export const DateShareWriteSchema = z
  .object({ contacts: z.array(DateShareContactWriteSchema).max(20).optional() })
  .strict();
export type DateShareWrite = z.infer<typeof DateShareWriteSchema>;

export const DATE_SHARE_CHANNELS = ['email', 'sms'] as const;
export type DateShareChannel = (typeof DATE_SHARE_CHANNELS)[number];

/** A share as its owner sees it. Never the link: only its hash is stored. */
export const DateShareSchema = z
  .object({
    id: IdSchema,
    eventId: IdSchema,
    createdAt: IsoDateTimeSchema,
    /** Null only while the event has no start. */
    expiresAt: IsoDateTimeSchema.nullable(),
    contacts: z.array(
      z.object({ id: IdSchema, name: z.string(), channel: z.enum(DATE_SHARE_CHANNELS) }).strict(),
    ),
    viewCount: z.int().min(0),
    lastViewedAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type DateShare = z.infer<typeof DateShareSchema>;

/** The answer to a create — the only time the link is ever returned. */
export const DateShareCreatedSchema = z.object({ share: DateShareSchema, url: z.url() }).strict();
export type DateShareCreated = z.infer<typeof DateShareCreatedSchema>;

/**
 * What the link shows — `GET /share-date?t=`.
 *
 * Time, place, and who: the two first names a friend needs, nothing a profile
 * would add. `online` says the date is online without the link to it (that has
 * its own decision service, `EventOnlineAccess`).
 */
export const DateShareViewSchema = z
  .object({
    status: z.enum(['confirmed', 'cancelled']),
    title: z.string().nullable(),
    sharerName: z.string().nullable(),
    matchName: z.string().nullable(),
    startsAt: IsoDateTimeSchema,
    durationMin: z.int().nullable(),
    timezone: z.string().nullable(),
    online: z.boolean(),
    venue: z.object({ name: z.string(), address: z.string().nullable() }).strict().nullable(),
    address: z.string().nullable(),
    updatedAt: IsoDateTimeSchema,
    expiresAt: IsoDateTimeSchema,
  })
  .strict();
export type DateShareView = z.infer<typeof DateShareViewSchema>;

/** The link's refusals, which the page renders as sentences. */
export const DATE_SHARE_LINK_REFUSALS = [
  'share_not_found',
  'share_revoked',
  'share_expired',
] as const;
export type DateShareLinkRefusal = (typeof DATE_SHARE_LINK_REFUSALS)[number];

/* ----------------------------------------------------------------- admin */

/** §40 Dating ▸ Share Date — the rules as resolved (`permission.dating.read`). */
export const AdminShareDateRulesSchema = z
  .object({
    flag: z.object({ key: z.literal('share_date'), editor: z.literal('/admin/flags') }).strict(),
    suggestFlag: z
      .object({ key: z.literal('suggest_a_date'), editor: z.literal('/admin/flags') })
      .strict(),
    expiryHoursAfterEnd: z.int(),
    maxContacts: z.int(),
    requireMatch: z.boolean(),
    counts: z.object({ active: z.int(), revoked: z.int() }).strict(),
    editor: z.literal('/admin/config'),
  })
  .strict();
export type AdminShareDateRules = z.infer<typeof AdminShareDateRulesSchema>;

/** One share in the manager's list: no names, no contacts, no link. */
export const AdminDateShareRowSchema = z
  .object({
    id: IdSchema,
    eventId: IdSchema,
    createdBy: IdSchema,
    createdAt: IsoDateTimeSchema,
    revokedAt: IsoDateTimeSchema.nullable(),
    revokedByAdmin: z.boolean(),
    contactCount: z.int().min(0),
    viewCount: z.int().min(0),
    lastViewedAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type AdminDateShareRow = z.infer<typeof AdminDateShareRowSchema>;

export const AdminDateSharePageSchema = z
  .object({ items: z.array(AdminDateShareRowSchema), nextCursor: z.string().nullable() })
  .strict();
export type AdminDateSharePage = z.infer<typeof AdminDateSharePageSchema>;

/** `POST /admin/dating/share-dates/:shareId/revoke` — the reason is audited. */
export const AdminDateShareRevokeSchema = z
  .object({ reason: z.string().trim().min(1).max(500) })
  .strict();
export type AdminDateShareRevoke = z.infer<typeof AdminDateShareRevokeSchema>;
