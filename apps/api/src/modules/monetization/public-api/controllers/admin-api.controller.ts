/**
 * `/admin/api/*` — the API plan builder, the applications and their credentials,
 * and metered usage (feature map §39 Super Admin: "API plan builder (included
 * calls, rate limits, fields per tier), metering, … usage dashboards, abuse
 * controls"; §36 row 2). The console is TASK-091d.
 *
 * Reads ask `permission.api.read` (non-mutating, so the Read-only Auditor sees
 * them — the P55 split); writes ask `permission.api.manage` and write
 * `admin_audit` in their own transaction. Suspending an application and revoking
 * a credential are the abuse controls this prompt ships; detection is 091b's.
 */

import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type {
  ApiApplication,
  ApiKey,
  ApiOauthClient,
  ApiPlan,
  ApiUsageMonth,
  ApiUsageReport,
} from '@jeiger/contracts';

import { AdminOnly, RequiresPermission } from '../../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../../identity/current-user.decorator.js';
import type { Principal } from '../../../identity/identity.types.js';
import { ApplicationService } from '../applications/application.service.js';
import { CredentialService } from '../credentials/credential.service.js';
import { ApiPlanService } from '../plans/api-plan.service.js';
import {
  AdminApiApplicationListResponse,
  AdminApiApplicationParamDto,
  AdminApiApplicationsQueryDto,
  AdminApiCredentialParamDto,
  AdminApiPlanResponse,
  AdminApiPlansQueryDto,
  ApiApplicationResponse,
  ApiKeyResponse,
  ApiOauthClientResponse,
  ApiPlanBodyDto,
  ApiPlanIdParamDto,
  ApiPlanStatusBodyDto,
  ApiSuspendBodyDto,
  ApiUsageMonthResponse,
  ApiUsageQueryDto,
  ApiUsageReportResponse,
} from '../public-api.dto.js';
import {
  PublicApiRejectedError,
  toHttpException,
  translatePublicApiError,
} from '../public-api.errors.js';
import { PublicApiStore } from '../public-api.store.js';
import { UsageReadService } from '../usage/usage-read.service.js';
import { toApiApplication, toApiKey, toApiOauthClient } from '../public-api.views.js';

const INVALID = {
  description: '`invalid`: `details.fieldErrors` names each refused field (`fields.places.2`).',
};

@ApiTags('admin-api')
@ApiBearerAuth()
@Controller({ path: 'admin/api', version: '1' })
@AdminOnly()
export class AdminApiController {
  constructor(
    private readonly plans: ApiPlanService,
    private readonly applications: ApplicationService,
    private readonly credentials: CredentialService,
    private readonly usage: UsageReadService,
    private readonly store: PublicApiStore,
  ) {}

  /* ------------------------------------------------------------------ plans */

  @Get('plans')
  @RequiresPermission('permission.api.read')
  @ApiOperation({ summary: 'Every API tier, cheapest first, optionally one status.' })
  @ApiOkResponse({ type: [AdminApiPlanResponse] })
  async plansList(@Query() query: AdminApiPlansQueryDto): Promise<ApiPlan[]> {
    return this.plans.list(query.status);
  }

  @Post('plans')
  @RequiresPermission('permission.api.manage')
  @ApiOperation({ summary: 'Create an API tier as a draft. Nothing is sold until it is active.' })
  @ApiCreatedResponse({ type: AdminApiPlanResponse })
  @ApiUnprocessableEntityResponse(INVALID)
  @ApiConflictResponse({ description: '`slug_taken`.' })
  async createPlan(
    @CurrentUser() principal: Principal,
    @Body() body: ApiPlanBodyDto,
  ): Promise<ApiPlan> {
    return translatePublicApiError(async () =>
      this.plans.create({ ...body, currency: body.currency as ApiPlan['currency'] }, principal.id),
    );
  }

  @Put('plans/:planId')
  @RequiresPermission('permission.api.manage')
  @ApiOperation({
    summary: 'Edit an API tier.',
    description:
      'Applies at once to every application on it — its limit, its fields, its document.',
  })
  @ApiOkResponse({ type: AdminApiPlanResponse })
  @ApiUnprocessableEntityResponse(INVALID)
  @ApiConflictResponse({ description: '`slug_taken`.' })
  async updatePlan(
    @CurrentUser() principal: Principal,
    @Param() params: ApiPlanIdParamDto,
    @Body() body: ApiPlanBodyDto,
  ): Promise<ApiPlan> {
    return translatePublicApiError(async () =>
      this.plans.update(
        params.planId,
        { ...body, currency: body.currency as ApiPlan['currency'] },
        principal.id,
      ),
    );
  }

  @Post('plans/:planId/status')
  @RequiresPermission('permission.api.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Put a tier on sale, or retire it.',
    description:
      'draft → active, active → retired, retired → active. A retired tier keeps serving the ' +
      'applications already on it; none can choose it.',
  })
  @ApiOkResponse({ type: AdminApiPlanResponse })
  @ApiConflictResponse({ description: '`wrong_state`.' })
  async setPlanStatus(
    @CurrentUser() principal: Principal,
    @Param() params: ApiPlanIdParamDto,
    @Body() body: ApiPlanStatusBodyDto,
  ): Promise<ApiPlan> {
    return translatePublicApiError(async () =>
      this.plans.setStatus(params.planId, body.status, principal.id),
    );
  }

  /* ----------------------------------------------------------- applications */

  @Get('applications')
  @RequiresPermission('permission.api.read')
  @ApiOperation({ summary: 'API applications, newest first, optionally one business or status.' })
  @ApiOkResponse({ type: AdminApiApplicationListResponse })
  async applicationsList(
    @Query() query: AdminApiApplicationsQueryDto,
  ): Promise<{ items: ApiApplication[]; total: number }> {
    const page = await this.store.adminApplications({
      businessId: query.businessId,
      networkId: query.networkId,
      status: query.status,
      limit: query.limit ?? 50,
      offset: query.offset ?? 0,
    });
    return { items: page.items.map(toApiApplication), total: page.total };
  }

  @Get('applications/:applicationId')
  @RequiresPermission('permission.api.read')
  @ApiOperation({ summary: 'One application.' })
  @ApiOkResponse({ type: ApiApplicationResponse })
  async application(@Param() params: AdminApiApplicationParamDto): Promise<ApiApplication> {
    return toApiApplication(await this.found(params.applicationId));
  }

  @Get('applications/:applicationId/keys')
  @RequiresPermission('permission.api.read')
  @ApiOperation({ summary: 'An application’s keys. Never their secrets.' })
  @ApiOkResponse({ type: [ApiKeyResponse] })
  async applicationKeys(@Param() params: AdminApiApplicationParamDto): Promise<ApiKey[]> {
    await this.found(params.applicationId);
    return (await this.store.keysOf(params.applicationId)).map(toApiKey);
  }

  @Get('applications/:applicationId/oauth-clients')
  @RequiresPermission('permission.api.read')
  @ApiOperation({ summary: 'An application’s OAuth clients. Never their secrets.' })
  @ApiOkResponse({ type: [ApiOauthClientResponse] })
  async applicationClients(
    @Param() params: AdminApiApplicationParamDto,
  ): Promise<ApiOauthClient[]> {
    await this.found(params.applicationId);
    return (await this.store.clientsOf(params.applicationId)).map(toApiOauthClient);
  }

  @Get('applications/:applicationId/usage')
  @RequiresPermission('permission.api.read')
  @ApiOperation({ summary: 'An application’s calls in a month, and the rollup.' })
  @ApiOkResponse({ type: ApiUsageReportResponse })
  async applicationUsage(
    @Param() params: AdminApiApplicationParamDto,
    @Query() query: ApiUsageQueryDto,
  ): Promise<ApiUsageReport> {
    await this.found(params.applicationId);
    return this.usage.report(params.applicationId, query.month);
  }

  @Get('applications/:applicationId/months')
  @RequiresPermission('permission.api.read')
  @ApiOperation({ summary: 'An application’s monthly rollups, newest first — what 091b invoices.' })
  @ApiOkResponse({ type: [ApiUsageMonthResponse] })
  async applicationMonths(@Param() params: AdminApiApplicationParamDto): Promise<ApiUsageMonth[]> {
    await this.found(params.applicationId);
    return this.usage.months(params.applicationId);
  }

  @Post('applications/:applicationId/suspend')
  @RequiresPermission('permission.api.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Suspend an application: every credential it holds is refused.' })
  @ApiOkResponse({ type: ApiApplicationResponse })
  @ApiConflictResponse({ description: '`wrong_state`: already suspended.' })
  async suspend(
    @CurrentUser() principal: Principal,
    @Param() params: AdminApiApplicationParamDto,
    @Body() body: ApiSuspendBodyDto,
  ): Promise<ApiApplication> {
    return translatePublicApiError(async () =>
      this.applications.suspend(params.applicationId, body.reason, principal.id),
    );
  }

  @Post('applications/:applicationId/reinstate')
  @RequiresPermission('permission.api.manage')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Lift a suspension.' })
  @ApiOkResponse({ type: ApiApplicationResponse })
  @ApiConflictResponse({ description: '`wrong_state`: not suspended.' })
  async reinstate(
    @CurrentUser() principal: Principal,
    @Param() params: AdminApiApplicationParamDto,
  ): Promise<ApiApplication> {
    return translatePublicApiError(async () =>
      this.applications.reinstate(params.applicationId, principal.id),
    );
  }

  /* ------------------------------------------------------------ credentials */

  @Post('keys/:credentialId/revoke')
  @RequiresPermission('permission.api.manage')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Revoke a key — an abuse control, audited.' })
  @ApiNoContentResponse({ description: 'Revoked.' })
  @ApiConflictResponse({ description: '`wrong_state`: already revoked.' })
  async revokeKey(
    @CurrentUser() principal: Principal,
    @Param() params: AdminApiCredentialParamDto,
  ): Promise<void> {
    await translatePublicApiError(async () =>
      this.credentials.adminRevoke('key', params.credentialId, principal.id),
    );
  }

  @Post('oauth-clients/:credentialId/revoke')
  @RequiresPermission('permission.api.manage')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Revoke an OAuth client and every token it holds — audited.' })
  @ApiNoContentResponse({ description: 'Revoked.' })
  @ApiConflictResponse({ description: '`wrong_state`: already revoked.' })
  async revokeClient(
    @CurrentUser() principal: Principal,
    @Param() params: AdminApiCredentialParamDto,
  ): Promise<void> {
    await translatePublicApiError(async () =>
      this.credentials.adminRevoke('client', params.credentialId, principal.id),
    );
  }

  private async found(applicationId: string) {
    const row = await this.store.findApplication(applicationId);
    if (row === null) {
      throw toHttpException(
        new PublicApiRejectedError('not_found', 'There is no such API application.'),
      );
    }
    return row;
  }
}
