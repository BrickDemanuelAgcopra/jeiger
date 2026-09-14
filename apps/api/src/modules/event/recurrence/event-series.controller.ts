/**
 * Repeating events as HTTP (`EVT-8`; feature map §11 "Recurring: daily/weekly/
 * monthly/custom; edit one vs series; cancel occurrence/series; max repeats").
 *
 * | route | gate |
 * |---|---|
 * | `PUT /events/:eventId/recurrence` | `@Requires('event.recurring')` — making an event repeat is what a plan sells |
 * | `GET /events/:eventId/series` | public, as the event is |
 * | `DELETE /events/:eventId/recurrence`, `PATCH /events/:eventId/series`, `POST /events/:eventId/series/cancel` | no `@Requires()` — waived as `universal` |
 *
 * The three waived routes change or stop a series somebody already made, for
 * the reason `EventsController` gives about edit and cancel: a plan that could
 * withhold them would leave a lapsed organizer unable to cancel dates they can
 * no longer afford. Each is authorised by `EventAccess.loadEditable` in the
 * service, and answers everybody else a 404.
 *
 * Editing or cancelling **one** occurrence is the ordinary `PATCH /events/:id` and
 * `POST /events/:id/cancel`.
 */

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { RecurrenceRuleWriteSchema } from '@jeiger/contracts';

import { Public } from '../../../common/decorators/public.decorator.js';
import {
  buildEntitlementContext,
  type EntitlementRequest,
} from '../../entitlement/can/entitlement-context.js';
import { Requires } from '../../entitlement/can/requires.decorator.js';
import { CurrentUser, type RequestWithPrincipal } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  RecurrenceRuleDto,
  SeriesCancelResponse,
  SeriesResponse,
} from '../dto/event-calendar.dto.js';
import { OrganizerEventResponse, toOrganizerEventResponse } from '../dto/event-response.dto.js';
import { CancelEventDto, EventParamDto, UpdateEventDto } from '../dto/event.dto.js';
import { EventRejectedError, translateEventError } from '../event-errors.js';
import { EventService } from '../lifecycle/event.service.js';
import { EventSeriesService, type SeriesView } from './event-series.service.js';

type ActorRequest = RequestWithPrincipal & EntitlementRequest;

@ApiTags('events')
@Controller({ path: 'events/:eventId', version: '1' })
export class EventSeriesController {
  constructor(
    private readonly series: EventSeriesService,
    private readonly events: EventService,
  ) {}

  @Put('recurrence')
  @ApiBearerAuth()
  @Requires('event.recurring')
  @ApiOperation({
    summary: 'Make a draft repeat, or change a draft series’ rule (EVT-8).',
    description:
      'daily / weekly / monthly fields, or `custom` with an RRULE value. The draft is the first occurrence. ' +
      'At most `event.recurrence_max_occurrences`; Date and Meetup Events do not repeat.',
  })
  @ApiOkResponse({ type: SeriesResponse })
  async setRule(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: EventParamDto,
    @Body() body: RecurrenceRuleDto,
  ): Promise<SeriesResponse> {
    return translateEventError(async () => {
      const parsed = RecurrenceRuleWriteSchema.safeParse(stripUndefined(body));
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        throw new EventRejectedError(
          'invalid',
          issue?.message ?? 'That recurrence rule is not valid.',
          {
            field: issue?.path.join('.') || 'frequency',
          },
        );
      }
      return toSeriesResponse(
        await this.series.setRule(
          { userId: principal.id, entitlement: buildEntitlementContext(request) },
          params.eventId,
          parsed.data,
        ),
      );
    });
  }

  @Delete('recurrence')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Turn a draft series back into one draft event.' })
  @ApiNoContentResponse()
  async clearRule(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: EventParamDto,
  ): Promise<void> {
    await translateEventError(async () =>
      this.series.clearRule(
        { userId: principal.id, entitlement: buildEntitlementContext(request) },
        params.eventId,
      ),
    );
  }

  @Get('series')
  @Public()
  @ApiOperation({ summary: 'The series this event occurs in, and its occurrences.' })
  @ApiOkResponse({ type: SeriesResponse })
  async read(
    @Req() request: RequestWithPrincipal,
    @Param() params: EventParamDto,
  ): Promise<SeriesResponse> {
    return translateEventError(async () =>
      toSeriesResponse(await this.series.viewFor(request.user?.id ?? null, params.eventId)),
    );
  }

  @Patch('series')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Edit every upcoming occurrence of the series (“edit series”).',
    description:
      'Applied to each occurrence not yet started and not edited on its own, and to dates created later. ' +
      'Not `startsAt` or `timezone`: those are the rule’s.',
  })
  @ApiOkResponse({ type: OrganizerEventResponse })
  async updateSeries(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: EventParamDto,
    @Body() body: UpdateEventDto,
  ): Promise<OrganizerEventResponse> {
    return translateEventError(async () => {
      const row = await this.series.updateSeries(
        { userId: principal.id, entitlement: buildEntitlementContext(request) },
        params.eventId,
        body,
      );
      const [themeProductIds, topicIds, hosts] = await Promise.all([
        this.events.themesOf(row.id),
        this.events.topicIdsOf(row.id),
        this.events.hostsOf(row.id),
      ]);
      return toOrganizerEventResponse(row, { themeProductIds, topicIds, hosts });
    });
  }

  @Post('series/cancel')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Cancel the series (“cancel series”).',
    description:
      'Stops the rule and cancels every upcoming occurrence; one inside `event.cancel_cutoff_minutes` is kept.',
  })
  @ApiOkResponse({ type: SeriesCancelResponse })
  async cancelSeries(
    @CurrentUser() principal: Principal,
    @Param() params: EventParamDto,
    @Body() body: CancelEventDto,
  ): Promise<SeriesCancelResponse> {
    return translateEventError(async () => {
      const result = await this.series.cancelSeries(principal.id, params.eventId, body.reason);
      return { cancelled: [...result.cancelled], kept: [...result.kept] };
    });
  }
}

function toSeriesResponse(view: SeriesView): SeriesResponse {
  return {
    id: view.id,
    rrule: view.rrule,
    timezone: view.timezone,
    status: view.status,
    firstStartsAt: view.firstStartsAt.toISOString(),
    maxOccurrences: view.maxOccurrences,
    materialisedThrough: view.materialisedThrough?.toISOString() ?? null,
    occurrences: view.occurrences.map((occurrence) => ({
      eventId: occurrence.eventId,
      occurrenceStartsAt: occurrence.occurrenceStartsAt.toISOString(),
      startsAt: occurrence.startsAt?.toISOString() ?? null,
      status: occurrence.status,
      detached: occurrence.detached,
    })),
    preview: view.preview.map((instant) => instant.toISOString()),
  };
}

/** The DTO instance's set fields, so the strict schema sees exactly what was sent. */
function stripUndefined(body: RecurrenceRuleDto): Record<string, unknown> {
  return Object.fromEntries(Object.entries(body).filter(([, value]) => value !== undefined));
}
