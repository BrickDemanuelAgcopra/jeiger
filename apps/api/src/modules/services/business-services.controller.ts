/**
 * A business's Request a Quote and appointments, from its dashboard (P80 ·
 * `SVC-1`; feature map §21 "Business/Organizer" column, §24 "unified inbox").
 *
 * Every route asks **`permission.inbox.manage` at the business** — the key
 * feature map §24 gives "business messages, leads and quote requests", and the
 * one whose `gates` include `raq`, so `can()` step 5 is satisfied by it.
 *
 * **`@Requires('raq')`** — the plan's capability, behind the `services` flag,
 * with the listing's categories put on the request by
 * `@WithBusinessCategoryContext()` so a category closed to Request a Quote
 * refuses at step 3 — is on everything that takes on work: switching leads or
 * the calendar on, quoting, marking won, claiming a Nearby Job. Reading,
 * declining, pausing and deciding an appointment already requested carry none:
 * a business whose plan lapsed must still be able to say no and stop.
 */

import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type {
  Appointment,
  LeadCreditRequest,
  LeadSponsorship,
  NearbyJob,
  ServiceLead,
  ServiceMetrics,
  ServiceSettings,
} from '@jeiger/contracts';

import { WithBusinessCategoryContext } from '../business/category-context.guard.js';
import { RequiresPermission } from '../config/rbac/roles.guard.js';
import { Requires } from '../entitlement/can/requires.decorator.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { AppointmentService } from './appointments/appointment.service.js';
import { LeadCreditService } from './leads/lead-credit.service.js';
import { LeadService } from './leads/lead.service.js';
import { LEAD_PERMISSION, SERVICES_DEFAULT_PAGE } from './services.constants.js';
import {
  AppointmentDecisionDto,
  AppointmentListQueryDto,
  LeadCreditRequestDto,
  LeadListQueryDto,
  PageQueryDto,
  ServiceLeadDeclineDto,
  ServiceQuoteWriteDto,
  ServiceSettingsWriteDto,
} from './services.dto.js';
import { answer } from './services.errors.js';
import { toSettings } from './services.views.js';
import { ServiceSettingsService } from './settings/service-settings.service.js';

const SCOPE = { scopeParam: 'businessId' } as const;

function pageOf(query: { limit?: number; offset?: number }) {
  return {
    limit: query.limit ?? SERVICES_DEFAULT_PAGE.limit,
    offset: query.offset ?? SERVICES_DEFAULT_PAGE.offset,
  };
}

@ApiTags('business-services')
@ApiBearerAuth()
@WithBusinessCategoryContext()
@Controller({ path: 'businesses/:businessId/services', version: '1' })
export class BusinessServicesController {
  constructor(
    private readonly settings: ServiceSettingsService,
    private readonly leads: LeadService,
    private readonly appointments: AppointmentService,
    private readonly leadCredits: LeadCreditService,
  ) {}

  /* ------------------------------------------- lead credits (TASK-323 · SVC-2) */

  @Get('leads/:leadId/sponsorship')
  @RequiresPermission(LEAD_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'Whether this lead came through a sponsored place, and its credit request.',
    description:
      '`refusal` is null when a credit may be asked for now; otherwise the rule that refuses it. Reading marks nothing viewed.',
  })
  @ApiOkResponse({ description: '`{ sponsored, refusal, requestBy, request }`.' })
  async sponsorship(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('leadId', ParseUUIDPipe) leadId: string,
  ): Promise<LeadSponsorship> {
    return answer(() => this.leadCredits.sponsorship(businessId, leadId));
  }

  @Post('leads/:leadId/credit-request')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(LEAD_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'Ask for an invalid sponsored lead’s click back as ad credit.',
    description:
      'Once per lead, inside the window, for a reason a business can do nothing about. An administrator decides; nothing is paid in cash.',
  })
  @ApiOkResponse({ description: 'The request.' })
  async requestCredit(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('leadId', ParseUUIDPipe) leadId: string,
    @Body() body: LeadCreditRequestDto,
  ): Promise<LeadCreditRequest> {
    return answer(() =>
      this.leadCredits.request(businessId, leadId, {
        reason: body.reason,
        ...(body.note === undefined || body.note.trim() === '' ? {} : { note: body.note }),
      }),
    );
  }

  /* --------------------------------------------------------------- settings */

  @Get('settings')
  @RequiresPermission(LEAD_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'Whether this business takes quote requests, Nearby Jobs and appointments.',
  })
  @ApiOkResponse({ description: 'The settings; a business that never saved any takes nothing.' })
  async getSettings(
    @Param('businessId', ParseUUIDPipe) businessId: string,
  ): Promise<ServiceSettings> {
    return toSettings(businessId, await this.settings.get(businessId));
  }

  @Put('settings')
  @RequiresPermission(LEAD_PERMISSION, SCOPE)
  @Requires('raq')
  @ApiOperation({
    summary: 'Take quote requests, browse Nearby Jobs, and choose how appointments are booked.',
    description: 'JEIGER’s own calendar needs the listing’s time zone (`no_timezone` otherwise).',
  })
  @ApiOkResponse({ description: 'The settings.' })
  async putSettings(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @CurrentUser() principal: Principal,
    @Body() body: ServiceSettingsWriteDto,
  ): Promise<ServiceSettings> {
    return answer(async () =>
      toSettings(businessId, await this.settings.put(businessId, body, principal.id)),
    );
  }

  @Post('settings/pause')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(LEAD_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'Stop taking quote requests and Nearby Jobs.',
    description: 'Never gated by a plan: a business may always stop.',
  })
  @ApiOkResponse({ description: 'The settings.' })
  async pause(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @CurrentUser() principal: Principal,
  ): Promise<ServiceSettings> {
    return toSettings(businessId, await this.settings.pause(businessId, principal.id));
  }

  /* ------------------------------------------------------------------ leads */

  @Get('leads')
  @RequiresPermission(LEAD_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'This business’s leads, newest first.' })
  @ApiOkResponse({ description: '`{ items, total }`.' })
  async listLeads(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Query() query: LeadListQueryDto,
  ): Promise<{ items: ServiceLead[]; total: number }> {
    return this.leads.list(businessId, query.status, pageOf(query));
  }

  @Get('leads/:leadId')
  @RequiresPermission(LEAD_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'One lead. The first open marks it viewed.' })
  @ApiOkResponse({ description: 'The lead with its project and quote.' })
  async getLead(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('leadId', ParseUUIDPipe) leadId: string,
    @CurrentUser() principal: Principal,
  ): Promise<ServiceLead> {
    return answer(() => this.leads.get(businessId, leadId, principal.id));
  }

  @Post('leads/:leadId/quote')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(LEAD_PERMISSION, SCOPE)
  @Requires('raq')
  @ApiOperation({
    summary: 'Send or revise a quote: amount, availability, message.',
    description: 'Valid for `quote.expiry_days`; a revision replaces the standing quote.',
  })
  @ApiOkResponse({ description: 'The lead.' })
  async quote(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('leadId', ParseUUIDPipe) leadId: string,
    @CurrentUser() principal: Principal,
    @Body() body: ServiceQuoteWriteDto,
  ): Promise<ServiceLead> {
    return answer(() => this.leads.quote(businessId, leadId, body, principal.id));
  }

  @Post('leads/:leadId/decline')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(LEAD_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'Pass on a lead. Never gated by a plan.' })
  @ApiOkResponse({ description: 'The lead.' })
  async decline(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('leadId', ParseUUIDPipe) leadId: string,
    @CurrentUser() principal: Principal,
    @Body() body: ServiceLeadDeclineDto,
  ): Promise<ServiceLead> {
    return answer(() => this.leads.decline(businessId, leadId, body.reason, principal.id));
  }

  @Post('leads/:leadId/won')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(LEAD_PERMISSION, SCOPE)
  @Requires('raq')
  @ApiOperation({
    summary: 'Mark a lead won — hired somewhere the platform did not see.',
    description: 'The customer’s project is not moved by it (PRD §12 q525).',
  })
  @ApiOkResponse({ description: 'The lead.' })
  async markWon(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('leadId', ParseUUIDPipe) leadId: string,
    @CurrentUser() principal: Principal,
  ): Promise<ServiceLead> {
    return answer(() => this.leads.markWon(businessId, leadId, principal.id));
  }

  /* ------------------------------------------------------------ Nearby Jobs */

  @Get('nearby-jobs')
  @RequiresPermission(LEAD_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'Projects near this business, filed under its categories, it could ask for.',
    description: 'Empty while Nearby Jobs is off or the listing has no pin.',
  })
  @ApiOkResponse({ description: 'Nearest first.' })
  async nearby(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Query() query: PageQueryDto,
  ): Promise<{ items: NearbyJob[] }> {
    return { items: await this.leads.nearby(businessId, pageOf(query)) };
  }

  @Post('nearby-jobs/:projectId/claim')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(LEAD_PERMISSION, SCOPE)
  @Requires('raq')
  @ApiOperation({
    summary: 'Ask for a Nearby Job’s lead.',
    description: 'Refused with `nearby_full` once the project has taken its Nearby leads.',
  })
  @ApiOkResponse({ description: 'The new lead.' })
  async claim(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @CurrentUser() principal: Principal,
  ): Promise<ServiceLead> {
    return answer(() => this.leads.claim(businessId, projectId, principal.id));
  }

  /* ---------------------------------------------------------------- metrics */

  @Get('metrics')
  @RequiresPermission(LEAD_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'Response time and rate, and where the business stands for Guaranteed.',
    description:
      'Recomputed from the leads on every read (`services.metrics_rules`, `services.guarantee_rules`).',
  })
  @ApiOkResponse({ description: 'The metrics.' })
  async metrics(@Param('businessId', ParseUUIDPipe) businessId: string): Promise<ServiceMetrics> {
    return this.leads.metrics(businessId);
  }

  /* ----------------------------------------------------------- appointments */

  @Get('appointments')
  @RequiresPermission(LEAD_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'This business’s appointments, soonest first.' })
  @ApiOkResponse({ description: '`{ items, total }`.' })
  async listAppointments(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Query() query: AppointmentListQueryDto,
  ): Promise<{ items: Appointment[]; total: number }> {
    return this.appointments.forBusiness(businessId, query.status, pageOf(query));
  }

  @Post('appointments/:appointmentId/decision')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(LEAD_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'Confirm, decline, cancel or complete an appointment.',
    description: 'Never gated by a plan: a request already made can always be answered.',
  })
  @ApiOkResponse({ description: 'The appointment.' })
  async decide(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('appointmentId', ParseUUIDPipe) appointmentId: string,
    @CurrentUser() principal: Principal,
    @Body() body: AppointmentDecisionDto,
  ): Promise<Appointment> {
    return answer(() =>
      this.appointments.decide(businessId, appointmentId, body.decision, principal.id),
    );
  }
}
