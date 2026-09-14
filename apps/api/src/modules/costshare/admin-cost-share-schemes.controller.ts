/**
 * `/api/v1/admin/cost-share/schemes` — feature map §12's "scheme catalog CRUD"
 * and "RPS toggle per region/plan" (`CS-1`, `CS-2`).
 *
 * Read and update, not create or delete: the codes are PDD §8.3's five and the
 * engine is written against them, so a sixth row would be a scheme nothing can
 * compute. What an administrator decides is whether a row is offered, where,
 * behind which capability, under what label and in what order.
 *
 * **"Per plan" is a capability, not a plan.** `featureKey` names what
 * `can()` asks (`rps.challenge`); which plans hold it is the entitlement matrix,
 * edited on its own console. The row never names a plan (ADR-053 §2).
 *
 * `@AdminOnly()` and a named permission on every route — `permission.config.read`
 * and `permission.config.edit`, because a scheme row is a product rule like a
 * `config` row — and every change is written to `admin_audit` in its own
 * transaction.
 */

import { Body, Controller, Get, Param, Patch } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { AdminOnly, RequiresPermission } from '../config/rbac/roles.guard.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { translateCostShareError } from './costshare-errors.js';
import {
  AdminCostShareSchemeListResponse,
  AdminCostShareSchemeResponse,
  CostShareSchemeParamDto,
  CostShareSchemePatchDto,
} from './dto/cost-share.dto.js';
import type { CostShareSchemeRow } from './entities/cost-share.entity.js';
import { SchemeCatalogService, toSchemeOption } from './schemes/scheme-catalog.service.js';

@ApiTags('admin')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/cost-share/schemes', version: '1' })
export class AdminCostShareSchemesController {
  constructor(private readonly schemes: SchemeCatalogService) {}

  @Get()
  @RequiresPermission('permission.config.read')
  @ApiOperation({ summary: 'Every cost-sharing scheme, by kind and position.' })
  @ApiOkResponse({ type: AdminCostShareSchemeListResponse })
  async list(): Promise<AdminCostShareSchemeListResponse> {
    return { items: (await this.schemes.list()).map(toAdminSchemeResponse) };
  }

  @Patch(':schemeId')
  @RequiresPermission('permission.config.edit')
  @ApiOperation({
    summary: 'Enable, relabel, reorder, narrow to regions or gate a scheme.',
    description: 'Audited. `enabledRegions: []` offers it everywhere.',
  })
  @ApiOkResponse({ type: AdminCostShareSchemeResponse })
  async update(
    @CurrentUser() principal: Principal,
    @Param() params: CostShareSchemeParamDto,
    @Body() body: CostShareSchemePatchDto,
  ): Promise<AdminCostShareSchemeResponse> {
    return translateCostShareError(async () =>
      toAdminSchemeResponse(await this.schemes.update(principal.id, params.schemeId, body)),
    );
  }
}

export function toAdminSchemeResponse(row: CostShareSchemeRow): AdminCostShareSchemeResponse {
  return {
    ...toSchemeOption(row),
    enabled: row.enabled,
    enabledRegions: row.enabledRegions,
    featureKey: row.featureKey,
    updatedAt: row.updatedAt.toISOString(),
  };
}
