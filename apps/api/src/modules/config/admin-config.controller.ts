/**
 * `/api/v1/admin/config` — the Super Admin's Central Settings surface
 * (`CFG-1`, feature map §38).
 *
 * Four operations, and the CRUD shape is deliberate: the *catalogue* is code
 * (`@jeiger/contracts`), so an administrator never creates or destroys a
 * setting — they set or clear an **override** at a scope. `PUT` is therefore an
 * upsert and `DELETE` removes a row, leaving the key readable from the next
 * scope down and ultimately from the catalogued default.
 *
 * Every mutation writes `admin_audit` in the same transaction as the change
 * (`ConfigStore` → `AuditService.record`), which is what `CFG-2` and PRD §8
 * Auditability require.
 *
 * **No `@Requires()` here.** PDD §6's `can()` pipeline gates *user
 * entitlements* — plans, quotas, geo — and arrives with its decorator in P14.
 * Admin routes are gated by internal RBAC instead, which as of P13 is the real
 * thing: `@RequiresPermission('permission.config.read')` on the two reads and
 * `permission.config.edit` on the two writes, so the Read-only Auditor can see
 * every setting and change none of them.
 */

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Put,
  Query,
} from '@nestjs/common';
import {
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiBearerAuth,
} from '@nestjs/swagger';
import { CONFIG_KEYS, type ConfigKey } from '@jeiger/contracts';

import { ConfigStore } from './config-store.service.js';
import type { ConfigRow } from './config-store.types.js';
import {
  ConfigKeyParamDto,
  ConfigSettingResponse,
  DeleteConfigQueryDto,
  SetConfigValueDto,
} from './dto/config.dto.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { AdminOnly, RequiresPermission } from './rbac/roles.guard.js';

@ApiTags('admin/config')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/config', version: '1' })
export class AdminConfigController {
  constructor(private readonly store: ConfigStore) {}

  @Get()
  @RequiresPermission('permission.config.read')
  @ApiOperation({
    summary: 'List every configuration key with its catalogue entry and stored rows.',
  })
  @ApiOkResponse({ type: [ConfigSettingResponse] })
  async list(): Promise<ConfigSettingResponse[]> {
    const rows = await this.store.allRows();
    const byKey = groupByKey(rows);

    return CONFIG_KEYS.map((definition) =>
      toSettingResponse(definition, byKey.get(definition.key)),
    );
  }

  @Get(':key')
  @RequiresPermission('permission.config.read')
  @ApiOperation({ summary: 'One configuration key: its catalogue entry and every stored scope.' })
  @ApiOkResponse({ type: ConfigSettingResponse })
  async findOne(@Param() params: ConfigKeyParamDto): Promise<ConfigSettingResponse> {
    const definition = CONFIG_KEYS.find((entry) => entry.key === params.key);
    // Unreachable while `IsConfigKeyConstraint` guards the parameter; kept so
    // the 404 exists if the catalogue and the validator ever disagree.
    if (definition === undefined) throw new NotFoundException(`Unknown configuration key.`);

    return toSettingResponse(definition, await this.store.rowsFor(params.key));
  }

  @Put(':key')
  @RequiresPermission('permission.config.edit')
  @ApiOperation({
    summary: 'Set a key’s value at one scope.',
    description:
      'Upsert: the catalogue owns which keys exist, so a write only ever sets an override. ' +
      'The value is validated against the key’s own schema and the change is written to admin_audit.',
  })
  @ApiOkResponse({ type: ConfigSettingResponse })
  async set(
    @CurrentUser() principal: Principal,
    @Param() params: ConfigKeyParamDto,
    @Body() body: SetConfigValueDto,
  ): Promise<ConfigSettingResponse> {
    await this.store.set(params.key, body.scope, body.value, principal.id);

    return this.findOne(params);
  }

  @Delete(':key')
  @RequiresPermission('permission.config.edit')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Remove one stored override.',
    description:
      'The key stays readable — resolution falls through to the next scope and then to the ' +
      'catalogued default. Audited like any other admin mutation.',
  })
  @ApiNoContentResponse()
  async remove(
    @CurrentUser() principal: Principal,
    @Param() params: ConfigKeyParamDto,
    @Query() query: DeleteConfigQueryDto,
  ): Promise<void> {
    const removed = await this.store.remove(params.key, query.scope, principal.id);
    if (!removed) {
      throw new NotFoundException(`No configuration row for that key at that scope.`);
    }
  }
}

function groupByKey(rows: readonly ConfigRow[]): Map<string, ConfigRow[]> {
  const grouped = new Map<string, ConfigRow[]>();
  for (const row of rows) {
    const existing = grouped.get(row.key);
    if (existing === undefined) grouped.set(row.key, [row]);
    else existing.push(row);
  }
  return grouped;
}

function toSettingResponse(
  definition: (typeof CONFIG_KEYS)[number],
  rows: readonly ConfigRow[] = [],
): ConfigSettingResponse {
  const response: ConfigSettingResponse = {
    key: definition.key satisfies ConfigKey,
    description: definition.description,
    source: definition.source,
    scope: definition.scope,
    requiresAdministratorValue: definition.default === undefined,
    rows: rows.map((row) => ({ ...row })),
  };

  if (definition.default !== undefined) response.default = definition.default;
  return response;
}
