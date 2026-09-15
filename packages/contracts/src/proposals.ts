/**
 * The organizer's side of the renegotiation loop P47 adds (`CS-6`; PDD §8.2,
 * §8.4, §17 Event funnel, §21 `event.counter_proposal_max_rounds`,
 * `event.counter.auto_reverify_venue`; feature map §12; ADR-055).
 *
 * > "Organizer notified per response; can approve/reject counter-proposals;
 * > renegotiation loop bounded by `event.counter_proposal_max_rounds` and
 * > auto-expiry" — PRD CS-6
 *
 * - **the decision** — `POST /events/:eventId/proposals/:roundId/approve|reject`,
 *   whose body restates the kind so the route's `@Requires` selector resolves
 *   `event.create.<type>` (the send route's arrangement);
 * - **the response console** — `GET /events/:eventId/responses`, one row per
 *   participant with every round they opened and how it ended;
 * - **the funnel** — the closed list of steps the Event-funnel dashboard and
 *   `analytics_events` count.
 */

import { z } from 'zod';

import { CostShareEventTypeSchema } from './cost-share.js';
import { costShareSchemeSchema, eventStateSchema, EventParticipantStatusSchema } from './event.js';
import { PROPOSAL_ROUND_STATUSES } from './invitation.js';
import { IdSchema, IsoDateTimeSchema } from './primitives.js';

export const PROPOSAL_DECISIONS = ['approve', 'reject'] as const;
export const ProposalDecisionKindSchema = z.enum(PROPOSAL_DECISIONS);
export type ProposalDecisionKind = z.infer<typeof ProposalDecisionKindSchema>;

/** `POST /events/:eventId/proposals/:roundId/approve|reject`. */
export const ProposalDecisionSchema = z.object({ eventType: CostShareEventTypeSchema }).strict();
export type ProposalDecision = z.infer<typeof ProposalDecisionSchema>;

/** What a decision returns: where the round, its participant and the event now stand. */
export const ProposalDecisionResultSchema = z
  .object({
    eventId: IdSchema,
    roundId: IdSchema,
    roundStatus: z.enum(PROPOSAL_ROUND_STATUSES),
    participantId: IdSchema,
    participantStatus: EventParticipantStatusSchema,
    state: eventStateSchema,
    /** Other participants sent a fresh link because an approved share moved theirs. */
    reinvitedParticipantIds: z.array(IdSchema),
    inviteExpiresAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type ProposalDecisionResult = z.infer<typeof ProposalDecisionResultSchema>;

/**
 * `POST /events/:eventId/participants/:participantId/resend` (P53, q242, q312) — the organizer
 * sends a participant who has not answered a fresh single-use link, replacing the old one. The
 * body restates the kind for the route's `@Requires` selector, as a decision's does.
 */
export const InvitationResendSchema = ProposalDecisionSchema;
export type InvitationResend = z.infer<typeof InvitationResendSchema>;

/** What a re-send returns. The window is unchanged: a re-send restates the terms already sent. */
export const InvitationResendResultSchema = z
  .object({
    eventId: IdSchema,
    participantId: IdSchema,
    inviteExpiresAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type InvitationResendResult = z.infer<typeof InvitationResendResultSchema>;

export const ProposalRoundViewSchema = z
  .object({
    id: IdSchema,
    roundNo: z.int().positive(),
    status: z.enum(PROPOSAL_ROUND_STATUSES),
    proposedPct: z.int().min(0).max(100).nullable(),
    proposedStartsAt: IsoDateTimeSchema.nullable(),
    proposedVenue: z.object({ id: IdSchema, name: z.string() }).strict().nullable(),
    createdAt: IsoDateTimeSchema,
    /** When an undecided round lapses. */
    expiresAt: IsoDateTimeSchema,
    decidedAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type ProposalRoundView = z.infer<typeof ProposalRoundViewSchema>;

export const ParticipantResponseSchema = z
  .object({
    participantId: IdSchema,
    name: z.string(),
    status: EventParticipantStatusSchema,
    sharePct: z.int().min(0).max(100).nullable(),
    respondedAt: IsoDateTimeSchema.nullable(),
    /** A link is outstanding (issued and not yet spent). */
    linkOpen: z.boolean(),
    roundsUsed: z.int().min(0),
    pendingRoundId: IdSchema.nullable(),
    rounds: z.array(ProposalRoundViewSchema),
  })
  .strict();
export type ParticipantResponse = z.infer<typeof ParticipantResponseSchema>;

/** `GET /events/:eventId/responses` — the organizer response console (CS-6). */
export const EventResponsesViewSchema = z
  .object({
    eventId: IdSchema,
    eventType: CostShareEventTypeSchema,
    state: eventStateSchema,
    scheme: costShareSchemeSchema.nullable(),
    inviteExpiresAt: IsoDateTimeSchema.nullable(),
    maxRounds: z.int().positive().nullable(),
    counts: z
      .object({
        Invited: z.int().min(0),
        Accepted: z.int().min(0),
        Rejected: z.int().min(0),
        CounterProposed: z.int().min(0),
      })
      .strict(),
    participants: z.array(ParticipantResponseSchema),
  })
  .strict();
export type EventResponsesView = z.infer<typeof EventResponsesViewSchema>;

/*
 * ---------------------------------------------------------------------------
 * PDD §17 — the Event funnel
 * ---------------------------------------------------------------------------
 */

/**
 * Every step the funnel counts. A closed list, because each is a Prometheus
 * label value and an `analytics_events.event_type` (`event_funnel.<step>`).
 *
 * `created → sent → accepted → confirmed` is PRD §9's funnel; `accepted` counts
 * participant acceptances (one event has several). The counter steps and
 * `round_expired` are "counter-proposal rounds"; `expired` is the expiry rate.
 */
export const EVENT_FUNNEL_STEPS = [
  'created',
  'sent',
  'accepted',
  'confirmed',
  'counter_proposed',
  'counter_approved',
  'counter_rejected',
  'round_expired',
  'expired',
  'cancelled',
] as const;
export type EventFunnelStep = (typeof EVENT_FUNNEL_STEPS)[number];
