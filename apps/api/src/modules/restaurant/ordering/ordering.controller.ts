/**
 * Ordering from three doors (P98a · `RST-3`; ADR-132):
 *
 * - **`OrderingLinksController`** — the dashboard links a delivery, takeout or
 *   catering provider. `permission.menu.manage` at the business (q886); no
 *   plan sells ordering, so no feature key, and the service asks the
 *   `restaurant` switch. Unlinking is never gated.
 * - **`RestaurantMenusController`** — what a guest reads on the listing (the
 *   menus, the Order options) and the Order tap itself. `@Public()`: a guest
 *   who is not signed in still reads a menu and still orders. The tap is a
 *   `beacon` in the gate sweep — it records a surface, never a person, and the
 *   bearer credential it mints (the referral id) is only worth anything to a
 *   provider that reports the order back.
 * - **`OrderingWebhookController`** — a provider reporting orders, verified by
 *   the adapter's own signature over the raw body (`signed-callback`).
 *
 * Neither guest door carries an `@Requires()`: §29 sells ordering to no tier,
 * a guest holds no plan to ask, and the provider callback has no principal at
 * all — the sweep waives the tap as `beacon` and the callback as
 * `signed-callback`.
 *
 * Three controllers rather than one because a `@Public()` route under a
 * class-level `@ApiBearerAuth()` publishes a bearer requirement the contract
 * sweep refuses (P86b).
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
  Req,
  ServiceUnavailableException,
  Logger,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiExcludeEndpoint,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength } from 'class-validator';
import {
  ORDER_REFERRAL_SURFACES,
  ORDERING_MODES,
  type OrderReferral,
  type OrderReferralSurface,
  type OrderingLink,
  type OrderingLinkList,
  type OrderingMode,
  type PublicMenuList,
  type PublicOrdering,
} from '@jeiger/contracts';

import { Public } from '../../../common/decorators/public.decorator.js';
import { WithBusinessCategoryContext } from '../../business/category-context.guard.js';
import { RequiresPermission } from '../../config/rbac/roles.guard.js';
import { buildFlagContext } from '../../flags/flag-context.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { answer } from '../restaurant.errors.js';
import type { RestaurantHttpRequest } from '../restaurants.controller.js';
import { MENU_PERMISSION } from '../menus/menus.controller.js';
import { plain } from '../menus/menu.dto.js';
import { MenuService } from '../menus/menu.service.js';
import { OrderingService } from './ordering.service.js';

const SCOPE = { scopeParam: 'businessId' } as const;

export class OrderingLinkWriteDto {
  @ApiProperty({ example: 'direct', description: 'A provider `GET …/ordering/links` offers.' })
  @IsString()
  @Matches(/^[a-z][a-z0-9_]{1,39}$/u)
  provider!: string;

  @ApiProperty({ enum: ORDERING_MODES })
  @IsIn(ORDERING_MODES)
  mode!: OrderingMode;

  @ApiProperty({
    maxLength: 500,
    description:
      'What the provider knows the restaurant by; for `direct`, its https ordering page.',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  externalRef!: string;
}

export class OrderReferralCreateDto {
  @ApiProperty({ format: 'uuid', description: 'One of `GET …/ordering`’s options.' })
  @IsUUID()
  linkId!: string;

  @ApiPropertyOptional({ enum: ORDER_REFERRAL_SURFACES, default: 'business_page' })
  @IsOptional()
  @IsIn(ORDER_REFERRAL_SURFACES)
  surface?: OrderReferralSurface;
}

@ApiTags('business-ordering')
@ApiBearerAuth()
@WithBusinessCategoryContext()
@Controller({ path: 'businesses/:businessId/ordering', version: '1' })
export class OrderingLinksController {
  constructor(private readonly ordering: OrderingService) {}

  @Get('links')
  @RequiresPermission(MENU_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'The restaurant’s ordering links and the providers it may link.' })
  @ApiOkResponse({ description: '`{ links, providers }`.' })
  async links(@Param('businessId', ParseUUIDPipe) businessId: string): Promise<OrderingLinkList> {
    return answer(() => this.ordering.links(businessId));
  }

  @Post('links')
  @RequiresPermission(MENU_PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'Link a delivery, takeout or catering provider.',
    description: 'One active link per provider and mode; `duplicate_link` (409) otherwise.',
  })
  @ApiCreatedResponse({ description: 'The link.' })
  async link(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @CurrentUser() principal: Principal,
    @Req() request: RestaurantHttpRequest,
    @Body() body: OrderingLinkWriteDto,
  ): Promise<OrderingLink> {
    return answer(() =>
      this.ordering.link(
        { userId: principal.id, flags: buildFlagContext(request) },
        businessId,
        plain(body),
      ),
    );
  }

  @Post('links/:linkId/archive')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequiresPermission(MENU_PERMISSION, SCOPE)
  @ApiOperation({ summary: 'Stop offering a link. Never gated.' })
  @ApiNoContentResponse({ description: 'Archived.' })
  async unlink(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('linkId', ParseUUIDPipe) linkId: string,
    @CurrentUser() principal: Principal,
    @Req() request: RestaurantHttpRequest,
  ): Promise<void> {
    await answer(() =>
      this.ordering.unlink(
        { userId: principal.id, flags: buildFlagContext(request) },
        businessId,
        linkId,
      ),
    );
  }
}

@ApiTags('restaurants')
@Controller({ path: 'restaurants/:businessId', version: '1' })
export class RestaurantMenusController {
  constructor(
    private readonly menus: MenuService,
    private readonly ordering: OrderingService,
  ) {}

  @Get('menus')
  @Public()
  @ApiOperation({
    summary: 'The restaurant’s menus: sections, dishes, prices, dietary marks, approved photos.',
  })
  @ApiOkResponse({ description: '`{ menus }`; empty when there is nothing to show here.' })
  async menusOf(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Req() request: RestaurantHttpRequest,
  ): Promise<PublicMenuList> {
    return answer(() => this.menus.publicMenus(businessId, buildFlagContext(request)));
  }

  @Get('ordering')
  @Public()
  @ApiOperation({ summary: 'What the Order button offers: delivery, takeout, catering links.' })
  @ApiOkResponse({ description: '`{ options }`; empty when the restaurant takes no orders here.' })
  async orderingOptions(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Req() request: RestaurantHttpRequest,
  ): Promise<PublicOrdering> {
    return answer(() => this.ordering.publicOptions(businessId, buildFlagContext(request)));
  }

  @Post('ordering/referrals')
  @Public()
  @ApiOperation({
    summary: 'An Order tap: records where it came from and answers where to send the guest.',
    description:
      'Records the surface and never the person. A provider that reports the order back with ' +
      '`referralId` credits JEIGER with it (`commission_ordering`).',
  })
  @ApiCreatedResponse({ description: '`{ referralId, url }`.' })
  async refer(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Req() request: RestaurantHttpRequest,
    @Body() body: OrderReferralCreateDto,
  ): Promise<OrderReferral> {
    return answer(() => this.ordering.refer(businessId, plain(body), buildFlagContext(request)));
  }
}

/** What `bootstrap.ts`'s `rawBody: true` puts on the request. */
interface RawBodyRequest {
  readonly rawBody?: Buffer;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
}

@ApiTags('webhooks')
@Controller({ path: 'webhooks/ordering', version: '1' })
export class OrderingWebhookController {
  private readonly logger = new Logger(OrderingWebhookController.name);

  constructor(private readonly ordering: OrderingService) {}

  @Post(':provider')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ApiExcludeEndpoint()
  async callback(
    @Param('provider') provider: string,
    @Req() request: RawBodyRequest,
  ): Promise<{ received: true }> {
    const raw = request.rawBody;
    if (raw === undefined) {
      this.logger.error(
        'No raw body on an ordering callback; NestFactory.create must be given rawBody: true.',
      );
      throw new ServiceUnavailableException('This deployment cannot verify ordering callbacks.');
    }
    await answer(() => this.ordering.callback(provider, raw, request.headers));
    return { received: true };
  }
}
