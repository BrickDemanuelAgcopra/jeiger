/**
 * `/businesses/:businessId/developer/*` — the developer portal's API (feature
 * map §39: "Developer portal: pick plan, keys, usage & billing"; §36 row 2).
 * Its screens are `apps/business`'s Developer section (P93c).
 *
 * Every route names `permission.developer.manage` at the business (Owner and
 * Administrator hold it by derivation, q748). None carries `@Requires()`:
 * `api.access` is a `quota` cell, and the guard would spend one per request —
 * so the service asks `can('api.access', {consume: false})` of the owner's plan
 * at every write that creates a credential or an application (ADR-118 §3), and
 * the gateway asks it again on every call. Revoking, reading and renaming are
 * never gated: a lapsed plan must not strand a leaked key.
 */

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type {
  ApiApplication,
  ApiKey,
  ApiKeyCreated,
  ApiOauthClient,
  ApiOauthClientCreated,
  ApiUsageReport,
  DeveloperRules,
  PublicApiPlan,
} from '@jeiger/contracts';

import { RequiresPermission } from '../../../config/rbac/roles.guard.js';
import { ConfigStore } from '../../../config/config-store.service.js';
import { CurrentUser } from '../../../identity/current-user.decorator.js';
import type { Principal } from '../../../identity/identity.types.js';
import { ApiAccessService } from '../access/api-access.service.js';
import { ApplicationService } from '../applications/application.service.js';
import { CredentialService } from '../credentials/credential.service.js';
import { ApiPlanService } from '../plans/api-plan.service.js';
import { DEVELOPER_PERMISSION } from '../public-api.constants.js';
import {
  ApiApplicationBodyDto,
  ApiApplicationParamDto,
  ApiApplicationResponse,
  ApiCredentialParamDto,
  ApiKeyBodyDto,
  ApiKeyCreatedResponse,
  ApiKeyResponse,
  ApiOauthClientBodyDto,
  ApiOauthClientCreatedResponse,
  ApiOauthClientResponse,
  ApiPlanResponse,
  ApiUsageQueryDto,
  ApiUsageReportResponse,
  DeveloperRulesResponse,
} from '../public-api.dto.js';
import { translatePublicApiError } from '../public-api.errors.js';
import { businessOwner } from '../public-api.owner.js';
import { UsageReadService } from '../usage/usage-read.service.js';

const SCOPE = { scopeParam: 'businessId' } as const;
const ACCESS_DENIED = {
  description:
    '`access_denied`: the business’s plan does not include API access (`details.denied` is the ' +
    '`can()` step, `details.upgradePath` a plan id), or the caller lacks `permission.developer.manage`.',
};

@ApiTags('developer')
@ApiBearerAuth()
@Controller({ path: 'businesses/:businessId/developer', version: '1' })
export class DeveloperController {
  constructor(
    private readonly plans: ApiPlanService,
    private readonly applications: ApplicationService,
    private readonly credentials: CredentialService,
    private readonly usage: UsageReadService,
    private readonly access: ApiAccessService,
    private readonly config: ConfigStore,
  ) {}

  /**
   * P93c: what the portal's forms are bounded by, from the owner of the rules
   * (P83d) — above all whether the business may hold credentials at all, which
   * is asked of the **listing owner's** plan with its categories and country
   * (`ApiAccessService.decide`, the question every credential write asks) and
   * which `GET /me/can` cannot ask for a member who is not the owner. A view:
   * the refusal stays the write's.
   */
  @Get('rules')
  @RequiresPermission(DEVELOPER_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'API access, the served versions and the caps the portal draws.' })
  @ApiOkResponse({ type: DeveloperRulesResponse })
  async rules(@Param('businessId', ParseUUIDPipe) businessId: string): Promise<DeveloperRules> {
    const [decision, supported, deprecated, applicationsMax, credentialsMax] = await Promise.all([
      this.access.decide(businessOwner(businessId)),
      this.config.get('api.supported_versions'),
      this.config.get('api.deprecated_versions'),
      this.config.get('public_api.applications_max_per_business'),
      this.config.get('public_api.credentials_max_per_application'),
    ]);
    return {
      access: decision.allowed
        ? { allowed: true, reason: null, upgradePath: null }
        : { allowed: false, reason: decision.reason, upgradePath: decision.upgradePath ?? null },
      supportedVersions: [...supported],
      deprecatedVersions: [...deprecated],
      applicationsMax,
      credentialsMaxPerApplication: credentialsMax,
    };
  }

  @Get('plans')
  @RequiresPermission(DEVELOPER_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'The API tiers on sale.' })
  @ApiOkResponse({ type: [ApiPlanResponse] })
  async onSale(): Promise<PublicApiPlan[]> {
    return this.plans.onSale();
  }

  /* ----------------------------------------------------------- applications */

  @Get('applications')
  @RequiresPermission(DEVELOPER_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'This business’s API applications.' })
  @ApiOkResponse({ type: [ApiApplicationResponse] })
  async applicationsOf(
    @Param('businessId', ParseUUIDPipe) businessId: string,
  ): Promise<ApiApplication[]> {
    return this.applications.list(businessOwner(businessId));
  }

  @Post('applications')
  @RequiresPermission(DEVELOPER_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'Create an API application on a tier and a version.',
    description: 'Asks `api.access` of the business’s plan first.',
  })
  @ApiCreatedResponse({ type: ApiApplicationResponse })
  @ApiForbiddenResponse(ACCESS_DENIED)
  @ApiConflictResponse({
    description:
      '`plan_unavailable`, `version_unsupported` (`details.supported`) or `limit_reached`.',
  })
  async create(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @CurrentUser() principal: Principal,
    @Body() body: ApiApplicationBodyDto,
  ): Promise<ApiApplication> {
    return translatePublicApiError(async () =>
      this.applications.create(businessOwner(businessId), body, principal.id),
    );
  }

  @Put('applications/:applicationId')
  @RequiresPermission(DEVELOPER_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'Rename an application, or move it to another tier or version.' })
  @ApiOkResponse({ type: ApiApplicationResponse })
  @ApiConflictResponse({ description: '`plan_unavailable` or `version_unsupported`.' })
  async update(
    @Param() params: ApiApplicationParamDto,
    @Body() body: ApiApplicationBodyDto,
  ): Promise<ApiApplication> {
    return translatePublicApiError(async () =>
      this.applications.update(businessOwner(params.businessId), params.applicationId, body),
    );
  }

  @Get('applications/:applicationId/usage')
  @RequiresPermission(DEVELOPER_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'Calls per day and resource in a month, and the month’s rollup once it has run.',
  })
  @ApiOkResponse({ type: ApiUsageReportResponse })
  async usageOf(
    @Param() params: ApiApplicationParamDto,
    @Query() query: ApiUsageQueryDto,
  ): Promise<ApiUsageReport> {
    return translatePublicApiError(async () => {
      await this.applications.owned(businessOwner(params.businessId), params.applicationId);
      return this.usage.report(params.applicationId, query.month);
    });
  }

  /* ------------------------------------------------------------------- keys */

  @Get('applications/:applicationId/keys')
  @RequiresPermission(DEVELOPER_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'The application’s API keys. Never their secrets.' })
  @ApiOkResponse({ type: [ApiKeyResponse] })
  async keys(@Param() params: ApiApplicationParamDto): Promise<ApiKey[]> {
    return translatePublicApiError(async () =>
      this.credentials.keys(businessOwner(params.businessId), params.applicationId),
    );
  }

  @Post('applications/:applicationId/keys')
  @RequiresPermission(DEVELOPER_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'Create an API key. The secret is in this answer and nowhere else, ever.',
  })
  @ApiCreatedResponse({ type: ApiKeyCreatedResponse })
  @ApiForbiddenResponse(ACCESS_DENIED)
  @ApiUnprocessableEntityResponse({
    description:
      '`invalid`: a scope the tier does not include (`not_in_plan`) or a malformed range.',
  })
  @ApiConflictResponse({
    description: '`limit_reached`, or `wrong_state` for a suspended application.',
  })
  async createKey(
    @Param() params: ApiApplicationParamDto,
    @CurrentUser() principal: Principal,
    @Body() body: ApiKeyBodyDto,
  ): Promise<ApiKeyCreated> {
    return translatePublicApiError(async () =>
      this.credentials.createKey(
        businessOwner(params.businessId),
        params.applicationId,
        body,
        principal.id,
      ),
    );
  }

  @Delete('applications/:applicationId/keys/:credentialId')
  @RequiresPermission(DEVELOPER_PERMISSION, SCOPE)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Revoke an API key. Effective on its next call.' })
  @ApiNoContentResponse({ description: 'Revoked.' })
  @ApiConflictResponse({ description: '`wrong_state`: already revoked.' })
  async revokeKey(
    @Param() params: ApiCredentialParamDto,
    @CurrentUser() principal: Principal,
  ): Promise<void> {
    await translatePublicApiError(async () =>
      this.credentials.revoke(
        'key',
        businessOwner(params.businessId),
        params.applicationId,
        params.credentialId,
        principal.id,
      ),
    );
  }

  /* ---------------------------------------------------------- OAuth clients */

  @Get('applications/:applicationId/oauth-clients')
  @RequiresPermission(DEVELOPER_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'The application’s OAuth clients. Never their secrets.' })
  @ApiOkResponse({ type: [ApiOauthClientResponse] })
  async clients(@Param() params: ApiApplicationParamDto): Promise<ApiOauthClient[]> {
    return translatePublicApiError(async () =>
      this.credentials.clients(businessOwner(params.businessId), params.applicationId),
    );
  }

  @Post('applications/:applicationId/oauth-clients')
  @RequiresPermission(DEVELOPER_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'Create an OAuth client for the client-credentials grant. The secret is shown once.',
  })
  @ApiCreatedResponse({ type: ApiOauthClientCreatedResponse })
  @ApiForbiddenResponse(ACCESS_DENIED)
  @ApiUnprocessableEntityResponse({ description: '`invalid`: a scope the tier does not include.' })
  @ApiConflictResponse({
    description: '`limit_reached`, or `wrong_state` for a suspended application.',
  })
  async createClient(
    @Param() params: ApiApplicationParamDto,
    @CurrentUser() principal: Principal,
    @Body() body: ApiOauthClientBodyDto,
  ): Promise<ApiOauthClientCreated> {
    return translatePublicApiError(async () =>
      this.credentials.createClient(
        businessOwner(params.businessId),
        params.applicationId,
        body,
        principal.id,
      ),
    );
  }

  @Delete('applications/:applicationId/oauth-clients/:credentialId')
  @RequiresPermission(DEVELOPER_PERMISSION, SCOPE)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Revoke an OAuth client, and with it every token it holds.' })
  @ApiNoContentResponse({ description: 'Revoked.' })
  @ApiConflictResponse({ description: '`wrong_state`: already revoked.' })
  async revokeClient(
    @Param() params: ApiCredentialParamDto,
    @CurrentUser() principal: Principal,
  ): Promise<void> {
    await translatePublicApiError(async () =>
      this.credentials.revoke(
        'client',
        businessOwner(params.businessId),
        params.applicationId,
        params.credentialId,
        principal.id,
      ),
    );
  }
}
