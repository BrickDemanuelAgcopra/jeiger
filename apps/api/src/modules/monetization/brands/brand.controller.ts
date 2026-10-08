/**
 * `GET /api/v1/brand` — what the storefront a request is on looks like
 * (TASK-107a · `MON-4`; feature map §39 "theme"; drawn by TASK-107g/107h).
 *
 * Public: a visitor's first page needs it before anybody signs in. The brand
 * is the one `BrandContextMiddleware` resolved — from a verified host or the
 * `x-jeiger-brand` header — never a query parameter, and the answer carries
 * nothing but the brand's name and its four theme settings.
 */

import { Controller, Get, Req } from '@nestjs/common';
import { ApiBadRequestResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { BrandPresentation } from '@jeiger/contracts';

import { Public } from '../../../common/decorators/public.decorator.js';
import type { BrandAwareRequest } from './brand-context.middleware.js';
import { BrandSettingsService } from './brand-settings.service.js';

@ApiTags('brand')
@Controller({ path: 'brand', version: '1' })
export class BrandController {
  constructor(private readonly settings: BrandSettingsService) {}

  @Get()
  @Public()
  @ApiOperation({
    summary: 'The storefront this request is on: its brand (or none) and its theme.',
    description: 'The brand comes from a verified host or the `x-jeiger-brand` header.',
  })
  @ApiOkResponse({ description: 'A `BrandPresentation`.' })
  @ApiBadRequestResponse({ description: '`unknown_brand` or `brand_mismatch`.' })
  async presentation(@Req() request: BrandAwareRequest): Promise<BrandPresentation> {
    return this.settings.presentation(request.brand ?? null);
  }
}
