/**
 * `/businesses/:businessId/developer/webhooks` — a business's outbound webhooks
 * (P91c · `INT-1`; feature map §36 row 1). Its screens are the Developer
 * section's Webhooks tab in `apps/business` (P93c).
 *
 * Every route names `permission.developer.manage` at the business (the P91a
 * portal's permission) and carries no `@Requires()`: §29 sells no tier of
 * webhooks, so the `outbound_webhooks` flag is asked in the service, at the
 * create alone.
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
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { WebhookEndpointService, type WebhookDeliveryPage } from './webhook-endpoint.service.js';
import { translateWebhookError } from './webhook-errors.js';
import { webhookTopicViews, type WebhookTopicView } from './webhook-routes.js';
import {
  BusinessWebhookDeliveryParamDto,
  BusinessWebhookEndpointParamDto,
  CreateWebhookEndpointDto,
  UpdateWebhookEndpointDto,
  WebhookDeliveriesQueryDto,
  WebhookDeliveryDetailResponse,
  WebhookDeliveryPageResponse,
  WebhookDeliveryResponse,
  WebhookEndpointResponse,
  WebhookEndpointWithSecretResponse,
  WebhookTopicResponse,
} from './webhook.dto.js';

const PERMISSION = 'permission.developer.manage';
const SCOPE = { scopeParam: 'businessId' } as const;
export const WEBHOOK_INVALID = {
  description:
    '`invalid`: `fieldErrors` names each refused field — `url` with `insecure_scheme`, ' +
    '`forbidden_address`, `forbidden_port`, `dns_failed`; `topics.N` with `unknown_topic`.',
};

@ApiTags('developer')
@ApiBearerAuth()
@Controller({ path: 'businesses/:businessId/developer', version: '1' })
export class BusinessWebhooksController {
  constructor(private readonly endpoints: WebhookEndpointService) {}

  @Get('webhook-topics')
  @RequiresPermission(PERMISSION, SCOPE)
  @ApiOperation({ summary: 'The topics an endpoint may hear, and the fields each carries.' })
  @ApiOkResponse({ type: [WebhookTopicResponse] })
  topics(): WebhookTopicView[] {
    return webhookTopicViews();
  }

  @Get('webhooks')
  @RequiresPermission(PERMISSION, SCOPE)
  @ApiOperation({ summary: 'This business’s webhook endpoints.' })
  @ApiOkResponse({ type: [WebhookEndpointResponse] })
  async list(@Param('businessId', ParseUUIDPipe) businessId: string): Promise<WebhookEndpoint[]> {
    return this.endpoints.list({ type: 'business', businessId });
  }

  @Post('webhooks')
  @RequiresPermission(PERMISSION, SCOPE)
  @ApiOperation({ summary: 'Register an endpoint. The signing secret is in this answer only.' })
  @ApiCreatedResponse({ type: WebhookEndpointWithSecretResponse })
  @ApiForbiddenResponse({ description: '`flag`: outbound webhooks are switched off.' })
  @ApiConflictResponse({ description: '`limit_reached`: `webhooks.max_endpoints_per_owner`.' })
  @ApiUnprocessableEntityResponse(WEBHOOK_INVALID)
  async create(
    @CurrentUser() principal: Principal,
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Body() body: CreateWebhookEndpointDto,
  ): Promise<WebhookEndpointWithSecret> {
    return translateWebhookError(async () =>
      this.endpoints.create(
        { type: 'business', businessId },
        { url: body.url, description: body.description ?? null, topics: body.topics },
        { userId: principal.id, admin: false },
      ),
    );
  }

  @Patch('webhooks/:endpointId')
  @RequiresPermission(PERMISSION, SCOPE)
  @ApiOperation({ summary: 'Change an endpoint’s URL, description, topics or status.' })
  @ApiOkResponse({ type: WebhookEndpointResponse })
  @ApiUnprocessableEntityResponse(WEBHOOK_INVALID)
  async update(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessWebhookEndpointParamDto,
    @Body() body: UpdateWebhookEndpointDto,
  ): Promise<WebhookEndpoint> {
    return translateWebhookError(async () =>
      this.endpoints.update(
        { type: 'business', businessId: params.businessId },
        params.endpointId,
        updateOf(body),
        { userId: principal.id, admin: false },
      ),
    );
  }

  @Post('webhooks/:endpointId/rotate-secret')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(PERMISSION, SCOPE)
  @ApiOperation({ summary: 'Replace the signing secret. The old one stops verifying at once.' })
  @ApiOkResponse({ type: WebhookEndpointWithSecretResponse })
  async rotate(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessWebhookEndpointParamDto,
  ): Promise<WebhookEndpointWithSecret> {
    return translateWebhookError(async () =>
      this.endpoints.rotate(
        { type: 'business', businessId: params.businessId },
        params.endpointId,
        {
          userId: principal.id,
          admin: false,
        },
      ),
    );
  }

  @Delete('webhooks/:endpointId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequiresPermission(PERMISSION, SCOPE)
  @ApiOperation({ summary: 'Delete an endpoint, its deliveries and their log.' })
  @ApiNoContentResponse()
  async remove(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessWebhookEndpointParamDto,
  ): Promise<void> {
    await translateWebhookError(async () =>
      this.endpoints.remove(
        { type: 'business', businessId: params.businessId },
        params.endpointId,
        {
          userId: principal.id,
          admin: false,
        },
      ),
    );
  }

  @Get('webhooks/:endpointId/deliveries')
  @RequiresPermission(PERMISSION, SCOPE)
  @ApiOperation({ summary: 'What was sent to an endpoint, newest first.' })
  @ApiOkResponse({ type: WebhookDeliveryPageResponse })
  async deliveries(
    @Param() params: BusinessWebhookEndpointParamDto,
    @Query() query: WebhookDeliveriesQueryDto,
  ): Promise<WebhookDeliveryPage> {
    return translateWebhookError(async () =>
      this.endpoints.deliveries(
        { type: 'business', businessId: params.businessId },
        params.endpointId,
        query,
      ),
    );
  }

  @Get('webhooks/:endpointId/deliveries/:deliveryId')
  @RequiresPermission(PERMISSION, SCOPE)
  @ApiOperation({ summary: 'One delivery: the payload sent and every attempt.' })
  @ApiOkResponse({ type: WebhookDeliveryDetailResponse })
  async delivery(@Param() params: BusinessWebhookDeliveryParamDto): Promise<WebhookDeliveryDetail> {
    return translateWebhookError(async () =>
      this.endpoints.delivery(
        { type: 'business', businessId: params.businessId },
        params.endpointId,
        params.deliveryId,
      ),
    );
  }

  @Post('webhooks/:endpointId/deliveries/:deliveryId/redeliver')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(PERMISSION, SCOPE)
  @ApiOperation({ summary: 'Send a finished delivery again, with a fresh retry schedule.' })
  @ApiOkResponse({ type: WebhookDeliveryResponse })
  @ApiConflictResponse({
    description: '`wrong_state`: still pending, or the endpoint is disabled.',
  })
  async redeliver(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessWebhookDeliveryParamDto,
  ): Promise<WebhookDelivery> {
    return translateWebhookError(async () =>
      this.endpoints.redeliver(
        { type: 'business', businessId: params.businessId },
        params.endpointId,
        params.deliveryId,
        { userId: principal.id, admin: false },
      ),
    );
  }
}

/** A plain object of the fields sent: class-transformer leaves an own `undefined` for each optional one (P88a). */
export function updateOf(body: UpdateWebhookEndpointDto): {
  url?: string;
  description?: string | null;
  topics?: string[];
  status?: 'active' | 'disabled';
} {
  return {
    ...(body.url === undefined ? {} : { url: body.url }),
    ...(body.description === undefined ? {} : { description: body.description }),
    ...(body.topics === undefined ? {} : { topics: body.topics }),
    ...(body.status === undefined ? {} : { status: body.status }),
  };
}
