/**
 * The RSVP routes (`RSVP-1`; feature map §14 rows 1 and 3).
 *
 * | Route | Gate |
 * |---|---|
 * | `GET /events/:eventId/rsvp-settings` | `@Public()`; the event's own visibility |
 * | `PUT /events/:eventId/rsvp-settings` | `@Requires('attendees.max')` — the limit bounds capacity; `registration.forms` asked in the service |
 * | `GET/PUT/DELETE /events/:eventId/rsvp` | none — waived `universal` |
 * | `POST /events/:eventId/rsvp/qr` | none — waived `universal` (P86a, `RSVP-3`) |
 * | `GET /events/:eventId/attendees`, `…/insights` | the viewer's detail: role, then `attendee_list.full` as a peek |
 * | `GET /events/:eventId/attendees/answers/export` | P100d: the event roles `rsvp.answers_export` names (editor by default) |
 * | `POST/PATCH/DELETE /events/:eventId/attendees…` | none — waived `universal`; editors only (404 otherwise) |
 *
 * ## Why RSVPing and managing the list carry no `@Requires()`
 *
 * Feature map §29 sells no tier of "may say Yes to an event": what a plan sells
 * is the list's *size* (`attendees.max`, applied where the organizer sets
 * capacity), the *full* view of it (`attendee_list.full`) and forms
 * (`registration.forms`). Saying Yes, Maybe or cancelling is the person acting
 * on their own attendance — the `GroupMembersController.join` arrangement — and
 * adding, removing or changing a guest count is managing a list the organizer
 * already opened, the `EventParticipantsController` arrangement: a lapsed plan
 * must not leave an organizer unable to take somebody off. Each is still bounded
 * — by the event's visibility or `EVENT_RSVPS.roleOf`, the window, capacity under
 * a lock and the guest limits — and listed in `requires-sweep.e2e.test.ts`.
 */

import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Req,
  StreamableFile,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiTags,
} from '@nestjs/swagger';
import { RsvpSettingsWriteSchema, RsvpWriteSchema, type Decision } from '@jeiger/contracts';
import type { z } from 'zod';

import { Public } from '../../common/decorators/public.decorator.js';
import { buildFlagContext, type FlagRequestContext } from '../flags/flag-context.js';
import {
  buildEntitlementContext,
  type EntitlementRequest,
} from '../entitlement/can/entitlement-context.js';
import { Entitlement } from '../entitlement/can/entitlement.decorator.js';
import { Requires } from '../entitlement/can/requires.decorator.js';
import { CurrentUser, type RequestWithPrincipal } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { AttendeeInsightsService } from './attendees/attendee-insights.service.js';
import { AttendeeListService } from './attendees/attendee-list.service.js';
import {
  AddAttendeeDto,
  AttendeeGuestsDto,
  AttendeeInsightsResponse,
  AttendeeListResponse,
  AttendeeParamDto,
  RegistrationFormRulesResponse,
  RsvpDto,
  RsvpEventParamDto,
  RsvpResponseBody,
  RsvpSettingsDto,
  RsvpSettingsResponse,
} from './dto/rsvp.dto.js';
import { AttendanceService } from './attendance/attendance.service.js';
import { AnswersExportService } from './forms/answers-export.service.js';
import { AttendeeQrResponse } from './dto/waitlist.dto.js';
import { RsvpService } from './responding/rsvp.service.js';
import { translateRsvpError } from './rsvp-errors.js';
import type { RsvpActor } from './rsvp.types.js';
import { RsvpSettingsService } from './settings/rsvp-settings.service.js';

export type ActorRequest = RequestWithPrincipal & EntitlementRequest & FlagRequestContext;

/**
 * Who is asking, as the pipeline's three steps are told it.
 *
 * `flags` joined `entitlement` at P86a: the `event_waitlist` and `qr_checkin`
 * flags gate no feature key, so the `@Requires` guard never asks them and the
 * services do — which means they need the request's own flag dimensions, built
 * by the server exactly as the entitlement context is (the P82b rule).
 */
export function actorOf(principal: Principal, request: ActorRequest): RsvpActor {
  return {
    userId: principal.id,
    entitlement: buildEntitlementContext(request),
    flags: buildFlagContext(request),
  };
}

/** Parse a body against its contract, as a 400 with field errors. */
export function parse<TSchema extends z.ZodType>(schema: TSchema, body: unknown): z.infer<TSchema> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new BadRequestException({
      message: 'That request is not well formed.',
      reason: 'invalid',
      fieldErrors: parsed.error.issues.map((issue) => ({
        field: issue.path.join('.'),
        message: issue.message,
      })),
    });
  }
  return parsed.data;
}

@ApiTags('rsvps')
@Controller({ path: 'events/:eventId/rsvp-settings', version: '1' })
export class RsvpSettingsController {
  constructor(private readonly settings: RsvpSettingsService) {}

  @Get()
  @Public()
  @ApiOperation({
    summary: 'Whether and how an event takes RSVPs: capacity, window, guest limit, questions.',
  })
  @ApiOkResponse({ type: RsvpSettingsResponse })
  @ApiNotFoundResponse({ description: 'No such event, not visible, or RSVPs never opened.' })
  async read(
    @Req() request: ActorRequest,
    @Param() params: RsvpEventParamDto,
  ): Promise<RsvpSettingsResponse> {
    // The viewer's country: a sensitive question their region refuses is not asked of them.
    const country = buildEntitlementContext(request).country;
    return translateRsvpError(async () =>
      this.settings.view(request.user?.id ?? null, params.eventId, country),
    );
  }

  /*
   * P100j. A literal under the settings path; `@Get()` above takes no
   * parameter, so nothing shadows it.
   */
  @Get('form-rules')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'The registration form builder’s rules for this organizer (feature map §27 row 3).',
    description:
      'Editors only. The `registration_form_builder` flag, the enabled field types, the ' +
      'question limits and the sensitive categories with the caller’s region folded in — ' +
      'what `PUT` would hold their form to — and whether their role may export the answers.',
  })
  @ApiOkResponse({ type: RegistrationFormRulesResponse })
  @ApiNotFoundResponse({ description: 'No such event, or the caller does not edit it.' })
  async formRules(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: RsvpEventParamDto,
  ): Promise<RegistrationFormRulesResponse> {
    return translateRsvpError(async () =>
      this.settings.formRulesFor(actorOf(principal, request), params.eventId),
    );
  }

  @Put()
  @ApiBearerAuth()
  @Requires('attendees.max')
  @ApiOperation({
    summary: 'Open RSVPs on an event, or change their limits (feature map §14 "Set limits").',
    description:
      '`attendees.max` is an organizer-audience limit: the resolved ceiling bounds `capacity`. ' +
      'More than one optional free-text question is a registration form and needs ' +
      '`registration.forms`. Lowering capacity below the current headcount is a 409.',
  })
  @ApiOkResponse({ type: RsvpSettingsResponse })
  @ApiConflictResponse({ description: 'A kind that takes no RSVPs, or capacity below headcount.' })
  async set(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Entitlement() decision: Decision,
    @Param() params: RsvpEventParamDto,
    @Body() body: RsvpSettingsDto,
  ): Promise<RsvpSettingsResponse> {
    const write = parse(RsvpSettingsWriteSchema, body);
    // An allow — the guard refused otherwise — so this is the plan's ceiling, or null.
    const limit = decision.allowed ? (decision.entitlement?.limit ?? null) : null;
    return translateRsvpError(async () =>
      this.settings.set(actorOf(principal, request), params.eventId, write, limit),
    );
  }
}

@ApiTags('rsvps')
@ApiBearerAuth()
@Controller({ path: 'events/:eventId/rsvp', version: '1' })
export class RsvpController {
  constructor(
    private readonly rsvps: RsvpService,
    private readonly attendance: AttendanceService,
  ) {}

  /*
   * P86a · `RSVP-3`. The attendee's own code lives beside the RSVP it belongs
   * to rather than on a controller prefixed `events/:eventId`, which would be a
   * prefix wide enough to shadow somebody else's route (P82b).
   */
  @Post('qr')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Your attendee code for this event (RSVP-3).',
    description:
      'A POST because it **mints**: the code is shown once and every later ask replaces it, which ' +
      'is what makes a forwarded screenshot stop working. Only its SHA-256 is stored.',
  })
  @ApiOkResponse({ type: AttendeeQrResponse })
  @ApiConflictResponse({ description: 'Check-in is switched off, or you have no RSVP here.' })
  async qr(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: RsvpEventParamDto,
  ): Promise<AttendeeQrResponse> {
    return translateRsvpError(async () =>
      this.attendance.mintQr(actorOf(principal, request), params.eventId),
    );
  }

  @Get()
  @ApiOperation({ summary: 'Your own RSVP on this event.' })
  @ApiOkResponse({ type: RsvpResponseBody })
  async mine(
    @CurrentUser() principal: Principal,
    @Param() params: RsvpEventParamDto,
  ): Promise<RsvpResponseBody> {
    return translateRsvpError(async () => this.rsvps.mine(principal.id, params.eventId));
  }

  @Put()
  @ApiOperation({
    summary: 'RSVP Yes or Maybe, with guests and answers (RSVP-1).',
    description:
      'Refused before the window opens and from the deadline on (409), beyond the guest limit ' +
      '(400) and when a Yes would exceed capacity (409 `capacity_reached`). Maybe takes no place.',
  })
  @ApiOkResponse({ type: RsvpResponseBody })
  async respond(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: RsvpEventParamDto,
    @Body() body: RsvpDto,
  ): Promise<RsvpResponseBody> {
    const write = parse(RsvpWriteSchema, body);
    return translateRsvpError(async () =>
      this.rsvps.respond(actorOf(principal, request), params.eventId, write),
    );
  }

  @Delete()
  @ApiOperation({ summary: 'Cancel your RSVP. Allowed until the event starts.' })
  @ApiOkResponse({ type: RsvpResponseBody })
  async cancel(
    @CurrentUser() principal: Principal,
    @Param() params: RsvpEventParamDto,
  ): Promise<RsvpResponseBody> {
    return translateRsvpError(async () => this.rsvps.cancel(principal.id, params.eventId));
  }
}

@ApiTags('rsvps')
@ApiBearerAuth()
@Controller({ path: 'events/:eventId/attendees', version: '1' })
export class AttendeesController {
  constructor(
    private readonly rsvps: RsvpService,
    private readonly lists: AttendeeListService,
    private readonly insightsService: AttendeeInsightsService,
    private readonly answers: AnswersExportService,
  ) {}

  /*
   * P100d · `NET-1`. Declared before `:userId`, though no GET takes that
   * parameter: the literal stays first if one ever does (P54's rule).
   */
  @Get('answers/export')
  @Header('Cache-Control', 'no-store, private')
  @ApiProduces('text/csv')
  @ApiOperation({
    summary: 'The registration answers as a CSV — feature map §27 “export/consent permissions”.',
    description:
      'One row per Going or Maybe RSVP, one column per question. Only the event roles ' +
      '`rsvp.answers_export` names may download it (the editor by default); a sensitive ' +
      'question’s column is left off unless the policy includes it. No other export carries ' +
      'an answer. Cells are made inert for a spreadsheet; the download is audited.',
  })
  @ApiOkResponse({ description: 'A `text/csv` attachment.' })
  @ApiForbiddenResponse({ description: '`export_not_permitted` — a role the policy leaves out.' })
  @ApiNotFoundResponse({ description: 'No such event, no role on it, or RSVPs never opened.' })
  async exportAnswers(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: RsvpEventParamDto,
  ): Promise<StreamableFile> {
    const file = await translateRsvpError(async () =>
      this.answers.export(actorOf(principal, request), params.eventId),
    );
    const bytes = Buffer.from(file.csv, 'utf8');
    return new StreamableFile(bytes, {
      type: 'text/csv; charset=utf-8',
      disposition: `attachment; filename="${file.filename}"`,
      length: bytes.length,
    });
  }

  @Get()
  @ApiOperation({
    summary:
      '"Who will be there" — full for organizers and `attendee_list.full`, limited otherwise.',
  })
  @ApiOkResponse({ type: AttendeeListResponse })
  async list(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: RsvpEventParamDto,
  ): Promise<AttendeeListResponse> {
    return translateRsvpError(async () =>
      this.lists.list(actorOf(principal, request), params.eventId),
    );
  }

  @Get('insights')
  @ApiOperation({
    summary:
      'First-timers, shared interests, age and gender — aggregated, never below `rsvp.insights_min_cohort`.',
  })
  @ApiOkResponse({ type: AttendeeInsightsResponse })
  async insights(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: RsvpEventParamDto,
  ): Promise<AttendeeInsightsResponse> {
    return translateRsvpError(async () =>
      this.insightsService.insights(actorOf(principal, request), params.eventId),
    );
  }

  @Post()
  // 200, not 201: adding somebody already on the list changes their row rather than creating one.
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Add an attendee as a Yes (organizers). Guest limits always apply; capacity unless overridden.',
    description:
      '`override: true` adds them past capacity — feature map §14’s organizer override (PRD §12 q262). ' +
      'It is recorded in the `admin_audit` row, because it is a decision somebody made rather than a rule.',
  })
  @ApiOkResponse({ type: RsvpResponseBody })
  async add(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: RsvpEventParamDto,
    @Body() body: AddAttendeeDto,
  ): Promise<RsvpResponseBody> {
    return translateRsvpError(async () =>
      this.rsvps.add(actorOf(principal, request), params.eventId, {
        userId: body.userId,
        guests: body.guests ?? 0,
        override: body.override ?? false,
      }),
    );
  }

  @Patch(':userId')
  @ApiOperation({ summary: 'Change how many guests an attendee brings (organizers).' })
  @ApiOkResponse({ type: RsvpResponseBody })
  async updateGuests(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: AttendeeParamDto,
    @Body() body: AttendeeGuestsDto,
  ): Promise<RsvpResponseBody> {
    return translateRsvpError(async () =>
      this.rsvps.setGuests(actorOf(principal, request), params.eventId, params.userId, body.guests),
    );
  }

  @Delete(':userId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Take an attendee off the list (organizers).' })
  @ApiNoContentResponse()
  async remove(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: AttendeeParamDto,
  ): Promise<void> {
    await translateRsvpError(async () =>
      this.rsvps.remove(actorOf(principal, request), params.eventId, params.userId),
    );
  }
}
