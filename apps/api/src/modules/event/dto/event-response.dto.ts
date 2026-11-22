/**
 * What an event, a host and a participant look like on the wire.
 *
 * **Two views.** Anybody who may see an event gets the public view; somebody who
 * may change it gets the organizer view, which adds the stored online fields and
 * the negotiation `state`. Since P49 (`EVT-8`) the public view carries `online`:
 * the provider and whether the link waits for an RSVP always, and the link,
 * password and instructions only when `EventOnlineAccess` grants them to this
 * viewer. A list (the calendar) never carries them: its `online.reason` is
 * `null` and its link fields are `null`.
 *
 * Participants are never part of either event view. Their list is its own route,
 * for the organizer only, because it carries other people's addresses.
 */

import { ApiProperty } from '@nestjs/swagger';
import {
  REVIEW_COMPOSER_REASONS,
  type EventAlbumSummary,
  type OnlineAccessView,
  type ReviewComposer,
  type ReviewComposerReason,
} from '@jeiger/contracts';

import type { EventHostRow } from '../entities/event-children.entity.js';
import type { EventRow } from '../entities/event.entity.js';
import type { ParticipantView } from '../participants/event-participant.service.js';
import { OnlineAccessResponse } from './event-calendar.dto.js';

export class EventHostResponse {
  @ApiProperty({ format: 'uuid', nullable: true }) userId!: string | null;
  @ApiProperty() name!: string;
  @ApiProperty() role!: string;
}

/** P50 · EVT-9. The event's album, for this viewer. */
export class EventAlbumResponse {
  @ApiProperty() photoCount!: number;
  @ApiProperty({ description: 'Whether the viewer may add photos (attendees and organizers).' })
  canContribute!: boolean;
}

/** P50 · EVT-9. Whether the review form is offered, and why not. */
export class ReviewComposerResponse {
  @ApiProperty() shown!: boolean;
  @ApiProperty({ enum: REVIEW_COMPOSER_REASONS, nullable: true })
  reason!: ReviewComposerReason | null;
}

export class EventResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() type!: string;
  @ApiProperty() status!: string;
  @ApiProperty({ nullable: true }) groupId!: string | null;
  @ApiProperty({
    format: 'uuid',
    nullable: true,
    description: 'NET-1 (P100b). A network event’s Pro Network; `groupId` is then its home group.',
  })
  networkId!: string | null;
  @ApiProperty({
    type: [String],
    nullable: true,
    description: 'NET-1 (P100b). The groups a network event runs in, the home group first.',
  })
  networkGroupIds!: string[] | null;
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
  @ApiProperty({
    type: OnlineAccessResponse,
    nullable: true,
    description: 'P49 · EVT-8. Null for an in-person event.',
  })
  online!: OnlineAccessResponse | null;
  @ApiProperty({
    format: 'uuid',
    nullable: true,
    description: 'P49 · EVT-8. The series this occurs in.',
  })
  seriesId!: string | null;
  @ApiProperty({
    nullable: true,
    description: 'P49. The instant the rule generated this occurrence for.',
  })
  occurrenceStartsAt!: string | null;
  @ApiProperty({
    required: false,
    description: 'P49 · EVT-9. Whether the viewer saved it; absent on lists.',
  })
  saved?: boolean;
  @ApiProperty({
    type: EventAlbumResponse,
    required: false,
    description: 'P50 · EVT-9. The album; absent on lists.',
  })
  album?: EventAlbumResponse;
  @ApiProperty({
    type: ReviewComposerResponse,
    required: false,
    description:
      'P50 · EVT-9. Hidden with reason `disabled` while `event_reviews` is off; absent on lists.',
  })
  reviewComposer?: ReviewComposerResponse;
  @ApiProperty() createdAt!: string;
  @ApiProperty() updatedAt!: string;
}

/** Everything above, plus what only somebody running the event sees. */
export class OrganizerEventResponse extends EventResponse {
  @ApiProperty({ nullable: true }) onlineUrl!: string | null;
  @ApiProperty({ nullable: true }) onlinePassword!: string | null;
  @ApiProperty({ nullable: true }) onlineInstructions!: string | null;
  @ApiProperty({ description: 'The organizer’s “hide link until RSVP”.' })
  onlineLinkHidden!: boolean;
  @ApiProperty({ description: 'A Zoom meeting JEIGER created and keeps in step.' })
  hasManagedMeeting!: boolean;
  @ApiProperty({ description: 'Edited on its own; series-wide edits leave it alone.' })
  seriesDetached!: boolean;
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

/** What a single-event read adds for its viewer (P49). A list passes neither. */
export interface EventViewerExtras {
  readonly online?: OnlineAccessView | null;
  readonly saved?: boolean;
  /** P50. */
  readonly album?: EventAlbumSummary;
  readonly reviewComposer?: ReviewComposer;
}

/** The online half a list shows: that it is online, and nothing to join with. */
function listOnline(row: EventRow): OnlineAccessResponse | null {
  if (row.format === 'in_person') return null;
  return {
    provider: row.onlineProvider,
    linkHidden: row.onlineLinkHidden,
    reason: null,
    url: null,
    password: null,
    instructions: null,
  };
}

export function toEventResponse(
  row: EventRow,
  parts: EventParts = NO_PARTS,
  extras: EventViewerExtras = {},
): EventResponse {
  return {
    id: row.id,
    type: row.type,
    status: row.status,
    groupId: row.groupId,
    // `?? null`: a row read through a projection that predates the columns.
    networkId: row.networkId ?? null,
    networkGroupIds: row.networkGroupIds ?? null,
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
    online: extras.online === undefined ? listOnline(row) : extras.online,
    seriesId: row.seriesId,
    occurrenceStartsAt: row.occurrenceStartsAt?.toISOString() ?? null,
    ...(extras.saved === undefined ? {} : { saved: extras.saved }),
    ...(extras.album === undefined ? {} : { album: { ...extras.album } }),
    ...(extras.reviewComposer === undefined
      ? {}
      : { reviewComposer: { ...extras.reviewComposer } }),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toOrganizerEventResponse(
  row: EventRow,
  parts: EventParts = NO_PARTS,
  extras: EventViewerExtras = {},
): OrganizerEventResponse {
  return {
    ...toEventResponse(row, parts, extras),
    onlineUrl: row.onlineUrl,
    onlinePassword: row.onlinePassword,
    onlineInstructions: row.onlineInstructions,
    onlineLinkHidden: row.onlineLinkHidden,
    hasManagedMeeting: row.onlineMeetingId !== null,
    seriesDetached: row.seriesDetached,
    state: row.state,
  };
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

/** P52 · `GET /events/form-rules`. */
export class EventFormRulesResponse {
  @ApiProperty({ description: '`event.max_theme_products`.' }) maxThemeProducts!: number;
  @ApiProperty({ description: '`event.min_theme_products` (TASK-240).' }) minThemeProducts!: number;
  @ApiProperty({ description: '`taxonomy.max_topics_per_event`.' }) maxTopics!: number;
  @ApiProperty({ description: '`event.max_participants`.' }) maxParticipants!: number;
  @ApiProperty({ description: '`event.title_max_length`.' }) titleMaxLength!: number;
  @ApiProperty({ description: '`event.description_max_length`.' }) descriptionMaxLength!: number;
}

/*
 * ---------------------------------------------------------------------------
 * P84a · `AI-1` — what a model suggested
 * ---------------------------------------------------------------------------
 *
 * Neither carries an `available` flag: both routes are gated by the quota
 * `event.ai_generate`, so every refusal is a **throw** (503 `ai_unavailable`)
 * rather than an empty 200 — which is what hands the organizer's generation
 * back. `packages/contracts/src/event-ai.ts` has the argument.
 */

/** `POST /events/ai-generate` — `EVT-3`'s AI generation. */
export class AiEventDraftResponse {
  @ApiProperty({ description: 'Within `event.title_max_length`.' }) title!: string;
  @ApiProperty({ description: 'Within `event.description_max_length`.' }) description!: string;
}

export class AiPlanVenueResponse {
  @ApiProperty({ format: 'uuid', description: 'A listing that is bookable as a venue now.' })
  businessId!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ description: 'One line, in the model’s words.' }) why!: string;
}

export class AiPlanProductResponse {
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ description: 'One line, in the model’s words.' }) why!: string;
}

export class AiPlanShareResponse {
  @ApiProperty({ description: '`organizer`, or a participant id.' }) party!: string;
  @ApiProperty({ minimum: 0, maximum: 100 }) pct!: number;
}

export class AiPlanSplitResponse {
  @ApiProperty({
    type: [AiPlanShareResponse],
    description: 'Every party, each share one of `costshare.pct_steps`, summing to 100.',
  })
  shares!: AiPlanShareResponse[];
  @ApiProperty({ description: 'One line, in the model’s words.' }) why!: string;
}

/** `POST /events/:eventId/ai-plan` — feature map §33's planner. Nothing is saved. */
export class AiEventPlanResponse {
  @ApiProperty({ type: AiPlanVenueResponse, nullable: true })
  venue!: AiPlanVenueResponse | null;

  @ApiProperty({ type: [AiPlanProductResponse], description: 'Suggested Theme products.' })
  products!: AiPlanProductResponse[];

  @ApiProperty({ type: AiPlanSplitResponse, nullable: true })
  split!: AiPlanSplitResponse | null;
}
