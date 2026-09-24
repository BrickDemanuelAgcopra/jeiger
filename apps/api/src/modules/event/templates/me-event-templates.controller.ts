/**
 * `/api/v1/me/event-templates` — `EVT-10`'s "Pro templates" (P87b · TASK-087b,
 * feature map §11 row 13 "Create/apply"; ADR-107).
 *
 * ## Why `/me/…` and not `/events/templates`
 *
 * `EventsController` owns `/events` and declares `GET /events/:eventId`. A
 * literal segment beside a parameterised one only wins by declaration order,
 * which this module has already had to arrange twice (`EventDraftsController`,
 * `EventFormRulesController`) and which P82b found two *controllers* silently
 * fighting over. A template is one person's, so it belongs under `/me` — the
 * arrangement P87a made for `/me/ads/promotions`, for the same reason.
 *
 * ## Which routes carry `@Requires`, and why the rest do not
 *
 * | route | gate |
 * |---|---|
 * | `POST /me/event-templates` | `@Requires('event.create.template')` |
 * | `POST /me/event-templates/:id/apply` | the same key, **plus** the produced kind's, in the service |
 * | `PUT`, `DELETE` | no `@Requires()` — waived as `universal` |
 *
 * The capability §29 sells is **authoring** a blueprint and **using** one.
 * Fixing a typo in something you already made is not sold separately, and a plan
 * that could withhold it would leave a lapsed organizer unable to tidy up — the
 * argument this module already makes for editing, cancelling and deleting an
 * event. Reading is a read.
 *
 * The flag comes for free: `event_templates` lists `event.create.template` in
 * its `gates`, so `can()` step 1 asks it on both gated routes. Nothing here
 * calls `FlagsService` — P82b's "ask the flag in the service" rule is for a flag
 * whose `gates` list is *empty* and which therefore has nobody to ask it.
 *
 * ## Somebody else's template does not exist
 *
 * Every refusal to reach one is a **404**, never a 403 — `EventAccess`' posture
 * for events, for the same reason: a 403 tells you the id is real.
 */

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';

import {
  buildEntitlementContext,
  type EntitlementRequest,
} from '../../entitlement/can/entitlement-context.js';
import { Requires } from '../../entitlement/can/requires.decorator.js';
import { CurrentUser, type RequestWithPrincipal } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  ApplyEventTemplateDto,
  CreateEventTemplateDto,
  EventTemplatePageResponse,
  EventTemplateParamDto,
  EventTemplateQueryDto,
  EventTemplateResponse,
  SaveEventTemplateDto,
} from '../dto/event-template.dto.js';
import { OrganizerEventResponse, toOrganizerEventResponse } from '../dto/event-response.dto.js';
import { translateEventError } from '../event-errors.js';
import { EventService } from '../lifecycle/event.service.js';
import { EventTemplateService } from './event-template.service.js';

/** The request shape: principal plus the entitlement context inputs. */
type ActorRequest = RequestWithPrincipal & EntitlementRequest;

/** What a page holds when the caller does not say. */
const DEFAULT_LIMIT = 25;

@ApiTags('events')
@ApiBearerAuth()
@ApiNotFoundResponse({ description: 'No such event template — including somebody else’s.' })
@Controller({ path: 'me/event-templates', version: '1' })
export class MeEventTemplatesController {
  constructor(
    private readonly templates: EventTemplateService,
    private readonly events: EventService,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'Your event templates (EVT-10, feature map §11 “Create/apply”).',
    description:
      'Each one with its current body and version, and how many events made from it still ' +
      'exist. `max` is `event.max_templates`, so the form states the cap the service applies.',
  })
  @ApiOkResponse({ type: EventTemplatePageResponse })
  async list(
    @CurrentUser() principal: Principal,
    @Query() query: EventTemplateQueryDto,
  ): Promise<EventTemplatePageResponse> {
    return translateEventError(async () =>
      this.templates.list(principal.id, {
        limit: query.limit ?? DEFAULT_LIMIT,
        offset: query.offset ?? 0,
      }),
    );
  }

  @Get(':templateId')
  @ApiOperation({
    summary: 'One template and every version of it (feature map §11, “Template versioning”).',
    description:
      'Newest version first. A body an older build wrote that no longer parses is left out ' +
      'rather than sent half-read.',
  })
  @ApiOkResponse({ type: EventTemplateResponse })
  async read(
    @CurrentUser() principal: Principal,
    @Param() params: EventTemplateParamDto,
  ): Promise<EventTemplateResponse> {
    return translateEventError(async () => this.templates.read(principal.id, params.templateId));
  }

  @Post()
  @Requires('event.create.template')
  @ApiOperation({
    summary: 'Save a reusable blueprint (EVT-10, “Pro templates”).',
    description:
      'Gated on `event.create.template`, which the `event_templates` flag also gates. ' +
      '`producesType` is the kind applying it makes — never `template`, which is a capability ' +
      'name rather than a kind of event.',
  })
  @ApiCreatedResponse({ type: EventTemplateResponse })
  async create(
    @CurrentUser() principal: Principal,
    @Body() body: CreateEventTemplateDto,
  ): Promise<EventTemplateResponse> {
    return translateEventError(async () =>
      this.templates.create(principal.id, {
        name: body.name,
        producesType: body.producesType,
        ...(body.content === undefined ? {} : { content: body.content }),
      }),
    );
  }

  @Put(':templateId')
  @ApiOperation({
    summary: 'Save the next version (feature map §11, “Template versioning”).',
    description:
      'A version is never rewritten: this writes the next one and the old body stays readable. ' +
      'No `@Requires()` — see the file header.',
  })
  @ApiOkResponse({ type: EventTemplateResponse })
  async save(
    @CurrentUser() principal: Principal,
    @Param() params: EventTemplateParamDto,
    @Body() body: SaveEventTemplateDto,
  ): Promise<EventTemplateResponse> {
    return translateEventError(async () =>
      this.templates.save(principal.id, params.templateId, {
        ...(body.name === undefined ? {} : { name: body.name }),
        ...(body.content === undefined ? {} : { content: body.content }),
      }),
    );
  }

  @Delete(':templateId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete a template and its versions.',
    description: 'Events already made from it are untouched; they are ordinary events.',
  })
  @ApiNoContentResponse()
  async remove(
    @CurrentUser() principal: Principal,
    @Param() params: EventTemplateParamDto,
  ): Promise<void> {
    await translateEventError(async () => this.templates.delete(principal.id, params.templateId));
  }

  @Post(':templateId/apply')
  @Requires('event.create.template')
  @ApiOperation({
    summary: 'Apply a template: produce a draft event (EVT-10, “applying one produces an event”).',
    description:
      'Gated on `event.create.template`; the kind the blueprint produces is asked a second ' +
      'time in the service, so a template is not a way round the gate on what it makes. Every ' +
      'rule `POST /events` applies is applied again — the venue, the themes, the topics, the ' +
      'group and the text limits — against today’s state, not the day the blueprint was saved.',
  })
  @ApiCreatedResponse({ type: OrganizerEventResponse })
  async apply(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: EventTemplateParamDto,
    @Body() body: ApplyEventTemplateDto,
  ): Promise<OrganizerEventResponse> {
    return translateEventError(async () => {
      const row = await this.templates.apply(
        { userId: principal.id, entitlement: buildEntitlementContext(request) },
        params.templateId,
        {
          ...(body.startsAt === undefined ? {} : { startsAt: body.startsAt }),
          ...(body.groupId === undefined ? {} : { groupId: body.groupId }),
        },
      );
      const [themeProductIds, topicIds, hosts] = await Promise.all([
        this.events.themesOf(row.id),
        this.events.topicIdsOf(row.id),
        this.events.hostsOf(row.id),
      ]);
      return toOrganizerEventResponse(row, { themeProductIds, topicIds, hosts }, {});
    });
  }
}
