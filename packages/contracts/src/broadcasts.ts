/**
 * Organizer broadcasts — `NOT-1`'s sender half and `SOC-4`'s organizer tooling
 * (P88 · TASK-088a; feature map §32 "Organizer broadcasts"; ADR-112).
 *
 * > `| Organizer broadcasts | all members, attendees, RSVP yes/maybe/waitlist,
 * > custom segments, network broadcast, Mailchimp-style export | Permissions,
 * > segment builder, email provider, throttling | M |`
 *
 * That row is the whole specification. What it names and where each piece
 * went:
 *
 * | §32 says            | here |
 * |---------------------|------|
 * | all members         | `group` / `members` — the group's **active** members |
 * | attendees           | `event` / `attendees` — the attendee list P48 already defines: Going **or** Maybe (`RSVP_LISTED_STATUSES`) |
 * | RSVP yes/maybe      | `event` / `going`, `event` / `maybe` — one status each |
 * | waitlist            | `event` / `waitlist` — the live queue, `waiting` or `offered` |
 * | custom segments     | `custom` — people the organizer picked, each of whom must be in the subject's population |
 * | network broadcast   | `network` / `members` — every active member of the network's active, approved groups, **once each** (P100b, PRD §12 q690) |
 * | Mailchimp-style export | the audience as CSV — **without addresses** (q692) |
 * | segment builder     | `segment` — a saved rule over a group's or a network's members (P100e, `segments.ts`) |
 * | throttling          | {@link broadcastThrottleDecision} over `broadcast.subject_limit` and `broadcast.sender_limit` |
 *
 * A `custom` segment is a list of people picked by hand; a `segment` is a
 * saved rule (`NET-1`'s "member segmentation & campaigns", feature map §27 —
 * P100e), resolved when each page of the fan-out runs.
 */

import { z } from 'zod';

import { detailFieldErrorsOf, type FieldError } from './errors.js';
import { IdSchema, IsoDateTimeSchema } from './primitives.js';

/* ------------------------------------------------------------ vocabulary */

/**
 * What a broadcast is addressed about. `network` is P100b's (q690): §32's
 * "network broadcast" — every active member of the network's groups, each
 * person once however many of its groups they belong to.
 */
export const BROADCAST_SUBJECT_TYPES = ['group', 'event', 'network'] as const;
export const BroadcastSubjectTypeSchema = z.enum(BROADCAST_SUBJECT_TYPES);
export type BroadcastSubjectType = z.infer<typeof BroadcastSubjectTypeSchema>;

/** Every audience §32 names, across both subjects. */
export const BROADCAST_AUDIENCE_KINDS = [
  'members',
  'attendees',
  'going',
  'maybe',
  'waitlist',
  'custom',
  'segment',
  // TASK-174 · `NOT-4` (q1281): a Meetup's Can't Go and its unanswered invitees.
  'declined',
  'invited',
] as const;
export const BroadcastAudienceKindSchema = z.enum(BROADCAST_AUDIENCE_KINDS);
export type BroadcastAudienceKind = z.infer<typeof BroadcastAudienceKindSchema>;

/**
 * Which audiences each subject answers.
 *
 * A group has members and nothing else; an event has RSVPs and a queue. A
 * group's organizer who wants to reach one event's attendees addresses the
 * event — a broadcast never crosses subjects, so its authorization is one
 * question about one thing.
 */
export const BROADCAST_AUDIENCES_BY_SUBJECT = {
  group: ['members', 'custom', 'segment'],
  event: ['attendees', 'going', 'maybe', 'waitlist', 'custom', 'declined', 'invited'],
  network: ['members', 'custom', 'segment'],
} as const satisfies Readonly<Record<BroadcastSubjectType, readonly BroadcastAudienceKind[]>>;

/** Whether `kind` is an audience `subjectType` answers. */
export function broadcastAudienceAllowed(
  subjectType: BroadcastSubjectType,
  kind: BroadcastAudienceKind,
): boolean {
  return (BROADCAST_AUDIENCES_BY_SUBJECT[subjectType] as readonly string[]).includes(kind);
}

/**
 * How many people one custom segment may name.
 *
 * A wire bound, not a product rule: a segment larger than this is an audience
 * the subject already has a name for. Five hundred is one page of a member
 * directory a person can realistically tick through.
 */
export const BROADCAST_CUSTOM_MAX = 500;

/** Hard ceilings on the copy. The configurable limits sit beneath these. */
export const BROADCAST_TITLE_HARD_MAX = 300;
export const BROADCAST_BODY_HARD_MAX = 20_000;

/**
 * A broadcast's lifecycle. `queued` until the first page is sent, `sending`
 * while pages remain, `sent` when the audience is exhausted, `failed` when a
 * page could not be read after the queue's retries.
 */
export const BROADCAST_STATUSES = ['queued', 'sending', 'sent', 'failed'] as const;
export const BroadcastStatusSchema = z.enum(BROADCAST_STATUSES);
export type BroadcastStatus = z.infer<typeof BroadcastStatusSchema>;

/** The audience, as sent: a kind, for `custom` the people named, for `segment` the saved rule. */
export const BroadcastAudienceSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.enum(['members', 'attendees', 'going', 'maybe', 'waitlist']),
  }),
  z.strictObject({
    kind: z.literal('custom'),
    userIds: z.array(IdSchema).min(1).max(BROADCAST_CUSTOM_MAX),
  }),
  z.strictObject({ kind: z.literal('segment'), segmentId: IdSchema }),
]);
export type BroadcastAudience = z.infer<typeof BroadcastAudienceSchema>;

/* -------------------------------------------------------------- throttle */

/**
 * A sliding-window limit: at most `max` broadcasts in any `windowHours`.
 *
 * Two of these are config rows — per subject (a group's members hear from it
 * at most so often, however many organizers it has) and per sender (one
 * account cannot fan out across every group it helps run).
 */
export const BroadcastWindowLimitSchema = z
  .object({
    max: z.int().min(1).max(1_000),
    windowHours: z.int().min(1).max(720),
  })
  .strict();
export type BroadcastWindowLimit = z.infer<typeof BroadcastWindowLimitSchema>;

export const DEFAULT_BROADCAST_SUBJECT_LIMIT: BroadcastWindowLimit = { max: 3, windowHours: 24 };
export const DEFAULT_BROADCAST_SENDER_LIMIT: BroadcastWindowLimit = { max: 10, windowHours: 24 };

export type BroadcastThrottleDecision =
  | { readonly allowed: true; readonly inWindow: number }
  | { readonly allowed: false; readonly inWindow: number; readonly resetsAt: Date };

/**
 * May one more broadcast be sent now, given when the earlier ones were?
 *
 * A broadcast counts against the window while `sentAt + window > now`. When
 * the window already holds `max`, the answer is no, and `resetsAt` is the
 * instant enough of them will have aged out for one more to fit — the
 * `(inWindow − max)`-th oldest plus the window. Entries outside the window (or
 * in the future, which a skewed clock can produce) are ignored, so the caller
 * may pass a wider set than it needs.
 */
export function broadcastThrottleDecision(
  sentAt: readonly Date[],
  now: Date,
  limit: BroadcastWindowLimit,
): BroadcastThrottleDecision {
  const windowMs = limit.windowHours * 3_600_000;
  const nowMs = now.getTime();
  const live = sentAt
    .map((date) => date.getTime())
    .filter((ms) => ms <= nowMs && ms + windowMs > nowMs)
    .toSorted((a, b) => a - b);
  if (live.length < limit.max) return { allowed: true, inWindow: live.length };
  const oldestThatMustLeave = live[live.length - limit.max] as number;
  return {
    allowed: false,
    inWindow: live.length,
    resetsAt: new Date(oldestThatMustLeave + windowMs),
  };
}

/* ------------------------------------------------------------------- CSV */

/**
 * One CSV cell, quoted, and made inert for a spreadsheet.
 *
 * An export is opened in Excel or Sheets, where a cell beginning with `=`,
 * `+`, `-`, `@`, a tab or a carriage return is a **formula** — and every
 * display name and custom title in it was typed by somebody other than the
 * person opening the file. OWASP's CSV-injection advice: prefix such a cell
 * with a single quote, then quote the whole cell and double any quote in it.
 */
export function csvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return '""';
  let text = String(value);
  if (/^[=+\-@\t\r]/u.test(text)) text = `'${text}`;
  return `"${text.replace(/"/gu, '""')}"`;
}

/** A whole CSV document: a header row, then one row per record, CRLF-separated (RFC 4180). */
export function toCsv(
  header: readonly string[],
  rows: readonly (readonly (string | number | boolean | null | undefined)[])[],
): string {
  return [header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

/* ------------------------------------------------------------- the wire */

/** `GET /broadcasts/audience` — how many people a broadcast would reach now. */
export const BroadcastAudiencePreviewSchema = z.strictObject({
  subjectType: BroadcastSubjectTypeSchema,
  subjectId: IdSchema,
  audience: BroadcastAudienceKindSchema,
  count: z.int().nonnegative(),
});
export type BroadcastAudiencePreview = z.infer<typeof BroadcastAudiencePreviewSchema>;

/**
 * The campaign figures. Every one is recomputed from rows, never incremented:
 *
 * - `targeted` — the audience's size when the broadcast was sent;
 * - `notified` — people a notification was triggered for (the sender and
 *   anybody who left in between are not among them);
 * - `inboxDelivered` / `inboxRead` — the in-app copy, from the inbox itself;
 * - `opened` — people who opened the broadcast's own page.
 *
 * Email and push delivery are the engine's per-recipient log and are not
 * broken out per campaign (ADR-112 §5).
 */
export const BroadcastTrackingSchema = z.strictObject({
  targeted: z.int().nonnegative(),
  notified: z.int().nonnegative(),
  inboxDelivered: z.int().nonnegative(),
  inboxRead: z.int().nonnegative(),
  opened: z.int().nonnegative(),
});
export type BroadcastTracking = z.infer<typeof BroadcastTrackingSchema>;

/** One broadcast as its sender (or a co-organizer) sees it. */
export const BroadcastViewSchema = z.strictObject({
  id: IdSchema,
  subjectType: BroadcastSubjectTypeSchema,
  subjectId: IdSchema,
  senderUserId: IdSchema,
  audience: BroadcastAudienceKindSchema,
  title: z.string(),
  body: z.string(),
  status: BroadcastStatusSchema,
  createdAt: IsoDateTimeSchema,
  completedAt: IsoDateTimeSchema.nullable(),
  tracking: BroadcastTrackingSchema,
});
export type BroadcastView = z.infer<typeof BroadcastViewSchema>;

export const BroadcastListSchema = z.strictObject({
  items: z.array(BroadcastViewSchema),
});
export type BroadcastList = z.infer<typeof BroadcastListSchema>;

/**
 * One broadcast as a recipient sees it — what the notification's deep link
 * (`/broadcasts/{{broadcastId}}`) opens. The sender's name, never an id they
 * could look up; the subject's id so the page can link back to it.
 */
export const ReceivedBroadcastSchema = z.strictObject({
  id: IdSchema,
  subjectType: BroadcastSubjectTypeSchema,
  subjectId: IdSchema,
  subjectName: z.string(),
  senderName: z.string(),
  title: z.string(),
  body: z.string(),
  sentAt: IsoDateTimeSchema,
});
export type ReceivedBroadcast = z.infer<typeof ReceivedBroadcastSchema>;

/** Where a broadcast's notification lands, on both surfaces. */
export function broadcastPath(broadcastId: string): string {
  return `/broadcasts/${broadcastId}`;
}

/**
 * Where a received broadcast's "open it" link goes: the event's page, or the
 * group's (whose route takes an id or a slug). The web page and the phone's
 * screen both draw it (P88g), and `/events/:id` and `/groups/:idOrSlug` are
 * the same path on both surfaces, so one function names it for both.
 *
 * `null` for a **network** (P100b): §27 gives a Pro Network no consumer page
 * (its Consumer column is "—"), so there is nowhere to open, and a link to a
 * route neither surface has would be a 404 in the recipient's hand. Both
 * surfaces draw no link then (PRD §12 q916).
 */
export function broadcastSubjectPath(
  broadcast: Pick<ReceivedBroadcast, 'subjectType' | 'subjectId'>,
): string | null {
  const id = encodeURIComponent(broadcast.subjectId);
  switch (broadcast.subjectType) {
    case 'event':
      return `/events/${id}`;
    case 'group':
      return `/groups/${id}`;
    case 'network':
      return null;
  }
}

/**
 * {@link broadcastPath} as the seeded `deep_link_tpl` writes it: a **path with
 * the id in it**, never a variable holding a URL (PRD §12 q541), so the copy,
 * the web route and the phone's deep link are one string.
 */
export const BROADCAST_DEEP_LINK_TEMPLATE = '/broadcasts/{{broadcastId}}';

/* ------------------------------------------------------- the composers */

/**
 * `GET /broadcasts/rules` — what a composer may offer, read from the owner
 * (P88d · TASK-088d; the `/forum/rules` and `/qa/rules` arrangement).
 *
 * A form built from {@link BROADCAST_TITLE_HARD_MAX} would let an organizer
 * type 300 characters into a title the configured rule caps at 120 and learn
 * so from a 422 (P83d's trap). `open` is the `organizer_broadcasts` flag **for
 * this caller**, so a composer that is off says so rather than drawing a form
 * the send would refuse — the flag and the send can disagree for the length of
 * the flags cache, and the send is the one that decides. The two limits are
 * here so the screen can say "three a day" before anybody meets the 429.
 */
export const BroadcastRulesSchema = z.strictObject({
  open: z.boolean(),
  titleMaxLength: z.int().min(1).max(BROADCAST_TITLE_HARD_MAX),
  bodyMaxLength: z.int().min(1).max(BROADCAST_BODY_HARD_MAX),
  subjectLimit: BroadcastWindowLimitSchema,
  senderLimit: BroadcastWindowLimitSchema,
});
export type BroadcastRules = z.infer<typeof BroadcastRulesSchema>;

/**
 * The 429's `details`, as the API writes them:
 * `{ reason: 'throttled', scope, resetsAt, max, windowHours }`.
 *
 * Not `.strict()`: the envelope's `details` also carries `reason` and may
 * gain a field, and a refusal a surface could not read would be worded as
 * "something went wrong" — the one sentence a throttle must never produce.
 */
export const BroadcastThrottleDetailsSchema = z.object({
  reason: z.literal('throttled'),
  scope: z.enum(['subject', 'sender']),
  resetsAt: IsoDateTimeSchema,
  max: z.int().min(1),
  windowHours: z.int().min(1),
});
export type BroadcastThrottleDetails = z.infer<typeof BroadcastThrottleDetailsSchema>;

/** A 429's details, or `undefined` when they are not a broadcast throttle. */
export function broadcastThrottleOf(
  details: Readonly<Record<string, unknown>> | undefined,
): BroadcastThrottleDetails | undefined {
  const parsed = BroadcastThrottleDetailsSchema.safeParse(details);
  return parsed.success ? parsed.data : undefined;
}

/**
 * The 422's field errors, as the platform's {@link FieldError} (`path`, so a
 * form binds them exactly as it binds a class-validator refusal).
 *
 * They ride in the envelope's **`details.fieldErrors`** keyed `field`, not its
 * top-level `fieldErrors` (which the exception filter fills only from
 * class-validator and zod): the convention P88a and P88b both follow. A
 * surface that read the top-level list would render every "title too long" as
 * a bare "could not be sent as written". The paths are `title`, `body` and
 * `audience.userIds`.
 */
export function broadcastFieldErrorsOf(
  details: Readonly<Record<string, unknown>> | undefined,
): readonly FieldError[] {
  return detailFieldErrorsOf(details);
}

/**
 * How long until a throttled sender may send again, as whole hours and
 * minutes, **rounded up** — "in 0 minutes" while a second remains would be a
 * promise the next press breaks.
 *
 * A duration rather than a clock time, for the reason P60 gives notification
 * copy: a server-rendered time is in the server's zone, not the reader's.
 * Never negative; an instant already past is `{ hours: 0, minutes: 0 }`.
 */
export function broadcastWait(
  resetsAt: Date,
  now: Date,
): { readonly hours: number; readonly minutes: number } {
  const totalMinutes = Math.max(0, Math.ceil((resetsAt.getTime() - now.getTime()) / 60_000));
  return { hours: Math.floor(totalMinutes / 60), minutes: totalMinutes % 60 };
}

/**
 * Which units a wait is worded in: "3 hours 20 minutes", "24 hours",
 * "45 minutes" — never "24 hours 0 minutes" — or `now` for an instant already
 * past (a browser clock ahead of the server's). One rule, so the web and the
 * dashboard composers cannot word the same wait two ways.
 */
export type BroadcastWaitUnits = 'hoursAndMinutes' | 'hours' | 'minutes' | 'now';

export function broadcastWaitUnits(wait: {
  readonly hours: number;
  readonly minutes: number;
}): BroadcastWaitUnits {
  if (wait.hours > 0) return wait.minutes > 0 ? 'hoursAndMinutes' : 'hours';
  return wait.minutes > 0 ? 'minutes' : 'now';
}
