/**
 * `GET /businesses/:businessId/earnings` — one statement of what the platform
 * paid a business (TASK-340 · `MON-6`).
 *
 * Read from the ledger's `payout` rows whose payee is the listing — gifts,
 * vouchers, cost-share settlements, reservation fees, venue bookings — so a
 * business reads one page instead of one per feature. `permission.billing.manage`
 * at the listing, the permission that sets up where the money goes.
 */

import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import {
  clickOutRange,
  clickOutRangeDays,
  earningsTotals,
  type BusinessEarnings,
} from '@jeiger/contracts';
import { IsNumberString, IsOptional, Length } from 'class-validator';
import { DataSource } from 'typeorm';

import { RequiresPermission } from '../../config/rbac/roles.guard.js';
import { PayeeRecoveryService } from './payee-recovery.service.js';

export class BusinessEarningsQueryDto {
  @ApiPropertyOptional({ description: 'How many days back, 1–366. 30 when absent.' })
  @IsOptional()
  @IsNumberString({ no_symbols: true })
  @Length(1, 3)
  days?: string;
}

/** The most payouts one statement lists; the totals cover every payout in the range. */
const LINES_MAX = 500;

@ApiTags('business-billing')
@ApiBearerAuth()
@Controller({ path: 'businesses/:businessId/earnings', version: '1' })
export class BusinessEarningsController {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly recoveries: PayeeRecoveryService,
  ) {}

  @Get()
  @RequiresPermission('permission.billing.manage', { scopeParam: 'businessId' })
  @ApiOperation({
    summary:
      'What the platform paid this business: each payout, totals per currency, and what is owed back.',
  })
  @ApiOkResponse({ description: '`BusinessEarnings`.' })
  async statement(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Query() query: BusinessEarningsQueryDto,
  ): Promise<BusinessEarnings> {
    const range = clickOutRange(clickOutRangeDays(query.days), new Date());
    const [rows, owed] = await Promise.all([
      this.dataSource.query(
        `SELECT t.id, t.created_at AS at, t.status, t.currency,
                t.amount::bigint AS gross, t.fee_amount::bigint AS fee,
                CASE WHEN t.gift_id IS NOT NULL THEN 'gift'
                     ELSE COALESCE(t.metadata ->> 'kind', t.stream, 'payout') END AS kind,
                COALESCE(d.deducted_minor, 0)::bigint AS held
           FROM transactions t
           LEFT JOIN payee_recovery_decisions d ON d.payout_transaction_id = t.id
          WHERE t.type = 'payout' AND t.payee_id = $1
            AND t.created_at >= $2 AND t.created_at < $3
          ORDER BY t.created_at DESC, t.id`,
        [businessId, range.start, range.until],
      ) as Promise<
        {
          id: string;
          at: Date;
          status: string;
          currency: string;
          gross: string;
          fee: string;
          kind: string;
          held: string;
        }[]
      >,
      this.recoveries.list({ status: 'open', payeeId: businessId }),
    ]);
    const lines = rows.map((row) => {
      const grossMinor = Number(row.gross);
      const feeMinor = Number(row.fee);
      const heldBackMinor = Math.min(Number(row.held), Math.max(0, grossMinor - feeMinor));
      return {
        id: row.id,
        at: new Date(row.at).toISOString(),
        kind: row.kind,
        status: row.status,
        currency: row.currency,
        grossMinor,
        feeMinor,
        sentMinor:
          row.status === 'succeeded' ? Math.max(0, grossMinor - feeMinor - heldBackMinor) : 0,
        heldBackMinor,
      };
    });
    return {
      from: range.from,
      to: range.to,
      lines: lines.slice(0, LINES_MAX),
      totals: earningsTotals(lines),
      owedBack: owed.outstanding,
    };
  }
}
