/**
 * Counter codes (q987 · `ADS-3`; feature map §26 row 4; ADR-144 §5;
 * TASK-101p) — the in-store hand-off of a sponsored click.
 *
 * | Route | Gate |
 * |---|---|
 * | `POST /ads/counter-codes` | `@Public()`; the unit id is the credential; flag `ads_offline_attribution` in the service |
 * | `POST /businesses/:businessId/ads/counter-codes/redeem` | `permission.gift.redeem` at the listing; the flag in the service |
 *
 * **Asking carries no `@Requires()` and no permission**, waived `beacon` in
 * the `@Requires` sweep, the click's reasoning: the reader's page asks on the
 * reader's behalf, a visitor may, and the 128-bit unit id the server minted
 * is the only credential. It credits nothing. **Redeeming** is the counter's
 * job, so it is the permission the counter roles already hold for a gift's
 * code (Manager, Customer Service, Restaurant Host); no plan sells it to the
 * location — the organization bought the campaign.
 */

import { Body, Controller, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AdConversionReceipt, AdCounterCode } from '@jeiger/contracts';

import { Public } from '../../../common/decorators/public.decorator.js';
import { RequiresPermission } from '../../config/rbac/roles.guard.js';
import { answer } from '../ads.errors.js';
import {
  BusinessCounterCodesParamDto,
  CounterCodeRedeemDto,
  CounterCodeRequestDto,
} from './attribution.dto.js';
import { OfflineConversionService } from './offline-conversion.service.js';

@ApiTags('ads')
@Controller({ path: 'ads/counter-codes', version: '1' })
export class CounterCodesController {
  constructor(private readonly conversions: OfflineConversionService) {}

  @Post()
  @Public()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'The counter code of a clicked organization unit.',
    description:
      'Minted on the first ask, the same code after; redeemable at the location the unit was drawn as ' +
      'until its attribution window closes. `unknown_unit` (422) for a unit that was not clicked.',
  })
  @ApiOkResponse({ description: '`{ code, expiresAt }`.' })
  async issue(@Body() body: CounterCodeRequestDto): Promise<AdCounterCode> {
    return answer(() => this.conversions.counterCode(body.unitId));
  }
}

@ApiTags('ads')
@ApiBearerAuth()
@Controller({ path: 'businesses/:businessId/ads/counter-codes', version: '1' })
export class BusinessCounterCodesController {
  constructor(private readonly conversions: OfflineConversionService) {}

  @Post('redeem')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission('permission.gift.redeem', { scopeParam: 'businessId' })
  @ApiOperation({
    summary: 'Redeem a customer’s counter code at this location.',
    description:
      '`attributed` the first time, `duplicate` when the unit had already converted; ' +
      '`unknown_code` (422) for a code no clicked unit drawn here holds.',
  })
  @ApiOkResponse({ description: '`{ status }`.' })
  async redeem(
    @Param() params: BusinessCounterCodesParamDto,
    @Body() body: CounterCodeRedeemDto,
  ): Promise<AdConversionReceipt> {
    return answer(() => this.conversions.redeemCounterCode(params.businessId, body.code));
  }
}
