/**
 * The invitation vocabulary P46 adds (`CS-4`, `CS-5`, `NOT-2`; PDD §8.4, §15;
 * feature map §12; ADR-054).
 *
 * An invitation is one participant's view of a sent event and the three things
 * they may do with it — approve, reject, counter-propose. It is reached two
 * ways that end in the same locked move on the server:
 *
 * - **the link** — `GET /i/:eventId?t=…` and `POST /i/:eventId/respond`, for
 *   somebody who may have no account. The token is 256 random bits, stored
 *   only as a SHA-256 hash, single-use and bounded by the event's
 *   `invite_expires_at`; the answer is bound to the token *and* the participant
 *   id it was issued to;
 * - **the app** — `GET /events/:eventId/invitation` and
 *   `POST /events/:eventId/invitation/respond`, where the session says who is
 *   answering and no token is needed.
 *
 * The form is described by the server (`InvitationForm`): which actions are
 * open and which counter fields this scheme takes. A client renders what it is
 * given and never decides that a percentage may be proposed.
 */

import { z } from 'zod';

import {
  ApportionmentRowSchema,
  CostEstimateSchema,
  CostShareEventTypeSchema,
} from './cost-share.js';
import { costShareSchemeSchema, eventStateSchema, EventParticipantStatusSchema } from './event.js';
import { CurrencyCodeSchema, IdSchema, IsoDateTimeSchema, MinorUnitsSchema } from './primitives.js';

/** 32 random bytes, base64url without padding — exactly 43 characters. */
export const INVITATION_TOKEN_LENGTH = 43;
export const InvitationTokenSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{43}$/u, 'Not an invitation token');

export const INVITATION_ACTIONS = ['approve', 'reject', 'counter'] as const;
export const InvitationActionSchema = z.enum(INVITATION_ACTIONS);
export type InvitationAction = z.infer<typeof InvitationActionSchema>;

/**
 * A counter-proposal (`CS-5`: "new %, date, venue"). At least one field; which
 * ones this scheme accepts is `InvitationForm.counter`, and a field the scheme
 * does not take is refused as a structured field error rather than ignored.
 */
export const InvitationCounterSchema = z
  .object({
    pct: z.int().min(0).max(100).optional(),
    startsAt: IsoDateTimeSchema.optional(),
    venueId: IdSchema.optional(),
  })
  .strict();
export type InvitationCounter = z.infer<typeof InvitationCounterSchema>;

const approveOrReject = z.object({ action: z.enum(['approve', 'reject']) }).strict();
const counter = z
  .object({ action: z.literal('counter') })
  .extend(InvitationCounterSchema.shape)
  .strict();

/** `POST /events/:eventId/invitation/respond` — the session says who. */
export const InvitationAnswerSchema = z.discriminatedUnion('action', [approveOrReject, counter]);
export type InvitationAnswer = z.infer<typeof InvitationAnswerSchema>;

const bound = { participantId: IdSchema, token: InvitationTokenSchema };

/**
 * `POST /i/:eventId/respond` — bound to the token and to the participant it was
 * issued to. The token travels in the body, not the query string, so the one
 * request that spends it is not the one a proxy log is most likely to keep.
 */
export const InvitationLinkAnswerSchema = z.discriminatedUnion('action', [
  approveOrReject.extend(bound).strict(),
  counter.extend(bound).strict(),
]);
export type InvitationLinkAnswer = z.infer<typeof InvitationLinkAnswerSchema>;

/** Which counter fields the form shows. `pctSteps` is `null` when the scheme takes no percentage. */
export const InvitationFormSchema = z
  .object({
    /** Empty once the invitation cannot be answered (answered, expired, settled). */
    actions: z.array(InvitationActionSchema),
    counter: z
      .object({
        pctSteps: z.array(z.int().min(0).max(100)).nullable(),
        startsAt: z.boolean(),
        venueId: z.boolean(),
      })
      .strict(),
  })
  .strict();
export type InvitationForm = z.infer<typeof InvitationFormSchema>;

/** A theme product as the invitation shows it (Date Events, `CS-4`). */
export const InvitationProductSchema = z
  .object({
    id: IdSchema,
    name: z.string(),
    priceMinor: MinorUnitsSchema.nullable(),
    currency: CurrencyCodeSchema.nullable(),
    /** A public CDN URL, or `null` when the product has no approved public image. */
    imageUrl: z.url().nullable(),
  })
  .strict();
export type InvitationProduct = z.infer<typeof InvitationProductSchema>;

/** `GET /i/:eventId` and `GET /events/:eventId/invitation`. */
export const InvitationViewSchema = z
  .object({
    eventId: IdSchema,
    eventType: CostShareEventTypeSchema,
    state: eventStateSchema,
    participantId: IdSchema,
    participantStatus: EventParticipantStatusSchema,
    title: z.string().nullable(),
    description: z.string().nullable(),
    startsAt: IsoDateTimeSchema.nullable(),
    durationMin: z.int().positive().nullable(),
    timezone: z.string().nullable(),
    organizerName: z.string(),
    venue: z.object({ id: IdSchema, name: z.string() }).strict().nullable(),
    products: z.array(InvitationProductSchema),
    scheme: costShareSchemeSchema.nullable(),
    estimate: CostEstimateSchema,
    rows: z.array(ApportionmentRowSchema),
    expiresAt: IsoDateTimeSchema.nullable(),
    form: InvitationFormSchema,
  })
  .strict();
export type InvitationView = z.infer<typeof InvitationViewSchema>;

/** What an answer returns: where the invitation and the event now stand. */
export const InvitationAnswerResultSchema = z
  .object({
    eventId: IdSchema,
    participantId: IdSchema,
    participantStatus: EventParticipantStatusSchema,
    state: eventStateSchema,
    /** Set for a counter-proposal: the round it opened. */
    roundId: IdSchema.nullable(),
  })
  .strict();
export type InvitationAnswerResult = z.infer<typeof InvitationAnswerResultSchema>;

/*
 * ---------------------------------------------------------------------------
 * `proposal_rounds` (PDD §5.2, §8.2, §8.4)
 * ---------------------------------------------------------------------------
 */

/** P46 writes `counter`; the organizer's decisions are P47's statuses on the same row. */
export const PROPOSAL_ROUND_KINDS = ['counter'] as const;
export type ProposalRoundKind = (typeof PROPOSAL_ROUND_KINDS)[number];

export const PROPOSAL_ROUND_STATUSES = ['pending', 'approved', 'rejected', 'expired'] as const;
export type ProposalRoundStatus = (typeof PROPOSAL_ROUND_STATUSES)[number];

/** A counter-proposal round's status in words (PRD §12 q459; the web's English). */
export const PROPOSAL_ROUND_STATUS_LABELS: Readonly<Record<ProposalRoundStatus, string>> = {
  pending: 'waiting',
  approved: 'approved',
  rejected: 'rejected',
  expired: 'lapsed',
};
