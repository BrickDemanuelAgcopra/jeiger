/**
 * An organizer's own boosts (P87a · `EVT-10`; feature map §11 "Event promotion
 * / Boost"; ADR-106).
 *
 * `/me/ads/promotions` rather than `/events/:eventId/boost`, for two reasons.
 * The buyer is a **person**, and `/me/*` is where a person's own purchases
 * already live (`/me/dating/spotlight`, `/me/wallet`, `/me/tickets`). And a
 * second controller registering `events/:eventId/…` would be one more pattern
 * competing with `EventsController`'s — Nest matches in declaration order and
 * does not fall through, which is P82b's lesson and what
 * `route-shadowing.e2e.test.ts` exists to refuse.
 *
 * **No `@Requires()` on any route, waived `universal`.** §29's entitlement
 * matrix sells no tier of "may boost an event", and a feature key no plan
 * grants refuses *everybody* at `can()`'s `plan` step (PRD §12 q543);
 * `ads.campaigns` cannot stand in either, because it is `audience:
 * ['business']` and an organizer is a person. The capability is the
 * `event_boost` flag on top of `ads`, asked **in the service** (the P82b rule)
 * — and asked only where something begins. Reading your boosts and cancelling
 * one are never gated: a switch turned off must stop new purchases, not strand
 * the money somebody already spent.
 *
 * Who may buy is `PromotionService.purchaseAsOrganizer`'s to decide, through
 * `EVENT_BOOKINGS`: the event's organizer, and nobody else.
 */

import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  AdEventBoostPurchaseSchema,
  type AdCampaign,
  type AdPromotionPurchaseResult,
} from '@jeiger/contracts';

import { RequiresIdempotencyKey } from '../../infra/idempotency/idempotency.decorator.js';
import { buildFlagContext } from '../flags/flag-context.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import type { AdsHttpRequest } from './ads.controller.js';
import { AdEventBoostPurchaseDto } from './ads.dto.js';
import { answer } from './ads.errors.js';
import { toCampaign } from './ads.views.js';
import { parseOrRefuse } from './business-ads.controller.js';
import { CampaignService } from './campaigns/campaign.service.js';
import { PromotionService } from './promotions/promotion.service.js';

@ApiTags('ads')
@ApiBearerAuth()
@Controller({ path: 'me/ads', version: '1' })
export class MeAdsController {
  constructor(
    private readonly promotions: PromotionService,
    private readonly campaigns: CampaignService,
  ) {}

  @Post('promotions')
  @RequiresIdempotencyKey()
  @ApiOperation({
    summary: 'Boost an event you organize (EVT-10).',
    description:
      'Priced for your own country and paid now. It is reviewed once paid and runs for the package’s days from approval. ' +
      '`GET /ads/packages` lists what is on sale.',
  })
  @ApiOkResponse({ description: 'The purchase: the campaign, the payment and its client secret.' })
  async buy(
    @CurrentUser() principal: Principal,
    @Req() request: AdsHttpRequest,
    @Body() body: AdEventBoostPurchaseDto,
  ): Promise<AdPromotionPurchaseResult> {
    const purchase = parseOrRefuse(AdEventBoostPurchaseSchema, body);
    const header = request.headers?.['idempotency-key'];
    const key = Array.isArray(header) ? header[0] : header;
    return answer(() =>
      this.promotions.purchaseAsOrganizer({
        buyerId: principal.id,
        flags: buildFlagContext(request),
        country: request.geo?.country ?? null,
        request: purchase,
        idempotencyKey: key === undefined ? undefined : `ad-promotion:${key}`,
      }),
    );
  }

  @Get('promotions')
  @ApiOperation({ summary: 'The boosts you have bought.' })
  @ApiOkResponse({ description: '`{ items }`, newest first.' })
  async list(@CurrentUser() principal: Principal): Promise<{ items: readonly AdCampaign[] }> {
    return answer(async () => ({
      items: (await this.promotions.boostsOf(principal.id)).map(toCampaign),
    }));
  }

  @Post('promotions/:campaignId/cancel')
  @ApiOperation({
    summary: 'Cancel a boost.',
    description:
      'Refunded in full if it has not gone live yet; a boost already running is not (PRD §12 q515).',
  })
  @ApiOkResponse({ description: 'The cancelled campaign.' })
  async cancel(
    @CurrentUser() principal: Principal,
    @Param('campaignId', ParseUUIDPipe) campaignId: string,
  ): Promise<AdCampaign> {
    return answer(async () => toCampaign(await this.campaigns.cancelOwn(principal.id, campaignId)));
  }
}
