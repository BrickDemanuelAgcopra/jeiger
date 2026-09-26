/**
 * `GET /admin/finance/price-tests/:testId/results` — what each variant of a
 * price test sold (TASK-092c · `MON-3`; ADR-123).
 *
 * In `commerce` rather than beside the test in `entitlement`: the answer is
 * about sales, and sales are this module's rows. Each subscription carries the
 * test and variant it was sold under (copied at the sale), so this reads one
 * table and no other module's. It reports sales, not a conversion rate —
 * nothing records who saw a price (PRD §12 q800). The permission is the one
 * every finance analysis carries.
 */

import { Controller, Get, Param } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';
import type { PriceTestResults } from '@jeiger/contracts';

import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { SubscriptionStore } from '../subscriptions/subscription.store.js';

class PriceTestIdParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  testId!: string;
}

class PriceTestVariantResultResponse {
  @ApiProperty() variant!: string;
  @ApiProperty({ description: 'Subscriptions and lifetime purchases sold under it.' })
  subscriptions!: number;
  @ApiProperty({ description: 'Of those, how many still entitle.' }) active!: number;
}

class PriceTestResultsResponse {
  @ApiProperty({ format: 'uuid' }) testId!: string;
  @ApiProperty({ type: [PriceTestVariantResultResponse] })
  variants!: PriceTestVariantResultResponse[];
}

@ApiTags('admin')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/finance', version: '1' })
export class AdminPriceTestsController {
  constructor(private readonly subscriptions: SubscriptionStore) {}

  @Get('price-tests/:testId/results')
  @RequiresPermission('permission.analytics.view')
  @ApiOperation({
    summary: 'What each variant of a price test sold.',
    description:
      'Sales per variant and how many still entitle. No conversion rate: nothing records who saw a price.',
  })
  @ApiOkResponse({ type: PriceTestResultsResponse })
  async results(@Param() params: PriceTestIdParamDto): Promise<PriceTestResults> {
    return {
      testId: params.testId,
      variants: await this.subscriptions.priceTestResults(params.testId),
    };
  }
}
