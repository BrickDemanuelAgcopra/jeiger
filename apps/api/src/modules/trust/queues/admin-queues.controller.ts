/**
 * `/api/v1/admin/moderation/queues` — the one board (feature map §31 row 5).
 *
 * > "Group approval queue & business submission queue | Queues with policy
 * > scan"
 *
 * A read and nothing else. Each section links to the console that owns the
 * queue — `/admin/business-submissions` today, P42's group approvals later —
 * because the decision lives behind that module's own permission and a decision
 * route here would be a second door into it with a different guard.
 *
 * It is behind `permission.case.read`, which every moderation role and the
 * Read-only Auditor hold; each *section* is then narrowed by the permission its
 * contributor declares, so a Content Moderator does not see a count of business
 * submissions waiting. A count is a disclosure: how much work exists on a desk
 * somebody has no business looking at.
 */

import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { PermissionKey } from '@jeiger/contracts';

import { RbacService } from '../../config/rbac/rbac.service.js';
import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { ModerationBoardResponse } from '../dto/admin-trust.dto.js';
import { ModerationQueueRegistry } from './moderation-queue.registry.js';

@ApiTags('admin/moderation')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/moderation', version: '1' })
export class AdminModerationQueuesController {
  constructor(
    private readonly registry: ModerationQueueRegistry,
    private readonly rbac: RbacService,
  ) {}

  @Get('queues')
  @RequiresPermission('permission.case.read')
  @ApiOperation({
    summary: 'The approval queues that are not cases, with their backlogs.',
    description:
      'Contributed by the modules that own them. A queue whose contributor could not answer reports `pending: null` with an error rather than a zero — a to-do list that silently omits work is worse than one that says a section is broken.',
  })
  @ApiOkResponse({ type: ModerationBoardResponse })
  async board(@CurrentUser() principal: Principal): Promise<ModerationBoardResponse> {
    const queues = await this.registry.board(async (permission) =>
      this.rbac.can(principal.id, permission as PermissionKey),
    );
    return { queues };
  }
}
