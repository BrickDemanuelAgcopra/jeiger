/**
 * `/organizations/:organizationId/developer/webhooks` — an enterprise
 * organization's **data feeds** (P101b · `ADS-3`; feature map §27 row 1 "data
 * feeds", Super Admin "feed manager"; ADR-142 §2).
 *
 * A feed is P91c's signed webhook owned by the organization: the same topics,
 * signature, retries and log as a listing's own endpoint, hearing every topic
 * about a listing that is the organization's **active** location when the
 * event happens. It carries ids, as every webhook does; the CRM fetches the
 * rest with the location's own API key (an organization-owned key is q968).
 *
 * Every route names `permission.developer.manage` at the organization.
 * Registering also carries `@Requires('enterprise.feeds')` (flag
 * `enterprise_data_feeds`); the service still asks `outbound_webhooks`.
 * Editing, rotating, deleting, reading and resending are never gated by the
 * plan — a lapse stops new feeds and strands nothing (the P91c posture).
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
  Patch,
  Post,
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
  WebhookDelivery,
  WebhookDeliveryDetail,
  WebhookEndpoint,
  WebhookEndpointWithSecret,
} from '@jeiger/contracts';

import { RequiresPermission } from '../../config/rbac/roles.guard.js';
import { Requires } from '../../entitlement/can/requires.decorator.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { WEBHOOK_INVALID, updateOf } from './business-webhooks.controller.js';
import { WebhookEndpointService, type WebhookDeliveryPage } from './webhook-endpoint.service.js';
import { translateWebhookError } from './webhook-errors.js';
import { webhookTopicViews, type WebhookTopicView } from './webhook-routes.js';
import {
  CreateWebhookEndpointDto,
  OrganizationWebhookDeliveryParamDto,
  OrganizationWebhookEndpointParamDto,
  UpdateWebhookEndpointDto,
  WebhookDeliveriesQueryDto,
  WebhookDeliveryDetailResponse,
  WebhookDeliveryPageResponse,
  WebhookDeliveryResponse,
  WebhookEndpointResponse,
  WebhookEndpointWithSecretResponse,
  WebhookTopicResponse,
} from './webhook.dto.js';
import { WithOrganizationContext } from '../../business/organizations/organization-context.guard.js';

const PERMISSION = 'permission.developer.manage';
const SCOPE = { scopeParam: 'organizationId' } as const;

const owner = (organizationId: string) => ({ type: 'organization' as const, organizationId });

@ApiTags('developer')
@ApiBearerAuth()
@WithOrganizationContext()
@Controller({ path: 'organizations/:organizationId/developer', version: '1' })
export class OrganizationWebhooksController {
  constructor(private readonly endpoints: WebhookEndpointService) {}

  @Get('webhook-topics')
  @RequiresPermission(PERMISSION, SCOPE)
  @ApiOperation({ summary: 'The topics a feed may hear, and the fields each carries.' })
  @ApiOkResponse({ type: [WebhookTopicResponse] })
  topics(): WebhookTopicView[] {
    return webhookTopicViews();
  }

  @Get('webhooks')
  @RequiresPermission(PERMISSION, SCOPE)
  @ApiOperation({ summary: 'This organization’s feeds.' })
  @ApiOkResponse({ type: [WebhookEndpointResponse] })
  async list(
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
  ): Promise<WebhookEndpoint[]> {
    return this.endpoints.list(owner(organizationId));
  }

  @Post('webhooks')
  @Requires('enterprise.feeds')
  @RequiresPermission(PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'Register a feed for every location. The signing secret is in this answer only.',
  })
  @ApiCreatedResponse({ type: WebhookEndpointWithSecretResponse })
  @ApiForbiddenResponse({ description: '`flag`: outbound webhooks are switched off.' })
  @ApiConflictResponse({ description: '`limit_reached`: `webhooks.max_endpoints_per_owner`.' })
  @ApiUnprocessableEntityResponse(WEBHOOK_INVALID)
  async create(
    @CurrentUser() principal: Principal,
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Body() body: CreateWebhookEndpointDto,
  ): Promise<WebhookEndpointWithSecret> {
    return translateWebhookError(async () =>
      this.endpoints.create(
        owner(organizationId),
        { url: body.url, description: body.description ?? null, topics: body.topics },
        { userId: principal.id, admin: false },
      ),
    );
  }

  @Patch('webhooks/:endpointId')
  @RequiresPermission(PERMISSION, SCOPE)
  @ApiOperation({ summary: 'Change a feed’s URL, description, topics or status.' })
  @ApiOkResponse({ type: WebhookEndpointResponse })
  @ApiUnprocessableEntityResponse(WEBHOOK_INVALID)
  async update(
    @CurrentUser() principal: Principal,
    @Param() params: OrganizationWebhookEndpointParamDto,
    @Body() body: UpdateWebhookEndpointDto,
  ): Promise<WebhookEndpoint> {
    return translateWebhookError(async () =>
      this.endpoints.update(owner(params.organizationId), params.endpointId, updateOf(body), {
        userId: principal.id,
        admin: false,
      }),
    );
  }

  @Post('webhooks/:endpointId/rotate-secret')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(PERMISSION, SCOPE)
  @ApiOperation({ summary: 'Replace the signing secret. The old one stops verifying at once.' })
  @ApiOkResponse({ type: WebhookEndpointWithSecretResponse })
  async rotate(
    @CurrentUser() principal: Principal,
    @Param() params: OrganizationWebhookEndpointParamDto,
  ): Promise<WebhookEndpointWithSecret> {
    return translateWebhookError(async () =>
      this.endpoints.rotate(owner(params.organizationId), params.endpointId, {
        userId: principal.id,
        admin: false,
      }),
    );
  }

  @Delete('webhooks/:endpointId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequiresPermission(PERMISSION, SCOPE)
  @ApiOperation({ summary: 'Delete a feed, its deliveries and their log.' })
  @ApiNoContentResponse()
  async remove(
    @CurrentUser() principal: Principal,
    @Param() params: OrganizationWebhookEndpointParamDto,
  ): Promise<void> {
    await translateWebhookError(async () =>
      this.endpoints.remove(owner(params.organizationId), params.endpointId, {
        userId: principal.id,
        admin: false,
      }),
    );
  }

  @Get('webhooks/:endpointId/deliveries')
  @RequiresPermission(PERMISSION, SCOPE)
  @ApiOperation({ summary: 'What was sent to a feed, newest first.' })
  @ApiOkResponse({ type: WebhookDeliveryPageResponse })
  async deliveries(
    @Param() params: OrganizationWebhookEndpointParamDto,
    @Query() query: WebhookDeliveriesQueryDto,
  ): Promise<WebhookDeliveryPage> {
    return translateWebhookError(async () =>
      this.endpoints.deliveries(owner(params.organizationId), params.endpointId, query),
    );
  }

  @Get('webhooks/:endpointId/deliveries/:deliveryId')
  @RequiresPermission(PERMISSION, SCOPE)
  @ApiOperation({ summary: 'One delivery: the payload sent and every attempt.' })
  @ApiOkResponse({ type: WebhookDeliveryDetailResponse })
  async delivery(
    @Param() params: OrganizationWebhookDeliveryParamDto,
  ): Promise<WebhookDeliveryDetail> {
    return translateWebhookError(async () =>
      this.endpoints.delivery(owner(params.organizationId), params.endpointId, params.deliveryId),
    );
  }

  @Post('webhooks/:endpointId/deliveries/:deliveryId/redeliver')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(PERMISSION, SCOPE)
  @ApiOperation({ summary: 'Send a finished delivery again, with a fresh retry schedule.' })
  @ApiOkResponse({ type: WebhookDeliveryResponse })
  @ApiConflictResponse({
    description: '`wrong_state`: still pending, or the feed is disabled.',
  })
  async redeliver(
    @CurrentUser() principal: Principal,
    @Param() params: OrganizationWebhookDeliveryParamDto,
  ): Promise<WebhookDelivery> {
    return translateWebhookError(async () =>
      this.endpoints.redeliver(owner(params.organizationId), params.endpointId, params.deliveryId, {
        userId: principal.id,
        admin: false,
      }),
    );
  }
}
