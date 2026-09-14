/**
 * P49's boundary shapes (`EVT-8`, `EVT-9`): the recurrence rule, the series and
 * online views, saving, the calendar feed and the integration connections.
 *
 * `class-validator` checks types and memory ceilings here; the rule's *structure*
 * (which fields go with which frequency) is `RecurrenceRuleWriteSchema` in
 * `@jeiger/contracts`, applied by the controller, and the *policy* (max repeats,
 * the provider whitelist) is the services'. The split every DTO file records.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  Min,
} from 'class-validator';
import {
  EVENT_INTEGRATION_PROVIDERS,
  EVENT_SERIES_STATUSES,
  ONLINE_ACCESS_REASONS,
  RECURRENCE_COUNT_CEILING,
  RECURRENCE_FREQUENCIES,
  RRULE_MAX_LENGTH,
  RRULE_WEEKDAYS,
  type EventIntegrationProvider,
  type RecurrenceFrequency,
} from '@jeiger/contracts';

/** `PUT /events/:eventId/recurrence`. */
export class RecurrenceRuleDto {
  @ApiProperty({ enum: RECURRENCE_FREQUENCIES })
  @IsIn(RECURRENCE_FREQUENCIES)
  frequency!: RecurrenceFrequency;

  @ApiPropertyOptional({ minimum: 1, maximum: 99, description: 'daily, weekly, monthly.' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(99)
  interval?: number;

  @ApiPropertyOptional({
    description:
      'weekly: a list of weekdays (`["MO","TH"]`). monthly: one weekday (`"TU"`) with `weekdayPosition`.',
    oneOf: [
      { type: 'array', items: { type: 'string', enum: [...RRULE_WEEKDAYS] } },
      { type: 'string', enum: [...RRULE_WEEKDAYS] },
    ],
  })
  @IsOptional()
  @IsIn(RRULE_WEEKDAYS, { each: true })
  byWeekday?: string | string[];

  @ApiPropertyOptional({
    minimum: -1,
    maximum: 31,
    description: 'monthly: day of the month, -1 the last.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(-1)
  @Max(31)
  byMonthDay?: number;

  @ApiPropertyOptional({
    minimum: -1,
    maximum: 4,
    description: 'monthly: 1–4, or -1 for the last.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(-1)
  @Max(4)
  weekdayPosition?: number;

  @ApiPropertyOptional({
    minimum: 1,
    description:
      'Occurrences in total, the first included. At most `event.recurrence_max_occurrences`.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(RECURRENCE_COUNT_CEILING)
  count?: number;

  @ApiPropertyOptional({
    format: 'date-time',
    description: 'The last instant an occurrence may start.',
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  until?: string;

  @ApiPropertyOptional({
    description: 'custom: an RRULE value, e.g. `FREQ=MONTHLY;BYDAY=2TU,4TU`. No time-of-day parts.',
  })
  @IsOptional()
  @IsString()
  @Length(6, RRULE_MAX_LENGTH)
  rrule?: string;
}

export class SeriesOccurrenceResponse {
  @ApiProperty({ format: 'uuid' }) eventId!: string;
  @ApiProperty({ description: 'The instant the rule generated this occurrence for.' })
  occurrenceStartsAt!: string;
  @ApiProperty({ nullable: true, description: 'Differs from the above when moved on its own.' })
  startsAt!: string | null;
  @ApiProperty() status!: string;
  @ApiProperty({ description: 'Edited on its own; series-wide edits leave it alone.' })
  detached!: boolean;
}

export class SeriesResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'FREQ=WEEKLY;BYDAY=TU' }) rrule!: string;
  @ApiProperty() timezone!: string;
  @ApiProperty({ enum: EVENT_SERIES_STATUSES }) status!: string;
  @ApiProperty() firstStartsAt!: string;
  @ApiProperty() maxOccurrences!: number;
  @ApiProperty({ nullable: true }) materialisedThrough!: string | null;
  @ApiProperty({ type: [SeriesOccurrenceResponse] }) occurrences!: SeriesOccurrenceResponse[];
  @ApiProperty({ type: [String], description: 'Upcoming dates of a draft series.' })
  preview!: string[];
}

export class SeriesCancelResponse {
  @ApiProperty({ type: [String] }) cancelled!: string[];
  @ApiProperty({
    type: [String],
    description: 'Inside `event.cancel_cutoff_minutes`; left as they were.',
  })
  kept!: string[];
}

export class OnlineAccessResponse {
  @ApiProperty({ nullable: true, example: 'zoom' }) provider!: string | null;
  @ApiProperty({ description: 'Whether the link waits for an RSVP.' }) linkHidden!: boolean;
  @ApiProperty({
    enum: ONLINE_ACCESS_REASONS,
    nullable: true,
    description:
      '`rsvp_required` when the link is withheld; `null` on a list, which never carries it.',
  })
  reason!: string | null;
  @ApiProperty({ nullable: true }) url!: string | null;
  @ApiProperty({ nullable: true }) password!: string | null;
  @ApiProperty({ nullable: true }) instructions!: string | null;
}

export class SavedEventResponse {
  @ApiProperty() saved!: boolean;
  @ApiProperty() savedAt!: string;
}

export class CalendarFeedStatusResponse {
  @ApiProperty() active!: boolean;
  @ApiProperty({ nullable: true }) createdAt!: string | null;
  @ApiProperty({ nullable: true }) lastUsedAt!: string | null;
}

export class CalendarFeedIssuedResponse {
  @ApiProperty({ description: 'Subscribe to this. Shown once; issuing another revokes it.' })
  url!: string;
}

export class CalendarFeedQueryDto {
  @ApiProperty({ description: 'The feed token.' })
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{43}$/u)
  t!: string;
}

export class IntegrationParamDto {
  @ApiProperty({ enum: EVENT_INTEGRATION_PROVIDERS })
  @IsIn(EVENT_INTEGRATION_PROVIDERS)
  provider!: EventIntegrationProvider;
}

export class IntegrationCallbackDto {
  @ApiProperty({ description: 'The `code` the provider redirected with.' })
  @IsString()
  @Length(1, 2_000)
  code!: string;

  @ApiProperty({ description: 'The `state` the provider redirected with.' })
  @IsString()
  @Length(20, 200)
  state!: string;
}

export class IntegrationConnectionResponse {
  @ApiProperty({ enum: EVENT_INTEGRATION_PROVIDERS }) provider!: string;
  @ApiProperty() available!: boolean;
  @ApiProperty() connected!: boolean;
  @ApiProperty({ nullable: true, enum: ['active', 'error'] }) status!: string | null;
  @ApiProperty({ nullable: true }) connectedAt!: string | null;
}

export class IntegrationStartResponse {
  @ApiProperty() authorizationUrl!: string;
  @ApiProperty() expiresAt!: string;
}
