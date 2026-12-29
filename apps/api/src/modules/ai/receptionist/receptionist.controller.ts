/**
 * A business's AI receptionist from its dashboard (P99a · `AIP-1`; feature map
 * §23 "Enable & configure"; ADR-133 §3).
 *
 * Every route asks **`permission.reservation.manage` at the business** — the
 * key whose `gates` carry `receptionist` ("Reservations, waitlist, guest
 * manager, kiosk and the AI host").
 *
 * **`@Requires('receptionist')`** is on the two routes that use what the
 * add-on sells — saving settings and buying a number — and the service asks
 * the same key of the **owner's** plan (q868). Switching the receptionist off,
 * releasing the number, reading the call log and blocking a caller carry
 * nothing more: finishing with a thing is never gated (ADR-089 §2). Buying a
 * number costs money, so it takes an `Idempotency-Key`.
 *
 * P99c added `GET catalogue` for the dashboard's settings form: the languages
 * and voices a save is checked against, resolved as the save resolves them.
 */

import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Optional,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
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
  UNMETERED_RECEPTIONIST_MINUTES,
  type ReceptionistAnalytics,
  type ReceptionistCallDetail,
  type ReceptionistCatalogue,
  type ReceptionistCallList,
  type ReceptionistMinutes,
  type ReceptionistNumber,
  type ReceptionistSettings,
} from '@jeiger/contracts';

import { RequiresIdempotencyKey } from '../../../infra/idempotency/idempotency.decorator.js';
import { WithBusinessCategoryContext } from '../../business/category-context.guard.js';
import { RequiresPermission } from '../../config/rbac/roles.guard.js';
import { Requires } from '../../entitlement/can/requires.decorator.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { ReceptionistAccess } from './receptionist-access.service.js';
import { ReceptionistCallLogService } from './receptionist-call-log.service.js';
import { ReceptionistSettingsService } from './receptionist-settings.service.js';
import {
  ReceptionistAnalyticsQueryDto,
  ReceptionistCallListQueryDto,
  ReceptionistNumberRequestDto,
  ReceptionistSettingsDto,
  plain,
} from './receptionist.dto.js';
import { answer } from './receptionist.errors.js';

/** The key every receptionist route asks at the business. */
export const RECEPTIONIST_PERMISSION = 'permission.reservation.manage';

const SCOPE = { scopeParam: 'businessId' } as const;

@ApiTags('business-receptionist')
@ApiBearerAuth()
@WithBusinessCategoryContext()
@Controller({ path: 'businesses/:businessId/receptionist', version: '1' })
export class ReceptionistController {
  constructor(
    private readonly settings: ReceptionistSettingsService,
    private readonly calls: ReceptionistCallLogService,
    /** TASK-334. Absent in a hand-built controller, which reads no minutes. */
    @Optional() private readonly access?: ReceptionistAccess,
  ) {}

  /** TASK-334. Never gated: a business over its minutes must be able to see that it is. */
  @Get('minutes')
  @RequiresPermission(RECEPTIONIST_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'The call minutes this period: the plan’s limit, what is left, and when it resets.',
    description:
      '`metered` is false when the plan sets no limit. `over` means calls are not answered until `resetsAt`.',
  })
  @ApiOkResponse({ description: '`ReceptionistMinutes`.' })
  async minutes(
    @Param('businessId', ParseUUIDPipe) businessId: string,
  ): Promise<ReceptionistMinutes> {
    const access = this.access;
    if (access === undefined) return UNMETERED_RECEPTIONIST_MINUTES;
    return access.minutes(await access.facts(businessId));
  }

  @Get()
  @RequiresPermission(RECEPTIONIST_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'The receptionist’s settings and its number.' })
  @ApiOkResponse({ description: '`ReceptionistSettings`; the defaults when nothing was saved.' })
  async get(@Param('businessId', ParseUUIDPipe) businessId: string): Promise<ReceptionistSettings> {
    return answer(() => this.settings.view(businessId));
  }

  @Get('catalogue')
  @RequiresPermission(RECEPTIONIST_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'What the settings form may offer: languages, voices, spoken defaults, numbers.',
  })
  @ApiOkResponse({ description: '`ReceptionistCatalogue`. Never gated.' })
  async catalogue(
    @Param('businessId', ParseUUIDPipe) businessId: string,
  ): Promise<ReceptionistCatalogue> {
    return answer(() => this.settings.catalogue(businessId));
  }

  @Put()
  @RequiresPermission(RECEPTIONIST_PERMISSION, SCOPE)
  @Requires('receptionist')
  @ApiOperation({ summary: 'Save the receptionist’s settings (switching it on asks the add-on).' })
  @ApiOkResponse({ description: 'The saved settings.' })
  async save(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @CurrentUser() principal: Principal,
    @Body() body: ReceptionistSettingsDto,
  ): Promise<ReceptionistSettings> {
    return answer(() => this.settings.save(businessId, plain(body), principal.id));
  }

  @Post('disable')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(RECEPTIONIST_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'Switch the receptionist off. Never gated.' })
  @ApiOkResponse({ description: 'The settings, off.' })
  async disable(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @CurrentUser() principal: Principal,
  ): Promise<ReceptionistSettings> {
    return answer(() => this.settings.disable(businessId, principal.id));
  }

  @Post('number')
  @RequiresPermission(RECEPTIONIST_PERMISSION, SCOPE)
  @Requires('receptionist')
  @RequiresIdempotencyKey()
  @ApiOperation({ summary: 'Get the receptionist a dedicated number in the listing’s country.' })
  @ApiCreatedResponse({ description: 'The number.' })
  async provision(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @CurrentUser() principal: Principal,
    @Body() body: ReceptionistNumberRequestDto,
  ): Promise<ReceptionistNumber> {
    return answer(() => this.settings.provisionNumber(businessId, plain(body), principal.id));
  }

  @Post('number/release')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequiresPermission(RECEPTIONIST_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'Give the number back to the provider. Never gated.' })
  @ApiNoContentResponse({ description: 'Released.' })
  async release(@Param('businessId', ParseUUIDPipe) businessId: string): Promise<void> {
    await answer(() => this.settings.releaseNumber(businessId));
  }

  @Get('calls')
  @RequiresPermission(RECEPTIONIST_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'The receptionist’s calls, newest first.' })
  @ApiOkResponse({ description: '`{ calls, next }`.' })
  async list(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Query() query: ReceptionistCallListQueryDto,
  ): Promise<ReceptionistCallList> {
    return answer(() => this.calls.list(businessId, plain(query)));
  }

  @Get('calls/:callId')
  @RequiresPermission(RECEPTIONIST_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'One call: its message, lead answers, turns, transcript and summary.' })
  @ApiOkResponse({ description: '`ReceptionistCallDetail`.' })
  async detail(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('callId', ParseUUIDPipe) callId: string,
  ): Promise<ReceptionistCallDetail> {
    return answer(() => this.calls.detail(businessId, callId));
  }

  @Post('calls/:callId/block')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequiresPermission(RECEPTIONIST_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'Refuse this call’s caller from now on. Never gated.' })
  @ApiNoContentResponse({ description: 'Blocked.' })
  async block(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('callId', ParseUUIDPipe) callId: string,
    @CurrentUser() principal: Principal,
  ): Promise<void> {
    await answer(() => this.calls.block(businessId, callId, principal.id));
  }

  @Post('calls/:callId/unblock')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequiresPermission(RECEPTIONIST_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'Let this call’s caller through again. Never gated.' })
  @ApiNoContentResponse({ description: 'Unblocked.' })
  async unblock(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('callId', ParseUUIDPipe) callId: string,
  ): Promise<void> {
    await answer(() => this.calls.unblock(businessId, callId));
  }

  @Get('analytics')
  @RequiresPermission(RECEPTIONIST_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'Calls and minutes over the last days, by outcome.' })
  @ApiOkResponse({ description: '`ReceptionistAnalytics`.' })
  async analytics(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Query() query: ReceptionistAnalyticsQueryDto,
  ): Promise<ReceptionistAnalytics> {
    return answer(() => this.calls.analytics(businessId, plain(query)));
  }
}
