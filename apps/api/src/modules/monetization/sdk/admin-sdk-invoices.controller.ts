/**
 * `/api/v1/admin/sdk/invoices` — every SDK licence's bills, for the console
 * (TASK-107d · `MON-4`; feature map §39 "SDK license manager … revenue-share";
 * ADR-173; the screen is TASK-107j, beside API Plans & Metering).
 *
 * Read-only, on `permission.api.read` — the licences' own read (q1188). Its own
 * path rather than `admin/sdk/licences/invoices`, which `AdminSdkController`'s
 * `/:licenceId` would claim. Nothing here is written by staff: a bill is raised
 * by the run or declared by the licensee, and paid by the licensee's member.
 */

import { Controller, Get, Param, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { AdminSdkInvoice, AdminSdkInvoiceList } from '@jeiger/contracts';

import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { SdkInvoicesService } from './billing/sdk-invoices.service.js';
import { SDK_ADMIN_READ, SDK_DEFAULT_PAGE } from './sdk.constants.js';
import { SdkInvoiceIdParamDto, SdkInvoiceListQueryDto } from './sdk.dto.js';
import { run } from './sdk.http.js';

@ApiTags('admin/sdk')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/sdk/invoices', version: '1' })
export class AdminSdkInvoicesController {
  constructor(private readonly invoices: SdkInvoicesService) {}

  @Get()
  @RequiresPermission(SDK_ADMIN_READ)
  @ApiOperation({
    summary: 'Every SDK licence invoice and rev-share statement, newest first.',
  })
  @ApiOkResponse({ description: 'An `AdminSdkInvoiceList`.' })
  async list(@Query() query: SdkInvoiceListQueryDto): Promise<AdminSdkInvoiceList> {
    return this.invoices.list({
      licenceId: query.licenceId ?? null,
      kind: query.kind ?? null,
      status: query.status ?? null,
      after: query.after ?? null,
      limit: query.limit ?? SDK_DEFAULT_PAGE,
    });
  }

  @Get(':invoiceId')
  @RequiresPermission(SDK_ADMIN_READ)
  @ApiOperation({ summary: 'One bill: who it is to, who pays, what priced it.' })
  @ApiOkResponse({ description: 'An `AdminSdkInvoice`.' })
  @ApiNotFoundResponse({ description: 'No such bill.' })
  async get(@Param() params: SdkInvoiceIdParamDto): Promise<AdminSdkInvoice> {
    return run(() => this.invoices.get(params.invoiceId));
  }
}
