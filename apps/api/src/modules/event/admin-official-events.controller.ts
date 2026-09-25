/**
 * `/api/v1/admin/community/events` — the staff console for official community
 * events: feature map §19's Super Admin "Staff permissions, events CMS" (P88c ·
 * `SOC-4`; ADR-114).
 *
 * ## Why a second door, when `POST /events` already makes events
 *
 * The consumer routes gate `event.create.<kind>` and `events.per_month` with
 * `@Requires`, and `@Requires` resolves the **caller's** plan. For an official
 * event the caller is a Community Manager, so their personal subscription would
 * decide whether the platform may hold an event, and each one would spend their
 * monthly allowance. So an official event is created and published **here and
 * only here** — `EventService` refuses the kind through any other door — and
 * the capability it needs is asked at `can()`'s flag step alone, for the
 * event's own country (`OfficialEventRules`, rule 2).
 *
 * Everything after the first publish — the edit, cancel, archive, restore and
 * delete here — is also reachable through the event's ordinary routes, which
 * admit any holder of `permission.community.manage` (`EventAccess.canEdit`),
 * because the RSVP consoles, the door and the broadcasts all ask that one
 * answer. These routes exist so the console needs no second client.
 *
 * ## Gates
 *
 * `@AdminOnly()` and `@RequiresPermission('permission.community.manage')` on
 * every mutation; `GET rules` asks `permission.community.read`, the read half
 * the Read-only Auditor holds by derivation (q220). Reading the events
 * themselves is P55's `GET /admin/events?type=community` — a second list
 * route would be a second place for a column to be forgotten. Every mutation
 * writes `admin_audit` inside its own transaction, through `EventService`.
 *
 * ## Route order
 *
 * `GET rules` is the only `GET`, and no other controller registers
 * `admin/community/events/*` (`test/route-shadowing.e2e.test.ts`).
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
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  EVENT_ATTRIBUTE_FEATURE_KEYS,
  type AdminOfficialEventRules,
  type EventFormat,
} from '@jeiger/contracts';

import { ConfigStore } from '../config/config-store.service.js';
import { AdminOnly, RequiresPermission } from '../config/rbac/roles.guard.js';
import {
  buildEntitlementContext,
  type EntitlementRequest,
} from '../entitlement/can/entitlement-context.js';
import { FlagsService } from '../flags/flags.service.js';
import { CurrentUser, type RequestWithPrincipal } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { OrganizerEventResponse, toOrganizerEventResponse } from './dto/event-response.dto.js';
import { CancelEventDto, EventParamDto, PublishEventDto } from './dto/event.dto.js';
import {
  AdminOfficialEventRulesResponse,
  CreateOfficialEventDto,
  UpdateOfficialEventDto,
} from './dto/official-event.dto.js';
import type { EventRow } from './entities/event.entity.js';
import { translateEventError } from './event-errors.js';
import { formRules } from './form-rules.controller.js';
import { EventService, type EventActor } from './lifecycle/event.service.js';
import {
  COMMUNITY_MANAGE_PERMISSION,
  OFFICIAL_EVENT_TYPE,
} from './official/official-event-rules.js';

/** P55's non-mutating half of the community console's grant. */
const READ = 'permission.community.read';

type ActorRequest = RequestWithPrincipal & EntitlementRequest;

@ApiTags('admin')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/community/events', version: '1' })
export class AdminOfficialEventsController {
  constructor(
    private readonly events: EventService,
    private readonly flags: FlagsService,
    private readonly config: ConfigStore,
  ) {}

  @Get('rules')
  @RequiresPermission(READ)
  @ApiOperation({
    summary: 'What the console may make an official event (SOC-4).',
    description:
      'The `community_events` switch and the format switches, resolved globally; the fixed ' +
      'refusals (free, no venue booking, no group); and the editor’s limits.',
  })
  @ApiOkResponse({ type: AdminOfficialEventRulesResponse })
  async rules(): Promise<AdminOfficialEventRules> {
    const [flagOn, online, hybrid, limits] = await Promise.all([
      this.flags.allowsFeature('event.create.community', {}),
      this.flags.allowsFeature(EVENT_ATTRIBUTE_FEATURE_KEYS.online, {}),
      this.flags.allowsFeature(EVENT_ATTRIBUTE_FEATURE_KEYS.hybrid, {}),
      formRules(this.config),
    ]);
    const formats: EventFormat[] = ['in_person'];
    if (online) formats.push('online');
    if (hybrid) formats.push('hybrid');
    return {
      featureKey: 'event.create.community',
      flagKey: 'community_events',
      flagOn,
      permission: COMMUNITY_MANAGE_PERMISSION,
      formats,
      paid: false,
      venueBooking: false,
      standalone: true,
      limits,
    };
  }

  @Post()
  @RequiresPermission(COMMUNITY_MANAGE_PERMISSION)
  @ApiOperation({
    summary: 'Create an official community event, as a draft (SOC-4).',
    description:
      'Refused 403 `capability` (reason `flag`) while `community_events` is off for the ' +
      'event’s country. Free, standalone and venue-less: those fields are not accepted.',
  })
  @ApiCreatedResponse({ type: OrganizerEventResponse })
  async create(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Body() body: CreateOfficialEventDto,
  ): Promise<OrganizerEventResponse> {
    return translateEventError(async () =>
      this.view(
        await this.events.create(staffOf(principal, request), {
          ...body,
          type: OFFICIAL_EVENT_TYPE,
        }),
      ),
    );
  }

  @Patch(':eventId')
  @RequiresPermission(COMMUNITY_MANAGE_PERMISSION)
  @ApiOperation({ summary: 'Edit an official event. Not its kind, price, venue or group.' })
  @ApiOkResponse({ type: OrganizerEventResponse })
  async update(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: EventParamDto,
    @Body() body: UpdateOfficialEventDto,
  ): Promise<OrganizerEventResponse> {
    return translateEventError(async () =>
      this.view(await this.events.update(staffOf(principal, request), params.eventId, body)),
    );
  }

  @Post(':eventId/publish')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(COMMUNITY_MANAGE_PERMISSION)
  @ApiOperation({
    summary: 'Publish an official event.',
    description:
      'Spends nobody’s `events.per_month`. Refused while `community_events` is off for the ' +
      'event’s country; a standalone event has no members to announce it to.',
  })
  @ApiOkResponse({ type: OrganizerEventResponse })
  async publish(
    @CurrentUser() principal: Principal,
    @Req() request: ActorRequest,
    @Param() params: EventParamDto,
    @Body() body: PublishEventDto,
  ): Promise<OrganizerEventResponse> {
    return translateEventError(async () =>
      this.view(
        await this.events.publish(
          staffOf(principal, request),
          params.eventId,
          body.announce ?? false,
        ),
      ),
    );
  }

  @Post(':eventId/cancel')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(COMMUNITY_MANAGE_PERMISSION)
  @ApiOperation({ summary: 'Cancel an official event, with a reason attendees read.' })
  @ApiOkResponse({ type: OrganizerEventResponse })
  async cancel(
    @CurrentUser() principal: Principal,
    @Param() params: EventParamDto,
    @Body() body: CancelEventDto,
  ): Promise<OrganizerEventResponse> {
    return translateEventError(async () =>
      this.view(await this.events.cancel(principal.id, params.eventId, body.reason)),
    );
  }

  @Post(':eventId/archive')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(COMMUNITY_MANAGE_PERMISSION)
  @ApiOperation({ summary: 'Archive a cancelled official event, or one that has ended.' })
  @ApiOkResponse({ type: OrganizerEventResponse })
  async archive(
    @CurrentUser() principal: Principal,
    @Param() params: EventParamDto,
  ): Promise<OrganizerEventResponse> {
    return translateEventError(async () =>
      this.view(await this.events.archive(principal.id, params.eventId)),
    );
  }

  @Post(':eventId/restore')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(COMMUNITY_MANAGE_PERMISSION)
  @ApiOperation({
    summary: 'Return an archived official event to the status it was archived from.',
  })
  @ApiOkResponse({ type: OrganizerEventResponse })
  async restore(
    @CurrentUser() principal: Principal,
    @Param() params: EventParamDto,
  ): Promise<OrganizerEventResponse> {
    return translateEventError(async () =>
      this.view(await this.events.restore(principal.id, params.eventId)),
    );
  }

  @Delete(':eventId')
  @RequiresPermission(COMMUNITY_MANAGE_PERMISSION)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete an official event’s draft. A published one is cancelled.' })
  @ApiNoContentResponse()
  async remove(@CurrentUser() principal: Principal, @Param() params: EventParamDto): Promise<void> {
    await translateEventError(async () => this.events.delete(principal.id, params.eventId));
  }

  private async view(row: EventRow): Promise<OrganizerEventResponse> {
    const [themeProductIds, topicIds, hosts] = await Promise.all([
      this.events.themesOf(row.id),
      this.events.topicIdsOf(row.id),
      this.events.hostsOf(row.id),
    ]);
    return toOrganizerEventResponse(row, { themeProductIds, topicIds, hosts });
  }
}

/** The acting staff member. `staff` is what lets the service make the event official. */
function staffOf(principal: Principal, request: ActorRequest): EventActor {
  return { userId: principal.id, entitlement: buildEntitlementContext(request), staff: true };
}
