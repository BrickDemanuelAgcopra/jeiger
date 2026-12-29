/**
 * A consumer's own projects and appointments (P80 · `SVC-1`; feature map §21
 * "Submit", "Use", "Manage", "Book").
 *
 * Every route is the caller's own row or a 404 — another person's project is
 * the same answer as none. **No `@Requires()`, waived `universal` in the sweep**, for
 * the reason `services.controller.ts` gives: Request a Quote is a capability
 * every account holds, and the `raq` key the dashboard routes carry is the
 * business's. Creating, editing, sending and broadcasting ask the `services`
 * flag service-side; hiring, closing and cancelling do not, so a consumer can
 * always finish what they started.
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
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type {
  Appointment,
  ServiceMatchList,
  ServiceProject,
  ServiceProjectLead,
  ServiceQuoteComparison,
} from '@jeiger/contracts';

import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { AppointmentService } from './appointments/appointment.service.js';
import { ProjectService, type DeliveryResult } from './projects/project.service.js';
import { SERVICES_DEFAULT_PAGE } from './services.constants.js';
import { callerOf, type ServicesHttpRequest } from './services.controller.js';
import {
  PageQueryDto,
  ProjectListQueryDto,
  ServiceProjectBroadcastDto,
  ServiceProjectCloseDto,
  ServiceProjectHireDto,
  ServiceProjectSendDto,
  ServiceProjectWriteDto,
} from './services.dto.js';
import { answer } from './services.errors.js';

function pageOf(query: { limit?: number; offset?: number }) {
  return {
    limit: query.limit ?? SERVICES_DEFAULT_PAGE.limit,
    offset: query.offset ?? SERVICES_DEFAULT_PAGE.offset,
  };
}

@ApiTags('services')
@ApiBearerAuth()
@Controller({ path: 'me/service-projects', version: '1' })
export class MeServiceProjectsController {
  constructor(private readonly projects: ProjectService) {}

  @Get()
  @ApiOperation({ summary: 'Your Request-a-Quote projects, newest first.' })
  @ApiOkResponse({ description: '`{ items, total }`.' })
  async list(
    @CurrentUser() principal: Principal,
    @Query() query: ProjectListQueryDto,
  ): Promise<{ items: ServiceProject[]; total: number }> {
    return this.projects.list(principal.id, query.status, pageOf(query));
  }

  @Post()
  @ApiOperation({
    summary: 'Save a project as a draft (feature map §21 "save").',
    description:
      'Answers are checked against the category’s questionnaire; a category closed to Request a Quote is refused. Photos are added once the draft exists.',
  })
  @ApiOkResponse({ description: 'The draft.' })
  async create(
    @CurrentUser() principal: Principal,
    @Req() request: ServicesHttpRequest,
    @Body() body: ServiceProjectWriteDto,
  ): Promise<ServiceProject> {
    return answer(() => this.projects.createDraft(callerOf(principal, request), body));
  }

  @Get(':projectId')
  @ApiOperation({ summary: 'One of your projects.' })
  @ApiOkResponse({ description: 'The project.' })
  async get(
    @CurrentUser() principal: Principal,
    @Param('projectId', ParseUUIDPipe) projectId: string,
  ): Promise<ServiceProject> {
    return answer(() => this.projects.get(principal.id, projectId));
  }

  @Put(':projectId')
  @ApiOperation({ summary: 'Rewrite a draft whole, photos included.' })
  @ApiOkResponse({ description: 'The draft.' })
  async update(
    @CurrentUser() principal: Principal,
    @Req() request: ServicesHttpRequest,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() body: ServiceProjectWriteDto,
  ): Promise<ServiceProject> {
    return answer(() => this.projects.updateDraft(callerOf(principal, request), projectId, body));
  }

  @Get(':projectId/matches')
  @ApiOperation({
    summary: 'Businesses this project could be sent to (SVC-2).',
    description:
      'Filed under the project’s category or one above it, near the work, taking leads and not yet holding one; the best responders first. `remaining` is how many more it may be sent to. A suggestion: sending still asks each business.',
  })
  @ApiOkResponse({ description: '`{ items, remaining }`.' })
  async matches(
    @CurrentUser() principal: Principal,
    @Req() request: ServicesHttpRequest,
    @Param('projectId', ParseUUIDPipe) projectId: string,
  ): Promise<ServiceMatchList> {
    return answer(() => this.projects.matches(callerOf(principal, request), projectId));
  }

  @Post(':projectId/send')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Send to one business or several, and optionally to Nearby Jobs.',
    description:
      'Each business named is delivered a lead or refused with its reason (`not_accepting`, `not_eligible`, `not_found`, `own_business`, `already_sent`, `over_limit`).',
  })
  @ApiOkResponse({ description: '`{ project, delivered, refused }`.' })
  async send(
    @CurrentUser() principal: Principal,
    @Req() request: ServicesHttpRequest,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() body: ServiceProjectSendDto,
  ): Promise<DeliveryResult> {
    return answer(() => this.projects.send(callerOf(principal, request), projectId, body));
  }

  @Get(':projectId/leads')
  @ApiOperation({ summary: 'The businesses your project reached, with their quotes and threads.' })
  @ApiOkResponse({ description: 'Leads in delivery order.' })
  async leads(
    @CurrentUser() principal: Principal,
    @Param('projectId', ParseUUIDPipe) projectId: string,
  ): Promise<ServiceProjectLead[]> {
    return answer(() => this.projects.leads(principal.id, projectId));
  }

  @Get(':projectId/quotes')
  @ApiOperation({
    summary: 'Compare quotes (feature map §21 "compare quotes").',
    description:
      'Live before expired, a comparable price before none, cheapest, earliest start, fastest answer; badges mark the best on each.',
  })
  @ApiOkResponse({ description: 'The ranked comparison.' })
  async compare(
    @CurrentUser() principal: Principal,
    @Param('projectId', ParseUUIDPipe) projectId: string,
  ): Promise<ServiceQuoteComparison> {
    return answer(() => this.projects.compare(principal.id, projectId));
  }

  @Get(':projectId/updates')
  @ApiOperation({ summary: 'The updates you broadcast to the businesses.' })
  @ApiOkResponse({ description: 'Oldest first.' })
  async updates(
    @CurrentUser() principal: Principal,
    @Param('projectId', ParseUUIDPipe) projectId: string,
  ): Promise<{ id: string; body: string; createdAt: string }[]> {
    return answer(() => this.projects.updates(principal.id, projectId));
  }

  @Post(':projectId/hire')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Hire one business: its lead is won, the others lost.',
    description: 'Refused with `quote_expired` when the business’s quote is past its validity.',
  })
  @ApiOkResponse({ description: 'The project.' })
  async hire(
    @CurrentUser() principal: Principal,
    @Req() request: ServicesHttpRequest,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() body: ServiceProjectHireDto,
  ): Promise<ServiceProject> {
    return answer(() => this.projects.hire(callerOf(principal, request), projectId, body.leadId));
  }

  @Post(':projectId/close')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Close the project — done, hired or not.' })
  @ApiOkResponse({ description: 'The project.' })
  async close(
    @CurrentUser() principal: Principal,
    @Req() request: ServicesHttpRequest,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() body: ServiceProjectCloseDto,
  ): Promise<ServiceProject> {
    return answer(() => this.projects.close(callerOf(principal, request), projectId, body.note));
  }

  @Post(':projectId/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Withdraw the request.' })
  @ApiOkResponse({ description: 'The project.' })
  async cancel(
    @CurrentUser() principal: Principal,
    @Req() request: ServicesHttpRequest,
    @Param('projectId', ParseUUIDPipe) projectId: string,
  ): Promise<ServiceProject> {
    return answer(() => this.projects.cancel(callerOf(principal, request), projectId));
  }

  @Post(':projectId/broadcast')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Send an update to every business still on the project.' })
  @ApiOkResponse({ description: 'The project.' })
  async broadcast(
    @CurrentUser() principal: Principal,
    @Req() request: ServicesHttpRequest,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() body: ServiceProjectBroadcastDto,
  ): Promise<ServiceProject> {
    return answer(() =>
      this.projects.broadcast(callerOf(principal, request), projectId, body.message),
    );
  }
}

@ApiTags('services')
@ApiBearerAuth()
@Controller({ path: 'me/appointments', version: '1' })
export class MeAppointmentsController {
  constructor(private readonly appointments: AppointmentService) {}

  @Get()
  @ApiOperation({ summary: 'Your appointments, latest first.' })
  @ApiOkResponse({ description: '`{ items, total }`.' })
  async list(
    @CurrentUser() principal: Principal,
    @Query() query: PageQueryDto,
  ): Promise<{ items: Appointment[]; total: number }> {
    return this.appointments.forUser(principal.id, pageOf(query));
  }

  @Get(':appointmentId')
  @ApiOperation({
    summary: 'One of your appointments.',
    description: 'The page the appointment emails link to. Another person’s is a 404.',
  })
  @ApiOkResponse({ description: 'The appointment.' })
  async get(
    @CurrentUser() principal: Principal,
    @Param('appointmentId', ParseUUIDPipe) appointmentId: string,
  ): Promise<Appointment> {
    return answer(() => this.appointments.getOwn(principal.id, appointmentId));
  }

  @Post(':appointmentId/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cancel your appointment or request.' })
  @ApiOkResponse({ description: 'The appointment.' })
  async cancel(
    @CurrentUser() principal: Principal,
    @Param('appointmentId', ParseUUIDPipe) appointmentId: string,
  ): Promise<Appointment> {
    return answer(() => this.appointments.cancelOwn(principal.id, appointmentId));
  }
}
