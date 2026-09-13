/**
 * `GET /api/v1/me/events?list=attending|hosting|saved|past` — feature map §11's
 * personal calendar. A read of one's own relationships, so no gate beyond
 * authentication. `EventCalendarService` records what each list contains, and
 * why `saved` is an empty page marked `pending: 'P49'`.
 */

import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { EventCalendarService } from './calendar/event-calendar.service.js';
import { CalendarQueryDto } from './dto/event.dto.js';
import { EventPageResponse, toEventResponse } from './dto/event-response.dto.js';
import { CALENDAR_DEFAULT_LIMIT } from './event.constants.js';

@ApiTags('events')
@ApiBearerAuth()
@Controller({ path: 'me/events', version: '1' })
export class MeEventsController {
  constructor(private readonly calendar: EventCalendarService) {}

  @Get()
  @ApiOperation({ summary: 'My calendar: attending, hosting, saved or past.' })
  @ApiOkResponse({ type: EventPageResponse })
  async list(
    @CurrentUser() principal: Principal,
    @Query() query: CalendarQueryDto,
  ): Promise<EventPageResponse> {
    const page = await this.calendar.list(
      principal.id,
      query.list,
      query.limit ?? CALENDAR_DEFAULT_LIMIT,
      query.offset ?? 0,
    );
    return {
      items: page.items.map((row) => toEventResponse(row)),
      total: page.total,
      ...(page.pending === undefined ? {} : { pending: page.pending }),
    };
  }
}
