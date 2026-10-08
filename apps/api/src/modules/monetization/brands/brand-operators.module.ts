/**
 * `BRAND_OPERATORS` (TASK-107i · ADR-171 §4), in a module of its own because
 * its consumer — `commerce/brand-rev-share`'s hourly run — lives in
 * `api-worker`, where `BrandsModule` (a middleware, routes and the Redis
 * directory) has no business being. `@Global()` for this one port, the
 * `ORDERING_PARTNERS` precedent; injected `@Optional()`, so a root without it
 * still accrues and simply pays nobody (`operator_not_active`).
 *
 * One read across two `monetization` tables — `brands` and `partners` — the
 * `FeeStore.brandOperatorOf` precedent; nothing outside `monetization` reads
 * either.
 *
 * Composition roots: `app.module.ts` and `api-worker.module.ts`.
 */

import { Global, Injectable, Module } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import type { PartnerState } from '@jeiger/contracts';

import {
  BRAND_OPERATORS,
  type BrandOperator,
  type BrandOperatorsPort,
} from './brand-operators.port.js';

@Injectable()
export class BrandOperatorsProvider implements BrandOperatorsPort {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async operatorOf(brandId: string): Promise<BrandOperator | null> {
    const rows: Record<string, unknown>[] = await this.dataSource.query(
      `SELECT b.id, b.operator_partner_id, p.state, p.business_id, p.user_id
         FROM brands b
         JOIN partners p ON p.id = b.operator_partner_id
        WHERE b.id = $1`,
      [brandId],
    );
    const row = rows[0];
    if (row === undefined) return null;
    return {
      brandId: String(row['id']),
      partnerId: String(row['operator_partner_id']),
      partnerState: row['state'] as PartnerState,
      businessId: row['business_id'] == null ? null : String(row['business_id']),
      userId: row['user_id'] == null ? null : String(row['user_id']),
    };
  }
}

@Global()
@Module({
  providers: [
    BrandOperatorsProvider,
    { provide: BRAND_OPERATORS, useExisting: BrandOperatorsProvider },
  ],
  exports: [BRAND_OPERATORS],
})
export class BrandOperatorsModule {}
