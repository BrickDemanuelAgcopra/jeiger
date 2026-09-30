/**
 * The staff console's bodies for official community events (P88c · `SOC-4`).
 *
 * The consumer DTOs **minus what an official event may not carry** —
 * `OfficialEventRules` rules 3 and 4 — so the whitelisting `ValidationPipe`
 * answers a 400 naming the field rather than letting the service refuse it
 * later. The kind is the route's, so it is not in the body either. The service
 * still refuses each of them (`assertShape`), because the consumer `PATCH
 * /events/:id` takes the full DTO and reaches the same event.
 */

import { ApiProperty, OmitType } from '@nestjs/swagger';
import type { AdminOfficialEventRules, EventFormat } from '@jeiger/contracts';

import { AdminEventLimitsResponse } from './admin-event.dto.js';
import { CreateEventDto, UpdateEventDto } from './event.dto.js';

export class CreateOfficialEventDto extends OmitType(CreateEventDto, [
  'type',
  'draftId',
  'groupId',
  'networkId',
  'networkGroupIds',
  'venueBusinessId',
  'isPaid',
] as const) {}

export class UpdateOfficialEventDto extends OmitType(UpdateEventDto, [
  'venueBusinessId',
  'isPaid',
] as const) {}

export class AdminOfficialEventRulesResponse implements AdminOfficialEventRules {
  @ApiProperty({ enum: ['event.create.community'] }) featureKey!: 'event.create.community';
  @ApiProperty({ enum: ['community_events'] }) flagKey!: 'community_events';
  @ApiProperty({ description: 'The `community_events` flag, resolved at the global scope.' })
  flagOn!: boolean;
  @ApiProperty({ enum: ['permission.community.manage'] })
  permission!: 'permission.community.manage';
  @ApiProperty({
    enum: ['online', 'in_person', 'hybrid'],
    isArray: true,
    description: 'Formats whose switch is on at the global scope. `in_person` always is.',
  })
  formats!: EventFormat[];
  @ApiProperty({ enum: [false], description: 'An official event is free (PRD §12 q701).' })
  paid!: false;
  @ApiProperty({ enum: [false], description: 'An official event books no venue (q701).' })
  venueBooking!: false;
  @ApiProperty({ enum: [true], description: 'An official event belongs to no group (q702).' })
  standalone!: true;
  @ApiProperty({ type: AdminEventLimitsResponse }) limits!: AdminEventLimitsResponse;
}
