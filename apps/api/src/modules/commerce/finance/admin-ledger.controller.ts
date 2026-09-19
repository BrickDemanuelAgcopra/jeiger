/**
 * `/api/v1/admin/finance/transactions` and `/admin/finance/disputes` — the two
 * reads Money ▸ Refunds, ▸ Payouts and ▸ Disputes need (P77 · TASK-077b;
 * feature map §28 "refunds, chargebacks, … payouts", §40 Money).
 *
 * A console the API could not answer gets a narrow read on the owning module
 * (CLAUDE.md, P51): a page of ledger rows of one type, newest first, and a page
 * of disputes with the type of the charge each was raised against — so the
 * console can say "a cost-share share" or "a gift" without a read per row.
 *
 * Its own controller beside `AdminFinanceController` rather than two more
 * routes on it: that one's constructor is built positionally by three unit
 * suites, and a read has no reason to widen it. Both routes are `@AdminOnly()`
 * and name `permission.finance.manage`, the Money console's read permission
 * (ADR-084 §8), and neither writes.
 */

import { Controller, Get, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import {
  DISPUTE_STATUSES,
  TRANSACTION_STATUSES,
  TRANSACTION_TYPES,
  type AdminDisputeList,
  type AdminTransactionList,
  type DisputeStatus,
  type TransactionStatus,
  type TransactionType,
} from '@jeiger/contracts';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';

import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { DisputeRow } from '../entities/commerce-ops.entity.js';
import { TransactionRow, minorUnits } from '../entities/transaction.entity.js';
import { toContract } from '../ledger/ledger.store.js';

class PageDto {
  @ApiPropertyOptional({ default: 50, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ default: 0, minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset?: number;
}

export class AdminTransactionQueryDto extends PageDto {
  @ApiProperty({ enum: TRANSACTION_TYPES, description: 'One type: `refund`, `payout`, …' })
  @IsIn(TRANSACTION_TYPES)
  type!: TransactionType;

  @ApiPropertyOptional({ enum: TRANSACTION_STATUSES })
  @IsOptional()
  @IsIn(TRANSACTION_STATUSES)
  status?: TransactionStatus;
}

export class AdminDisputeQueryDto extends PageDto {
  @ApiPropertyOptional({ enum: DISPUTE_STATUSES })
  @IsOptional()
  @IsIn(DISPUTE_STATUSES)
  status?: DisputeStatus;
}

class AdminTransactionListResponse {
  @ApiProperty({ type: 'array', items: { type: 'object' } }) items!: unknown[];
  @ApiProperty() total!: number;
}

class AdminDisputeListResponse {
  @ApiProperty({ type: 'array', items: { type: 'object' } }) items!: unknown[];
  @ApiProperty() total!: number;
}

@ApiTags('admin')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/finance', version: '1' })
export class AdminLedgerController {
  constructor(
    @InjectRepository(TransactionRow) private readonly transactions: Repository<TransactionRow>,
    @InjectRepository(DisputeRow) private readonly disputes: Repository<DisputeRow>,
  ) {}

  @Get('transactions')
  @RequiresPermission('permission.finance.manage')
  @ApiOperation({
    summary:
      'Ledger rows of one type, newest first — Money ▸ Refunds (`refund`) and ▸ Payouts (`payout`).',
  })
  @ApiOkResponse({ type: AdminTransactionListResponse })
  async list(@Query() query: AdminTransactionQueryDto): Promise<AdminTransactionList> {
    const [rows, total] = await this.transactions.findAndCount({
      where: { type: query.type, ...(query.status === undefined ? {} : { status: query.status }) },
      order: { createdAt: 'DESC' },
      take: query.limit ?? 50,
      skip: query.offset ?? 0,
    });
    return { items: rows.map(toContract), total };
  }

  @Get('disputes')
  @RequiresPermission('permission.finance.manage')
  @ApiOperation({
    summary:
      'Card disputes, newest first, with the charge each was raised against — Money ▸ Disputes.',
  })
  @ApiOkResponse({ type: AdminDisputeListResponse })
  async listDisputes(@Query() query: AdminDisputeQueryDto): Promise<AdminDisputeList> {
    const [rows, total] = await this.disputes.findAndCount({
      where: query.status === undefined ? {} : { status: query.status },
      order: { createdAt: 'DESC' },
      take: query.limit ?? 50,
      skip: query.offset ?? 0,
    });
    const ids = rows.flatMap((row) => (row.transactionId === null ? [] : [row.transactionId]));
    const charges = new Map(
      (ids.length === 0 ? [] : await this.transactions.find({ where: { id: In(ids) } })).map(
        (row) => [row.id, row],
      ),
    );
    return {
      total,
      items: rows.map((row) => {
        const charge = row.transactionId === null ? undefined : charges.get(row.transactionId);
        return {
          id: row.id,
          transactionId: row.transactionId,
          stripeDisputeId: row.stripeDisputeId,
          amount: minorUnits(row.amount) ?? 0,
          currency: row.currency,
          reason: row.reason,
          status: row.status,
          evidenceDueAt: row.evidenceDueAt?.toISOString() ?? null,
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
          transactionType: charge?.type ?? null,
          eventId: charge?.eventId ?? null,
          giftId: charge?.giftId ?? null,
        };
      }),
    };
  }
}
