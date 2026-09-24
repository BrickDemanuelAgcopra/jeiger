/**
 * Event templates at the boundary (P87b · `EVT-10`).
 *
 * `class-validator` here and `@jeiger/contracts` in the service, the split every
 * module makes. The lengths are **memory ceilings, not the limits**: a title
 * inside a template is bounded by `event.title_max_length` when the template is
 * applied, by `EventService.create`, which is the only place that policy lives.
 * A ceiling here stops an abuse; it does not restate a rule.
 *
 * `producesType` is `CREATABLE_EVENT_TYPES` and not `EVENT_TYPES`: `template`
 * is a capability name, not a kind of event, and a template of templates is not
 * a thing (`event_templates_type_check` says the same in SQL).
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
  Length,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  CREATABLE_EVENT_TYPES,
  EVENT_FORMATS,
  type CreatableEventType,
  type EventFormat,
  type EventTemplate,
  type EventTemplateAvailability,
  type EventTemplateContent,
  type EventTemplateVersion,
} from '@jeiger/contracts';

import { EventHostDto } from './event.dto.js';

const TEXT_MAX = 500;
const BODY_MAX = 100_000;
const LIST_MAX = 100;

/** The saved answers. Every field optional; the gaps become `eventTemplateContent`'s defaults. */
export class EventTemplateContentDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(1, TEXT_MAX)
  title?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(0, BODY_MAX)
  description?: string;

  @ApiPropertyOptional({ minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(525_600)
  durationMin?: number;

  @ApiPropertyOptional({ description: 'IANA time zone, e.g. Europe/Berlin.' })
  @IsOptional()
  @IsString()
  @Length(1, 64)
  timezone?: string;

  @ApiPropertyOptional({ enum: EVENT_FORMATS })
  @IsOptional()
  @IsIn(EVENT_FORMATS)
  format?: EventFormat;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isPaid?: boolean;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  onlineLinkHidden?: boolean;

  @ApiPropertyOptional({ format: 'uuid', description: 'Re-verified when the template is applied.' })
  @IsOptional()
  @IsUUID('4')
  venueBusinessId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  locationId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(1, TEXT_MAX)
  address?: string;

  @ApiPropertyOptional({ description: 'Feature map §11’s “how to find us”.' })
  @IsOptional()
  @IsString()
  @Length(1, 4_000)
  directions?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  categoryId?: string;

  @ApiPropertyOptional({ description: 'ISO-4217. Resolved from the location when omitted.' })
  @IsOptional()
  @IsString()
  @Length(3, 3)
  currency?: string;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(LIST_MAX)
  @IsUUID('4', { each: true })
  themeProductIds?: string[];

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(LIST_MAX)
  @IsUUID('4', { each: true })
  topicIds?: string[];

  @ApiPropertyOptional({ type: [EventHostDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(LIST_MAX)
  @ValidateNested({ each: true })
  @Type(() => EventHostDto)
  hosts?: EventHostDto[];
}

export class CreateEventTemplateDto {
  @ApiProperty({ description: 'What the organizer calls it.' })
  @IsString()
  @Length(1, 120)
  name!: string;

  @ApiProperty({
    enum: CREATABLE_EVENT_TYPES,
    description: 'The kind applying it produces. Its own `event.create.<type>` is asked at apply.',
  })
  @IsIn(CREATABLE_EVENT_TYPES)
  producesType!: CreatableEventType;

  @ApiPropertyOptional({ type: EventTemplateContentDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => EventTemplateContentDto)
  content?: EventTemplateContentDto;
}

/** An edit. Not the kind it produces — that is the template's identity, like an event's. */
export class SaveEventTemplateDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(1, 120)
  name?: string;

  @ApiPropertyOptional({
    type: EventTemplateContentDto,
    description: 'The whole body. Sent alone, it becomes the next version verbatim.',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => EventTemplateContentDto)
  content?: EventTemplateContentDto;
}

export class ApplyEventTemplateDto {
  @ApiPropertyOptional({
    format: 'date-time',
    description: 'A blueprint has no date. Omitted, the event is a draft with no start.',
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  startsAt?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'The group the event belongs to. Not in the blueprint: a saved group id is one the ' +
      'organizer may since have left.',
  })
  @IsOptional()
  @IsUUID('4')
  groupId?: string;
}

export class EventTemplateParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  templateId!: string;
}

export class EventTemplateQueryDto {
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

/** §40's Events ▸ Templates. Read-only: every filter, no decision. */
export class AdminEventTemplateQueryDto extends EventTemplateQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  ownerUserId?: string;

  @ApiPropertyOptional({ enum: CREATABLE_EVENT_TYPES })
  @IsOptional()
  @IsIn(CREATABLE_EVENT_TYPES)
  producesType?: CreatableEventType;
}

/* ------------------------------------------------------------------ answers */

export class EventTemplateContentResponse implements EventTemplateContent {
  @ApiProperty({ nullable: true }) title!: string | null;
  @ApiProperty({ nullable: true }) description!: string | null;
  @ApiProperty({ nullable: true }) durationMin!: number | null;
  @ApiProperty({ nullable: true }) timezone!: string | null;
  @ApiProperty({ enum: EVENT_FORMATS }) format!: EventFormat;
  @ApiProperty() isPaid!: boolean;
  @ApiProperty() onlineLinkHidden!: boolean;
  @ApiProperty({ nullable: true }) venueBusinessId!: string | null;
  @ApiProperty({ nullable: true }) locationId!: string | null;
  @ApiProperty({ nullable: true }) address!: string | null;
  @ApiProperty({ nullable: true }) directions!: string | null;
  @ApiProperty({ nullable: true }) categoryId!: string | null;
  @ApiProperty({ nullable: true }) currency!: string | null;
  @ApiProperty({ type: [String] }) themeProductIds!: string[];
  @ApiProperty({ type: [String] }) topicIds!: string[];
  @ApiProperty() hosts!: EventTemplateContent['hosts'];
}

export class EventTemplateVersionResponse implements EventTemplateVersion {
  @ApiProperty() version!: number;
  @ApiProperty({ type: EventTemplateContentResponse }) content!: EventTemplateContent;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

export class EventTemplateResponse implements EventTemplate {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: CREATABLE_EVENT_TYPES }) producesType!: CreatableEventType;
  @ApiProperty() version!: number;
  @ApiProperty({ type: EventTemplateContentResponse }) content!: EventTemplateContent;
  @ApiProperty({ description: 'Events made from it that still exist.' }) appliedCount!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
  @ApiPropertyOptional({ type: [EventTemplateVersionResponse] })
  versions?: EventTemplateVersion[];
}

export class EventTemplatePageResponse {
  @ApiProperty({ type: [EventTemplateResponse] }) items!: EventTemplate[];
  @ApiProperty() total!: number;
  @ApiProperty({ description: '`event.max_templates` — how many this account may keep.' })
  max!: number;
}

export class EventTemplateAvailabilityResponse implements EventTemplateAvailability {
  @ApiProperty({ enum: ['event.create.template'] })
  featureKey!: 'event.create.template';

  @ApiProperty({ enum: ['event_templates'] })
  flagKey!: 'event_templates';

  @ApiProperty({ description: 'Resolved globally, with no country and no plan.' })
  flagOn!: boolean;

  @ApiProperty() maxPerOwner!: number;
}

export class AdminEventTemplateResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: CREATABLE_EVENT_TYPES }) producesType!: CreatableEventType;
  @ApiProperty() version!: number;
  @ApiProperty({ format: 'uuid', nullable: true }) ownerUserId!: string | null;
  @ApiProperty() appliedCount!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
  @ApiPropertyOptional({ type: [EventTemplateVersionResponse] })
  versions?: EventTemplateVersion[];
}

export class AdminEventTemplatesResponse {
  @ApiProperty({ type: [AdminEventTemplateResponse] }) items!: AdminEventTemplateResponse[];
  @ApiProperty() total!: number;
  @ApiProperty({ type: EventTemplateAvailabilityResponse })
  availability!: EventTemplateAvailability;
}
