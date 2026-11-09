/**
 * The event aggregate at the boundary (`EVT-1`, `EVT-3`, `EVT-5`, `EVT-6`).
 *
 * `class-validator` here and `@jeiger/contracts` in the service, the split every
 * module makes. **The lengths on these decorators are memory ceilings, not the
 * limits**: `@Length(1, 500)` on a title stops an abuse, and
 * `event.title_max_length` (120 by default, an administrator's to lower) is the
 * policy the service applies — the arrangement `group.dto.ts` records.
 *
 * **Nothing here decides a capability.** `type` picks which key
 * `@Requires` resolves; whether the caller holds it is the guard's answer.
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  Length,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  CREATABLE_EVENT_TYPES,
  EVENT_CALENDAR_LISTS,
  EVENT_FORMATS,
  EVENT_HOST_ROLES,
  NETWORK_EVENT_GROUPS_MAX,
  NETWORK_EVENT_GROUPS_MIN,
  ONLINE_PASSWORD_MAX_LENGTH,
  THEME_QUANTITY_MAX,
  type CreatableEventType,
  type EventCalendarList,
  type EventFormat,
  type EventHostRole,
} from '@jeiger/contracts';

const TEXT_MAX = 500;
const BODY_MAX = 100_000;
const LIST_MAX = 100;

export class EventHostDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Required for a host; optional for a speaker.',
  })
  @IsOptional()
  @IsUUID('4')
  userId?: string;

  @ApiProperty()
  @IsString()
  @Length(1, 120)
  name!: string;

  @ApiProperty({ enum: EVENT_HOST_ROLES })
  @IsIn(EVENT_HOST_ROLES)
  role!: EventHostRole;
}

/** TASK-230 (PRD §12 q1343): how many of one Theme product the estimate counts. */
export class ThemeQuantityDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  productId!: string;

  @ApiProperty({ minimum: 1, maximum: THEME_QUANTITY_MAX })
  @IsInt()
  @Min(1)
  @Max(THEME_QUANTITY_MAX)
  quantity!: number;
}

/** The fields create and edit share. */
class EventFieldsDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(1, TEXT_MAX)
  title?: string;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsISO8601({ strict: true })
  startsAt?: string;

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

  @ApiPropertyOptional({
    enum: EVENT_FORMATS,
    description: 'online needs `event.online`, hybrid `event.hybrid` — checked in the service.',
  })
  @IsOptional()
  @IsIn(EVENT_FORMATS)
  format?: EventFormat;

  @ApiPropertyOptional({ description: 'A paid event needs `event.ticketing`.' })
  @IsOptional()
  @IsBoolean()
  isPaid?: boolean;

  @ApiPropertyOptional({
    description: 'ISO-4217. Taken from the draft or the location when omitted.',
  })
  @IsOptional()
  @IsString()
  @Length(3, 3)
  currency?: string;

  @ApiPropertyOptional({
    type: [String],
    description: 'EVT-5. At most `event.max_theme_products`, each a live product.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(LIST_MAX)
  @IsUUID('4', { each: true })
  themeProductIds?: string[];

  @ApiPropertyOptional({
    type: [ThemeQuantityDto],
    description:
      'TASK-230. How many of each Theme product the cost estimate counts; each product must be in the Theme.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(LIST_MAX)
  @ValidateNested({ each: true })
  @Type(() => ThemeQuantityDto)
  themeQuantities?: ThemeQuantityDto[];

  @ApiPropertyOptional({ type: [String], description: 'At most `taxonomy.max_topics_per_event`.' })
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

  @ApiPropertyOptional({
    default: true,
    description:
      'EVT-8 "hide link until RSVP". `event.online_link_policy = always_hidden` hides it regardless.',
  })
  @IsOptional()
  @IsBoolean()
  onlineLinkHidden?: boolean;
}

export class CreateEventDto extends EventFieldsDto {
  /**
   * `CREATABLE_EVENT_TYPES`, not `EVENT_TYPES` (P87b): `template` is in the
   * catalogue as a **capability name** — the `EVENT_TYPE_RULES` row pairing
   * `event.create.template` with the `event_templates` flag — and no `events`
   * row may be one. Without this the body reached PostgreSQL and
   * `events_type_check` answered a 500 where a 400 belongs; before P87b
   * narrowed that constraint it created an event with no date that
   * `eventTypeTakesRsvps` said takes RSVPs.
   */
  @ApiProperty({
    enum: CREATABLE_EVENT_TYPES,
    description: 'The kind. Resolves `event.create.<type>` for the route’s `@Requires`.',
  })
  @IsIn(CREATABLE_EVENT_TYPES)
  type!: CreatableEventType;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Convert a product-card draft: themes, venue and currency come from it.',
  })
  @IsOptional()
  @IsUUID('4')
  draftId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'EVT-2. Omitted for a standalone event.' })
  @IsOptional()
  @IsUUID('4')
  groupId?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'NET-1 (P100b). A `network` event’s Pro Network; refused on any other kind. ' +
      'The caller must administer it (`permission.event.create` at the network).',
  })
  @IsOptional()
  @IsUUID('4')
  networkId?: string;

  @ApiPropertyOptional({
    type: [String],
    format: 'uuid',
    minItems: NETWORK_EVENT_GROUPS_MIN,
    maxItems: NETWORK_EVENT_GROUPS_MAX,
    description:
      'NET-1 (P100b). The network’s groups a `network` event runs in — each active in the ' +
      'network and approved, the first its home group. `groupId` is then omitted.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(NETWORK_EVENT_GROUPS_MIN)
  @ArrayMaxSize(NETWORK_EVENT_GROUPS_MAX)
  @ArrayUnique()
  @IsUUID('4', { each: true })
  networkGroupIds?: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(0, BODY_MAX)
  description?: string;

  @ApiPropertyOptional({
    description:
      'EVT-8. https, on a provider in `event.online_providers`. Shown per `hideLinkUntilRsvp`.',
  })
  @IsOptional()
  @IsUrl({ require_protocol: true })
  @Length(1, 2_000)
  onlineUrl?: string;

  @ApiPropertyOptional({ description: 'EVT-8. The meeting password; shown with the link.' })
  @IsOptional()
  @IsString()
  @Length(1, ONLINE_PASSWORD_MAX_LENGTH)
  onlinePassword?: string;

  @ApiPropertyOptional({
    description: 'EVT-8. How to join; at most `event.online_instructions_max_length`.',
  })
  @IsOptional()
  @IsString()
  @Length(1, 10_000)
  onlineInstructions?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'EVT-4. Must be a bookable venue.' })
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

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  coverMediaId?: string;
}

/** An edit. Not the kind, the group or the status — each has its own reason. */
export class UpdateEventDto extends EventFieldsDto {
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @Length(0, BODY_MAX)
  description?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsUrl({ require_protocol: true })
  @Length(1, 2_000)
  onlineUrl?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @Length(1, ONLINE_PASSWORD_MAX_LENGTH)
  onlinePassword?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @Length(1, 10_000)
  onlineInstructions?: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID('4')
  venueBusinessId?: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID('4')
  locationId?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @Length(1, TEXT_MAX)
  address?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @Length(1, 4_000)
  directions?: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID('4')
  categoryId?: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID('4')
  coverMediaId?: string | null;
}

export class EventParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  eventId!: string;
}

export class ParticipantParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  eventId!: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  participantId!: string;
}

export class PublishEventDto {
  @ApiPropertyOptional({
    description:
      'Feature map §11’s “publish announcement”: tell the group’s members. Ignored standalone.',
  })
  @IsOptional()
  @IsBoolean()
  announce?: boolean;
}

export class CancelEventDto {
  @ApiProperty({ description: 'Shown to everyone who held a place.' })
  @IsString()
  @Length(1, 2_000)
  reason!: string;
}

export class CopyEventDto {
  /** `CREATABLE_EVENT_TYPES` for `CreateEventDto.type`'s reason. */
  @ApiProperty({
    enum: CREATABLE_EVENT_TYPES,
    description: 'Must equal the source’s kind; resolves `event.create.<type>` for the copier.',
  })
  @IsIn(CREATABLE_EVENT_TYPES)
  type!: CreatableEventType;
}

export class AddParticipantDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  userId?: string;

  @ApiProperty()
  @IsString()
  @Length(1, 120)
  name!: string;

  @ApiPropertyOptional({ description: 'Encrypted at rest; never logged or audited.' })
  @IsOptional()
  @IsString()
  @Length(3, 254)
  email?: string;

  @ApiPropertyOptional({ description: 'E.164. Encrypted at rest; never logged or audited.' })
  @IsOptional()
  @IsString()
  @Length(4, 32)
  phone?: string;
}

export class AiDraftEventDto {
  @ApiProperty({ description: 'One sentence about the event, in the organizer’s own words.' })
  @IsString()
  @Length(1, 2_000)
  prompt!: string;
}

/**
 * P84a · `POST /events/:eventId/ai-plan`.
 *
 * The same free sentence the drafter takes. Everything else the planner needs
 * — the place, the party size, the percentage steps — it reads off the event
 * and the config, because those are facts rather than things to ask for.
 */
export class AiPlanEventDto {
  @ApiPropertyOptional({
    description: 'What the organizer is after (“casual, near the park, under £30 a head”).',
  })
  @IsOptional()
  @IsString()
  @Length(0, 2_000)
  prompt?: string;
}

export class CalendarQueryDto {
  @ApiProperty({ enum: EVENT_CALENDAR_LISTS })
  @IsIn(EVENT_CALENDAR_LISTS)
  list!: EventCalendarList;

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
