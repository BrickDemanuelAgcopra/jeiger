/**
 * Request and response shapes for the admin Trust & Safety consoles
 * (`TS-1`, `TS-2`, feature map §31 and §38).
 *
 * **Every mutating body carries a reason and the reason has a floor.**
 * `ADMIN_REASON_MIN_LENGTH` is the platform's existing answer to "how much does
 * an administrator have to say" — P13 set it for impersonation and status
 * changes — and an enforcement action is exactly the kind of decision it exists
 * for. A ban with the reason "x" is a ban nobody can appeal against, and `TS-1`
 * puts appeals in the same requirement as the case.
 *
 * **A queue filter is a narrowing, not an authorisation.** `CaseListQueryDto`
 * accepts a queue; the service intersects it with the queues the caller may
 * actually work. A client asking for one it cannot work gets an empty page, for
 * the reason `CaseService.list` records.
 */

import {
  ADMIN_REASON_MAX_LENGTH,
  ADMIN_REASON_MIN_LENGTH,
  APPEAL_STATUSES,
  CASE_ENTITY_TYPES,
  CASE_PRIORITIES,
  CASE_QUEUES,
  CASE_STATUSES,
  ENFORCEMENT_ACTIONS,
  type AppealStatus,
  type CaseEntityType,
  type CasePriority,
  type CaseQueue,
  type CaseStatus,
  type EnforcementAction,
} from '@jeiger/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  Min,
} from 'class-validator';

import { TrustPageQueryDto } from './trust.dto.js';

/** `?includeClosed=true` arrives as a string; this is the repository's usual coercion. */
const toBoolean = ({ value }: { value: unknown }): unknown =>
  value === 'true' ? true : value === 'false' ? false : value;

export class CaseListQueryDto extends TrustPageQueryDto {
  @ApiPropertyOptional({ enum: CASE_STATUSES })
  @IsOptional()
  @IsIn(CASE_STATUSES)
  status?: CaseStatus;

  @ApiPropertyOptional({ enum: CASE_ENTITY_TYPES })
  @IsOptional()
  @IsIn(CASE_ENTITY_TYPES)
  entityType?: CaseEntityType;

  @ApiPropertyOptional({
    enum: CASE_QUEUES,
    description:
      'Narrows to one desk. A queue the caller cannot work yields an empty page rather than a 403.',
  })
  @IsOptional()
  @IsIn(CASE_QUEUES)
  queue?: CaseQueue;

  @ApiPropertyOptional({ description: 'Only the cases assigned to the caller.' })
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  mine?: boolean;

  @ApiPropertyOptional({ description: 'Include decided cases. Off by default: a queue is work.' })
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  includeClosed?: boolean;
}

export class AssignCaseDto {
  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    description: 'Null hands the case back to its queue.',
  })
  @IsOptional()
  @IsUUID('4')
  assigneeId?: string | null;
}

export class CaseNoteDto {
  @ApiProperty({ minLength: 1, maxLength: 4000 })
  @IsString()
  @Length(1, 4000)
  body!: string;
}

export class EscalateCaseDto {
  @ApiProperty({ minLength: ADMIN_REASON_MIN_LENGTH, maxLength: ADMIN_REASON_MAX_LENGTH })
  @IsString()
  @Length(ADMIN_REASON_MIN_LENGTH, ADMIN_REASON_MAX_LENGTH)
  reason!: string;
}

export class EnforcementActionDto {
  @ApiProperty({ enum: ENFORCEMENT_ACTIONS })
  @IsIn(ENFORCEMENT_ACTIONS)
  action!: EnforcementAction;

  @ApiProperty({
    minLength: ADMIN_REASON_MIN_LENGTH,
    maxLength: ADMIN_REASON_MAX_LENGTH,
    description: 'Lands in admin_audit inside the same transaction as the action.',
  })
  @IsString()
  @Length(ADMIN_REASON_MIN_LENGTH, ADMIN_REASON_MAX_LENGTH)
  reason!: string;

  @ApiPropertyOptional({
    enum: CASE_ENTITY_TYPES,
    description:
      'What the action lands on, when it is not the case’s own entity — the sender of a reported message, say. Both halves of the pair or neither.',
  })
  @IsOptional()
  @IsIn(CASE_ENTITY_TYPES)
  targetType?: CaseEntityType;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  targetId?: string;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 3650,
    description:
      'Days, for a restriction. Omitted takes `trust.restriction_default_days`, which is indefinite unless an administrator sets it.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(3650)
  durationDays?: number;
}

export class ReopenCaseDto {
  @ApiProperty({ minLength: ADMIN_REASON_MIN_LENGTH, maxLength: ADMIN_REASON_MAX_LENGTH })
  @IsString()
  @Length(ADMIN_REASON_MIN_LENGTH, ADMIN_REASON_MAX_LENGTH)
  reason!: string;
}

export class AppealDecisionDto {
  @ApiProperty({
    enum: ['upheld', 'overturned'],
    description:
      '`upheld` leaves the original decision standing. `overturned` reopens the case and lifts the restrictions it imposed.',
  })
  @IsIn(['upheld', 'overturned'])
  outcome!: 'upheld' | 'overturned';

  @ApiProperty({ minLength: ADMIN_REASON_MIN_LENGTH, maxLength: ADMIN_REASON_MAX_LENGTH })
  @IsString()
  @Length(ADMIN_REASON_MIN_LENGTH, ADMIN_REASON_MAX_LENGTH)
  reason!: string;
}

export class LiftRestrictionDto {
  @ApiProperty({ minLength: ADMIN_REASON_MIN_LENGTH, maxLength: ADMIN_REASON_MAX_LENGTH })
  @IsString()
  @Length(ADMIN_REASON_MIN_LENGTH, ADMIN_REASON_MAX_LENGTH)
  reason!: string;
}

/* ------------------------------------------------------------------ responses */

export class CaseActionResponse {
  @ApiProperty({ enum: ENFORCEMENT_ACTIONS })
  action!: EnforcementAction;

  @ApiProperty({ nullable: true, type: String })
  actorId!: string | null;

  @ApiProperty()
  reason!: string;

  @ApiProperty({ nullable: true, type: String })
  targetId!: string | null;

  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  expiresAt!: string | null;

  @ApiProperty({
    description:
      'False when the action was recorded and the module that carries it out was not reachable. See DELEGATED_ACTIONS.',
  })
  delivered!: boolean;

  @ApiProperty({ format: 'date-time' })
  at!: string;
}

export class CaseNoteResponse {
  @ApiProperty({ nullable: true, type: String })
  authorId!: string | null;

  @ApiProperty()
  body!: string;

  @ApiProperty({ format: 'date-time' })
  at!: string;
}

export class CaseResponse {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ enum: CASE_ENTITY_TYPES })
  entityType!: CaseEntityType;

  @ApiProperty({ format: 'uuid' })
  entityId!: string;

  @ApiProperty({ nullable: true, type: String })
  reporterId!: string | null;

  @ApiProperty({ nullable: true, type: String })
  reasonId!: string | null;

  @ApiProperty({ enum: CASE_PRIORITIES })
  priority!: CasePriority;

  @ApiProperty({ nullable: true, type: String })
  assigneeId!: string | null;

  @ApiProperty({ enum: CASE_STATUSES })
  status!: CaseStatus;

  @ApiProperty({ enum: CASE_QUEUES })
  queue!: CaseQueue;

  @ApiProperty()
  tier!: number;

  @ApiProperty()
  reportCount!: number;

  @ApiProperty({ type: [CaseActionResponse] })
  actions!: CaseActionResponse[];

  @ApiProperty({ enum: APPEAL_STATUSES })
  appealStatus!: AppealStatus;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;

  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  resolvedAt!: string | null;
}

export class CaseListResponse {
  @ApiProperty({ type: [CaseResponse] })
  items!: CaseResponse[];

  @ApiProperty()
  total!: number;

  @ApiProperty({
    enum: CASE_QUEUES,
    isArray: true,
    description:
      'The desks this operator may work, computed from their permissions. An empty list is a console with nothing on it, not an error.',
  })
  queues!: CaseQueue[];
}

/** The case detail: the row, who reported it, the notes, and what may be pressed. */
export class CaseDetailResponse extends CaseResponse {
  @ApiProperty({ type: [CaseNoteResponse] })
  notes!: CaseNoteResponse[];

  @ApiProperty({ type: Object, isArray: true })
  evidence!: unknown[];

  @ApiProperty({ type: Object, isArray: true })
  reports!: unknown[];

  @ApiProperty({
    enum: ENFORCEMENT_ACTIONS,
    isArray: true,
    description:
      'What this operator may actually take. Rendering the rest would be offering a button that answers 403.',
  })
  allowedActions!: EnforcementAction[];
}

export class ModerationQueueResponse {
  @ApiProperty()
  queue!: string;

  @ApiProperty()
  label!: string;

  @ApiProperty()
  path!: string;

  @ApiProperty({
    nullable: true,
    type: Number,
    description: 'Null when the queue could not answer.',
  })
  pending!: number | null;

  @ApiProperty({ nullable: true, type: String })
  error!: string | null;
}

export class ModerationBoardResponse {
  @ApiProperty({ type: [ModerationQueueResponse] })
  queues!: ModerationQueueResponse[];
}

export class SupportPanelResponse {
  @ApiProperty()
  section!: string;

  @ApiProperty()
  available!: boolean;

  @ApiProperty({
    nullable: true,
    enum: ['unclaimed', 'forbidden', 'failed'],
    description:
      '`unclaimed` means no module can answer this yet; `forbidden` means the caller may not see it; `failed` means it broke. Three different things a support agent must not confuse.',
  })
  reason!: 'unclaimed' | 'forbidden' | 'failed' | null;

  @ApiProperty({ type: Object, nullable: true })
  data!: unknown;
}

export class SupportDossierResponse {
  @ApiProperty({ format: 'uuid' })
  userId!: string;

  @ApiProperty({ type: [SupportPanelResponse] })
  panels!: SupportPanelResponse[];
}

export class SupportUserParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  userId!: string;
}

export class SupportConversationParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  conversationId!: string;
}

export class SupportConversationQueryDto {
  @ApiProperty({
    minLength: ADMIN_REASON_MIN_LENGTH,
    maxLength: ADMIN_REASON_MAX_LENGTH,
    description:
      'Why this thread is being read. Mandatory, and written to admin_audit before a single message is returned.',
  })
  @IsString()
  @Length(ADMIN_REASON_MIN_LENGTH, ADMIN_REASON_MAX_LENGTH)
  reason!: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 200, default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}
