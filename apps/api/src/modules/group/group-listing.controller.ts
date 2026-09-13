/**
 * `/api/v1/groups/:groupId/*` — everything an organizer does to their own group
 * (`GRP-1`, `GRP-3`; feature map §10 rows 1, 3 and 5).
 *
 * **Every route names its permission at this group's scope.**
 * `@RequiresPermission(key, { scopeParam: 'groupId' })` makes `RolesGuard` ask
 * `RbacService.can(userId, permission, groupId)`, so an organizer of one group
 * cannot touch another's — the platform-wide derivation that would let them is
 * exactly what the scoped form exists to avoid. A Super Admin passes because
 * their grant is `scope_id NULL`, with no special case anywhere.
 *
 * **Four permissions, not one, and the split is §10's own.** Editing the
 * content is `permission.group.edit`, which a Co-Organizer holds. Closing,
 * restoring, deleting and transferring are `permission.group.close` and
 * `permission.group.transfer`, which only the Primary Organizer does — §10 puts
 * "close/restore/delete" and "transfer" beside each other in the owner's
 * column. Privacy is `permission.group.privacy`, on its own, because the change
 * to private is permanent and a permanent change should not ride on the
 * permission that also renames the group.
 *
 * **None of these carries `@Requires()`, and that is correct.** `groups.max` is
 * a *limit on how many exist*, checked when one is created; charging it again
 * on every edit would mean an organizer whose plan lapsed could not close the
 * group they can no longer afford. The route sweep sees
 * `@RequiresPermission` and is satisfied — the rule is "a capability **or** a
 * permission", and a group route's authorization is genuinely the second.
 */

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { AuditPage } from '@jeiger/contracts';

import { RequiresPermission } from '../config/rbac/roles.guard.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { GroupActivityService } from './activity/group-activity.service.js';
import {
  GroupParamDto,
  SetGroupPrivacyDto,
  SetGroupTopicsDto,
  TransferGroupDto,
  UpdateGroupDto,
} from './dto/group.dto.js';
import { GroupResponse, toGroupResponse } from './dto/group-response.dto.js';
import { translateGroupError } from './group-errors.js';
import { GroupService } from './listing/group.service.js';

@ApiTags('groups')
@ApiBearerAuth()
@Controller({ path: 'groups/:groupId', version: '1' })
export class GroupListingController {
  constructor(
    private readonly groups: GroupService,
    private readonly activity: GroupActivityService,
  ) {}

  @Patch()
  @RequiresPermission('permission.group.edit', { scopeParam: 'groupId' })
  @ApiOperation({
    summary: 'Edit the group (feature map §10).',
    description:
      'Name, custom URL, description, cover, location, category, currency, social links, ' +
      'membership policy and the photo requirement. Privacy, status and the primary organizer ' +
      'are each their own route with their own permission.',
  })
  @ApiOkResponse({ type: GroupResponse })
  async update(
    @CurrentUser() principal: Principal,
    @Param() params: GroupParamDto,
    @Body() body: UpdateGroupDto,
  ): Promise<GroupResponse> {
    return translateGroupError(async () => {
      const row = await this.groups.update(params.groupId, body, principal.id);
      return toGroupResponse(row, 'organizer', await this.groups.topicsOf(row.id));
    });
  }

  @Put('topics')
  @RequiresPermission('permission.group.edit', { scopeParam: 'groupId' })
  @ApiOperation({
    summary: 'Replace the group’s topics.',
    description:
      'Bounded by `taxonomy.max_topics_per_group`, which `modules/taxonomy` enforces — a group ' +
      'may not read the topic tables and does not try to.',
  })
  @ApiOkResponse({ type: GroupResponse })
  async setTopics(
    @CurrentUser() principal: Principal,
    @Param() params: GroupParamDto,
    @Body() body: SetGroupTopicsDto,
  ): Promise<GroupResponse> {
    return translateGroupError(async () => {
      const topics = await this.groups.setTopics(params.groupId, body.topicIds, principal.id);
      return toGroupResponse(await this.groups.get(params.groupId), 'organizer', topics);
    });
  }

  @Put('privacy')
  @RequiresPermission('permission.group.privacy', { scopeParam: 'groupId' })
  @ApiOperation({
    summary: 'Public or private, and what a private group hides (`GRP-2`).',
    description:
      '§10 calls the change to private **permanent**: once made, a move back to public is a 403 ' +
      'here and a refused row in the database. The hide options may be changed either way.',
  })
  @ApiOkResponse({ type: GroupResponse })
  async setPrivacy(
    @CurrentUser() principal: Principal,
    @Param() params: GroupParamDto,
    @Body() body: SetGroupPrivacyDto,
  ): Promise<GroupResponse> {
    return translateGroupError(async () => {
      const row = await this.groups.setPrivacy(params.groupId, body, principal.id);
      return toGroupResponse(row, 'organizer', await this.groups.topicsOf(row.id));
    });
  }

  @Post('close')
  @RequiresPermission('permission.group.close', { scopeParam: 'groupId' })
  @ApiOperation({
    summary: 'Close the group (feature map §10, "close/restore/delete").',
    description:
      'Distinct from a Trust & Safety suspension: an organizer may restore what they closed and ' +
      'may not lift a suspension.',
  })
  @ApiOkResponse({ type: GroupResponse })
  async close(
    @CurrentUser() principal: Principal,
    @Param() params: GroupParamDto,
  ): Promise<GroupResponse> {
    return translateGroupError(async () =>
      toGroupResponse(
        await this.groups.setStatus(params.groupId, 'closed', principal.id),
        'organizer',
      ),
    );
  }

  @Post('restore')
  @RequiresPermission('permission.group.close', { scopeParam: 'groupId' })
  @ApiOperation({
    summary: 'Reopen a closed group.',
    description:
      'Only out of `closed`. A suspended group needs `permission.community.manage`, and a ' +
      'rejected or deleted one is terminal — both are refused with a 409.',
  })
  @ApiOkResponse({ type: GroupResponse })
  async restore(
    @CurrentUser() principal: Principal,
    @Param() params: GroupParamDto,
  ): Promise<GroupResponse> {
    return translateGroupError(async () =>
      toGroupResponse(
        await this.groups.setStatus(params.groupId, 'approved', principal.id),
        'organizer',
      ),
    );
  }

  @Delete()
  @RequiresPermission('permission.group.close', { scopeParam: 'groupId' })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete the group.',
    description:
      'Soft: the row stays and the URL stays taken, so a link in an old email never starts ' +
      'pointing at somebody else’s group and `admin_audit` still resolves what it names. ' +
      'Terminal — there is no undelete.',
  })
  @ApiNoContentResponse()
  async remove(@CurrentUser() principal: Principal, @Param() params: GroupParamDto): Promise<void> {
    await translateGroupError(async () =>
      this.groups.setStatus(params.groupId, 'deleted', principal.id),
    );
  }

  @Post('transfer')
  @RequiresPermission('permission.group.transfer', { scopeParam: 'groupId' })
  @ApiOperation({
    summary: 'Hand primary organizership to somebody else (feature map §10).',
    description:
      'Moves the `group.primary_organizer` grant as well as the column. The outgoing organizer ' +
      'is not demoted to a lesser role — a new Primary Organizer grants one if they want to.',
  })
  @ApiOkResponse({ type: GroupResponse })
  async transfer(
    @CurrentUser() principal: Principal,
    @Param() params: GroupParamDto,
    @Body() body: TransferGroupDto,
  ): Promise<GroupResponse> {
    return translateGroupError(async () =>
      toGroupResponse(
        await this.groups.transfer(params.groupId, body.userId, principal.id, false),
        'organizer',
      ),
    );
  }

  /**
   * §10's "member activity", read from `admin_audit`.
   *
   * `permission.group.analytics` — §10's own non-mutating group permission,
   * held by every organizer role down to Assistant. Gating it on
   * `permission.membership.manage` would hide the trail from a Co-Organizer
   * trying to find out who removed somebody, which is the question it answers.
   */
  @Get('activity')
  @RequiresPermission('permission.group.analytics', { scopeParam: 'groupId' })
  @ApiOperation({ summary: 'What has happened to this group and its members.' })
  @ApiOkResponse({ description: 'A keyset page of `admin_audit`, newest first.' })
  async activityLog(
    @Param() params: GroupParamDto,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
  ): Promise<AuditPage> {
    return this.activity.page(params.groupId, {
      ...(cursor === undefined ? {} : { cursor }),
      ...(limit === undefined ? {} : { limit: Number.parseInt(limit, 10) }),
    });
  }
}
