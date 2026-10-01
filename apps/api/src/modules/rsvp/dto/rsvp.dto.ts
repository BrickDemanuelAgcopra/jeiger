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
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  Validate,
  ValidateNested,
  ValidatorConstraint,
  type ValidationArguments,
  type ValidatorConstraintInterface,
} from 'class-validator';
import {
  ATTENDEE_LIST_DETAILS,
  FormAnswerValueSchema,
  LEGACY_RSVP_QUESTION_TYPES,
  RSVP_QUESTION_TYPES,
  type FormAnswerValue,
  type LegacyRsvpQuestionType,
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

/** P100d: the form builder's types, plus P48's four — still accepted from an old client and upgraded. */
const QUESTION_TYPES_IN = [...RSVP_QUESTION_TYPES, ...LEGACY_RSVP_QUESTION_TYPES] as const;

export class RsvpQuestionConditionDto {
  @ApiProperty({ pattern: '^[a-z0-9_]{1,40}$', description: 'An earlier question.' })
  @IsString()
  @MaxLength(40)
  fieldId!: string;

  @ApiPropertyOptional({
    maxLength: 200,
    description: 'Shown only when that question’s answer is (or includes) this option.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  equals?: string;
}

export class RsvpQuestionDto {
  @ApiProperty({ pattern: '^[a-z0-9_]{1,40}$' })
  @IsString()
  @MaxLength(40)
  id!: string;

  @ApiProperty({
    enum: QUESTION_TYPES_IN,
    description: 'P48’s `short_text`, `long_text`, `single_select` and `yes_no` are upgraded.',
  })
  @IsIn(QUESTION_TYPES_IN)
  type!: RsvpQuestionType | LegacyRsvpQuestionType;

  @ApiProperty({ maxLength: 2000, description: 'The question; for `consent`, the statement.' })
  @IsString()
  @MaxLength(2_000)
  label!: string;

  @ApiPropertyOptional({ default: false, description: 'For a tick, it must be ticked.' })
  @IsOptional()
  @IsBoolean()
  required?: boolean;

  @ApiPropertyOptional({ type: [String], description: '`dropdown`, `radio`, `multi_select`.' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(200, { each: true })
  options?: string[];

  @ApiPropertyOptional({ description: '`number` only.' })
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  min?: number;

  @ApiPropertyOptional({ description: '`number` only.' })
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  max?: number;

  @ApiPropertyOptional({ description: '`number` only: whole numbers.' })
  @IsOptional()
  @IsBoolean()
  integer?: boolean;

  @ApiPropertyOptional({ minimum: 1, maximum: 50, description: '`multi_select` only.' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(50)
  maxSelections?: number;

  @ApiPropertyOptional({ type: RsvpQuestionConditionDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => RsvpQuestionConditionDto)
  showWhen?: RsvpQuestionConditionDto;

  @ApiPropertyOptional({
    maxLength: 40,
    description: 'The sensitive category this asks about (`rsvp.form_sensitive_fields`).',
  })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  sensitive?: string;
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

/** P100d: a string, a tick, or a multi-select's list — `FormAnswerValueSchema`. */
@ValidatorConstraint({ name: 'isFormAnswerValue' })
export class IsFormAnswerValueConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return FormAnswerValueSchema.safeParse(value).success;
  }

  defaultMessage(args: ValidationArguments): string {
    return `${args.property} must be text, true/false, or a list of options`;
  }
}

export class RsvpAnswerDto {
  @ApiProperty() @IsString() @MaxLength(40) questionId!: string;
  @ApiProperty({
    oneOf: [
      { type: 'string', maxLength: 20_000 },
      { type: 'boolean' },
      { type: 'array', items: { type: 'string', maxLength: 200 }, maxItems: 50 },
    ],
    description:
      'Text (numbers and dates too), a tick for `checkbox`/`consent`, or a `multi_select` list.',
  })
  @Validate(IsFormAnswerValueConstraint)
  value!: FormAnswerValue;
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

export class RsvpQuestionConditionResponse {
  @ApiProperty() fieldId!: string;
  @ApiPropertyOptional() equals?: string;
}

export class RsvpQuestionResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ enum: RSVP_QUESTION_TYPES }) type!: RsvpQuestionType;
  @ApiProperty() label!: string;
  @ApiProperty() required!: boolean;
  @ApiPropertyOptional({ type: [String] }) options?: string[];
  @ApiPropertyOptional() min?: number;
  @ApiPropertyOptional() max?: number;
  @ApiPropertyOptional() integer?: boolean;
  @ApiPropertyOptional() maxSelections?: number;
  @ApiPropertyOptional({ type: RsvpQuestionConditionResponse })
  showWhen?: RsvpQuestionConditionResponse;
  @ApiPropertyOptional() sensitive?: string;
}

export class RsvpSettingsResponse {
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty({ type: Number, nullable: true }) capacity!: number | null;
  @ApiProperty({ format: 'date-time' }) opensAt!: string;
  @ApiProperty({ format: 'date-time' }) closesAt!: string;
  @ApiProperty() maxGuests!: number;
  @ApiProperty({ type: [RsvpQuestionResponse] }) questions!: RsvpQuestionResponse[];
  @ApiProperty({
    type: [String],
    description:
      'P100d: questions this viewer is not asked — a sensitive category their region refuses.',
  })
  restrictedQuestionIds!: string[];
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

/** P100j · `GET /events/:eventId/rsvp-settings/form-rules` — one sensitive category. */
export class SensitiveFieldRuleResponse {
  @ApiProperty() key!: string;
  @ApiProperty({ description: 'Whether this organizer may ask it — their region folded in.' })
  allowed!: boolean;
  @ApiProperty({ type: [String], description: 'Words that make a question this category.' })
  terms!: string[];
}

/** P100j: the registration form builder's rules for this organizer. */
export class RegistrationFormRulesResponse {
  @ApiProperty({ description: 'The `registration_form_builder` flag; off holds a form to P48.' })
  builder!: boolean;
  @ApiProperty() maxFields!: number;
  @ApiProperty() labelMaxLength!: number;
  @ApiProperty() answerMaxLength!: number;
  @ApiProperty({ enum: RSVP_QUESTION_TYPES, isArray: true }) fieldTypes!: RsvpQuestionType[];
  @ApiProperty({ type: [SensitiveFieldRuleResponse] }) sensitive!: SensitiveFieldRuleResponse[];
  @ApiProperty({ description: 'Whether this caller’s role may download the answers.' })
  answersExport!: boolean;
}

export class RsvpAnswerResponse {
  @ApiProperty() questionId!: string;
  @ApiProperty({
    oneOf: [{ type: 'string' }, { type: 'boolean' }, { type: 'array', items: { type: 'string' } }],
  })
  value!: FormAnswerValue;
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
