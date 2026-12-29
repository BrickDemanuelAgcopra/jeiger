/**
 * `GET /businesses/:businessId/licence` — what stands behind a listing's
 * Verified License badge (TASK-327 · `PAGE-2`; feature map §7).
 *
 * `@Public()`, like the listing it belongs to: the badge is a claim made to
 * every reader, and the trade, the issuing body, the region, the number and
 * the expiry are what let a reader check it with the issuer. `licence` is
 * `null` for a listing with no badge, an unpublished one, and a badge earned
 * before licences had fields — one answer for all three, so the route says
 * nothing about a listing a reader could not already see.
 *
 * Its own controller and its own read: the listing's wire shape is not widened.
 */

import { Controller, Get, Param, ParseUUIDPipe } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { PublicLicenceRead } from '@jeiger/contracts';

import { Public } from '../../common/decorators/public.decorator.js';
import { VerificationService } from './verification/verification.service.js';

@ApiTags('businesses')
@Controller({ path: 'businesses', version: '1' })
export class BusinessLicenceController {
  constructor(private readonly verifications: VerificationService) {}

  @Get(':businessId/licence')
  @Public()
  @ApiOperation({
    summary: 'The licence behind a listing’s Verified License badge, if it has one.',
  })
  @ApiOkResponse({ description: '`licence` is null when there is no badge or nothing to show.' })
  async licence(
    @Param('businessId', ParseUUIDPipe) businessId: string,
  ): Promise<PublicLicenceRead> {
    return { licence: await this.verifications.publicLicenceOf(businessId) };
  }
}
