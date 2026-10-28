/**
 * Co-hosts of a Meetup Event (TASK-171 · `EVT-14`; PRD §12 q1268, q1271;
 * PDD §8.13).
 *
 * The creator invites people they already know (the invitee picker's
 * sources) to co-host; an invitation is **pending** until the invitee
 * accepts or declines it, in the app. An **accepted** co-host edits the event
 * as the creator does, except for the co-host list itself, the hand-over and
 * deleting a draft, which stay the creator's.
 *
 * `removed` covers both the creator taking somebody off and a co-host
 * leaving; the audit row says which. A declined or removed person can be
 * invited again, which makes their row pending once more.
 */

import { z } from 'zod';

import { IdSchema, IsoDateTimeSchema } from './primitives.js';

export const EVENT_COHOST_STATUSES = ['pending', 'accepted', 'declined', 'removed'] as const;
export const EventCohostStatusSchema = z.enum(EVENT_COHOST_STATUSES);
export type EventCohostStatus = z.infer<typeof EventCohostStatusSchema>;

/** The statuses that count towards `event.max_cohosts` and appear on the list. */
export const LIVE_COHOST_STATUSES = [
  'pending',
  'accepted',
] as const satisfies readonly EventCohostStatus[];

export const CohostInviteSchema = z.object({ userId: IdSchema }).strict();
export type CohostInvite = z.infer<typeof CohostInviteSchema>;

export const EventCohostSchema = z
  .object({
    userId: IdSchema,
    displayName: z.string().min(1).max(120),
    status: z.enum(LIVE_COHOST_STATUSES),
    invitedAt: IsoDateTimeSchema,
    answeredAt: IsoDateTimeSchema.nullable(),
    /** This row is the caller's own — the one they may leave. */
    self: z.boolean(),
  })
  .strict();
export type EventCohost = z.infer<typeof EventCohostSchema>;

/**
 * `open` is the flag (`meetup_cohosts`) on a Meetup Event; closed, `items` is
 * empty. `manage` says whether the caller is the creator — the one who may
 * invite, remove and hand over. `max` is `event.max_cohosts`.
 */
export const EventCohostListSchema = z
  .object({
    open: z.boolean(),
    manage: z.boolean(),
    max: z.int().min(1),
    items: z.array(EventCohostSchema),
  })
  .strict();
export type EventCohostList = z.infer<typeof EventCohostListSchema>;

/** One invitation waiting for the caller's answer. */
export const CohostInvitationSchema = z
  .object({
    eventId: IdSchema,
    eventTitle: z.string(),
    invitedByName: z.string().min(1).max(120),
    invitedAt: IsoDateTimeSchema,
  })
  .strict();
export type CohostInvitation = z.infer<typeof CohostInvitationSchema>;

export const CohostInvitationListSchema = z
  .object({ items: z.array(CohostInvitationSchema) })
  .strict();
export type CohostInvitationList = z.infer<typeof CohostInvitationListSchema>;

export const COHOST_ANSWERS = ['accept', 'decline'] as const;
export type CohostAnswer = (typeof COHOST_ANSWERS)[number];
