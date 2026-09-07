/**
 * `/api/v1/admin/flags` — the Super Admin's flag manager (`FLAG-1`, feature
 * map §37).
 *
 * The same CRUD shape as `/admin/config`, for the same reason: the *catalogue*
 * is code (`FLAG_KEYS` in `@jeiger/contracts`), so an administrator never
 * creates or destroys a flag — they set its state. `PUT` is an upsert and
 * `DELETE` removes the row, returning the flag to its shipped default, which is
 * off. A key that is not catalogued is a 400, because a flag no code reads is a
 * manager entry that looks like it is doing something and is not.
 *
 * Every mutation writes `admin_audit` in the same transaction as the change
 * (`FlagsService` → `AuditService.record`), which is what `CFG-2` and PRD §8
 * Auditability require. Flag flips are exactly the kind of change an incident
 * review needs attributed, so the log carries the before and after state.
 *
 * **No `@Requires()` here.** PDD §6's `can()` pipeline gates *user*
 * entitlements and arrives with its decorator in P14 — and this module is step 1
 * of that pipeline, so decorating it with `@Requires` would be circular as well
 * as premature. Admin routes are gated by internal RBAC: `@AdminOnly()` now,
 * P13's `RolesGuard` later.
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
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  FLAG_DEFAULT_RECORD,
  FLAG_KEYS,
  flagKeyDefinition,
  type FlagKeyDefinition,
} from '@jeiger/contracts';

import { AdminOnly } from '../config/guards/admin.guard.js';
import { AdminFlagResponse, FlagKeyParamDto, SetFlagDto } from './dto/flags.dto.js';
import { FlagsService } from './flags.service.js';
import type { FlagRow } from './flags.types.js';

@ApiTags('admin/flags')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/flags', version: '1' })
export class AdminFlagsController {
  constructor(private readonly flags: FlagsService) {}

  @Get()
  @ApiOperation({
    summary: 'Every feature flag: its catalogue entry and its stored state.',
    description:
      'Driven by the catalogue, not the table, so a flag added by a deploy but not yet seeded ' +
      'appears at its default rather than being invisible until someone notices.',
  })
  @ApiOkResponse({ type: [AdminFlagResponse] })
  async list(): Promise<AdminFlagResponse[]> {
    const rows = await this.flags.allRows();
    return FLAG_KEYS.map((definition) => toResponse(definition, rows.get(definition.key)));
  }

  @Get(':key')
  @ApiOperation({ summary: 'One feature flag.' })
  @ApiOkResponse({ type: AdminFlagResponse })
  async findOne(@Param() params: FlagKeyParamDto): Promise<AdminFlagResponse> {
    const definition = flagKeyDefinition(params.key);
    // Unreachable while `IsFlagKeyConstraint` guards the parameter; kept so the
    // 404 exists if the catalogue and the validator ever disagree.
    if (definition === undefined) throw new NotFoundException('Unknown feature flag.');

    return toResponse(definition, await this.flags.rowFor(params.key));
  }

  @Put(':key')
  @ApiOperation({
    summary: 'Set a flag’s state, rollout percentage and targeting.',
    description:
      'Upsert: the catalogue owns which flags exist, so a write only ever sets state. The ' +
      'change is written to admin_audit and announced on the flag.updated stream.',
  })
  @ApiOkResponse({ type: AdminFlagResponse })
  async set(
    @Param() params: FlagKeyParamDto,
    @Body() body: SetFlagDto,
  ): Promise<AdminFlagResponse> {
    await this.flags.set(
      params.key,
      {
        state: body.state,
        rolloutPct: body.rolloutPct ?? FLAG_DEFAULT_RECORD.rolloutPct,
        targeting: body.targeting ?? FLAG_DEFAULT_RECORD.targeting,
      },
      actorId(),
    );

    return this.findOne(params);
  }

  @Delete(':key')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Return a flag to its shipped default.',
    description:
      'Removes the stored row. The flag stays readable and resolves off, which is what every ' +
      'flag ships as. Audited like any other admin mutation.',
  })
  @ApiNoContentResponse()
  async remove(@Param() params: FlagKeyParamDto): Promise<void> {
    const removed = await this.flags.remove(params.key, actorId());
    if (!removed) throw new NotFoundException('That flag has no stored row.');
  }
}

/**
 * The acting administrator's id.
 *
 * `null` until P10 authenticates and P13 attaches roles — and `AdminGuard`
 * refuses every request until then, so nothing actually reaches here with a null
 * actor. Written as a named function, as in `AdminConfigController`, so the one
 * line P13 has to change is obvious.
 */
function actorId(): string | null {
  return null;
}

function toResponse(definition: FlagKeyDefinition, row: FlagRow | undefined): AdminFlagResponse {
  const record = row ?? FLAG_DEFAULT_RECORD;

  return {
    key: definition.key,
    description: definition.description,
    source: definition.source,
    gates: [...definition.gates],
    state: record.state,
    rolloutPct: record.rolloutPct,
    targeting: record.targeting,
    stored: row !== undefined,
    updatedBy: row?.updatedBy ?? null,
    updatedAt: row?.updatedAt ?? null,
  };
}
