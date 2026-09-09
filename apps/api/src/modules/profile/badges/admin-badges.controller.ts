/**
 * `/api/v1/admin/users/:userId/badges` — feature map §40's
 * **Users ▸ Elite/Recognitions** (`PROF-5`).
 *
 * `@AdminOnly()` *and* a named permission on every route, which is what
 * `test/admin-routes.e2e.test.ts` sweeps for: `@AdminOnly()` alone is sixteen
 * roles wide. The permission is `permission.badge.manage`, its own rather than
 * borrowed from `permission.user.*` or `permission.content.moderate`, because
 * §16 makes a recognition an *award* and not an enforcement — a moderator who
 * can remove a photo should not thereby be able to hand out Elite.
 *
 * The read carries `permission.user.read`: it is an account's history, and any
 * role that may look an account up may see which badges it holds.
 *
 * Filed under `/admin/users/:userId/...` rather than `/admin/badges` because
 * that is where §40 puts it and because the subject is the account. There is no
 * "everyone who holds Elite" route here — that is a list §40 files under Users,
 * and P31 builds the console that needs it.
 */

import { Body, Controller, Delete, Get, NotFoundException, Param, Post } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { AdminUserBadge } from '@jeiger/contracts';

import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  AdminUserBadgeResponse,
  BadgeGrantDto,
  BadgeParamsDto,
  BadgeRevokeDto,
  BadgeUserIdParamDto,
} from '../dto/badge.dto.js';
import { BadgeNotHeldError, BadgeService } from './badge.service.js';

@ApiTags('admin/badges')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/users/:userId/badges', version: '1' })
export class AdminBadgesController {
  constructor(private readonly badges: BadgeService) {}

  @Get()
  @RequiresPermission('permission.user.read')
  @ApiOperation({
    summary: 'Every badge this account has ever held, with who decided and why.',
    description:
      'Including revoked ones: a revocation keeps its row, so "did this account ever hold ' +
      'Elite?" has an answer after an appeal.',
  })
  @ApiOkResponse({ type: [AdminUserBadgeResponse] })
  async list(@Param() params: BadgeUserIdParamDto): Promise<AdminUserBadge[]> {
    return this.badges.allFor(params.userId);
  }

  @Post()
  @RequiresPermission('permission.badge.manage')
  @ApiOperation({
    summary: 'Grant a badge, or restore a revoked one.',
    description:
      'A reason of at least ten characters is required and is written to `admin_audit` inside ' +
      'the same transaction as the grant. Idempotent on a badge the account already holds — the ' +
      'reason is updated and the row stays one row.',
  })
  @ApiCreatedResponse({ type: AdminUserBadgeResponse })
  async grant(
    @CurrentUser() principal: Principal,
    @Param() params: BadgeUserIdParamDto,
    @Body() body: BadgeGrantDto,
  ): Promise<AdminUserBadge> {
    return this.badges.grant(params.userId, body.badgeKey, body.reason, principal.id);
  }

  @Delete(':badgeKey')
  @RequiresPermission('permission.badge.manage')
  @ApiOperation({
    summary: 'Revoke a badge.',
    description:
      'The row is kept with `status: "revoked"`, the reason and the operator. 404 when the ' +
      'account does not currently hold it, so a double revocation cannot write a second audit ' +
      'row for a change that did not happen.',
  })
  @ApiOkResponse({ type: AdminUserBadgeResponse })
  @ApiNotFoundResponse({ description: 'That account does not hold that badge.' })
  async revoke(
    @CurrentUser() principal: Principal,
    @Param() params: BadgeParamsDto,
    @Body() body: BadgeRevokeDto,
  ): Promise<AdminUserBadge> {
    try {
      return await this.badges.revoke(params.userId, params.badgeKey, body.reason, principal.id);
    } catch (error) {
      if (error instanceof BadgeNotHeldError) throw new NotFoundException(error.message);
      throw error;
    }
  }
}
