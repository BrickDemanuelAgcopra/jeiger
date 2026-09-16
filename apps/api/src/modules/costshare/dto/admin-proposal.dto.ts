/**
 * What `/admin/cost-share/proposals` takes and answers (P55 · TASK-055,
 * feature map §40, `CS-9`).
 *
 * The counts are PDD §8.1's four participant statuses. `CS-9`'s acceptance and
 * counter-proposal rates are ratios of them, computed by whoever draws the
 * chart — P89 — rather than stored here: a rate is a view of these numbers and
 * a column that held one would be a second, staler answer.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import {
  COST_SHARE_EVENT_TYPES,
  COST_SHARE_SCHEMES,
  EVENT_PARTICIPANT_STATUSES,
  EVENT_STATES,
  type CostShareEventType,
  type CostShareScheme,
  type EventParticipantStatus,
  type EventState,
} from '@jeiger/contracts';

export class AdminProposalQueryDto {
  @ApiPropertyOptional({ enum: EVENT_STATES, description: 'PDD §8.1’s negotiation state.' })
  @IsOptional()
  @IsIn(EVENT_STATES)
  state?: EventState;

  @ApiPropertyOptional({
    enum: COST_SHARE_EVENT_TYPES,
    description: 'Only the kinds a cost share can exist on; absent means both.',
  })
  @IsOptional()
  @IsIn(COST_SHARE_EVENT_TYPES)
  type?: CostShareEventType;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  organizerUserId?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 25 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ minimum: 0, default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

export class AdminProposalCountsResponse {
  @ApiProperty() Invited!: number;
  @ApiProperty() Accepted!: number;
  @ApiProperty() Rejected!: number;
  @ApiProperty() CounterProposed!: number;
}

export class AdminProposalResponse {
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty({ nullable: true }) eventTitle!: string | null;
  @ApiProperty({ enum: COST_SHARE_EVENT_TYPES }) eventType!: CostShareEventType;
  @ApiProperty({ format: 'uuid', nullable: true }) organizerUserId!: string | null;
  @ApiProperty({ enum: EVENT_STATES }) state!: EventState;
  @ApiProperty({ enum: COST_SHARE_SCHEMES, nullable: true }) scheme!: CostShareScheme | null;
  @ApiProperty({ nullable: true }) startsAt!: string | null;
  @ApiProperty({ nullable: true }) inviteExpiresAt!: string | null;
  @ApiProperty({ nullable: true, description: '`event.counter_proposal_max_rounds` as sent.' })
  maxRounds!: number | null;
  @ApiProperty({
    description:
      'The highest round any one participant has reached — PDD §8.2 bounds the loop per ' +
      'participant, so this is not the number of rounds on the event.',
  })
  roundsUsed!: number;
  @ApiProperty({
    type: AdminProposalCountsResponse,
    description: `Participants by status: ${EVENT_PARTICIPANT_STATUSES.join(', ')}.`,
  })
  counts!: Readonly<Record<EventParticipantStatus, number>>;
  @ApiProperty() createdAt!: string;
  @ApiProperty() updatedAt!: string;
}

export class AdminProposalListResponse {
  @ApiProperty({ type: [AdminProposalResponse] }) items!: AdminProposalResponse[];
  @ApiProperty() total!: number;
}
