/**
 * `/api/v1/groups` — creating a group, and reading one (`GRP-1`, `GRP-2`;
 * feature map §10 rows 1 and 3).
 *
 * ## `POST /groups` is `@Requires('groups.max')`, and that makes it an
 * *organizer* capability
 *
 * `groups.max` is `{kind: 'limit', audience: ['organizer']}`, and PDD §6 step 4
 * resolves a principal's plans by their `userType` — so a `consumer` account is
 * refused here with reason `plan`, whatever an administrator puts in the
 * entitlement matrix. That is not a bug: feature map §10's Consumer column for
 * "Create group" reads "Join, browse", and the Business/Organizer column reads
 * "Create/edit; transfer; close".
 *
 * It is, however, the same class of trap PRD §12 q216 records — a route gated
 * by a key whose audience no plan of the caller's type can carry is a route
 * nobody can pass, and it reads as "locked down" rather than "unreachable". So
 * it is written here, in the module README, and asserted by the static sweep in
 * `test/infra/staging-seed.test.ts`. **`entitlements` also ships empty and
 * there is no default organizer plan**, so `groups.max` must be granted before
 * anybody can create a group at all; PRD §12 carries that.
 *
 * The resolved ceiling is read off the guard's own decision with
 * `@Entitlement()` and passed to the service, which counts inside the
 * transaction that inserts — the `masonry.featured.buy` shape exactly, and for
 * the same reason: two concurrent creates must not both see "one below the
 * limit".
 *
 * ## The reads are `@Public()`, and the viewer decides what comes back
 *
 * A group page is a public page. `request.user` is absent for a logged-out
 * visitor and a `Principal` when a valid token was supplied — `JwtAuthGuard`
 * attaches one to a public route either way — so one handler serves both, and
 * `GroupViewerService` decides the rest. A group that is not `approved` is a
 * 404 to everybody but its organizers, which is also the right answer for an id
 * that was never real.
 */

import { Body, Controller, Get, Param, Post, Req } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Decision } from '@jeiger/contracts';

import { Public } from '../../common/decorators/public.decorator.js';
import { Entitlement } from '../entitlement/can/entitlement.decorator.js';
import { Requires } from '../entitlement/can/requires.decorator.js';
import { CurrentUser, type RequestWithPrincipal } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { GroupApprovalService } from './approval/group-approval.service.js';
import { CreateGroupDto, GroupSlugParamDto } from './dto/group.dto.js';
import {
  GroupQuestionResponse,
  GroupResponse,
  toGroupQuestionResponse,
  toGroupResponse,
} from './dto/group-response.dto.js';
import { translateGroupError } from './group-errors.js';
import { GroupStore } from './group.store.js';
import { GroupViewerService } from './group-viewer.service.js';
import { GroupService } from './listing/group.service.js';

@ApiTags('groups')
@Controller({ path: 'groups', version: '1' })
export class GroupsController {
  constructor(
    private readonly groups: GroupService,
    private readonly approvals: GroupApprovalService,
    private readonly store: GroupStore,
    private readonly viewer: GroupViewerService,
  ) {}

  @Post()
  @ApiBearerAuth()
  @Requires('groups.max')
  @ApiOperation({
    summary: 'Create a group (feature map §10).',
    description:
      'Lands `pending` for the §10 approval queue, or `approved` where `group.approval_required` ' +
      'is off. The creator becomes Primary Organizer. `groups.max` is an organizer-audience ' +
      'capability, so a consumer account is refused with reason `plan`.',
  })
  @ApiCreatedResponse({ type: GroupResponse })
  @ApiForbiddenResponse({ description: 'The plan’s group limit is already used.' })
  async create(
    @CurrentUser() principal: Principal,
    @Entitlement() decision: Decision,
    @Body() body: CreateGroupDto,
  ): Promise<GroupResponse> {
    // `decision` is an allow — the guard refused the request otherwise — so the
    // limit is whatever the plan resolved, or `null` for an unmetered grant.
    const limit = decision.allowed ? (decision.entitlement?.limit ?? null) : null;

    return translateGroupError(async () => {
      const row = await this.approvals.submit(body, principal.id, limit);
      // Presented as the organizer, because that is what the creator now is.
      return toGroupResponse(row, 'organizer', await this.groups.topicsOf(row.id));
    });
  }

  @Get(':idOrSlug')
  @Public()
  @ApiOperation({
    summary: 'One group, as this viewer may see it.',
    description:
      'A group that is not approved is a 404 to anybody but its organizers. A private group ' +
      'blanks the sections §10 lets it hide and reports them in `hiddenForViewer`.',
  })
  @ApiOkResponse({ type: GroupResponse })
  @ApiNotFoundResponse({ description: 'No such group, or not one this viewer may see.' })
  async read(
    @Req() request: RequestWithPrincipal,
    @Param() params: GroupSlugParamDto,
  ): Promise<GroupResponse> {
    const { row, relation } = await this.viewer.require(request.user ?? null, params.idOrSlug);
    return toGroupResponse(row, relation, await this.groups.topicsOf(row.id));
  }

  /**
   * The questions somebody has to answer to join.
   *
   * Public, because they are part of deciding whether to ask — and they carry
   * no answers, which are the private half.
   */
  @Get(':idOrSlug/questions')
  @Public()
  @ApiOperation({ summary: 'The membership questions this group asks (`GRP-2`).' })
  @ApiOkResponse({ type: [GroupQuestionResponse] })
  async questions(
    @Req() request: RequestWithPrincipal,
    @Param() params: GroupSlugParamDto,
  ): Promise<GroupQuestionResponse[]> {
    const { row } = await this.viewer.require(request.user ?? null, params.idOrSlug);
    return (await this.store.questionsFor(row.id)).map(toGroupQuestionResponse);
  }
}
