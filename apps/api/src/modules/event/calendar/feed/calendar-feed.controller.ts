/**
 * `.ics` over HTTP (`EVT-9`; feature map §11 ".ics").
 *
 * | route | who |
 * |---|---|
 * | `GET /events/:eventId/calendar.ics` | `@Public()`: whoever may see the event |
 * | `GET /calendar/feed.ics?t=` | `@Public()`: whoever holds the feed token |
 * | `GET / POST / DELETE /me/calendar/feed` | the account itself |
 *
 * The feed is fetched by calendar applications with no session, which is why the
 * token is its credential (`CalendarFeeds`). It keeps the `default` throttle
 * rather than a tighter bucket: Google and Apple fetch every subscribed feed from
 * a small pool of addresses, and a per-address limit sized for one person would
 * cut off everybody's calendar at once. A 256-bit token is not guessable at any
 * rate.
 *
 * `POST`/`DELETE /me/calendar/feed` carry no `@Requires()`: waived as
 * `self-service` — an account managing its own subscription credential.
 */

import {
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';

import { Public } from '../../../../common/decorators/public.decorator.js';
import {
  CurrentUser,
  type RequestWithPrincipal,
} from '../../../identity/current-user.decorator.js';
import type { Principal } from '../../../identity/identity.types.js';
import {
  CalendarFeedIssuedResponse,
  CalendarFeedQueryDto,
  CalendarFeedStatusResponse,
} from '../../dto/event-calendar.dto.js';
import { EventParamDto } from '../../dto/event.dto.js';
import { translateEventError } from '../../event-errors.js';
import { ICS_CONTENT_TYPE } from '../ics/ics-writer.js';
import { CalendarFeeds } from './calendar-feed.service.js';

@ApiTags('calendar')
@Controller({ version: '1' })
export class CalendarFeedController {
  constructor(private readonly feeds: CalendarFeeds) {}

  @Get('events/:eventId/calendar.ics')
  @Public()
  @Header('Content-Type', ICS_CONTENT_TYPE)
  @Header('Content-Disposition', 'attachment; filename="event.ics"')
  @Header('Cache-Control', 'private, no-store')
  @ApiProduces('text/calendar')
  @ApiOperation({ summary: 'One event as an iCalendar file (EVT-9).' })
  @ApiOkResponse({ description: 'An RFC 5545 VCALENDAR with one VEVENT.', type: String })
  @ApiNotFoundResponse({ description: 'No such event for this viewer, or no date yet.' })
  async eventIcs(
    @Req() request: RequestWithPrincipal,
    @Param() params: EventParamDto,
  ): Promise<string> {
    return translateEventError(async () =>
      this.feeds.eventIcs(request.user?.id ?? null, params.eventId),
    );
  }

  @Get('calendar/feed.ics')
  @Public()
  @Header('Content-Type', ICS_CONTENT_TYPE)
  @Header('Cache-Control', 'private, no-store')
  @ApiProduces('text/calendar')
  @ApiOperation({ summary: 'A personal calendar feed, authorised by its token (EVT-9).' })
  @ApiOkResponse({ description: 'An RFC 5545 VCALENDAR.', type: String })
  @ApiNotFoundResponse({ description: 'The token is not a current feed token.' })
  async feed(@Query() query: CalendarFeedQueryDto): Promise<string> {
    return translateEventError(async () => this.feeds.feed(query.t));
  }

  @Get('me/calendar/feed')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Whether my calendar feed exists. The URL is shown only when issued.' })
  @ApiOkResponse({ type: CalendarFeedStatusResponse })
  async status(@CurrentUser() principal: Principal): Promise<CalendarFeedStatusResponse> {
    const status = await this.feeds.status(principal.id);
    return {
      active: status.active,
      createdAt: status.createdAt?.toISOString() ?? null,
      lastUsedAt: status.lastUsedAt?.toISOString() ?? null,
    };
  }

  @Post('me/calendar/feed')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Issue my calendar feed URL, revoking any earlier one.' })
  @ApiOkResponse({ type: CalendarFeedIssuedResponse })
  @HttpCode(HttpStatus.OK)
  async rotate(@CurrentUser() principal: Principal): Promise<CalendarFeedIssuedResponse> {
    const issued = await this.feeds.rotate(principal.id);
    return { url: issued.url };
  }

  @Delete('me/calendar/feed')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Revoke my calendar feed.' })
  @ApiNoContentResponse()
  async revoke(@CurrentUser() principal: Principal): Promise<void> {
    await this.feeds.revoke(principal.id);
  }
}
