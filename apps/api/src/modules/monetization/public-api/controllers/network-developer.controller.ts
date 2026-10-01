/**
 * `/networks/:networkId/developer/*` — a Pro Network's API applications and
 * credentials (P100h · `NET-1`, `MON-3`; feature map §27 "API"; PRD §12 q922;
 * ADR-138). `DeveloperController`'s twin, route for route, over a network
 * owner instead of a business one.
 *
 * Every route names `permission.network.manage` at the network — the Network
 * Admin's permission, as every other network write; a network has no
 * `permission.developer.manage`, and a member group's organizers never reach
 * up to it (ADR-135). None carries `@Requires()`, for the business routes'
 * reason: `api.access` is a `quota` cell, asked with `consume: false` of the
 * network's **founder's** organizer plan at every write that creates something
 * (`ApiAccessService`), and again by the gateway on every call. Revoking,
 * reading and renaming are never gated.
 *
 * A network's credential never carries `leads:read` (`apiScopesForOwner`): a
 * network has no listing for a lead to be about.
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
import { NETWORK_DEVELOPER_PERMISSION } from '../public-api.constants.js';
import {
  ApiApplicationBodyDto,
  ApiApplicationResponse,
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
  NetworkApiApplicationParamDto,
  NetworkApiCredentialParamDto,
} from '../public-api.dto.js';
import { translatePublicApiError } from '../public-api.errors.js';
import { networkOwner } from '../public-api.owner.js';
import { UsageReadService } from '../usage/usage-read.service.js';

const SCOPE = { scopeParam: 'networkId' } as const;
const ACCESS_DENIED = {
  description:
    '`access_denied`: the network is not approved, or its founder’s plan does not include API ' +
    'access (`details.denied` is the `can()` step, `details.upgradePath` a plan id), or the ' +
    'caller lacks `permission.network.manage`.',
};

@ApiTags('developer')
@ApiBearerAuth()
@Controller({ path: 'networks/:networkId/developer', version: '1' })
export class NetworkDeveloperController {
  constructor(
    private readonly plans: ApiPlanService,
    private readonly applications: ApplicationService,
    private readonly credentials: CredentialService,
    private readonly usage: UsageReadService,
    private readonly access: ApiAccessService,
    private readonly config: ConfigStore,
  ) {}

  /** What the network's portal forms are bounded by — above all, whether its founder's plan sells access. */
  @Get('rules')
  @RequiresPermission(NETWORK_DEVELOPER_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'API access, the served versions and the caps, for a network.' })
  @ApiOkResponse({ type: DeveloperRulesResponse })
  async rules(@Param('networkId', ParseUUIDPipe) networkId: string): Promise<DeveloperRules> {
    const [decision, supported, deprecated, applicationsMax, credentialsMax] = await Promise.all([
      this.access.decide(networkOwner(networkId)),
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
  @RequiresPermission(NETWORK_DEVELOPER_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'The API tiers on sale.' })
  @ApiOkResponse({ type: [ApiPlanResponse] })
  async onSale(): Promise<PublicApiPlan[]> {
    return this.plans.onSale();
  }

  /* ----------------------------------------------------------- applications */

  @Get('applications')
  @RequiresPermission(NETWORK_DEVELOPER_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'This network’s API applications.' })
  @ApiOkResponse({ type: [ApiApplicationResponse] })
  async applicationsOf(
    @Param('networkId', ParseUUIDPipe) networkId: string,
  ): Promise<ApiApplication[]> {
    return this.applications.list(networkOwner(networkId));
  }

  @Post('applications')
  @RequiresPermission(NETWORK_DEVELOPER_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'Create a network’s API application on a tier and a version.',
    description: 'Asks `api.access` of the network founder’s organizer plan first.',
  })
  @ApiCreatedResponse({ type: ApiApplicationResponse })
  @ApiForbiddenResponse(ACCESS_DENIED)
  @ApiConflictResponse({
    description:
      '`plan_unavailable`, `version_unsupported` (`details.supported`) or `limit_reached`.',
  })
  async create(
    @Param('networkId', ParseUUIDPipe) networkId: string,
    @CurrentUser() principal: Principal,
    @Body() body: ApiApplicationBodyDto,
  ): Promise<ApiApplication> {
    return translatePublicApiError(async () =>
      this.applications.create(networkOwner(networkId), body, principal.id),
    );
  }

  @Put('applications/:applicationId')
  @RequiresPermission(NETWORK_DEVELOPER_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'Rename an application, or move it to another tier or version.' })
  @ApiOkResponse({ type: ApiApplicationResponse })
  @ApiConflictResponse({ description: '`plan_unavailable` or `version_unsupported`.' })
  async update(
    @Param() params: NetworkApiApplicationParamDto,
    @Body() body: ApiApplicationBodyDto,
  ): Promise<ApiApplication> {
    return translatePublicApiError(async () =>
      this.applications.update(networkOwner(params.networkId), params.applicationId, body),
    );
  }

  @Get('applications/:applicationId/usage')
  @RequiresPermission(NETWORK_DEVELOPER_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'Calls per day and resource in a month, and the month’s rollup once it has run.',
  })
  @ApiOkResponse({ type: ApiUsageReportResponse })
  async usageOf(
    @Param() params: NetworkApiApplicationParamDto,
    @Query() query: ApiUsageQueryDto,
  ): Promise<ApiUsageReport> {
    return translatePublicApiError(async () => {
      await this.applications.owned(networkOwner(params.networkId), params.applicationId);
      return this.usage.report(params.applicationId, query.month);
    });
  }

  /* ------------------------------------------------------------------- keys */

  @Get('applications/:applicationId/keys')
  @RequiresPermission(NETWORK_DEVELOPER_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'The application’s API keys. Never their secrets.' })
  @ApiOkResponse({ type: [ApiKeyResponse] })
  async keys(@Param() params: NetworkApiApplicationParamDto): Promise<ApiKey[]> {
    return translatePublicApiError(async () =>
      this.credentials.keys(networkOwner(params.networkId), params.applicationId),
    );
  }

  @Post('applications/:applicationId/keys')
  @RequiresPermission(NETWORK_DEVELOPER_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'Create an API key. The secret is in this answer and nowhere else, ever.',
  })
  @ApiCreatedResponse({ type: ApiKeyCreatedResponse })
  @ApiForbiddenResponse(ACCESS_DENIED)
  @ApiUnprocessableEntityResponse({
    description:
      '`invalid`: a scope a network cannot hold (`not_for_owner` — `leads:read`), a scope the ' +
      'tier does not include (`not_in_plan`), or a malformed range.',
  })
  @ApiConflictResponse({
    description: '`limit_reached`, or `wrong_state` for a suspended application.',
  })
  async createKey(
    @Param() params: NetworkApiApplicationParamDto,
    @CurrentUser() principal: Principal,
    @Body() body: ApiKeyBodyDto,
  ): Promise<ApiKeyCreated> {
    return translatePublicApiError(async () =>
      this.credentials.createKey(
        networkOwner(params.networkId),
        params.applicationId,
        body,
        principal.id,
      ),
    );
  }

  @Delete('applications/:applicationId/keys/:credentialId')
  @RequiresPermission(NETWORK_DEVELOPER_PERMISSION, SCOPE)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Revoke an API key. Effective on its next call.' })
  @ApiNoContentResponse({ description: 'Revoked.' })
  @ApiConflictResponse({ description: '`wrong_state`: already revoked.' })
  async revokeKey(
    @Param() params: NetworkApiCredentialParamDto,
    @CurrentUser() principal: Principal,
  ): Promise<void> {
    await translatePublicApiError(async () =>
      this.credentials.revoke(
        'key',
        networkOwner(params.networkId),
        params.applicationId,
        params.credentialId,
        principal.id,
      ),
    );
  }

  /* ---------------------------------------------------------- OAuth clients */

  @Get('applications/:applicationId/oauth-clients')
  @RequiresPermission(NETWORK_DEVELOPER_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'The application’s OAuth clients. Never their secrets.' })
  @ApiOkResponse({ type: [ApiOauthClientResponse] })
  async clients(@Param() params: NetworkApiApplicationParamDto): Promise<ApiOauthClient[]> {
    return translatePublicApiError(async () =>
      this.credentials.clients(networkOwner(params.networkId), params.applicationId),
    );
  }

  @Post('applications/:applicationId/oauth-clients')
  @RequiresPermission(NETWORK_DEVELOPER_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'Create an OAuth client for the client-credentials grant. The secret is shown once.',
  })
  @ApiCreatedResponse({ type: ApiOauthClientCreatedResponse })
  @ApiForbiddenResponse(ACCESS_DENIED)
  @ApiUnprocessableEntityResponse({
    description: '`invalid`: a scope a network cannot hold, or one the tier does not include.',
  })
  @ApiConflictResponse({
    description: '`limit_reached`, or `wrong_state` for a suspended application.',
  })
  async createClient(
    @Param() params: NetworkApiApplicationParamDto,
    @CurrentUser() principal: Principal,
    @Body() body: ApiOauthClientBodyDto,
  ): Promise<ApiOauthClientCreated> {
    return translatePublicApiError(async () =>
      this.credentials.createClient(
        networkOwner(params.networkId),
        params.applicationId,
        body,
        principal.id,
      ),
    );
  }

  @Delete('applications/:applicationId/oauth-clients/:credentialId')
  @RequiresPermission(NETWORK_DEVELOPER_PERMISSION, SCOPE)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Revoke an OAuth client, and with it every token it holds.' })
  @ApiNoContentResponse({ description: 'Revoked.' })
  @ApiConflictResponse({ description: '`wrong_state`: already revoked.' })
  async revokeClient(
    @Param() params: NetworkApiCredentialParamDto,
    @CurrentUser() principal: Principal,
  ): Promise<void> {
    await translatePublicApiError(async () =>
      this.credentials.revoke(
        'client',
        networkOwner(params.networkId),
        params.applicationId,
        params.credentialId,
        principal.id,
      ),
    );
  }
}
