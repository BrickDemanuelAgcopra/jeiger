/**
 * `GET /admin/finance/store-parity` — store-price parity (P78 · ADR-086 §6).
 *
 * App Store Connect and the Play Console hold their own price lists, and
 * nothing keeps them equal to JEIGER's catalogue but a comparison on every
 * purchase. Each store charge records the comparison in its ledger metadata
 * (`price_parity`, the charged and catalogue amounts); this reads the
 * mismatches back — the most recent first — so finance can correct whichever
 * list is wrong. `unknown` (Play states no price for a one-time purchase; a
 * catalogue with no price for the country) is counted on the
 * `jeiger.commerce.store_price_parity` metric and not listed here.
 *
 * The permission is the one every finance read carries (`AdminLedgerController`).
 * Where this appears in the admin console is PRD §12 q496.
 */

import { Controller, Get, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';
import type { BillingStore, StoreParityList } from '@jeiger/contracts';

import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { LedgerStore } from '../ledger/ledger.store.js';
import { StoreParityListResponse } from './store.dto.js';

class StoreParityQueryDto {
  @ApiPropertyOptional({ default: 50, minimum: 1, maximum: 200 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}

@ApiTags('admin')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/finance', version: '1' })
export class AdminStoreParityController {
  constructor(private readonly ledger: LedgerStore) {}

  @Get('store-parity')
  @RequiresPermission('permission.finance.manage')
  @ApiOperation({
    summary: 'Store charges whose price differed from the catalogue (PAY-1 mobile).',
  })
  @ApiOkResponse({ type: StoreParityListResponse })
  async list(@Query() query: StoreParityQueryDto): Promise<StoreParityList> {
    const rows = await this.ledger.storeParityMismatches(query.limit ?? 50);
    return {
      items: rows.map(({ transaction, metadata }) => ({
        transactionId: transaction.id,
        store: transaction.provider as BillingStore,
        productId: metadata['product_id'] ?? '',
        region: transaction.region,
        charged: {
          amount: Number(metadata['charged_amount'] ?? transaction.amount),
          currency: metadata['charged_currency'] ?? transaction.currency,
        },
        catalogue:
          metadata['catalogue_amount'] === undefined || metadata['catalogue_currency'] === undefined
            ? null
            : {
                amount: Number(metadata['catalogue_amount']),
                currency: metadata['catalogue_currency'],
              },
        createdAt: transaction.createdAt,
      })),
    };
  }
}
