/**
 * `/api/v1/events` — the event aggregate as HTTP (`EVT-1`, `EVT-2`, `EVT-3`,
 * `EVT-5`).
 *
 * ## Which routes carry `@Requires`, and why the rest do not
 *
 * | route | gate |
 * |---|---|
 * | `POST /events` | `@Requires({ anyOf, select })` → `event.create.<type>` from the body |
 * | `POST /events/:id/copy` | the same selector, on the copy's `type` |
 * | `POST /events/:id/publish` | `@Requires('events.per_month')` — the quota is spent on publish |
 * | `POST /events/ai-generate` | `@Requires('event.ai_generate')` |
 * | edit, cancel, archive, restore, delete | no `@Requires()` — waived as `universal` |
 *
 * The capability a plan sells is **making** an event and **publishing** one.
 * Changing, cancelling, archiving or deleting what you already made is not sold
 * separately, and a plan that could withhold it would leave a lapsed organizer
 * unable to cancel the event they can no longer afford — the argument
 * `EventDraftsController` makes for deleting a draft. Those routes are still
 * authorised: `EventAccess.loadEditable` lets through the organizer, or a group
 * organizer holding `permission.event.edit`, and answers everyone else a 404.
 *
 * The **format and price** of an event are gated too, in the service, because a
 * route gates one key (`EventCapabilities`).
 *
 * ## Reading is public, and the viewer decides the view
 *
 * `GET /events/:eventId` is `@Public()`. `EventAccess.canView` decides whether
 * the event exists for this viewer at all; somebody who may change it gets the
 * organizer view, which adds the stored online fields and the negotiation state.
 * Everybody's view carries `online` as `EventOnlineAccess` decides it for them —
 * the link only once they may have it (P49, `EVT-8`) — and, signed in, `saved`.
 *
 * ## P49: publishing a series
 *
 * Publishing the first occurrence of a repeating event publishes the series:
 * `EventSeriesService.afterPublish` creates the dates within the horizon once the
 * publish has committed. Editing or cancelling *one* occurrence is these routes;
 * the series-wide versions are `EventSeriesController`'s.
 */

import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  EVENT_CREATE_FEATURE_KEYS,
  EVENT_HOST_ROLES,
  featureKeyForEventType,
  isFeatureKey,
  type EventType,
  type FeatureKey,
} from '@jeiger/contracts';

import { Public } from '../../common/decorators/public.decorator.js';
import {
  buildEntitlementContext,
  type EntitlementRequest,
} from '../entitlement/can/entitlement-context.js';
import { Requires } from '../entitlement/can/requires.decorator.js';
import type { SelectableRequest } from '../entitlement/can/requires.guard.js';
import { CurrentUser, type RequestWithPrincipal } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { EventAccess } from './access/event-access.service.js';
import { EVENT_AI_DRAFTER, type EventAiDrafter } from './ai/event-ai-drafter.js';
import { EventPlannerService } from './ai/event-planner.service.js';
import { AiThrottle } from '../../security/throttle-buckets.js';
import {
  AiDraftEventDto,
  AiPlanEventDto,
  CancelEventDto,
  CopyEventDto,
  CreateEventDto,
  EventParamDto,
  PublishEventDto,
  UpdateEventDto,
} from './dto/event.dto.js';
import {
  AiEventDraftResponse,
  AiEventPlanResponse,
  EventResponse,
  OrganizerEventResponse,
  toEventResponse,
  toOrganizerEventResponse,
} from './dto/event-response.dto.js';
import type { EventRow } from './entities/event.entity.js';
import { translateEventError } from './event-errors.js';
import { EventService, type EventActor } from './lifecycle/event.service.js';
import { Inject } from '@nestjs/common';
import { EventOnlineAccess } from './online/event-online-access.service.js';
import { EventSeriesService } from './recurrence/event-series.service.js';
import { EventContentSummaries } from './content/event-content-summary.service.js';
import { SavedEvents } from './saved/saved-events.service.js';
import {
  MeetupAddressGateRegistry,
  type AddressViewer,
} from './access/meetup-address-gate.registry.js';

/**
 * `event.create.<type>`, chosen from the body.
 *
 * A body that names no known kind falls through to the first key rather than
 * throwing: the global `ValidationPipe` runs before the guard only for the
 * handler's parameters, and an unknown `type` is then a 400 from the DTO. The
 * guard must still pick *some* catalogued key, and refusing on the ordinary
 * event's key is the harmless choice.
 */
export const EVENT_CREATE_GATE = {
  anyOf: EVENT_CREATE_FEATURE_KEYS,
  select: (request: SelectableRequest): FeatureKey => {
    const type = (request.body as { type?: unknown } | undefined)?.type;
    if (typeof type === 'string') {
      try {
        const key = featureKeyForEventType(type as EventType);
        if (isFeatureKey(key)) return key;
      } catch {
        // Not a kind; see above.
      }
    }
    return featureKeyForEventType('standard');
  },
} as const;

/** The request shape the controller reads: principal plus the entitlement context inputs. */
type ActorRequest = RequestWithPrincipal & EntitlementRequest;

@ApiTags('events')
@Controller({ path: 'events', version: '1' })
export class EventsController {
  constructor(
    private readonly events: EventService,
    private readonly access: EventAccess,
    @Inject(EVENT_AI_DRAFTER) private readonly drafter: EventAiDrafter,
    private readonly planner: EventPlannerService,
    private readonly online: EventOnlineAccess,
    private readonly saved: SavedEvents,
    private readonly series: EventSeriesService,
    private readonly content: EventContentSummaries,
    // TASK-173 · q1276: whether a Meetup viewer may see the street address.
    private readonly addressGate: MeetupAddressGateRegistry,
  ) {}

  @Post()
  @ApiBearerAuth()
  @Requires(EVENT_CREATE_GATE)
  @ApiOperation({
    summary: 'Create an event, as a draft (EVT-1, EVT-2, EVT-3).',
    description:
      'Gated on `event.create.<type>`. An online, hybrid or paid event also needs `event.online`, ' +
      '`event.hybrid` or `event.ticketing`. Pass `draftId` to convert a product-card draft.',
  })
  @ApiCreatedResponse({ type: OrganizerEventResponse })
  async create(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Body() body: CreateEventDto,
  ): Promise<OrganizerEventResponse> {
    return translateEventError(async () =>
      this.organizerView(await this.events.create(actorOf(principal, request), body)),
    );
  }

  @Post('ai-generate')
  @ApiBearerAuth()
  @AiThrottle()
  @Requires('event.ai_generate')
  @ApiOperation({
    summary: 'Draft an event from a prompt (EVT-3, "AI generation").',
    description:
      'Spends one of this month’s `event.ai_generate`. Every failure — AI off, no registered ' +
      'prompt, refused, too slow, an unusable answer — is a 503 and hands the generation back.',
  })
  @ApiCreatedResponse({ type: AiEventDraftResponse })
  @ApiResponse({
    status: 503,
    description: 'reason `ai_unavailable`. The quota is released; nothing was saved.',
  })
  async aiGenerate(
    @CurrentUser() principal: Principal,
    @Body() body: AiDraftEventDto,
  ): Promise<AiEventDraftResponse> {
    return translateEventError(async () =>
      this.drafter.draft({ prompt: body.prompt, userId: principal.id }),
    );
  }

  /**
   * Feature map §33's AI event planner.
   *
   * A literal last segment beside `publish`, `copy` and the rest, so it
   * shadows nothing and nothing shadows it — `route-shadowing.e2e.test.ts`
   * holds the router to that. It gates on `event.ai_generate` rather than on a
   * key of its own: §29's matrix sells "AI events" and a key it does not sell
   * would refuse every account at `can()`'s `plan` step (q543).
   */
  @Post(':eventId/ai-plan')
  @ApiBearerAuth()
  @AiThrottle()
  @Requires('event.ai_generate')
  @ApiOperation({
    summary: 'Suggest a venue, Theme products and a cost split (AI-1).',
    description:
      'Suggestions only — nothing is saved. Spends one of this month’s `event.ai_generate`, ' +
      'handed back on the 503. Behind the `ai_event_planner` flag, which ships off.',
  })
  @ApiCreatedResponse({ type: AiEventPlanResponse })
  @ApiResponse({
    status: 503,
    description: 'reason `ai_unavailable`: off, unflagged, no prompt, too slow or unusable.',
  })
  async aiPlan(
    @CurrentUser() principal: Principal,
    @Param() params: EventParamDto,
    @Body() body: AiPlanEventDto,
  ): Promise<AiEventPlanResponse> {
    return translateEventError(async () =>
      this.planner.plan(principal.id, params.eventId, body.prompt ?? ''),
    );
  }

  @Get(':eventId')
  @Public()
  @ApiOperation({ summary: 'One event, as this viewer may see it.' })
  @ApiOkResponse({ type: EventResponse })
  @ApiNotFoundResponse({ description: 'No such event, or not one this viewer may see.' })
  async read(
    @Req() request: RequestWithPrincipal,
    @Param() params: EventParamDto,
    // TASK-173 · q1276: a Meetup visitor's guest pass, for the address.
    @Headers('x-jeiger-guest-pass') guestPass?: string,
  ): Promise<EventResponse> {
    return translateEventError(async () => {
      const viewerId = request.user?.id ?? null;
      // TASK-258b: a guest pass opens a private event to a guest on its list.
      const row = await this.access.loadVisible(viewerId, params.eventId, guestPass ?? null);
      const [online, saved, content] = await Promise.all([
        this.online.accessFor(viewerId, row),
        viewerId === null ? undefined : this.saved.isSaved(viewerId, row.id),
        this.content.summaryFor(request.user ?? null, row),
      ]);
      const extras = { online, ...(saved === undefined ? {} : { saved }), ...content };
      if (viewerId !== null && (await this.access.canEdit(viewerId, row)))
        return this.organizerView(row, extras);
      const response = toEventResponse(row, await this.parts(row), extras);
      if (row.type !== 'meetup') return response;
      // TASK-173 · q1276: a Meetup's street address is for those who answered.
      const viewer: AddressViewer =
        viewerId !== null
          ? { kind: 'user', userId: viewerId }
          : typeof guestPass === 'string' && guestPass.length > 0
            ? { kind: 'pass', pass: guestPass }
            : null;
      if (await this.addressGate.allows(row.id, viewer)) return response;
      return { ...response, address: null, directions: null };
    });
  }

  @Patch(':eventId')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Edit an event.',
    description:
      'Not the kind, the group or the status. A published event may not be edited into incompleteness.',
  })
  @ApiOkResponse({ type: OrganizerEventResponse })
  async update(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: EventParamDto,
    @Body() body: UpdateEventDto,
  ): Promise<OrganizerEventResponse> {
    return translateEventError(async () =>
      this.organizerView(
        await this.events.update(actorOf(principal, request), params.eventId, body),
      ),
    );
  }

  @Post(':eventId/publish')
  // 200 as documented (`@ApiOkResponse`, the OpenAPI surface); without it Nest
  // answered 201 to the POST, and the business venue spec held it to the
  // document (TASK-108g). The admin twin has always said 200.
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @Requires('events.per_month')
  @ApiOperation({
    summary: 'Publish a draft (feature map §11, “publish announcement”).',
    description:
      'Spends one of this month’s `events.per_month`. Needs a title, start, duration and time zone. ' +
      '`announce: true` tells a group event’s members.',
  })
  @ApiOkResponse({ type: OrganizerEventResponse })
  async publish(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: EventParamDto,
    @Body() body: PublishEventDto,
  ): Promise<OrganizerEventResponse> {
    return translateEventError(async () => {
      const published = await this.events.publish(
        actorOf(principal, request),
        params.eventId,
        body.announce ?? false,
      );
      // P49: a repeating event's first publish starts its series. Never fails the publish.
      await this.series.afterPublish(published);
      return this.organizerView(published);
    });
  }

  @Post(':eventId/cancel')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Cancel a published event, with a reason attendees read.' })
  @ApiOkResponse({ type: OrganizerEventResponse })
  async cancel(
    @CurrentUser() principal: Principal,
    @Param() params: EventParamDto,
    @Body() body: CancelEventDto,
  ): Promise<OrganizerEventResponse> {
    return translateEventError(async () =>
      this.organizerView(await this.events.cancel(principal.id, params.eventId, body.reason)),
    );
  }

  @Post(':eventId/archive')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Archive a cancelled event, or a published one that has ended.' })
  @ApiOkResponse({ type: OrganizerEventResponse })
  async archive(
    @CurrentUser() principal: Principal,
    @Param() params: EventParamDto,
  ): Promise<OrganizerEventResponse> {
    return translateEventError(async () =>
      this.organizerView(await this.events.archive(principal.id, params.eventId)),
    );
  }

  @Post(':eventId/restore')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Return an archived event to the status it was archived from.' })
  @ApiOkResponse({ type: OrganizerEventResponse })
  async restore(
    @CurrentUser() principal: Principal,
    @Param() params: EventParamDto,
  ): Promise<OrganizerEventResponse> {
    return translateEventError(async () =>
      this.organizerView(await this.events.restore(principal.id, params.eventId)),
    );
  }

  @Delete(':eventId')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a draft (PDD §8.1). A published event is cancelled instead.' })
  @ApiNoContentResponse()
  async remove(@CurrentUser() principal: Principal, @Param() params: EventParamDto): Promise<void> {
    await translateEventError(async () => this.events.delete(principal.id, params.eventId));
  }

  @Post(':eventId/copy')
  @ApiBearerAuth()
  @Requires(EVENT_CREATE_GATE)
  @ApiOperation({
    summary: 'Copy an event into a new draft (feature map §11, “copy”).',
    description:
      'Kind, format, place, themes and hosts are copied; participants and the date are not.',
  })
  @ApiCreatedResponse({ type: OrganizerEventResponse })
  async copy(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: EventParamDto,
    @Body() body: CopyEventDto,
  ): Promise<OrganizerEventResponse> {
    return translateEventError(async () =>
      this.organizerView(
        await this.events.copy(actorOf(principal, request), params.eventId, body.type),
      ),
    );
  }

  private async parts(row: EventRow): Promise<{
    themeProductIds: string[];
    topicIds: string[];
    hosts: Awaited<ReturnType<EventService['hostsOf']>>;
  }> {
    const [themeProductIds, topicIds, hosts] = await Promise.all([
      this.events.themesOf(row.id),
      this.events.topicIdsOf(row.id),
      this.events.hostsOf(row.id),
    ]);
    return { themeProductIds, topicIds, hosts };
  }

  private async organizerView(
    row: EventRow,
    extras: Parameters<typeof toOrganizerEventResponse>[2] = {},
  ): Promise<OrganizerEventResponse> {
    return toOrganizerEventResponse(row, await this.parts(row), extras);
  }
}

/** The acting account and the entitlement context the service's secondary gates need. */
function actorOf(principal: Principal, request: ActorRequest): EventActor {
  return { userId: principal.id, entitlement: buildEntitlementContext(request) };
}

/** Re-exported for the tests that assert the role list the DTO offers. */
export { EVENT_HOST_ROLES };
