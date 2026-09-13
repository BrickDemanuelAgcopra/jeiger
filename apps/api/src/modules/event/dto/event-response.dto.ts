/**
 * What an event, a host and a participant look like on the wire.
 *
 * **Two views, and `onlineUrl` is the difference.** Anybody who may see an event
 * gets the public view; somebody who may change it gets the organizer view,
 * which adds the meeting link and the negotiation `state`. The link is stored
 * now and hidden until RSVP by P49 (`EVT-8`); until then only the organizer sees
 * it, which is the safe half of "hide link until RSVP".
 *
 * Participants are never part of either event view. Their list is its own route,
 * for the organizer only, because it carries other people's addresses.
 */

import { ApiProperty } from '@nestjs/swagger';

import type { EventHostRow } from '../entities/event-children.entity.js';
import type { EventRow } from '../entities/event.entity.js';
import type { ParticipantView } from '../participants/event-participant.service.js';

export class EventHostResponse {
  @ApiProperty({ format: 'uuid', nullable: true }) userId!: string | null;
  @ApiProperty() name!: string;
  @ApiProperty() role!: string;
}

export class EventResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() type!: string;
  @ApiProperty() status!: string;
  @ApiProperty({ nullable: true }) groupId!: string | null;
  @ApiProperty({ nullable: true }) organizerUserId!: string | null;
  @ApiProperty({ nullable: true }) title!: string | null;
  @ApiProperty({ nullable: true }) description!: string | null;
  @ApiProperty({ nullable: true }) startsAt!: string | null;
  @ApiProperty({ nullable: true }) durationMin!: number | null;
  @ApiProperty({ nullable: true }) timezone!: string | null;
  @ApiProperty() format!: string;
  @ApiProperty() isPaid!: boolean;
  @ApiProperty({ nullable: true }) venueBusinessId!: string | null;
  @ApiProperty({ nullable: true }) locationId!: string | null;
  @ApiProperty({ nullable: true }) address!: string | null;
  @ApiProperty({ nullable: true }) directions!: string | null;
  @ApiProperty({ nullable: true }) categoryId!: string | null;
  @ApiProperty({ nullable: true }) coverMediaId!: string | null;
  @ApiProperty() currency!: string;
  @ApiProperty({ nullable: true }) createdFromProductId!: string | null;
  @ApiProperty({ type: [String] }) themeProductIds!: string[];
  @ApiProperty({ type: [String] }) topicIds!: string[];
  @ApiProperty({ type: [EventHostResponse] }) hosts!: EventHostResponse[];
  @ApiProperty({ nullable: true }) publishedAt!: string | null;
  @ApiProperty({ nullable: true }) cancelledAt!: string | null;
  @ApiProperty({ nullable: true }) cancelReason!: string | null;
  @ApiProperty() createdAt!: string;
  @ApiProperty() updatedAt!: string;
}

/** Everything above, plus what only somebody running the event sees. */
export class OrganizerEventResponse extends EventResponse {
  @ApiProperty({ nullable: true }) onlineUrl!: string | null;
  @ApiProperty({ description: 'PDD §8.1’s negotiation state. `Draft` until P45/P46.' })
  state!: string;
}

export class EventPageResponse {
  @ApiProperty({ type: [EventResponse] }) items!: EventResponse[];
  @ApiProperty() total!: number;
  @ApiProperty({ required: false, description: 'Set when a later prompt fills this list.' })
  pending?: string;
}

export class ParticipantResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid', nullable: true }) userId!: string | null;
  @ApiProperty() name!: string;
  @ApiProperty({ nullable: true }) email!: string | null;
  @ApiProperty({ nullable: true }) phone!: string | null;
  @ApiProperty() status!: string;
  @ApiProperty() createdAt!: string;
}

export interface EventParts {
  readonly themeProductIds: readonly string[];
  readonly topicIds: readonly string[];
  readonly hosts: readonly EventHostRow[];
}

const NO_PARTS: EventParts = { themeProductIds: [], topicIds: [], hosts: [] };

export function toEventResponse(row: EventRow, parts: EventParts = NO_PARTS): EventResponse {
  return {
    id: row.id,
    type: row.type,
    status: row.status,
    groupId: row.groupId,
    organizerUserId: row.organizerUserId,
    title: row.title,
    description: row.description,
    startsAt: row.startsAt?.toISOString() ?? null,
    durationMin: row.durationMin,
    timezone: row.timezone,
    format: row.format,
    isPaid: row.isPaid,
    venueBusinessId: row.venueBusinessId,
    locationId: row.locationId,
    address: row.address,
    directions: row.directions,
    categoryId: row.categoryId,
    coverMediaId: row.coverMediaId,
    currency: row.currency,
    createdFromProductId: row.createdFromProductId,
    themeProductIds: [...parts.themeProductIds],
    topicIds: [...parts.topicIds],
    hosts: parts.hosts.map((host) => ({ userId: host.userId, name: host.name, role: host.role })),
    publishedAt: row.publishedAt?.toISOString() ?? null,
    cancelledAt: row.cancelledAt?.toISOString() ?? null,
    cancelReason: row.cancelReason,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toOrganizerEventResponse(
  row: EventRow,
  parts: EventParts = NO_PARTS,
): OrganizerEventResponse {
  return { ...toEventResponse(row, parts), onlineUrl: row.onlineUrl, state: row.state };
}

export function toParticipantResponse(view: ParticipantView): ParticipantResponse {
  return {
    id: view.id,
    userId: view.userId,
    name: view.name,
    email: view.email,
    phone: view.phone,
    status: view.status,
    createdAt: view.createdAt.toISOString(),
  };
}
