/**
 * `/admin/integrations/providers` and `/admin/integrations/errors` (P91c ·
 * `INT-1`; feature map §36 row 1 "keys, rate limits, provider priority …
 * error logs"; §40 Integrations). The console is TASK-091d.
 *
 * Reads ask `permission.api.read` (non-mutating: the Read-only Auditor sees the
 * registry, never a secret); writes `permission.api.manage`, audited in their
 * transaction. No route returns a credential or an environment value — only
 * whether one is present.
 */

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpException,
  NotFoundException,
  Param,
  Patch,
  Put,
  Query,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import type { IntegrationProvider, IntegrationProviderKey } from '@jeiger/contracts';

import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { AdminOnly, RequiresPermission } from '../rbac/roles.guard.js';
import {
  IntegrationAdminService,
  IntegrationRejectedError,
  type IntegrationErrorPage,
} from './integration-admin.service.js';
import {
  IntegrationErrorPageResponse,
  IntegrationErrorsQueryDto,
  IntegrationProviderParamDto,
  IntegrationProviderResponse,
  SetIntegrationCredentialDto,
  UpdateIntegrationProviderDto,
} from './integrations.dto.js';

const INVALID = {
  description:
    '`invalid`: `details.fieldErrors` names each refused field (`priority` `failover_unsupported`, ' +
    '`settings.models.embed`, `credential` `secret_is_environment`).',
};

async function translated<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof IntegrationRejectedError) throw toHttp(error);
    throw error;
  }
}

function toHttp(error: IntegrationRejectedError): HttpException {
  const body = { message: error.message, reason: error.reason, fieldErrors: error.fieldErrors };
  return error.reason === 'not_found'
    ? new NotFoundException(body)
    : new UnprocessableEntityException(body);
}

@ApiTags('admin-integrations')
@ApiBearerAuth()
@Controller({ path: 'admin/integrations', version: '1' })
@AdminOnly()
export class AdminIntegrationsController {
  constructor(private readonly integrations: IntegrationAdminService) {}

  @Get('providers')
  @RequiresPermission('permission.api.read')
  @ApiOperation({
    summary: 'Every catalogued provider: enabled, failover priority, rate limit, configured.',
  })
  @ApiOkResponse({ type: [IntegrationProviderResponse] })
  async providers(): Promise<IntegrationProvider[]> {
    return this.integrations.list();
  }

  @Patch('providers/:providerKey')
  @RequiresPermission('permission.api.manage')
  @ApiOperation({
    summary: 'Enable or disable a provider, set its failover priority, rate limit or AI models.',
    description:
      'Applies within fifteen seconds on every process. A primary chosen elsewhere ' +
      '(`notification.email_provider_order`, `geo.geocoder_provider`, `ai.providers`) is still the primary.',
  })
  @ApiOkResponse({ type: IntegrationProviderResponse })
  @ApiUnprocessableEntityResponse(INVALID)
  async update(
    @CurrentUser() principal: Principal,
    @Param() params: IntegrationProviderParamDto,
    @Body() body: UpdateIntegrationProviderDto,
  ): Promise<IntegrationProvider> {
    // A plain object of the fields sent: class-transformer leaves an own
    // `undefined` for every optional one (P88a).
    return translated(async () =>
      this.integrations.update(
        params.providerKey as IntegrationProviderKey,
        {
          ...(body.enabled === undefined ? {} : { enabled: body.enabled }),
          ...(body.priority === undefined ? {} : { priority: body.priority }),
          ...(body.rateLimitPerMinute === undefined
            ? {}
            : { rateLimitPerMinute: body.rateLimitPerMinute }),
          ...(body.settings === undefined ? {} : { settings: body.settings }),
        },
        principal.id,
      ),
    );
  }

  @Put('providers/:providerKey/credential')
  @RequiresPermission('permission.api.manage')
  @ApiOperation({
    summary:
      'Store a provider’s credential, sealed. Only where its secret is not an environment value.',
  })
  @ApiOkResponse({ type: IntegrationProviderResponse })
  @ApiUnprocessableEntityResponse(INVALID)
  async setCredential(
    @CurrentUser() principal: Principal,
    @Param() params: IntegrationProviderParamDto,
    @Body() body: SetIntegrationCredentialDto,
  ): Promise<IntegrationProvider> {
    return translated(async () =>
      this.integrations.setCredential(
        params.providerKey as IntegrationProviderKey,
        body.credential,
        principal.id,
      ),
    );
  }

  @Delete('providers/:providerKey/credential')
  @RequiresPermission('permission.api.manage')
  @ApiOperation({ summary: 'Forget a provider’s stored credential.' })
  @ApiOkResponse({ type: IntegrationProviderResponse })
  async clearCredential(
    @CurrentUser() principal: Principal,
    @Param() params: IntegrationProviderParamDto,
  ): Promise<IntegrationProvider> {
    return translated(async () =>
      this.integrations.clearCredential(params.providerKey as IntegrationProviderKey, principal.id),
    );
  }

  @Get('errors')
  @RequiresPermission('permission.api.read')
  @ApiOperation({
    summary: 'Provider failures, newest first — a code per failure, never a vendor message.',
  })
  @ApiOkResponse({ type: IntegrationErrorPageResponse })
  async errors(@Query() query: IntegrationErrorsQueryDto): Promise<IntegrationErrorPage> {
    return this.integrations.errors(query);
  }
}
