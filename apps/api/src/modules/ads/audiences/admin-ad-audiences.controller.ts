/**
 * The console's audiences and creative engine (P101g · `ADS-3`; feature map
 * §26 row 4 Super Admin "audience rules, creative engine"; §40 Advertising ▸
 * Audiences; ADR-145).
 *
 * | Route | Permission |
 * |---|---|
 * | `GET /admin/ads/audiences`, `…/:audienceId` | `permission.ad.read` |
 * | `GET /admin/ads/creatives`, `…/:variantId` | `permission.ad.read` |
 * | `POST /admin/ads/creatives/:variantId/decision` | `permission.ad.manage`, audited |
 *
 * An audience is read-only here: an administrator sees an organization's
 * rules — the console's "audience rules" — and never who matches them, which
 * nothing can say. Creative review is the console's: approve, reject or
 * retire a variant, with a note for either of the last two.
 */

import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  AdCreativeDecisionSchema,
  type AdAudience,
  type AdAudiencePage,
  type AdCreativeVariant,
  type AdCreativeVariantPage,
} from '@jeiger/contracts';

import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { AdsRejectedError, answer } from '../ads.errors.js';
import { parseOrRefuse } from '../business-ads.controller.js';
import { CreativeVariantService } from '../creatives/creative-variant.service.js';
import { AudienceStore } from './audience.store.js';
import {
  AdCreativeDecisionDto,
  AdminAudienceParamDto,
  AdminAudienceQueryDto,
  AdminCreativeParamDto,
  AdminCreativeQueryDto,
} from './audiences.dto.js';
import { toAudience, toCreativeVariant } from './audiences.views.js';

const READ = 'permission.ad.read';
const MANAGE = 'permission.ad.manage';
const DEFAULT_LIMIT = 50;

@ApiTags('admin-ads')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/ads', version: '1' })
export class AdminAdAudiencesController {
  constructor(
    private readonly audiences: AudienceStore,
    private readonly variants: CreativeVariantService,
  ) {}

  @Get('audiences')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'Every organization’s audiences, newest first — rules, never members.' })
  @ApiOkResponse({ description: '`{ items, total }`.' })
  async listAudiences(@Query() query: AdminAudienceQueryDto): Promise<AdAudiencePage> {
    const page = await this.audiences.page({
      organizationId: query.organizationId,
      limit: query.limit ?? DEFAULT_LIMIT,
      offset: query.offset ?? 0,
    });
    return { items: page.items.map(toAudience), total: page.total };
  }

  @Get('audiences/:audienceId')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'One audience.' })
  @ApiOkResponse({ description: 'The audience.' })
  async getAudience(@Param() params: AdminAudienceParamDto): Promise<AdAudience> {
    return answer(async () => {
      const row = await this.audiences.find(params.audienceId);
      if (row === null) throw new AdsRejectedError('not_found', 'There is no such audience.');
      return toAudience(row);
    });
  }

  @Get('creatives')
  @RequiresPermission(READ)
  @ApiOperation({
    summary: 'Creative variants: `status=in_review` is the review queue, oldest first.',
  })
  @ApiOkResponse({ description: '`{ items, total }`, a dynamic one filled for each location.' })
  async listCreatives(@Query() query: AdminCreativeQueryDto): Promise<AdCreativeVariantPage> {
    const page = await this.variants.page({
      status: query.status,
      organizationId: query.organizationId,
      limit: query.limit ?? DEFAULT_LIMIT,
      offset: query.offset ?? 0,
    });
    return { items: page.items.map(toCreativeVariant), total: page.total };
  }

  @Get('creatives/:variantId')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'One creative variant.' })
  @ApiOkResponse({ description: 'The variant.' })
  async getCreative(@Param() params: AdminCreativeParamDto): Promise<AdCreativeVariant> {
    return answer(async () => toCreativeVariant(await this.variants.adminGet(params.variantId)));
  }

  @Post('creatives/:variantId/decision')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(MANAGE)
  @ApiOperation({
    summary: 'Approve, reject or retire a variant (a note is required to reject or retire).',
    description:
      'Audited. Refused `invalid_transition` (409) from a status the table does not allow.',
  })
  @ApiOkResponse({ description: 'The variant.' })
  async decide(
    @Param() params: AdminCreativeParamDto,
    @CurrentUser() principal: Principal,
    @Body() body: AdCreativeDecisionDto,
  ): Promise<AdCreativeVariant> {
    const decision = parseOrRefuse(AdCreativeDecisionSchema, body);
    return answer(async () =>
      toCreativeVariant(await this.variants.decide(params.variantId, principal.id, decision)),
    );
  }
}
