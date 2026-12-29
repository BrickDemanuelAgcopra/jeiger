/**
 * §40's Services Marketplace — Projects, Quotes, Leads, Matching, Appointments,
 * Guarantees (P80 · `SVC-1`; feature map §21 "Super Admin" column).
 *
 * The P55 split: **`permission.services.read`** (non-mutating, so the derived
 * Read-only Auditor sees the console) for every read, and
 * **`permission.services.manage`** for the one write feature map §21 gives an
 * administrator here — the dynamic form builder. Every other rule this console
 * shows is **explained, not edited**: the matching, metrics, guarantee and
 * appointment rules are config rows (Central Settings), the `raq` grant is the
 * plan builder's, a category's eligibility is Taxonomy's (`TAX-4`). A project, a
 * lead or an appointment has an owner with a lock, so the console reads them and
 * decides nothing for either side.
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
  LeadCreditRequestPage,
  ServiceLead,
  ServiceMetrics,
  ServiceProject,
  ServiceProjectLead,
  ServiceQuestionnaire,
  ServiceRulesView,
} from '@jeiger/contracts';

import { ConfigStore } from '../config/config-store.service.js';
import { ConfigValueUnavailableError } from '../config/config-store.types.js';
import { AdminOnly, RequiresPermission } from '../config/rbac/roles.guard.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { LeadCreditService } from './leads/lead-credit.service.js';
import { LeadService } from './leads/lead.service.js';
import { ProjectService } from './projects/project.service.js';
import { QuestionnaireService } from './questionnaires/questionnaire.service.js';
import { SERVICES_DEFAULT_PAGE } from './services.constants.js';
import {
  AdminAppointmentListQueryDto,
  AdminLeadListQueryDto,
  AdminProjectListQueryDto,
  LeadCreditDecisionDto,
  LeadCreditListQueryDto,
  RegionQueryDto,
  ServiceQuestionnaireWriteDto,
} from './services.dto.js';
import { answer } from './services.errors.js';
import { ServicesStore } from './services.store.js';
import { toAppointment, toQuestionnaire } from './services.views.js';

const READ = 'permission.services.read';
const MANAGE = 'permission.services.manage';

function pageOf(query: { limit?: number; offset?: number }) {
  return {
    limit: query.limit ?? SERVICES_DEFAULT_PAGE.limit,
    offset: query.offset ?? SERVICES_DEFAULT_PAGE.offset,
  };
}

@ApiTags('admin-services')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/services', version: '1' })
export class AdminServicesController {
  constructor(
    private readonly questionnaires: QuestionnaireService,
    private readonly projects: ProjectService,
    private readonly leads: LeadService,
    private readonly store: ServicesStore,
    private readonly config: ConfigStore,
    private readonly leadCredits: LeadCreditService,
  ) {}

  /* ------------------------------------------- lead credits (TASK-323 · SVC-2) */

  @Get('lead-credit-requests')
  @RequiresPermission(READ)
  @ApiOperation({
    summary: 'Credits asked for invalid sponsored leads, oldest first.',
    description: '`status=pending` is the review queue.',
  })
  @ApiOkResponse({ description: '`{ items, total }`.' })
  async leadCreditRequests(@Query() query: LeadCreditListQueryDto): Promise<LeadCreditRequestPage> {
    return this.leadCredits.list(query.status, pageOf(query));
  }

  @Post('lead-credit-requests/:leadId/decision')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(MANAGE)
  @ApiOperation({
    summary: 'Approve or reject a credit asked for a sponsored lead.',
    description:
      'An approval grants the amount to the business as ad credit, in the same transaction. A request already decided is refused.',
  })
  @ApiOkResponse({ description: 'The request.' })
  async decideLeadCredit(
    @Param('leadId', ParseUUIDPipe) leadId: string,
    @CurrentUser() principal: Principal,
    @Body() body: LeadCreditDecisionDto,
  ): Promise<LeadCreditRequest> {
    return answer(() =>
      this.leadCredits.decide(leadId, body.approve, body.note?.trim() || null, principal.id),
    );
  }

  /* --------------------------------------------------------- questionnaires */

  @Get('questionnaires')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'Every category’s questionnaire, most recently edited first.' })
  @ApiOkResponse({ description: '`{ items }`.' })
  async listQuestionnaires(): Promise<{ items: ServiceQuestionnaire[] }> {
    return { items: (await this.questionnaires.list()).map(toQuestionnaire) };
  }

  @Get('questionnaires/:categoryId')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'One category’s own questionnaire, or `null` when it inherits.' })
  @ApiOkResponse({ description: '`{ questionnaire }`.' })
  async getQuestionnaire(
    @Param('categoryId', ParseUUIDPipe) categoryId: string,
  ): Promise<{ questionnaire: ServiceQuestionnaire | null }> {
    const row = await this.questionnaires.get(categoryId);
    return { questionnaire: row === null ? null : toQuestionnaire(row) };
  }

  @Put('questionnaires/:categoryId')
  @RequiresPermission(MANAGE)
  @ApiOperation({
    summary: 'Write a category’s questionnaire (feature map §21 "dynamic form builder").',
    description:
      'Audited; bumps the version. Projects keep the questions they were asked, so an edit never changes an old answer’s meaning.',
  })
  @ApiOkResponse({ description: 'The questionnaire.' })
  async putQuestionnaire(
    @Param('categoryId', ParseUUIDPipe) categoryId: string,
    @CurrentUser() principal: Principal,
    @Body() body: ServiceQuestionnaireWriteDto,
  ): Promise<ServiceQuestionnaire> {
    return answer(async () =>
      toQuestionnaire(await this.questionnaires.put(categoryId, body, principal.id)),
    );
  }

  /* --------------------------------------------------------------- projects */

  @Get('projects')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'Request-a-Quote projects, platform-wide.' })
  @ApiOkResponse({ description: '`{ items, total }`.' })
  async listProjects(
    @Query() query: AdminProjectListQueryDto,
  ): Promise<{ items: ServiceProject[]; total: number }> {
    return this.projects.adminList(
      { status: query.status, categoryId: query.categoryId },
      pageOf(query),
    );
  }

  @Get('projects/:projectId')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'One project with its leads and quotes.' })
  @ApiOkResponse({ description: '`{ project, leads }`.' })
  async getProject(
    @Param('projectId', ParseUUIDPipe) projectId: string,
  ): Promise<{ project: ServiceProject; leads: ServiceProjectLead[] }> {
    return answer(() => this.projects.adminDetail(projectId));
  }

  /* ------------------------------------------------------------------ leads */

  @Get('leads')
  @RequiresPermission(READ)
  @ApiOperation({
    summary: 'Leads and their quotes, platform-wide (§40 Leads and Quotes).',
    description: 'Reading marks nothing viewed.',
  })
  @ApiOkResponse({ description: '`{ items, total }`.' })
  async listLeads(
    @Query() query: AdminLeadListQueryDto,
  ): Promise<{ items: ServiceLead[]; total: number }> {
    return this.leads.adminList(
      { status: query.status, businessId: query.businessId },
      pageOf(query),
    );
  }

  /* ----------------------------------------------------------- appointments */

  @Get('appointments')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'Appointments, platform-wide.' })
  @ApiOkResponse({ description: '`{ items, total }`.' })
  async listAppointments(
    @Query() query: AdminAppointmentListQueryDto,
  ): Promise<{ items: Appointment[]; total: number }> {
    const result = await this.store.adminAppointments(
      {
        status: query.status,
        ...(query.businessId === undefined ? {} : { businessId: query.businessId }),
      },
      pageOf(query),
    );
    return { items: result.items.map(toAppointment), total: result.total };
  }

  /* --------------------------------------------------- matching, guarantees */

  @Get('rules')
  @RequiresPermission(READ)
  @ApiOperation({
    summary:
      'The matching, metrics, guarantee and appointment rules, as resolved (§40 Matching, Guarantees).',
    description:
      'Explained, not edited here: each is a config row in Central Settings; `raq` is granted by plans and confined by category eligibility.',
  })
  @ApiOkResponse({ description: 'Every figure through the config ladder.' })
  async rules(@Query() query: RegionQueryDto): Promise<ServiceRulesView> {
    const context = query.region === undefined ? {} : { region: query.region };
    const [
      leadRules,
      metricsRules,
      appointmentRules,
      quoteExpiryDays,
      suggestPromptKey,
      guaranteeRules,
    ] = await Promise.all([
      this.config.get('services.lead_rules', context),
      this.config.get('services.metrics_rules', context),
      this.config.get('services.appointment_rules', context),
      this.config.get('quote.expiry_days', context),
      this.config.get('services.suggest_prompt_key', context),
      this.config.get('services.guarantee_rules', context).catch((error: unknown) => {
        if (error instanceof ConfigValueUnavailableError) return null;
        throw error;
      }),
    ]);
    return {
      leadRules,
      metricsRules,
      guaranteeRules,
      appointmentRules,
      quoteExpiryDays,
      suggestPromptKey,
      flagKey: 'services',
      featureKey: 'raq',
      leadPermission: 'permission.inbox.manage',
    };
  }

  @Get('businesses/:businessId/metrics')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'One business’s response metrics and Guaranteed standing.' })
  @ApiOkResponse({ description: 'The metrics.' })
  async metrics(@Param('businessId', ParseUUIDPipe) businessId: string): Promise<ServiceMetrics> {
    return this.leads.metrics(businessId);
  }
}
