/**
 * `/admin/api/{invoices,detections}` — the public API's invoices and the abuse
 * detectors' findings, for the console TASK-091d builds (P91b · feature map §39
 * Super Admin: "invoicing, usage dashboards, abuse controls").
 *
 * Both are reads under `permission.api.read`, so the Read-only Auditor sees
 * them. Nothing here decides: an invoice is paid by the business (or refunded
 * from the finance console, which owns the ledger), and a finding is a Trust &
 * Safety case whose actions are a moderator's — the console links to the case
 * and to `/admin/api/applications/:id/suspend`, which is audited where it is.
 */

import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { ApiAbuseDetection, ApiInvoice } from '@jeiger/contracts';

import { AdminOnly, RequiresPermission } from '../../../config/rbac/roles.guard.js';
import { ApiBillingStore } from '../billing/api-billing.store.js';
import {
  AdminApiDetectionListResponse,
  AdminApiDetectionsQueryDto,
  AdminApiInvoiceListResponse,
  AdminApiInvoicesQueryDto,
} from '../public-api.dto.js';
import { toApiAbuseDetection, toApiInvoice } from '../public-api.views.js';

@ApiTags('admin-api')
@ApiBearerAuth()
@Controller({ path: 'admin/api', version: '1' })
@AdminOnly()
export class AdminApiBillingController {
  constructor(private readonly store: ApiBillingStore) {}

  @Get('invoices')
  @RequiresPermission('permission.api.read')
  @ApiOperation({ summary: 'API invoices, newest first, optionally one business or status.' })
  @ApiOkResponse({ type: AdminApiInvoiceListResponse })
  async invoices(
    @Query() query: AdminApiInvoicesQueryDto,
  ): Promise<{ items: ApiInvoice[]; total: number }> {
    const page = await this.store.adminInvoices({
      status: query.status,
      businessId: query.businessId,
      networkId: query.networkId,
      limit: query.limit ?? 50,
      offset: query.offset ?? 0,
    });
    return { items: page.items.map(toApiInvoice), total: page.total };
  }

  @Get('detections')
  @RequiresPermission('permission.api.read')
  @ApiOperation({
    summary: 'Burst and scrape findings, newest first — each one filed with Trust & Safety once.',
  })
  @ApiOkResponse({ type: AdminApiDetectionListResponse })
  async detections(
    @Query() query: AdminApiDetectionsQueryDto,
  ): Promise<{ items: ApiAbuseDetection[]; total: number }> {
    const page = await this.store.detections({
      applicationId: query.applicationId,
      limit: query.limit ?? 50,
      offset: query.offset ?? 0,
    });
    return { items: page.items.map(toApiAbuseDetection), total: page.total };
  }
}
