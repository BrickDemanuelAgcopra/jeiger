/**
 * The guests of a Meetup Event and their RSVPs (TASK-173 · `RSVP-6`–`RSVP-9`;
 * PRD §12 q1260, q1262, q1264, q1274–q1276; PDD §8.13).
 *
 * A Meetup takes RSVPs from share-link visitors and signed-in people; its
 * cost-share participants answer through the cost share and are **mirrored**
 * here on read (Accept is Going, Reject is Declined). Every guest has exactly
 * one status, from one catalogue — the delivery statuses are TASK-174's to
 * write, but they are in the catalogue now so the CHECK need not change then.
 *
 * Written into a CHECK constraint (`${list(X)}`): change it only with a
 * migration (`check-catalogues.test.ts`).
 */

import { z } from 'zod';

import { IdSchema, IsoDateTimeSchema } from './primitives.js';
import { FormAnswerSchema, FormFieldSchema } from './registration-form.js';

export const MEETUP_GUEST_STATUSES = [
  'invited',
  'sent',
  'send_error',
  'delivery_error',
  'going',
  'maybe',
  'declined',
  'waitlist',
  'pending_approval',
  'approved',
  'withdrawn',
] as const;
export const MeetupGuestStatusSchema = z.enum(MEETUP_GUEST_STATUSES);
export type MeetupGuestStatus = z.infer<typeof MeetupGuestStatusSchema>;

/**
 * TASK-174 (q1279): what the hosts' list shows. `unsubscribed` is never
 * stored — it, and `delivery_error`, are read from the suppression list for a
 * guest who has not answered — so it is not in the CHECK catalogue above.
 */
export const MEETUP_GUEST_VIEW_STATUSES = [...MEETUP_GUEST_STATUSES, 'unsubscribed'] as const;
export const MeetupGuestViewStatusSchema = z.enum(MEETUP_GUEST_VIEW_STATUSES);
export type MeetupGuestViewStatus = z.infer<typeof MeetupGuestViewStatusSchema>;

/**
 * The statuses that hold a place against capacity. A guest waiting for the
 * hosts' approval holds theirs (PDD §8.13: a promoted guest "becomes
 * PendingApproval holding the place"), so approving can never put the event
 * over capacity behind the hosts' backs.
 */
export const PLACE_HOLDING_STATUSES = [
  'going',
  'approved',
  'pending_approval',
] as const satisfies readonly MeetupGuestStatus[];

/** The statuses that see the exact address (q1276). */
export const ADDRESS_STATUSES = [
  'going',
  'maybe',
  'pending_approval',
  'approved',
] as const satisfies readonly MeetupGuestStatus[];

/** The statuses other guests see on the public list (q1264). */
export const PUBLIC_LIST_STATUSES = [
  'going',
  'approved',
  'maybe',
] as const satisfies readonly MeetupGuestStatus[];

/**
 * TASK-223 (q1343): the statuses that have an attendee QR and may be checked
 * in. A guest's +1s arrive with them, so the row is checked in once.
 */
export const MEETUP_CHECK_IN_STATUSES = [
  'going',
  'approved',
] as const satisfies readonly MeetupGuestStatus[];

export function meetupGuestMayCheckIn(status: MeetupGuestStatus): boolean {
  return (MEETUP_CHECK_IN_STATUSES as readonly MeetupGuestStatus[]).includes(status);
}

/** What a guest answers. */
export const MEETUP_ANSWERS = ['going', 'maybe', 'declined'] as const;
export const MeetupAnswerSchema = z.enum(MEETUP_ANSWERS);
export type MeetupAnswer = z.infer<typeof MeetupAnswerSchema>;

/** How a guest came to be on the list. */
export const MEETUP_GUEST_SOURCES = ['participant', 'share_link', 'in_app', 'email'] as const;
export type MeetupGuestSource = (typeof MEETUP_GUEST_SOURCES)[number];

const PlusOneNameSchema = z.string().trim().min(1).max(80);

/** An answer, from a signed-in person or a visitor with a guest pass. */
export const MeetupAnswerWriteSchema = z
  .object({
    answer: MeetupAnswerSchema,
    plusOnes: z.int().min(0).max(20).default(0),
    plusOneNames: z.array(PlusOneNameSchema).max(20).default([]),
    answers: z.array(FormAnswerSchema).max(100).default([]),
  })
  .strict();
export type MeetupAnswerWrite = z.infer<typeof MeetupAnswerWriteSchema>;

/** A visitor asks for a code. The name is how the hosts will know them. */
export const MeetupEmailCodeRequestSchema = z
  .object({
    email: z.email().max(254),
    name: z.string().trim().min(1).max(80),
  })
  .strict();
export type MeetupEmailCodeRequest = z.infer<typeof MeetupEmailCodeRequestSchema>;

/** The code, and the answer it unlocks. */
export const MeetupEmailCodeVerifySchema = z
  .object({
    email: z.email().max(254),
    code: z.string().regex(/^\d{6}$/u),
    answer: MeetupAnswerWriteSchema,
  })
  .strict();
export type MeetupEmailCodeVerify = z.infer<typeof MeetupEmailCodeVerifySchema>;

/** The caller's own answer. */
export const MyMeetupGuestSchema = z
  .object({
    guestId: IdSchema,
    status: MeetupGuestStatusSchema,
    plusOnes: z.int().min(0),
    plusOneNames: z.array(z.string()),
    /** 1-based place in the waitlist, when waiting. */
    waitlistPosition: z.int().min(1).nullable(),
  })
  .strict();
export type MyMeetupGuest = z.infer<typeof MyMeetupGuestSchema>;

/** The verify answer: the guest, and the pass the BFF sets as a cookie (never shown). */
export const MeetupGuestPassSchema = z
  .object({
    guest: MyMeetupGuestSchema,
    pass: z.string().min(32),
    expiresAt: IsoDateTimeSchema,
  })
  .strict();
export type MeetupGuestPass = z.infer<typeof MeetupGuestPassSchema>;

/** One guest on the hosts' list. */
export const MeetupGuestRowSchema = z
  .object({
    /** A guest row's id, or `participant:<id>` for a mirrored cost-share participant. */
    id: z.string().min(1),
    source: z.enum(MEETUP_GUEST_SOURCES),
    name: z.string(),
    status: MeetupGuestViewStatusSchema,
    plusOnes: z.int().min(0),
    plusOneNames: z.array(z.string()),
    answers: z.array(FormAnswerSchema),
    /** TASK-174: when an emailed guest's invitation last went out; null for anybody else. */
    lastSentAt: IsoDateTimeSchema.nullable(),
    firstRsvpAt: IsoDateTimeSchema.nullable(),
    waitlistPosition: z.int().min(1).nullable(),
    /** TASK-223 (q1343): when the hosts checked them in; null until then, and for a participant. */
    checkedInAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type MeetupGuestRow = z.infer<typeof MeetupGuestRowSchema>;

/**
 * TASK-223 (q1343): a scan or a manual Check in. `alreadyCheckedIn` is a
 * second scan of somebody already in — nothing changed, and `checkedInAt` is
 * the first time.
 */
export const MeetupCheckInSchema = z
  .object({
    guest: MeetupGuestRowSchema,
    alreadyCheckedIn: z.boolean(),
  })
  .strict();
export type MeetupCheckIn = z.infer<typeof MeetupCheckInSchema>;

export const MeetupGuestCountsSchema = z
  .object({
    going: z.int().min(0),
    maybe: z.int().min(0),
    waitlist: z.int().min(0),
    pendingApproval: z.int().min(0),
    declined: z.int().min(0),
    /** TASK-174 (q1281): invited and not answered — Invited, Sent, SendError (the blast guard). */
    unanswered: z.int().min(0),
    /** Going, approved and pending guests with their +1s, and accepted participants. */
    placesTaken: z.int().min(0),
    capacity: z.int().min(1).nullable(),
  })
  .strict();
export type MeetupGuestCounts = z.infer<typeof MeetupGuestCountsSchema>;

/** The hosts' view. `open` is `meetup_rsvp` on a Meetup. */
export const MeetupGuestListSchema = z
  .object({
    open: z.boolean(),
    counts: MeetupGuestCountsSchema,
    items: z.array(MeetupGuestRowSchema),
  })
  .strict();
export type MeetupGuestList = z.infer<typeof MeetupGuestListSchema>;

/** What other guests see: names on the list unless hidden, counts unless hidden. */
export const MeetupPublicGuestsSchema = z
  .object({
    open: z.boolean(),
    listHidden: z.boolean(),
    countHidden: z.boolean(),
    going: z.array(z.string()),
    maybe: z.array(z.string()),
    goingCount: z.int().min(0).nullable(),
    maybeCount: z.int().min(0).nullable(),
    allowMaybe: z.boolean(),
    shareLinkRsvp: z.boolean(),
    plusOnesMax: z.int().min(0),
    plusOneNamesRequired: z.boolean(),
    closesAt: IsoDateTimeSchema.nullable(),
    /** `RSVP-9`: what an answer is asked, and which of them this visitor's region refuses. */
    questions: z.array(FormFieldSchema),
    restrictedQuestionIds: z.array(z.string()),
  })
  .strict();
export type MeetupPublicGuests = z.infer<typeof MeetupPublicGuestsSchema>;

/** The Meetup-only settings beside `RsvpSettingsWriteSchema`'s. */
export const MeetupRsvpOptionsSchema = z
  .object({
    allowMaybe: z.boolean(),
    approvalRequired: z.boolean(),
    plusOneNamesRequired: z.boolean(),
    shareLinkRsvp: z.boolean(),
    hideGuestList: z.boolean(),
    hideGuestCount: z.boolean(),
    /** TASK-174 (q1280): the automatic reminders, on by default. */
    remindersEnabled: z.boolean(),
    /** TASK-175 (q1283): guests who answered may add photos to the album, on by default. */
    guestUploads: z.boolean(),
  })
  .strict();
export type MeetupRsvpOptions = z.infer<typeof MeetupRsvpOptionsSchema>;

/**
 * What a Meetup's hosts set: capacity, the deadline, the +1s and the guest
 * questions (`RSVP-9`'s form builder), and the Meetup options. The deadline
 * may not be after the start; capacity may not drop below the places taken.
 */
export const MeetupRsvpSettingsWriteSchema = z
  .object({
    capacity: z.int().min(1).nullable(),
    closesAt: IsoDateTimeSchema.optional(),
    maxGuests: z.int().min(0),
    questions: z.array(FormFieldSchema).max(100).default([]),
    /**
     * TASK-260 (q1486): `false` refuses Going once every place is taken, rather
     * than queueing (a party's "no waitlist"). Absent keeps what was saved.
     */
    waitlistEnabled: z.boolean().optional(),
    options: MeetupRsvpOptionsSchema,
  })
  .strict();
export type MeetupRsvpSettingsWrite = z.infer<typeof MeetupRsvpSettingsWriteSchema>;

export const MeetupRsvpSettingsViewSchema = z
  .object({
    open: z.boolean(),
    capacity: z.int().min(1).nullable(),
    closesAt: IsoDateTimeSchema.nullable(),
    maxGuests: z.int().min(0),
    maxGuestsCeiling: z.int().min(0),
    questions: z.array(FormFieldSchema),
    /** TASK-260: optional so a client a release behind still parses the view. */
    waitlistEnabled: z.boolean().optional(),
    options: MeetupRsvpOptionsSchema,
    placesTaken: z.int().min(0),
    /** TASK-174: whether the hosts may invite by email here (`meetup_guest_import`). */
    invitationsOpen: z.boolean(),
  })
  .strict();
export type MeetupRsvpSettingsView = z.infer<typeof MeetupRsvpSettingsViewSchema>;

export const MEETUP_GUEST_DECISIONS = ['approve', 'decline', 'admit'] as const;
export type MeetupGuestDecision = (typeof MEETUP_GUEST_DECISIONS)[number];
