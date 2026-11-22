/**
 * What `/admin/events` takes and answers (P55 · TASK-055, feature map §40, §11).
 *
 * Its own file rather than more classes in `event-response.dto.ts`, because the
 * admin view is a *different* view with a different rule about what it may
 * carry: the two consumer views are built around what a viewer may see of an
 * event they are part of, and this one is built around what a list of every
 * event on the platform should contain, which is strictly less.
 *
 * **No description, no participants, no online bundle.** P49's rule is that the
 * online link, password and instructions have exactly one decision service
 * (`EventOnlineAccess`) and that lists never carry them; being an administrator
 * does not turn a list into the right place for a meeting password. The
 * contracts schema is `.strict()`, so this is enforced on both ends rather than
 * merely intended.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsArray,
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
import {
  EVENT_FORMATS,
  EVENT_STATES,
  EVENT_STATUSES,
  EVENT_TYPES,
  type EventFormat,
  type EventState,
  type EventStatus,
  type EventType,
} from '@jeiger/contracts';

import type { EventRow } from '../entities/event.entity.js';

/** Query values arrive as strings; `'true'`/`'false'` become booleans. */
const toBoolean = ({ value }: { value: unknown }): unknown =>
  value === 'true' ? true : value === 'false' ? false : value;

const TITLE_QUERY_MAX = 200;

export class AdminEventQueryDto {
  @ApiPropertyOptional({ enum: EVENT_TYPES, isArray: true })
  @IsOptional()
  @Transform(({ value }) =>
    value === undefined || value === null ? undefined : Array.isArray(value) ? value : [value],
  )
  @IsArray()
  @IsIn(EVENT_TYPES, { each: true })
  type?: EventType[];

  @ApiPropertyOptional({ enum: EVENT_STATUSES, isArray: true })
  @IsOptional()
  @Transform(({ value }) =>
    value === undefined || value === null ? undefined : Array.isArray(value) ? value : [value],
  )
  @IsArray()
  @IsIn(EVENT_STATUSES, { each: true })
  status?: EventStatus[];

  @ApiPropertyOptional({
    enum: EVENT_STATES,
    description:
      'PDD §8.1’s negotiation state, which is not `status` — an event can be published and still ' +
      'be `Sent`. One value rather than a list: this filter exists to find stuck negotiations.',
  })
  @IsOptional()
  @IsIn(EVENT_STATES)
  state?: EventState;

  @ApiPropertyOptional({ enum: EVENT_FORMATS, isArray: true })
  @IsOptional()
  @Transform(({ value }) =>
    value === undefined || value === null ? undefined : Array.isArray(value) ? value : [value],
  )
  @IsArray()
  @IsIn(EVENT_FORMATS, { each: true })
  format?: EventFormat[];

  @ApiPropertyOptional({ type: Boolean })
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  isPaid?: boolean;

  @ApiPropertyOptional({
    type: Boolean,
    description:
      '`true` selects occurrences of a series, `false` events with none — a null test on ' +
      '`series_id`, because an occurrence is an ordinary event row (ADR-057) and not a kind.',
  })
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  recurring?: boolean;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  groupId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  organizerUserId?: string;

  @ApiPropertyOptional({ description: 'Matched against the title.' })
  @IsOptional()
  @IsString()
  @Length(1, TITLE_QUERY_MAX)
  q?: string;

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

export class AdminEventResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: EVENT_TYPES }) type!: EventType;
  @ApiProperty({ enum: EVENT_STATUSES, description: 'Publication (P43).' })
  status!: EventStatus;
  @ApiProperty({ enum: EVENT_STATES, description: 'PDD §8.1’s negotiation state (P45).' })
  state!: EventState;
  @ApiProperty({ format: 'uuid', nullable: true }) groupId!: string | null;
  @ApiProperty({ format: 'uuid', nullable: true }) organizerUserId!: string | null;
  @ApiProperty({ nullable: true }) title!: string | null;
  @ApiProperty({ nullable: true }) startsAt!: string | null;
  @ApiProperty({ nullable: true }) durationMin!: number | null;
  @ApiProperty({ nullable: true }) timezone!: string | null;
  @ApiProperty({ enum: EVENT_FORMATS }) format!: EventFormat;
  @ApiProperty() isPaid!: boolean;
  @ApiProperty({ format: 'uuid', nullable: true }) venueBusinessId!: string | null;
  @ApiProperty() currency!: string;
  @ApiProperty({ format: 'uuid', nullable: true }) createdFromProductId!: string | null;
  @ApiProperty({ format: 'uuid', nullable: true }) costSchemeId!: string | null;
  @ApiProperty({ format: 'uuid', nullable: true }) seriesId!: string | null;
  @ApiProperty({ nullable: true }) occurrenceStartsAt!: string | null;
  @ApiProperty({ nullable: true }) publishedAt!: string | null;
  @ApiProperty({ nullable: true }) cancelledAt!: string | null;
  @ApiProperty({ nullable: true }) cancelReason!: string | null;
  @ApiProperty() createdAt!: string;
  @ApiProperty() updatedAt!: string;
}

export class AdminEventListResponse {
  @ApiProperty({ type: [AdminEventResponse] }) items!: AdminEventResponse[];
  @ApiProperty() total!: number;
}

export class AdminEventTypeRuleResponse {
  @ApiProperty({ enum: EVENT_TYPES }) type!: EventType;
  @ApiProperty() featureKey!: string;
  @ApiProperty({ nullable: true }) flagKey!: string | null;
  @ApiProperty({ description: 'True for a kind nothing gates, which nothing can turn off.' })
  flagOn!: boolean;
  @ApiProperty() standaloneOnly!: boolean;
  @ApiProperty() unindexed!: boolean;
}

export class AdminEventAttributeKeysResponse {
  @ApiProperty() online!: string;
  @ApiProperty() hybrid!: string;
  @ApiProperty() paid!: string;
}

export class AdminEventLimitsResponse {
  @ApiProperty() maxThemeProducts!: number;
  @ApiProperty() minThemeProducts!: number;
  @ApiProperty() maxTopics!: number;
  @ApiProperty() maxParticipants!: number;
  @ApiProperty() titleMaxLength!: number;
  @ApiProperty() descriptionMaxLength!: number;
}

export class AdminEventRulesResponse {
  @ApiProperty({ type: [AdminEventTypeRuleResponse] }) types!: AdminEventTypeRuleResponse[];
  @ApiProperty({ type: AdminEventAttributeKeysResponse })
  attributeFeatureKeys!: AdminEventAttributeKeysResponse;
  @ApiProperty({ type: AdminEventLimitsResponse }) limits!: AdminEventLimitsResponse;
}

export function toAdminEventResponse(row: EventRow): AdminEventResponse {
  return {
    id: row.id,
    type: row.type,
    status: row.status,
    state: row.state,
    groupId: row.groupId,
    organizerUserId: row.organizerUserId,
    title: row.title,
    startsAt: row.startsAt?.toISOString() ?? null,
    durationMin: row.durationMin,
    timezone: row.timezone,
    format: row.format,
    isPaid: row.isPaid,
    venueBusinessId: row.venueBusinessId,
    currency: row.currency,
    createdFromProductId: row.createdFromProductId,
    costSchemeId: row.costSchemeId,
    seriesId: row.seriesId,
    occurrenceStartsAt: row.occurrenceStartsAt?.toISOString() ?? null,
    publishedAt: row.publishedAt?.toISOString() ?? null,
    cancelledAt: row.cancelledAt?.toISOString() ?? null,
    cancelReason: row.cancelReason,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
