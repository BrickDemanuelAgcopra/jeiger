/**
 * Request shapes for the Restaurant Suite's routes (P81 · `RST-1`).
 * class-validator for the global `ValidationPipe` (whitelist, forbid unknown)
 * and the OpenAPI document; every body is parsed again with its
 * `@jeiger/contracts` schema in the service, which is where the cross-field
 * rules live (durations reaching the largest party, a guaranteed area named,
 * a policy's currency when it has a fee).
 *
 * One field is a free-form object here and structured only by the schema: a
 * shift's `windows` (the hours engine's `WeeklyHours`).
 */

import {
  BOOKING_LINK_SOURCES,
  GUEST_REQUESTS_MAX,
  KIOSK_LANGUAGES_MAX,
  RESERVATION_CARD_RULES,
  RESERVATION_FEE_DECISIONS,
  RESERVATION_HOST_ACTIONS,
  RESERVATION_STATUSES,
  WAITLIST_HOST_ACTIONS,
  WAITLIST_STATUSES,
  type BookingLinkSource,
  type ReservationCardRule,
  type ReservationFeeDecisionKind,
  type ReservationHostActionName,
  type ReservationStatus,
  type WaitlistHostActionName,
  type WaitlistStatus,
} from '@jeiger/contracts';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsISO8601,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

const E164 = /^\+[1-9]\d{1,14}$/u;

/* ------------------------------------------------------------------ paging */

export class RestaurantPageQueryDto {
  @ApiPropertyOptional({ default: 50, minimum: 1, maximum: 200 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @ApiPropertyOptional({ default: 0, minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

export class ReservationListQueryDto extends RestaurantPageQueryDto {
  @ApiPropertyOptional({ enum: RESERVATION_STATUSES })
  @IsOptional()
  @IsIn(RESERVATION_STATUSES)
  status?: ReservationStatus;

  @ApiPropertyOptional({ format: 'date-time', description: 'Bookings ending after this instant.' })
  @IsOptional()
  @IsISO8601({ strict: true })
  from?: string;

  @ApiPropertyOptional({
    format: 'date-time',
    description: 'Bookings starting before this instant.',
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  to?: string;
}

export class AdminReservationListQueryDto extends ReservationListQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  businessId?: string;
}

export class AdminWaitlistListQueryDto extends RestaurantPageQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  businessId?: string;

  @ApiPropertyOptional({ enum: WAITLIST_STATUSES })
  @IsOptional()
  @IsIn(WAITLIST_STATUSES)
  status?: WaitlistStatus;
}

export class AvailabilityQueryDto {
  @ApiProperty({ example: '2026-06-16', description: 'A date in the restaurant’s own zone.' })
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/u)
  date!: string;

  @ApiProperty({ minimum: 1, maximum: 100 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  partySize!: number;
}

export class StatusTokenQueryDto {
  @ApiProperty({ description: 'The status link’s token. Never logged.' })
  @IsString()
  @MaxLength(64)
  t!: string;
}

export class StatusTokenBodyDto {
  @ApiProperty({ description: 'The status link’s token. Never logged.' })
  @IsString()
  @MaxLength(64)
  t!: string;
}

/* ---------------------------------------------------------------- surveys */

/**
 * The survey answer (P85d · `REV-3`).
 *
 * Only the token is checked here. The answer itself is a free-form object,
 * parsed in the service with `GuestSurveyAnswerSchema` and then checked against
 * **the template this survey was sent with** — a cross-row rule class-validator
 * could not express, and one that must not be duplicated in a second vocabulary.
 */
export class SurveyAnswerBodyDto {
  @ApiProperty({ description: 'The survey link’s token. Never logged.' })
  @IsString()
  @MaxLength(64)
  t!: string;

  @ApiProperty({
    description:
      'The answer: `{ ratings, nps, answers, comment }`, checked against the survey’s own template.',
  })
  @IsObject()
  answer!: Record<string, unknown>;
}

export class SurveyListQueryDto extends RestaurantPageQueryDto {
  @ApiPropertyOptional({
    description: 'Only surveys somebody answered. Default: every survey sent.',
  })
  @IsOptional()
  @Type(() => Boolean)
  @IsBoolean()
  answered?: boolean;
}

/* --------------------------------------------------------------- settings */

export class CancellationPolicyDto {
  @ApiProperty({ minimum: 0 })
  @IsInt()
  @Min(0)
  @Max(60 * 24 * 14)
  freeCancelMinutes!: number;

  @ApiProperty({ minimum: 0 })
  @IsInt()
  @Min(0)
  lateCancelFeeMinorPerPerson!: number;

  @ApiProperty({ minimum: 0 })
  @IsInt()
  @Min(0)
  noShowFeeMinorPerPerson!: number;

  @ApiPropertyOptional({ nullable: true, example: 'GBP' })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Z]{3}$/u)
  currency?: string | null;

  @ApiProperty({ enum: RESERVATION_CARD_RULES })
  @IsIn(RESERVATION_CARD_RULES)
  cardRequired!: ReservationCardRule;

  @ApiPropertyOptional({ nullable: true, minimum: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  cardRequiredFromParty?: number | null;
}

export class PartyDurationRuleDto {
  @ApiProperty({ minimum: 1, maximum: 100 })
  @IsInt()
  @Min(1)
  @Max(100)
  maxParty!: number;

  @ApiProperty({ minimum: 15, maximum: 600 })
  @IsInt()
  @Min(15)
  @Max(600)
  minutes!: number;
}

export class ReservationSettingsWriteDto {
  @ApiProperty()
  @IsBoolean()
  accepting!: boolean;

  @ApiProperty()
  @IsBoolean()
  waitlistOpen!: boolean;

  @ApiPropertyOptional({ nullable: true, minimum: 5, maximum: 120 })
  @IsOptional()
  @IsInt()
  @Min(5)
  @Max(120)
  intervalMinutes?: number | null;

  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  minParty!: number;

  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  maxParty!: number;

  @ApiProperty({ type: [PartyDurationRuleDto] })
  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => PartyDurationRuleDto)
  durations!: PartyDurationRuleDto[];

  @ApiPropertyOptional({ nullable: true, minimum: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  minNoticeMinutes?: number | null;

  @ApiPropertyOptional({ nullable: true, minimum: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  maxDaysAhead?: number | null;

  @ApiProperty({ type: CancellationPolicyDto })
  @ValidateNested()
  @Type(() => CancellationPolicyDto)
  policy!: CancellationPolicyDto;
}

export class ReservationShiftDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'Omitted for a new shift.' })
  @IsOptional()
  @IsUUID()
  id?: string;

  @ApiProperty({ maxLength: 60 })
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  name!: string;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description: 'Weekday ("0"–"6") → `[{ opens, closes }]`, the windows seatings may start in.',
  })
  @IsObject()
  windows!: Record<string, unknown>;

  @ApiPropertyOptional({ nullable: true, minimum: 5, maximum: 120 })
  @IsOptional()
  @IsInt()
  @Min(5)
  @Max(120)
  intervalMinutes?: number | null;

  @ApiPropertyOptional({ nullable: true, minimum: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  maxParty?: number | null;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class ReservationShiftListDto {
  @ApiProperty({ type: [ReservationShiftDto] })
  @IsArray()
  @ArrayMaxSize(12)
  @ValidateNested({ each: true })
  @Type(() => ReservationShiftDto)
  shifts!: ReservationShiftDto[];
}

export class ReservationAreaDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'Omitted for a new area.' })
  @IsOptional()
  @IsUUID()
  id?: string;

  @ApiProperty({ maxLength: 60 })
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  name!: string;

  @ApiProperty({ minimum: 1, maximum: 2000 })
  @IsInt()
  @Min(1)
  @Max(2000)
  covers!: number;

  @ApiPropertyOptional({ minimum: 1, default: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  minParty?: number;

  @ApiPropertyOptional({ nullable: true, minimum: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  maxParty?: number | null;

  @ApiPropertyOptional({ minimum: 0, default: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  sortOrder?: number;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class ReservationAreaListDto {
  @ApiProperty({ type: [ReservationAreaDto] })
  @IsArray()
  @ArrayMaxSize(30)
  @ValidateNested({ each: true })
  @Type(() => ReservationAreaDto)
  areas!: ReservationAreaDto[];
}

export class BookingLinkWriteDto {
  @ApiProperty({ maxLength: 80 })
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  label!: string;

  @ApiProperty({ enum: BOOKING_LINK_SOURCES })
  @IsIn(BOOKING_LINK_SOURCES)
  source!: BookingLinkSource;
}

export class BookingLinkActiveDto {
  @ApiProperty()
  @IsBoolean()
  active!: boolean;
}

/* ----------------------------------------------------------- reservations */

export class ReservationHoldDto {
  @ApiProperty({ format: 'date-time' })
  @IsISO8601({ strict: true })
  startsAt!: string;

  @ApiProperty({ minimum: 1, maximum: 100 })
  @IsInt()
  @Min(1)
  @Max(100)
  partySize!: number;

  @ApiPropertyOptional({ format: 'uuid', nullable: true, description: 'Seating preference.' })
  @IsOptional()
  @IsUUID()
  areaId?: string | null;

  @ApiPropertyOptional({ default: false, description: 'Only the chosen area will do.' })
  @IsOptional()
  @IsBoolean()
  guaranteeArea?: boolean;

  @ApiPropertyOptional({ nullable: true, description: 'The booking link the guest arrived by.' })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9]{10}$/u)
  linkCode?: string | null;
}

export class ReservationConfirmDto {
  @ApiProperty({ maxLength: 80 })
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  guestName!: string;

  @ApiProperty({ description: 'E.164. Where SMS reminders and updates go.' })
  @IsString()
  @Matches(E164)
  phone!: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  email?: string | null;

  @ApiPropertyOptional({ nullable: true, maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  specialRequests?: string | null;

  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    description:
      'One of the guest’s own saved methods (`/me/billing/payment-methods`), when the policy holds a card.',
  })
  @IsOptional()
  @IsUUID()
  paymentMethodId?: string | null;
}

export class ReservationModifyDto {
  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsISO8601({ strict: true })
  startsAt?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 100 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  partySize?: number;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  areaId?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  guaranteeArea?: boolean;

  @ApiPropertyOptional({ nullable: true, maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  specialRequests?: string | null;
}

export class HostReservationCreateDto {
  @ApiProperty({ format: 'date-time' })
  @IsISO8601({ strict: true })
  startsAt!: string;

  @ApiProperty({ minimum: 1, maximum: 100 })
  @IsInt()
  @Min(1)
  @Max(100)
  partySize!: number;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  areaId?: string | null;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  guaranteeArea?: boolean;

  @ApiProperty({ maxLength: 80 })
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  guestName!: string;

  @ApiPropertyOptional({ nullable: true, description: 'E.164.' })
  @IsOptional()
  @IsString()
  @Matches(E164)
  phone?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  email?: string | null;

  @ApiPropertyOptional({ nullable: true, maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  specialRequests?: string | null;
}

export class ReservationHostActionDto {
  @ApiProperty({ enum: RESERVATION_HOST_ACTIONS })
  @IsIn(RESERVATION_HOST_ACTIONS)
  action!: ReservationHostActionName;

  @ApiPropertyOptional({ nullable: true, maxLength: 300 })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string | null;
}

/** P97b · "shifts (copy)": the copy's name. */
export class ShiftCopyDto {
  @ApiProperty({ maxLength: 60 })
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  name!: string;
}

/* --------------------------------------------------------------- waitlist */

export class WaitlistJoinDto {
  @ApiProperty({ minimum: 1, maximum: 100 })
  @IsInt()
  @Min(1)
  @Max(100)
  partySize!: number;

  @ApiProperty({ maxLength: 80 })
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  guestName!: string;

  @ApiPropertyOptional({ nullable: true, description: 'E.164. Where SMS updates go.' })
  @IsOptional()
  @IsString()
  @Matches(E164)
  phone?: string | null;

  @ApiPropertyOptional({ nullable: true, maxLength: 300, description: 'Seating requests.' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string | null;

  @ApiPropertyOptional({
    type: [String],
    maxItems: GUEST_REQUESTS_MAX,
    description: 'Keys from `kiosk.request_options` (P97b).',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(GUEST_REQUESTS_MAX)
  @IsString({ each: true })
  @Matches(/^[a-z][a-z0-9_]{1,31}$/u, { each: true })
  requests?: string[];
}

/**
 * Joining at a kiosk (P97b): the language the guest chose, and an address they
 * leave for the restaurant — only with their consent and a number.
 */
export class KioskWaitlistJoinDto extends WaitlistJoinDto {
  @ApiPropertyOptional({
    nullable: true,
    example: 'es',
    description: 'One of the kiosk’s languages.',
  })
  @IsOptional()
  @IsString()
  @Matches(/^[a-z]{2,3}(?:-[A-Z]{2})?$/u)
  locale?: string | null;

  @ApiPropertyOptional({ nullable: true, maxLength: 254 })
  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  email?: string | null;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  emailConsent?: boolean;
}

export class WaitlistHostActionDto {
  @ApiProperty({ enum: WAITLIST_HOST_ACTIONS })
  @IsIn(WAITLIST_HOST_ACTIONS)
  action!: WaitlistHostActionName;
}

export class WaitlistNotifyNextDto {
  @ApiPropertyOptional({ nullable: true, minimum: 1, description: 'The free table’s size.' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  tableSize?: number | null;
}

/* ------------------------------------------------------------------ kiosk */

export class KioskWriteDto {
  @ApiProperty({ maxLength: 60 })
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  name!: string;

  @ApiPropertyOptional({ default: 'en', example: 'en-GB' })
  @IsOptional()
  @IsString()
  @Matches(/^[a-z]{2,3}(?:-[A-Z]{2})?$/u)
  locale?: string;

  @ApiPropertyOptional({
    type: [String],
    maxItems: KIOSK_LANGUAGES_MAX,
    description: 'Further languages a guest may switch the screen to (P97b).',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(KIOSK_LANGUAGES_MAX)
  @IsString({ each: true })
  @Matches(/^[a-z]{2,3}(?:-[A-Z]{2})?$/u, { each: true })
  languages?: string[];
}

export class KioskCheckInDto {
  @ApiProperty({ description: 'The six-character confirmation code.' })
  @IsString()
  @MinLength(4)
  @MaxLength(12)
  code!: string;

  @ApiPropertyOptional({
    type: [String],
    maxItems: GUEST_REQUESTS_MAX,
    description: 'Keys from `kiosk.request_options` (P97b).',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(GUEST_REQUESTS_MAX)
  @IsString({ each: true })
  @Matches(/^[a-z][a-z0-9_]{1,31}$/u, { each: true })
  requests?: string[];
}

/** TASK-330 · `POST /businesses/:id/reservations/:reservationId/fee`. */
export class ReservationFeeDecisionDto {
  @ApiProperty({ enum: RESERVATION_FEE_DECISIONS })
  @IsIn(RESERVATION_FEE_DECISIONS)
  decision!: ReservationFeeDecisionKind;

  @ApiPropertyOptional({
    minimum: 1,
    description: 'For `charge`: how much, in minor units. Omitted, the whole fee due.',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  amountMinor?: number;

  @ApiProperty({ minLength: 3, maxLength: 500, description: 'Why. Required for a waiver too.' })
  @IsString()
  @Length(3, 500)
  reason!: string;
}

/** TASK-330 · `POST /businesses/:id/reservations/:reservationId/fee/refund`. */
export class ReservationFeeRefundDto {
  @ApiProperty({
    minLength: 3,
    maxLength: 500,
    description: 'Why the fee is given back. The refund is always the whole charge.',
  })
  @IsString()
  @Length(3, 500)
  reason!: string;
}
