/**
 * §40 Advertising ▸ Attribution's reads (P101d · `ADS-3`; feature map §26
 * Super Admin "offline attribution, tracking numbers"; ADR-144). Read-only,
 * `permission.ad.read`: the console (TASK-101f) lists tracking numbers and a
 * campaign's offline figures. Nothing here names a converter or a caller,
 * because nothing stored does.
 */

import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AdAttributionReport, AdTrackingNumber } from '@jeiger/contracts';

import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { AdReportQueryDto } from '../ads.dto.js';
import { AdsRejectedError, answer } from '../ads.errors.js';
import { AdsStore } from '../ads.store.js';
import { AdminCampaignParamsDto, AdminTrackingNumbersQueryDto } from './attribution.dto.js';
import { AttributionStore } from './attribution.store.js';
import { toAttributionReport, toTrackingNumber } from './attribution.views.js';

const READ = 'permission.ad.read';

@ApiTags('admin-ads')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/ads', version: '1' })
export class AdminAttributionController {
  constructor(
    private readonly store: AttributionStore,
    private readonly ads: AdsStore,
  ) {}

  @Get('tracking-numbers')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'Tracking numbers, newest first, by organization or campaign.' })
  @ApiOkResponse({ description: '`{ items }` (at most 500).' })
  async numbers(
    @Query() query: AdminTrackingNumbersQueryDto,
  ): Promise<{ items: AdTrackingNumber[] }> {
    const rows = await this.store.numbersOf({
      organizationId: query.organizationId,
      campaignId: query.campaignId,
    });
    return { items: rows.map(toTrackingNumber) };
  }

  @Get('campaigns/:campaignId/attribution')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'A campaign’s conversions reported, store visits and tracked calls.' })
  @ApiOkResponse({ description: '`AdAttributionReportSchema`.' })
  async attribution(
    @Param() params: AdminCampaignParamsDto,
    @Query() query: AdReportQueryDto,
  ): Promise<AdAttributionReport> {
    return answer(async () => {
      const campaign = await this.ads.findCampaign(params.campaignId);
      if (campaign === null) throw new AdsRejectedError('not_found', 'There is no such campaign.');
      const days = await this.store.figuresBetween(campaign.id, query.from, query.to);
      return toAttributionReport(campaign.id, query.from, query.to, days);
    });
  }
}
