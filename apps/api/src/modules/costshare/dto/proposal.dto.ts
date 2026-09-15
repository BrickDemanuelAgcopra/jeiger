/**
 * The wire shapes of P47's organizer routes. The contracts are
 * `ProposalDecision*Schema` and `EventResponsesViewSchema` in
 * `@jeiger/contracts`; these are their class-validator and Swagger mirrors.
 */

import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsUUID } from 'class-validator';
import {
  COST_SHARE_EVENT_TYPES,
  COST_SHARE_SCHEMES,
  EVENT_PARTICIPANT_STATUSES,
  EVENT_STATES,
  PROPOSAL_ROUND_STATUSES,
  type CostShareEventType,
  type CostShareScheme,
  type EventParticipantStatus,
  type EventState,
  type ProposalRoundStatus,
} from '@jeiger/contracts';

import { InvitationVenueResponse } from './invitation.dto.js';

/* -------------------------------------------------------------- parameters */

export class ProposalRoundParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  eventId!: string;

  @ApiProperty({ format: 'uuid', description: 'A `proposal_rounds` id.' })
  @IsUUID('4')
  roundId!: string;
}

export class InvitationResendParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  eventId!: string;

  @ApiProperty({ format: 'uuid', description: 'An `event_participants` id.' })
  @IsUUID('4')
  participantId!: string;
}

/* ------------------------------------------------------------------- bodies */

export class ProposalDecisionDto {
  @ApiProperty({
    enum: COST_SHARE_EVENT_TYPES,
    description: 'The event kind, restated so the route can gate on `event.create.<type>`.',
  })
  @IsIn(COST_SHARE_EVENT_TYPES)
  eventType!: CostShareEventType;
}

/* ---------------------------------------------------------------- responses */

export class ProposalDecisionResultResponse {
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty({ format: 'uuid' }) roundId!: string;
  @ApiProperty({ enum: PROPOSAL_ROUND_STATUSES }) roundStatus!: ProposalRoundStatus;
  @ApiProperty({ format: 'uuid' }) participantId!: string;
  @ApiProperty({ enum: EVENT_PARTICIPANT_STATUSES }) participantStatus!: EventParticipantStatus;
  @ApiProperty({ enum: EVENT_STATES }) state!: EventState;
  @ApiProperty({
    type: [String],
    description: 'Other participants sent a fresh link because the approved share moved theirs.',
  })
  reinvitedParticipantIds!: string[];
  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  inviteExpiresAt!: string | null;
}

/** P53 (q312): `POST /events/:eventId/participants/:participantId/resend`. */
export class InvitationResendResultResponse {
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty({ format: 'uuid' }) participantId!: string;
  @ApiProperty({
    format: 'date-time',
    nullable: true,
    type: String,
    description: 'Unchanged: a re-send restates the terms already sent.',
  })
  inviteExpiresAt!: string | null;
}

export class ProposalRoundResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() roundNo!: number;
  @ApiProperty({ enum: PROPOSAL_ROUND_STATUSES }) status!: ProposalRoundStatus;
  @ApiProperty({ nullable: true, type: Number }) proposedPct!: number | null;
  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  proposedStartsAt!: string | null;
  @ApiProperty({ type: InvitationVenueResponse, nullable: true })
  proposedVenue!: InvitationVenueResponse | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time', description: 'When an undecided round lapses.' })
  expiresAt!: string;
  @ApiProperty({ format: 'date-time', nullable: true, type: String }) decidedAt!: string | null;
}

export class ParticipantResponseResponse {
  @ApiProperty({ format: 'uuid' }) participantId!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: EVENT_PARTICIPANT_STATUSES }) status!: EventParticipantStatus;
  @ApiProperty({ nullable: true, type: Number }) sharePct!: number | null;
  @ApiProperty({ format: 'date-time', nullable: true, type: String }) respondedAt!: string | null;
  @ApiProperty({ description: 'A link was issued and has not been used.' }) linkOpen!: boolean;
  @ApiProperty() roundsUsed!: number;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) pendingRoundId!: string | null;
  @ApiProperty({ type: [ProposalRoundResponse] }) rounds!: ProposalRoundResponse[];
}

export class ResponseCountsResponse {
  @ApiProperty() Invited!: number;
  @ApiProperty() Accepted!: number;
  @ApiProperty() Rejected!: number;
  @ApiProperty() CounterProposed!: number;
}

export class EventResponsesViewResponse {
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty({ enum: COST_SHARE_EVENT_TYPES }) eventType!: CostShareEventType;
  @ApiProperty({ enum: EVENT_STATES }) state!: EventState;
  @ApiProperty({ enum: COST_SHARE_SCHEMES, nullable: true, type: String })
  scheme!: CostShareScheme | null;
  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  inviteExpiresAt!: string | null;
  @ApiProperty({ nullable: true, type: Number }) maxRounds!: number | null;
  @ApiProperty({ type: ResponseCountsResponse }) counts!: ResponseCountsResponse;
  @ApiProperty({ type: [ParticipantResponseResponse] })
  participants!: ParticipantResponseResponse[];
}
