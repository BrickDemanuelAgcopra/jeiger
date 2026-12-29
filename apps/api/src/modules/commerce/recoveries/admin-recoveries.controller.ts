/**
 * `GET /admin/finance/recoveries` — what payees still owe after a lost charge
 * (TASK-340 · `MON-6`). Read-only: a recovery is opened by a lost dispute and
 * settled by a transfer reversal or by the payee's later payouts, never by a
 * button.
 */

import { Controller, Get, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import {
  PAYEE_RECOVERY_STATUSES,
  type PayeeRecoveryList,
  type PayeeRecoveryStatus,
} from '@jeiger/contracts';
import { IsIn, IsOptional, IsUUID } from 'class-validator';

import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { PayeeRecoveryService } from './payee-recovery.service.js';

export class AdminRecoveriesQueryDto {
  @ApiPropertyOptional({ enum: PAYEE_RECOVERY_STATUSES })
  @IsOptional()
  @IsIn(PAYEE_RECOVERY_STATUSES)
  status?: PayeeRecoveryStatus;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID('4')
  payeeId?: string;
}

@ApiTags('admin-finance')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/finance/recoveries', version: '1' })
export class AdminRecoveriesController {
  constructor(private readonly recoveries: PayeeRecoveryService) {}

  @Get()
  @RequiresPermission('permission.finance.manage')
  @ApiOperation({
    summary:
      'Money owed back by payees after a lost charge, newest first, with what is outstanding.',
  })
  @ApiOkResponse({ description: '`PayeeRecoveryList`.' })
  list(@Query() query: AdminRecoveriesQueryDto): Promise<PayeeRecoveryList> {
    return this.recoveries.list({ status: query.status, payeeId: query.payeeId });
  }
}
