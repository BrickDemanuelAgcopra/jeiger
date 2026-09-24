/**
 * The wire shapes of the RSVP routes. The contracts are `RsvpSettingsWriteSchema`,
 * `RsvpWriteSchema` and the `*ViewSchema`s in `@jeiger/contracts`; these are
 * their class-validator and Swagger mirrors. Bodies are validated twice: the DTO
 * bounds the shape, and the controller parses the zod schema, which carries the
 * cross-field rules (a window that runs forwards, options on a choice).
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  ATTENDEE_LIST_DETAILS,
  RSVP_QUESTION_TYPES,
  RSVP_RESPONSES,
  RSVP_STATUSES,
  type AttendeeListDetail,
  type RsvpQuestionType,
  type RsvpResponse,
  type RsvpStatus,
} from '@jeiger/contracts';

/* -------------------------------------------------------------- parameters */

export class RsvpEventParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  eventId!: string;
}

export class AttendeeParamDto extends RsvpEventParamDto {
  @ApiProperty({ format: 'uuid', description: 'The attendee’s account id.' })
  @IsUUID('4')
  userId!: string;
}

/* ------------------------------------------------------------------- bodies */

export class RsvpQuestionDto {
  @ApiProperty({ pattern: '^[a-z0-9_]{1,40}$' })
  @IsString()
  @MaxLength(40)
  id!: string;

  @ApiProperty({ enum: RSVP_QUESTION_TYPES })
  @IsIn(RSVP_QUESTION_TYPES)
  type!: RsvpQuestionType;

  @ApiProperty({ maxLength: 2000 })
  @IsString()
  @MaxLength(2_000)
  label!: string;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  required?: boolean;

  @ApiPropertyOptional({ type: [String], description: '`single_select` only.' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(200, { each: true })
  options?: string[];
}

export class RsvpSettingsDto {
  @ApiProperty({
    type: Number,
    nullable: true,
    minimum: 1,
    description:
      'People, guests included. Bounded by the plan’s `attendees.max` and `rsvp.max_capacity`.',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  capacity!: number | null;

  @ApiPropertyOptional({ format: 'date-time', description: 'Defaults to now.' })
  @IsOptional()
  @IsISO8601({ strict: true })
  opensAt?: string;

  @ApiPropertyOptional({ format: 'date-time', description: 'The deadline. Defaults to the start.' })
  @IsOptional()
  @IsISO8601({ strict: true })
  closesAt?: string;

  @ApiProperty({ minimum: 0, description: 'Guests one RSVP may bring (plus-ones).' })
  @IsInt()
  @Min(0)
  @Max(100)
  maxGuests!: number;

  @ApiPropertyOptional({
    default: false,
    description:
      'RSVP-2: whether people may queue once the event is full. The platform’s `event_waitlist` flag must also be on.',
  })
  @IsOptional()
  @IsBoolean()
  waitlistEnabled?: boolean;

  @ApiPropertyOptional({ type: [RsvpQuestionDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => RsvpQuestionDto)
  questions?: RsvpQuestionDto[];
}

export class RsvpAnswerDto {
  @ApiProperty() @IsString() @MaxLength(40) questionId!: string;
  @ApiProperty() @IsString() @MaxLength(20_000) value!: string;
}

export class RsvpDto {
  @ApiProperty({ enum: RSVP_RESPONSES, description: 'Yes is `going`. Cancelling is `DELETE`.' })
  @IsIn(RSVP_RESPONSES)
  response!: RsvpResponse;

  @ApiPropertyOptional({ minimum: 0, default: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  guests?: number;

  @ApiPropertyOptional({ type: [RsvpAnswerDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => RsvpAnswerDto)
  answers?: RsvpAnswerDto[];
}

export class AddAttendeeDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  userId!: string;

  @ApiPropertyOptional({ minimum: 0, default: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  guests?: number;

  @ApiPropertyOptional({
    default: false,
    description:
      'Add them even though the event is full — feature map §14’s organizer override (PRD §12 q262). Recorded in the audit row.',
  })
  @IsOptional()
  @IsBoolean()
  override?: boolean;
}

export class AttendeeGuestsDto {
  @ApiProperty({ minimum: 0 })
  @IsInt()
  @Min(0)
  @Max(100)
  guests!: number;
}

/* ---------------------------------------------------------------- responses */

export class RsvpQuestionResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ enum: RSVP_QUESTION_TYPES }) type!: RsvpQuestionType;
  @ApiProperty() label!: string;
  @ApiProperty() required!: boolean;
  @ApiPropertyOptional({ type: [String] }) options?: string[];
}

export class RsvpSettingsResponse {
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty({ type: Number, nullable: true }) capacity!: number | null;
  @ApiProperty({ format: 'date-time' }) opensAt!: string;
  @ApiProperty({ format: 'date-time' }) closesAt!: string;
  @ApiProperty() maxGuests!: number;
  @ApiProperty({ type: [RsvpQuestionResponse] }) questions!: RsvpQuestionResponse[];
  @ApiProperty({
    description:
      'People counted against capacity now: every Yes and its guests, plus the places held by live waitlist offers.',
  })
  headcount!: number;
  @ApiProperty({ type: Number, nullable: true }) placesLeft!: number | null;
  @ApiProperty({ description: 'RSVP-2: whether this event takes waitlist entries when full.' })
  waitlistEnabled!: boolean;
  @ApiProperty({ description: 'People queueing, offers included.' }) waitlistCount!: number;
}

export class RsvpAnswerResponse {
  @ApiProperty() questionId!: string;
  @ApiProperty() value!: string;
}

export class RsvpResponseBody {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty({ enum: RSVP_STATUSES }) status!: RsvpStatus;
  @ApiProperty() guests!: number;
  @ApiProperty({ type: [RsvpAnswerResponse] }) answers!: RsvpAnswerResponse[];
  @ApiProperty({ format: 'date-time' }) respondedAt!: string;
}

export class AttendeeResponse {
  @ApiProperty({ format: 'uuid' }) userId!: string;
  @ApiProperty({ type: String, nullable: true }) displayName!: string | null;
  @ApiProperty({ enum: RSVP_STATUSES }) status!: RsvpStatus;
  @ApiProperty() guests!: number;
  @ApiPropertyOptional({ type: [RsvpAnswerResponse], description: 'Organizers and hosts only.' })
  answers?: RsvpAnswerResponse[];
}

export class AttendeeListResponse {
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty({ enum: ATTENDEE_LIST_DETAILS }) detail!: AttendeeListDetail;
  @ApiProperty() goingCount!: number;
  @ApiProperty() maybeCount!: number;
  @ApiProperty() headcount!: number;
  @ApiProperty({ type: Number, nullable: true }) capacity!: number | null;
  @ApiProperty({ type: [AttendeeResponse] }) attendees!: AttendeeResponse[];
  @ApiPropertyOptional({ description: 'At `limited` detail: where to get the full list.' })
  upgradePath?: string;
}

export class CountRowResponse {
  @ApiProperty() key!: string;
  @ApiProperty() count!: number;
}

export class DistributionResponse {
  @ApiProperty({ type: [CountRowResponse] }) rows!: CountRowResponse[];
  @ApiProperty({ description: 'People in rows smaller than `minCohort`.' }) suppressed!: number;
}

export class AttendeeInsightsResponse {
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty() goingCount!: number;
  @ApiProperty({ type: Number, nullable: true }) firstTimers!: number | null;
  @ApiProperty({ type: Number, nullable: true }) sharedInterestCount!: number | null;
  @ApiProperty({ type: DistributionResponse, nullable: true })
  sharedInterests!: DistributionResponse | null;
  @ApiProperty({ type: DistributionResponse, nullable: true })
  ageBands!: DistributionResponse | null;
  @ApiProperty({ type: DistributionResponse, nullable: true })
  genders!: DistributionResponse | null;
  @ApiProperty() minCohort!: number;
}
