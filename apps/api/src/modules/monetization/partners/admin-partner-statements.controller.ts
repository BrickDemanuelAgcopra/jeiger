/**
 * `/api/v1/admin/partner-statements` — every Certified Partner Program
 * statement, for the program and finance consoles (TASK-106b · `MON-3`;
 * ADR-163; the console is TASK-106f).
 *
 * Read-only, and on `permission.services.read` — the program's own console
 * permission (PRD §12 q1100), which is non-mutating, so the Read-only Auditor
 * sees it too. Nothing is written here: a statement moves only through the
 * billing run, a payment and the member's pay-by-hand.
 */

import { Controller, Get, Param, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { PartnerStatement, PartnerStatementList } from '@jeiger/contracts';

import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { PartnerBillingAccountService } from './billing/partner-billing-account.service.js';
import { PARTNERS_DEFAULT_PAGE } from './partners.constants.js';
import { PartnerStatementListQueryDto, StatementParamDto } from './partners.dto.js';
import { run } from './partners.http.js';

@ApiTags('admin/certified-programs')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin', version: '1' })
export class AdminPartnerStatementsController {
  constructor(private readonly accounts: PartnerBillingAccountService) {}

  @Get('partner-statements')
  @RequiresPermission('permission.services.read')
  @ApiOperation({ summary: 'Partner statements, newest first, by status and business.' })
  @ApiOkResponse({ description: 'A `PartnerStatementList`.' })
  async list(@Query() query: PartnerStatementListQueryDto): Promise<PartnerStatementList> {
    return this.accounts.list({
      businessId: query.businessId ?? null,
      status: query.status ?? null,
      after: query.after ?? null,
      limit: query.limit ?? PARTNERS_DEFAULT_PAGE,
    });
  }

  @Get('partner-statements/:statementId')
  @RequiresPermission('permission.services.read')
  @ApiOperation({ summary: 'One partner statement, with every commission line.' })
  @ApiOkResponse({ description: 'The `PartnerStatement`.' })
  @ApiNotFoundResponse({ description: 'No such statement.' })
  async one(@Param() params: StatementParamDto): Promise<PartnerStatement> {
    return run(() => this.accounts.get(params.statementId));
  }
}
