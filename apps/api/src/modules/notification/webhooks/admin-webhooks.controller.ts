/**
 * `/admin/integrations/webhooks` — every outbound webhook endpoint, and the
 * platform's own (P91c · `INT-1`; feature map §36 row 1, §40 Integrations ▸
 * Webhooks). The console is TASK-091d.
 *
 * Reads ask `permission.api.read`; writes `permission.api.manage`, audited in
 * their transaction. An operator registers only **platform** endpoints here
 * (a business registers its own); editing, disabling, rotating, deleting and
 * resending reach any endpoint, which is how an abusive or broken receiver is
 * stopped.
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

import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { WEBHOOK_INVALID, updateOf } from './business-webhooks.controller.js';
import { WebhookEndpointService, type WebhookDeliveryPage } from './webhook-endpoint.service.js';
import { translateWebhookError } from './webhook-errors.js';
import { webhookTopicViews, type WebhookTopicView } from './webhook-routes.js';
import {
  AdminWebhookEndpointsQueryDto,
  CreateWebhookEndpointDto,
  UpdateWebhookEndpointDto,
  WebhookDeliveriesQueryDto,
  WebhookDeliveryDetailResponse,
  WebhookDeliveryPageResponse,
  WebhookDeliveryParamDto,
  WebhookDeliveryResponse,
  WebhookEndpointParamDto,
  WebhookEndpointResponse,
  WebhookEndpointWithSecretResponse,
  WebhookTopicResponse,
} from './webhook.dto.js';

const ANY = { type: 'any' } as const;

@ApiTags('admin-integrations')
@ApiBearerAuth()
@Controller({ path: 'admin/integrations', version: '1' })
@AdminOnly()
export class AdminWebhooksController {
  constructor(private readonly endpoints: WebhookEndpointService) {}

  @Get('webhook-topics')
  @RequiresPermission('permission.api.read')
  @ApiOperation({ summary: 'The topics an endpoint may hear, and the fields each carries.' })
  @ApiOkResponse({ type: [WebhookTopicResponse] })
  topics(): WebhookTopicView[] {
    return webhookTopicViews();
  }

  @Get('webhooks')
  @RequiresPermission('permission.api.read')
  @ApiOperation({ summary: 'Every webhook endpoint, optionally one owner type or business.' })
  @ApiOkResponse({ type: [WebhookEndpointResponse] })
  async list(@Query() query: AdminWebhookEndpointsQueryDto): Promise<WebhookEndpoint[]> {
    return this.endpoints.listAll({
      ownerType: query.ownerType,
      businessId: query.businessId,
      organizationId: query.organizationId,
    });
  }

  @Post('webhooks')
  @RequiresPermission('permission.api.manage')
  @ApiOperation({
    summary: 'Register a platform endpoint: it hears its topics for every business.',
  })
  @ApiCreatedResponse({ type: WebhookEndpointWithSecretResponse })
  @ApiForbiddenResponse({ description: '`flag`: outbound webhooks are switched off.' })
  @ApiConflictResponse({ description: '`limit_reached`: `webhooks.max_endpoints_per_owner`.' })
  @ApiUnprocessableEntityResponse(WEBHOOK_INVALID)
  async create(
    @CurrentUser() principal: Principal,
    @Body() body: CreateWebhookEndpointDto,
  ): Promise<WebhookEndpointWithSecret> {
    return translateWebhookError(async () =>
      this.endpoints.create(
        { type: 'platform' },
        { url: body.url, description: body.description ?? null, topics: body.topics },
        { userId: principal.id, admin: true },
      ),
    );
  }

  @Patch('webhooks/:endpointId')
  @RequiresPermission('permission.api.manage')
  @ApiOperation({ summary: 'Change any endpoint — disabling one stops its deliveries.' })
  @ApiOkResponse({ type: WebhookEndpointResponse })
  @ApiUnprocessableEntityResponse(WEBHOOK_INVALID)
  async update(
    @CurrentUser() principal: Principal,
    @Param() params: WebhookEndpointParamDto,
    @Body() body: UpdateWebhookEndpointDto,
  ): Promise<WebhookEndpoint> {
    return translateWebhookError(async () =>
      this.endpoints.update(ANY, params.endpointId, updateOf(body), {
        userId: principal.id,
        admin: true,
      }),
    );
  }

  @Post('webhooks/:endpointId/rotate-secret')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission('permission.api.manage')
  @ApiOperation({ summary: 'Replace an endpoint’s signing secret.' })
  @ApiOkResponse({ type: WebhookEndpointWithSecretResponse })
  async rotate(
    @CurrentUser() principal: Principal,
    @Param() params: WebhookEndpointParamDto,
  ): Promise<WebhookEndpointWithSecret> {
    return translateWebhookError(async () =>
      this.endpoints.rotate(ANY, params.endpointId, { userId: principal.id, admin: true }),
    );
  }

  @Delete('webhooks/:endpointId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequiresPermission('permission.api.manage')
  @ApiOperation({ summary: 'Delete any endpoint, its deliveries and their log.' })
  @ApiNoContentResponse()
  async remove(
    @CurrentUser() principal: Principal,
    @Param() params: WebhookEndpointParamDto,
  ): Promise<void> {
    await translateWebhookError(async () =>
      this.endpoints.remove(ANY, params.endpointId, { userId: principal.id, admin: true }),
    );
  }

  @Get('webhooks/:endpointId/deliveries')
  @RequiresPermission('permission.api.read')
  @ApiOperation({ summary: 'What was sent to an endpoint, newest first.' })
  @ApiOkResponse({ type: WebhookDeliveryPageResponse })
  async deliveries(
    @Param() params: WebhookEndpointParamDto,
    @Query() query: WebhookDeliveriesQueryDto,
  ): Promise<WebhookDeliveryPage> {
    return translateWebhookError(async () =>
      this.endpoints.deliveries(ANY, params.endpointId, query),
    );
  }

  @Get('webhooks/:endpointId/deliveries/:deliveryId')
  @RequiresPermission('permission.api.read')
  @ApiOperation({ summary: 'One delivery: the payload sent and every attempt.' })
  @ApiOkResponse({ type: WebhookDeliveryDetailResponse })
  async delivery(@Param() params: WebhookDeliveryParamDto): Promise<WebhookDeliveryDetail> {
    return translateWebhookError(async () =>
      this.endpoints.delivery(ANY, params.endpointId, params.deliveryId),
    );
  }

  @Post('webhooks/:endpointId/deliveries/:deliveryId/redeliver')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission('permission.api.manage')
  @ApiOperation({ summary: 'Send a finished delivery again, with a fresh retry schedule.' })
  @ApiOkResponse({ type: WebhookDeliveryResponse })
  @ApiConflictResponse({
    description: '`wrong_state`: still pending, or the endpoint is disabled.',
  })
  async redeliver(
    @CurrentUser() principal: Principal,
    @Param() params: WebhookDeliveryParamDto,
  ): Promise<WebhookDelivery> {
    return translateWebhookError(async () =>
      this.endpoints.redeliver(ANY, params.endpointId, params.deliveryId, {
        userId: principal.id,
        admin: true,
      }),
    );
  }
}
