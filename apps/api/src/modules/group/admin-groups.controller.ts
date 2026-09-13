/**
 * `/api/v1/admin/groups` — §10's Super Admin column, and §31's approval queue
 * (`GRP-1`, `CFG-2`).
 *
 * > "Enable creation, validation, slug rules, approval queue, force transfer,
 * > close/restore/delete, allowed domains"
 *
 * Four of those seven are *config keys* and reach the operator through
 * `/admin/config` rather than through a route here: `group.approval_required`,
 * `group.slug_rules`, `group.allowed_domains` and the validation lengths. The
 * other three are decisions about a particular group, and they are these
 * routes.
 *
 * ## Every route carries `@AdminOnly()` **and** names its permission
 *
 * `permission.community.manage` — §38's Community Manager key, and the same one
 * `ENFORCEMENT_PERMISSION` already uses for `suspend_group` and `close_group`,
 * so a moderator who can suspend a group from a case can also work its queue.
 * `@AdminOnly()` alone is sixteen roles wide, which is why
 * `test/admin-routes.e2e.test.ts` sweeps the shipped router and fails a route
 * that declared only one of the two.
 *
 * **A consequence: the Read-only Auditor cannot read this console.**
 * `permission.community.manage` is `mutating: true`, and the auditor's grant is
 * derived as every internal permission that is not — so it reaches
 * `/admin/businesses` (which has `permission.business.read`) and not this. No
 * document names a group read permission, so P42 does not invent one; PRD §12
 * carries the question for P55, which builds the console this serves.
 *
 * ## Approving is not the same door as closing
 *
 * `POST /:groupId/decision` is the §10 queue and only moves a `pending` group.
 * Closing, restoring, suspending and force-deleting are
 * `PUT /:groupId/status`, which runs the same `canTransitionGroup` table the
 * organizer's own routes do — an administrator has more *reachable* transitions
 * (only they leave `suspended`), not a different machine.
 */

import { Body, Controller, Get, Param, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, Length } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { GROUP_STATUSES, type GroupStatus } from '@jeiger/contracts';

import { AdminOnly, RequiresPermission } from '../config/rbac/roles.guard.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { GroupApprovalService } from './approval/group-approval.service.js';
import {
  GroupDecisionDto,
  GroupListQueryDto,
  GroupParamDto,
  TransferGroupDto,
} from './dto/group.dto.js';
import {
  AdminGroupListResponse,
  AdminGroupResponse,
  toAdminGroupResponse,
} from './dto/group-response.dto.js';
import { translateGroupError } from './group-errors.js';
import { GroupStore } from './group.store.js';
import { GroupService } from './listing/group.service.js';

/** §38's Community Manager key. The one permission this console needs. */
const MANAGE = 'permission.community.manage';

/** What a page holds when the caller does not say. */
const DEFAULT_LIMIT = 25;

export class AdminSetGroupStatusDto {
  @ApiProperty({
    enum: GROUP_STATUSES,
    description:
      'Checked against `GROUP_STATUS_TRANSITIONS` — an administrator has more reachable ' +
      'transitions than an organizer (only they leave `suspended`), not a different machine.',
  })
  @IsIn(GROUP_STATUSES)
  status!: GroupStatus;

  @ApiPropertyOptional({ description: 'Recorded on the row and in `admin_audit`.' })
  @IsOptional()
  @IsString()
  @Length(1, 4_000)
  note?: string;
}

@ApiTags('admin')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/groups', version: '1' })
export class AdminGroupsController {
  constructor(
    private readonly groups: GroupService,
    private readonly approvals: GroupApprovalService,
    private readonly store: GroupStore,
  ) {}

  @Get()
  @RequiresPermission(MANAGE)
  @ApiOperation({
    summary: 'Every group, filtered — §10’s approval queue is `?status=pending`.',
    description:
      'The reviewer’s view: the group plus what the policy scan and the duplicate detector found ' +
      'when it was submitted, and the decision note if one has been made.',
  })
  @ApiOkResponse({ type: AdminGroupListResponse })
  async list(@Query() query: GroupListQueryDto): Promise<AdminGroupListResponse> {
    const page = await this.store.list({
      ...(query.status === undefined ? {} : { statuses: query.status }),
      ...(query.q === undefined ? {} : { query: query.q }),
      limit: query.limit ?? DEFAULT_LIMIT,
      offset: query.offset ?? 0,
    });

    return { items: page.items.map((row) => toAdminGroupResponse(row)), total: page.total };
  }

  @Get(':groupId')
  @RequiresPermission(MANAGE)
  @ApiOperation({ summary: 'One group, with its review evidence.' })
  @ApiOkResponse({ type: AdminGroupResponse })
  async read(@Param() params: GroupParamDto): Promise<AdminGroupResponse> {
    return translateGroupError(async () => {
      const row = await this.groups.get(params.groupId);
      return toAdminGroupResponse(row, await this.groups.topicsOf(row.id));
    });
  }

  @Post(':groupId/decision')
  @RequiresPermission(MANAGE)
  @ApiOperation({
    summary: 'Approve or reject a pending group (feature map §10).',
    description:
      'Only a `pending` group. A rejection needs a reason the organizer can read; an approval ’s ' +
      'note is optional. Both are recorded, and the evidence the decision was made against is ' +
      'recorded with them.',
  })
  @ApiOkResponse({ type: AdminGroupResponse })
  async decide(
    @CurrentUser() principal: Principal,
    @Param() params: GroupParamDto,
    @Body() body: GroupDecisionDto,
  ): Promise<AdminGroupResponse> {
    return translateGroupError(async () =>
      toAdminGroupResponse(
        await this.approvals.decide(params.groupId, body.decision, principal.id, body.note ?? null),
      ),
    );
  }

  @Put(':groupId/status')
  @RequiresPermission(MANAGE)
  @ApiOperation({
    summary: 'Close, restore, suspend or delete a group (feature map §10).',
    description:
      'The administrator’s door onto the same state machine the organizer uses. `suspended` is ' +
      'the Trust & Safety state an organizer cannot leave, which is what makes it different ' +
      'from `closed`.',
  })
  @ApiOkResponse({ type: AdminGroupResponse })
  async setStatus(
    @CurrentUser() principal: Principal,
    @Param() params: GroupParamDto,
    @Body() body: AdminSetGroupStatusDto,
  ): Promise<AdminGroupResponse> {
    return translateGroupError(async () =>
      toAdminGroupResponse(
        await this.groups.setStatus(params.groupId, body.status, principal.id, {
          note: body.note ?? null,
          byAdmin: true,
        }),
      ),
    );
  }

  @Post(':groupId/transfer')
  @RequiresPermission(MANAGE)
  @ApiOperation({
    summary: '§10’s "force transfer".',
    description:
      'The recovery path for a group whose organizer has gone — an account erased (which ' +
      'releases the group rather than deleting it), or a grant that failed to land. Moves the ' +
      '`group.primary_organizer` role as well as the column.',
  })
  @ApiOkResponse({ type: AdminGroupResponse })
  async transfer(
    @CurrentUser() principal: Principal,
    @Param() params: GroupParamDto,
    @Body() body: TransferGroupDto,
  ): Promise<AdminGroupResponse> {
    return translateGroupError(async () =>
      toAdminGroupResponse(
        await this.groups.transfer(params.groupId, body.userId, principal.id, true),
      ),
    );
  }
}
