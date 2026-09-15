/**
 * `/api/v1/groups/:groupId/members` — §10's Membership row as HTTP (`GRP-2`).
 *
 * ## Two kinds of route, two kinds of gate
 *
 * **Joining and leaving carry neither `@Requires()` nor
 * `@RequiresPermission()`**, and they are waived in
 * `test/requires-sweep.e2e.test.ts` as `universal`. Feature map §29 sells no
 * tier of "may belong to a group" — §10's Consumer column is literally "Join,
 * browse" — so a feature key here would be a row every plan has to grant, and a
 * permission would be one every account has to hold. The waiver list is where
 * that decision is visible instead of absent.
 *
 * **Everything an organizer does is `permission.membership.manage` at this
 * group's scope**, which is §10's own key for "Approve joins, remove, ban,
 * reinstate, set custom titles" — one permission for the row, because it is one
 * job.
 *
 * ## The directory is member-visible; the answers are not
 *
 * §10's first hide option is the member list, so the roll goes through
 * `GroupViewerService` like everything else: a private group's directory is
 * refused to an outsider with a 404, because a 403 would confirm the group
 * exists and has members. The **join answers** are narrower still — they are
 * what somebody wrote to persuade an organizer — and appear only for a caller
 * holding `permission.membership.manage`, which the presenter is told rather
 * than guesses.
 *
 * ## `POST /members` and `DELETE /members/me` rather than a status verb
 *
 * The two things a person does to their own membership are join and leave, and
 * naming them after the states they produce (`active`, `left`) would make the
 * open-versus-approval policy the caller's business — the whole point being
 * that the group decides which one a join produces.
 */

import {
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';

import { RequiresPermission } from '../config/rbac/roles.guard.js';
import { RbacService } from '../config/rbac/rbac.service.js';
import { CurrentUser, type RequestWithPrincipal } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import {
  DecideMembershipDto,
  GroupMemberParamDto,
  JoinGroupDto,
  MemberListQueryDto,
  SetGroupQuestionsDto,
  SetMemberStatusDto,
  SetMemberTitleDto,
} from './dto/group-member.dto.js';
import { GroupParamDto } from './dto/group.dto.js';
import {
  GroupMemberListResponse,
  GroupMemberResponse,
  GroupQuestionResponse,
  GroupViewerResponse,
  toGroupMemberResponse,
  toGroupQuestionResponse,
} from './dto/group-response.dto.js';
import type { GroupMemberRow } from './entities/group-member.entity.js';
import { translateGroupError } from './group-errors.js';
import { GroupStore } from './group.store.js';
import { GroupViewerService } from './group-viewer.service.js';
import { GroupMembershipService } from './membership/group-membership.service.js';

/** The permission that opens the answers and the organizer verbs. */
const MANAGE = 'permission.membership.manage';

/** What a directory page holds when the caller does not say. */
const DEFAULT_LIMIT = 25;

@ApiTags('groups')
@ApiBearerAuth()
@Controller({ path: 'groups/:groupId', version: '1' })
export class GroupMembersController {
  constructor(
    private readonly membership: GroupMembershipService,
    private readonly viewer: GroupViewerService,
    private readonly store: GroupStore,
    private readonly rbac: RbacService,
  ) {}

  /*
   * -------------------------------------------------------------- the person
   */

  @Post('members')
  @ApiOperation({
    summary: 'Join, or ask to join (`GRP-2`).',
    description:
      'Answers `active` under an `open` policy and `pending` under `approval` — the caller does ' +
      'not choose. Refused where the group asks for a profile photo and the account has none, ' +
      'or where a required question is left blank.',
  })
  @ApiCreatedResponse({ type: GroupMemberResponse })
  @ApiForbiddenResponse({ description: 'Banned from this group.' })
  async join(
    @CurrentUser() principal: Principal,
    @Param() params: GroupParamDto,
    @Body() body: JoinGroupDto,
  ): Promise<GroupMemberResponse> {
    return translateGroupError(async () => {
      const row = await this.membership.join(params.groupId, principal.id, body.answers ?? {});
      return this.present(row, principal.id, false);
    });
  }

  @Delete('members/me')
  @ApiOperation({
    summary: 'Leave the group.',
    description:
      'Idempotent. Leaving does **not** clear a ban — the membership row is the ban, and a ' +
      'delete-on-leave would let somebody shed one by walking out and knocking again.',
  })
  @ApiOkResponse({ type: GroupMemberResponse })
  async leave(
    @CurrentUser() principal: Principal,
    @Param() params: GroupParamDto,
  ): Promise<GroupMemberResponse> {
    return translateGroupError(async () => {
      const row = await this.membership.leave(params.groupId, principal.id);
      return this.present(row, principal.id, false);
    });
  }

  /*
   * ----------------------------------------------------------------- reading
   */

  @Get('members')
  @ApiOperation({
    summary: 'The member directory, or the pending queue.',
    description:
      'Filtered by `status`. A private group that hides its member list answers a 404 to an ' +
      'outsider — a 403 would confirm the group exists and has members. Join answers appear ' +
      'only for a caller holding `permission.membership.manage`.',
  })
  @ApiOkResponse({ type: GroupMemberListResponse })
  @ApiNotFoundResponse({ description: 'No such group, or not one this viewer may see.' })
  async list(
    @Req() request: RequestWithPrincipal,
    @Param() params: GroupParamDto,
    @Query() query: MemberListQueryDto,
  ): Promise<GroupMemberListResponse> {
    const principal = request.user ?? null;
    const { row, relation } = await this.viewer.require(principal, params.groupId);

    /*
     * The member list is one of §10's five hide options, and hiding it means
     * hiding it — not returning an empty page, which would read as "nobody has
     * joined". `GroupViewerService.require` has already refused an outsider a
     * group they may not see at all; this is the narrower case of a group they
     * may see whose roll is closed.
     */
    if (relation === 'outsider' && row.hiddenSections.includes('member_list')) {
      throw new NotFoundException('No such group.');
    }

    const mayManage =
      principal !== null && (await this.rbac.can(principal.id, MANAGE, params.groupId));

    const page = await this.membership.list(
      params.groupId,
      query.status,
      query.limit ?? DEFAULT_LIMIT,
      query.offset ?? 0,
    );
    const questionIds = mayManage
      ? (await this.store.questionsFor(params.groupId)).map((question) => question.id)
      : [];

    const names = await this.membership.namesOf(page.items.map((member) => member.userId));

    const items = await Promise.all(
      page.items.map(async (member) =>
        toGroupMemberResponse(
          member,
          await this.membership.rolesAt(params.groupId, member.userId),
          {
            includeAnswers: mayManage,
            questionIds,
            displayName: names.get(member.userId) ?? null,
          },
        ),
      ),
    );
    return { items, total: page.total };
  }

  /**
   * How the caller stands with this group (P51).
   *
   * The group page needs one thing `GET /groups/:idOrSlug` cannot say: whether
   * this person has **asked** to join. `relation` folds a pending request, a
   * departure and a stranger into `outsider`, which is right for deciding what
   * to hide and wrong for drawing the button — "Ask to join" shown to somebody
   * already waiting invites a second request the API would only refuse.
   *
   * Goes through `GroupViewerService.require` first, so a group this viewer may
   * not see is the same 404 it is everywhere else. Their own answers are left
   * off: nothing on the page shows them, and a response carrying them would be
   * one more place they could leak from.
   */
  @Get('members/me')
  @ApiOperation({ summary: 'The caller’s relation to this group and their membership row.' })
  @ApiOkResponse({ type: GroupViewerResponse })
  @ApiNotFoundResponse({ description: 'No such group, or not one this viewer may see.' })
  async mine(
    @CurrentUser() principal: Principal,
    @Param() params: GroupParamDto,
  ): Promise<GroupViewerResponse> {
    const { row, relation } = await this.viewer.require(principal, params.groupId);
    const membership = await this.membership.membershipOf(row.id, principal.id);
    return {
      relation,
      membership:
        membership === undefined ? null : await this.present(membership, principal.id, false),
    };
  }

  /*
   * -------------------------------------------------------------- organizers
   */

  @Put('questions')
  @RequiresPermission('permission.group.edit', { scopeParam: 'groupId' })
  @ApiOperation({
    summary: 'Replace the membership questions (`GRP-2`, "up to 5").',
    description:
      'The limit is `group.membership_questions_max`, resolved at the group’s own region. The ' +
      'whole set is replaced, so the ids change — stored answers are presented against the ' +
      'current questions and anything else is dropped.',
  })
  @ApiOkResponse({ type: [GroupQuestionResponse] })
  async setQuestions(
    @CurrentUser() principal: Principal,
    @Param() params: GroupParamDto,
    @Body() body: SetGroupQuestionsDto,
  ): Promise<GroupQuestionResponse[]> {
    return translateGroupError(async () =>
      (await this.membership.setQuestions(params.groupId, body.questions, principal.id)).map(
        toGroupQuestionResponse,
      ),
    );
  }

  @Post('members/:userId/decision')
  @RequiresPermission(MANAGE, { scopeParam: 'groupId' })
  @ApiOperation({ summary: 'Approve or reject a pending join request.' })
  @ApiOkResponse({ type: GroupMemberResponse })
  async decide(
    @CurrentUser() principal: Principal,
    @Param() params: GroupMemberParamDto,
    @Body() body: DecideMembershipDto,
  ): Promise<GroupMemberResponse> {
    return translateGroupError(async () => {
      const row = await this.membership.decide(
        params.groupId,
        params.userId,
        body.decision === 'approve',
        principal.id,
        body.note ?? null,
      );
      return this.present(row, params.userId, true);
    });
  }

  @Put('members/:userId/status')
  @RequiresPermission(MANAGE, { scopeParam: 'groupId' })
  @ApiOperation({
    summary: 'Remove, ban or reinstate (feature map §10).',
    description:
      'A removed person may ask to join again; a banned one may not. Reinstating is the way out ' +
      'of either. Removing does not revoke an organizer role — that is ' +
      '`permission.group.roles` and its own decision.',
  })
  @ApiOkResponse({ type: GroupMemberResponse })
  async setStatus(
    @CurrentUser() principal: Principal,
    @Param() params: GroupMemberParamDto,
    @Body() body: SetMemberStatusDto,
  ): Promise<GroupMemberResponse> {
    return translateGroupError(async () => {
      const row = await this.membership.setMemberStatus(
        params.groupId,
        params.userId,
        body.status,
        principal.id,
        body.note ?? null,
      );
      return this.present(row, params.userId, true);
    });
  }

  @Patch('members/:userId')
  @RequiresPermission(MANAGE, { scopeParam: 'groupId' })
  @ApiOperation({ summary: '§10’s "custom titles". A badge beside a name, never a permission.' })
  @ApiOkResponse({ type: GroupMemberResponse })
  async setTitle(
    @CurrentUser() principal: Principal,
    @Param() params: GroupMemberParamDto,
    @Body() body: SetMemberTitleDto,
  ): Promise<GroupMemberResponse> {
    return translateGroupError(async () => {
      const row = await this.membership.setCustomTitle(
        params.groupId,
        params.userId,
        body.customTitle ?? null,
        principal.id,
      );
      return this.present(row, params.userId, true);
    });
  }

  /** One member, with the roles they hold and — for an organizer — their answers. */
  private async present(
    row: GroupMemberRow,
    userId: string,
    includeAnswers: boolean,
  ): Promise<GroupMemberResponse> {
    const roles = await this.membership.rolesAt(row.groupId, userId);
    const questionIds = includeAnswers
      ? (await this.store.questionsFor(row.groupId)).map((question) => question.id)
      : [];
    const names = await this.membership.namesOf([userId]);
    return toGroupMemberResponse(row, roles, {
      includeAnswers,
      questionIds,
      displayName: names.get(userId) ?? null,
    });
  }
}
