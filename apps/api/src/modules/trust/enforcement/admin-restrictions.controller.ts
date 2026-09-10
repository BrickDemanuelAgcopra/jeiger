/**
 * `/api/v1/admin/restrictions` — what is switched off for an account, and
 * turning it back on (`TS-2`, feature map §31 row 3).
 *
 * **Imposing is not here.** A restriction is an enforcement *action* on a case,
 * so it is `POST /admin/cases/:caseId/actions` with
 * `restrict_messaging`/`restrict_event_creation`/`freeze_payments`. A route
 * that imposed one without a case would be an enforcement decision with no
 * record of what it was for and nothing to appeal against — which is exactly
 * what `TS-1` puts in the same requirement as the case.
 *
 * Lifting *is* here, because a lift is not tied to the case that imposed it: a
 * restriction may have been extended by a second case, an appeal on a third may
 * have overturned part of it, and "this account should be able to message
 * again" is a decision about the account. `AppealService` lifts through the
 * same service when it overturns.
 *
 * Both routes are `permission.case.manage` — Trust & Safety's own — because
 * `ENFORCEMENT_PERMISSION` puts the two `restrict_*` actions there, and a lift
 * that needed less than the impose would be a way around it.
 */

import { Body, Controller, Delete, Get, NotFoundException, Param } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiTags,
} from '@nestjs/swagger';
import { RESTRICTION_KINDS, type RestrictionKind } from '@jeiger/contracts';
import { IsIn, IsUUID } from 'class-validator';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import { AuditService } from '../../config/audit.service.js';
import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { LiftRestrictionDto } from '../dto/admin-trust.dto.js';
import { RestrictionService } from './restriction.service.js';

export class RestrictionParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  userId!: string;

  @ApiProperty({ enum: RESTRICTION_KINDS })
  @IsIn(RESTRICTION_KINDS)
  kind!: RestrictionKind;
}

export class RestrictionUserParamDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('4')
  userId!: string;
}

@ApiTags('admin/restrictions')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/restrictions', version: '1' })
export class AdminRestrictionsController {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly restrictions: RestrictionService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Everything ever imposed on this account, live or not.
   *
   * `permission.case.read`, so Customer Support and the Read-only Auditor can
   * see *why* an account cannot message without being able to change it — which
   * is the whole of what §38's support console needs from this table.
   */
  @Get('users/:userId')
  @RequiresPermission('permission.case.read')
  @ApiOperation({
    summary: 'This account’s restrictions, live and lifted.',
    description:
      'Lifting is a timestamp rather than a delete, so a lifted restriction is still part of the moderation history — which is what a second case needs to see.',
  })
  @ApiOkResponse({ type: Object, isArray: true })
  async list(@Param() params: RestrictionUserParamDto): Promise<unknown[]> {
    const rows = await this.restrictions.history(params.userId, 100);
    return rows.map((row) => ({
      kind: row.kind,
      reason: row.reason,
      caseId: row.caseId,
      imposedBy: row.imposedBy,
      expiresAt: row.expiresAt?.toISOString() ?? null,
      liftedAt: row.liftedAt?.toISOString() ?? null,
      liftedBy: row.liftedBy,
      createdAt: row.createdAt.toISOString(),
    }));
  }

  /** Lift one live restriction. */
  @Delete('users/:userId/:kind')
  @RequiresPermission('permission.case.manage')
  @ApiOperation({
    summary: 'Lift a live restriction.',
    description:
      'Takes effect immediately: PDD §6 step 3 and the RESTRICTIONS port both read the table with no cache in front of them, precisely so a lift cannot outlive itself by a TTL.',
  })
  @ApiOkResponse({ type: Object })
  @ApiNotFoundResponse({ description: 'That account holds no live restriction of that kind.' })
  async lift(
    @CurrentUser() principal: Principal,
    @Param() params: RestrictionParamDto,
    @Body() body: LiftRestrictionDto,
  ): Promise<{ lifted: true }> {
    const lifted = await this.dataSource.transaction(async (manager) => {
      const ok = await this.restrictions.lift(params.userId, params.kind, principal.id, manager);
      if (!ok) return false;

      await this.audit.record(
        {
          actorId: principal.id,
          action: 'trust.restriction.lift',
          entityType: 'user',
          entityId: params.userId,
          before: { kind: params.kind, live: true },
          after: { kind: params.kind, live: false, reason: body.reason },
        },
        manager,
      );
      return true;
    });

    if (!lifted) {
      throw new NotFoundException('That account holds no live restriction of that kind.');
    }
    return { lifted: true };
  }
}
