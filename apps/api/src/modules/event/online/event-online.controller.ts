/**
 * `POST /api/v1/events/:eventId/online/zoom` — create the Zoom meeting for an
 * online or hybrid event (`EVT-8`; feature map §11 "Zoom integration").
 *
 * No `@Requires()`: waived as `universal`, because it is an edit of an event the
 * caller runs (the `PATCH /events/:id` argument). `ZoomMeetings.create` re-asks
 * the event's format capability and answers everybody but an editor a 404.
 * Connecting Zoom first is `IntegrationsController`'s.
 */

import { Controller, Param, Post, Req } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';

import {
  buildEntitlementContext,
  type EntitlementRequest,
} from '../../entitlement/can/entitlement-context.js';
import { CurrentUser, type RequestWithPrincipal } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { OrganizerEventResponse, toOrganizerEventResponse } from '../dto/event-response.dto.js';
import { EventParamDto } from '../dto/event.dto.js';
import { translateEventError } from '../event-errors.js';
import { EventService } from '../lifecycle/event.service.js';
import { ZoomMeetings } from './zoom/zoom-meetings.service.js';

@ApiTags('events')
@ApiBearerAuth()
@Controller({ path: 'events/:eventId/online', version: '1' })
export class EventOnlineController {
  constructor(
    private readonly meetings: ZoomMeetings,
    private readonly events: EventService,
  ) {}

  @Post('zoom')
  @ApiOperation({
    summary: 'Create a Zoom meeting in the organizer’s connected account and link it (EVT-8).',
    description:
      'Needs a start, duration and time zone, and a connected Zoom account. The meeting follows the ' +
      'event’s schedule changes and is deleted when the event is cancelled.',
  })
  @ApiCreatedResponse({ type: OrganizerEventResponse })
  @ApiResponse({ status: 409, description: '`integration_required` or `integration_unavailable`.' })
  @ApiResponse({ status: 502, description: '`provider_failed`: Zoom refused or failed.' })
  async createZoomMeeting(
    @CurrentUser() principal: Principal,
    @Req() request: RequestWithPrincipal & EntitlementRequest,
    @Param() params: EventParamDto,
  ): Promise<OrganizerEventResponse> {
    return translateEventError(async () => {
      const row = await this.meetings.create(
        { userId: principal.id, entitlement: buildEntitlementContext(request) },
        params.eventId,
      );
      const [themeProductIds, topicIds, hosts] = await Promise.all([
        this.events.themesOf(row.id),
        this.events.topicIdsOf(row.id),
        this.events.hostsOf(row.id),
      ]);
      return toOrganizerEventResponse(row, { themeProductIds, topicIds, hosts });
    });
  }
}
