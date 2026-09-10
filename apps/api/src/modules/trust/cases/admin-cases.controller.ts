/**
 * `/api/v1/admin/cases` — the moderation queue and the enforcement console
 * (`TS-1`, `TS-2`, feature map §31 rows 2 and 3).
 *
 * ## Three permissions across nine routes, and the split is the design
 *
 * Reading is `permission.case.read`, which Customer Support holds and the
 * Read-only Auditor derives. Acting is `permission.case.work`, which all four
 * moderation roles hold and which grants nothing on its own. Deciding an appeal
 * — and reaching the Trust & Safety desk at all — is `permission.case.manage`.
 *
 * The decorator is the *coarse* gate, which is what `admin-routes.e2e.test.ts`
 * checks. The two questions that actually decide are asked in the service,
 * where the case and the body have been read:
 *
 *  - **the queue** — a Review Moderator holding `permission.case.work` still
 *    cannot open a case in the `content` queue, because reaching a case goes
 *    through `CASE_QUEUE_PERMISSION`;
 *  - **the action** — a Content Moderator can warn and remove, and cannot ban,
 *    because `ENFORCEMENT_PERMISSION` says so.
 *
 * This is the same shape `AdminUsersController.changeStatus` uses for
 * suspend/ban/reinstate, and for the same reason: a decorator cannot see a
 * body.
 *
 * ## A case on somebody else's desk is a 404
 *
 * Not a 403. Telling a Review Moderator that case `…c3f1` exists and sits in
 * the Trust & Safety queue is a disclosure, and the only thing they would learn
 * from the difference.
 *
 * ## Every mutation writes `admin_audit` inside its own transaction
 *
 * CLAUDE.md requires it and PRD §8 Auditability is what it is for. The table
 * has triggers against UPDATE, DELETE and TRUNCATE, so that row — not
 * `cases.actions_json` — is the record nothing can change.
 */

import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiForbiddenResponse,
} from '@nestjs/swagger';
import { Req } from '@nestjs/common';
import type { EnforcementAction } from '@jeiger/contracts';

import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  AssignCaseDto,
  CaseDetailResponse,
  CaseListQueryDto,
  CaseListResponse,
  CaseResponse,
  EnforcementActionDto,
  EscalateCaseDto,
  CaseNoteDto,
  ReopenCaseDto,
} from '../dto/admin-trust.dto.js';
import { CaseIdParamDto } from '../dto/trust.dto.js';
import { presentCase } from './case.presenter.js';
import { resolveTrustConfigContext, type TrustRequestContext } from '../trust-context.js';
import { CaseService } from './case.service.js';

@ApiTags('admin/cases')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/cases', version: '1' })
export class AdminCasesController {
  constructor(private readonly cases: CaseService) {}

  @Get()
  @RequiresPermission('permission.case.read')
  @ApiOperation({
    summary: 'The moderation queue, narrowed to the desks this operator may work.',
    description:
      'Worst priority first, then oldest first. `queues` in the response says which desks the caller may work; an empty list is a console with nothing on it rather than an error.',
  })
  @ApiOkResponse({ type: CaseListResponse })
  async list(
    @CurrentUser() principal: Principal,
    @Query() query: CaseListQueryDto,
  ): Promise<CaseListResponse> {
    const [{ items, total }, queues] = await Promise.all([
      this.cases.list(principal.id, {
        status: query.status,
        entityType: query.entityType,
        queue: query.queue,
        mine: query.mine,
        includeClosed: query.includeClosed,
        limit: query.limit ?? 25,
        offset: query.offset ?? 0,
      }),
      this.cases.queuesFor(principal.id),
    ]);

    return { items: items.map(presentCase), total, queues };
  }

  @Get(':caseId')
  @RequiresPermission('permission.case.read')
  @ApiOperation({
    summary:
      'One case, with its reporters, evidence, notes and the actions this operator may take.',
  })
  @ApiOkResponse({ type: CaseDetailResponse })
  @ApiNotFoundResponse({ description: 'No such case, or it is not on this operator’s desk.' })
  async detail(
    @CurrentUser() principal: Principal,
    @Param() params: CaseIdParamDto,
  ): Promise<CaseDetailResponse> {
    const detail = await this.cases.detail(principal.id, params.caseId);

    return {
      ...presentCase(detail.caseRow),
      notes: detail.caseRow.notes,
      evidence: detail.caseRow.evidenceJson,
      reports: detail.reports.map((row) => ({
        id: row.id,
        reporterId: row.reporterId,
        reason: row.reason,
        note: row.note,
        state: row.state,
        createdAt: row.createdAt.toISOString(),
      })),
      allowedActions: detail.allowedActions as EnforcementAction[],
    };
  }

  @Post(':caseId/assignment')
  @RequiresPermission('permission.case.work')
  @ApiOperation({
    summary: 'Take a case, hand it back, or give it to somebody else.',
    description: 'Assigning moves it to `in_review`; a null assignee returns it to `open`.',
  })
  @ApiOkResponse({ type: CaseResponse })
  @ApiConflictResponse({ description: 'A closed case cannot be assigned. Reopen it first.' })
  async assign(
    @CurrentUser() principal: Principal,
    @Param() params: CaseIdParamDto,
    @Body() body: AssignCaseDto,
  ): Promise<CaseResponse> {
    return presentCase(
      await this.cases.assign(principal.id, params.caseId, body.assigneeId ?? null),
    );
  }

  @Post(':caseId/notes')
  @RequiresPermission('permission.case.work')
  @ApiOperation({
    summary: 'Add a moderator’s note.',
    description:
      'Internal. Never shown to a reporter or to the subject, and never included in a data export — see TrustDataRightsContributor.',
  })
  @ApiOkResponse({ type: CaseResponse })
  async note(
    @CurrentUser() principal: Principal,
    @Param() params: CaseIdParamDto,
    @Body() body: CaseNoteDto,
  ): Promise<CaseResponse> {
    return presentCase(await this.cases.note(principal.id, params.caseId, body.body));
  }

  @Post(':caseId/escalation')
  @RequiresPermission('permission.case.work')
  @ApiOperation({
    summary: 'Escalate to the next review tier.',
    description:
      'One tier up, back to the queue, assignee cleared. Bounded by `trust.case_max_tier`: escalating at the top is a 409, because a case that can always be escalated is a case that is never decided.',
  })
  @ApiOkResponse({ type: CaseResponse })
  @ApiConflictResponse({ description: 'Already at the top tier, or a closed case.' })
  async escalate(
    @CurrentUser() principal: Principal,
    @Param() params: CaseIdParamDto,
    @Body() body: EscalateCaseDto,
  ): Promise<CaseResponse> {
    return presentCase(await this.cases.escalate(principal.id, params.caseId, body.reason));
  }

  /**
   * Take an action and leave the case open.
   *
   * A moderator who warns somebody and wants to keep watching, or who removes
   * one photo of five.
   */
  @Post(':caseId/actions')
  @RequiresPermission('permission.case.work')
  @ApiOperation({
    summary: 'Take an enforcement action without closing the case.',
    description:
      'The action’s own permission is checked here rather than at the route: `ENFORCEMENT_PERMISSION` maps each of the thirteen onto a permission that already exists in the RBAC catalogue, so no role gains a power it did not have.',
  })
  @ApiOkResponse({ type: CaseResponse })
  @ApiForbiddenResponse({ description: 'This desk, or this action, is not this operator’s.' })
  async act(
    @CurrentUser() principal: Principal,
    @Req() request: TrustRequestContext,
    @Param() params: CaseIdParamDto,
    @Body() body: EnforcementActionDto,
  ): Promise<CaseResponse> {
    return presentCase(
      await this.cases.act(
        principal.id,
        params.caseId,
        toRequest(body),
        resolveTrustConfigContext(request),
      ),
    );
  }

  /** Take an action and close the case. `ignore` dismisses; everything else actions. */
  @Post(':caseId/decision')
  @RequiresPermission('permission.case.work')
  @ApiOperation({
    summary: 'Decide the case: take one action and close it.',
    description:
      'The action decides the closing status — `ignore` dismisses, everything else actions — rather than the caller naming both, so a ban cannot be filed under "dismissed".',
  })
  @ApiOkResponse({ type: CaseResponse })
  @ApiForbiddenResponse({ description: 'This desk, or this action, is not this operator’s.' })
  async decide(
    @CurrentUser() principal: Principal,
    @Req() request: TrustRequestContext,
    @Param() params: CaseIdParamDto,
    @Body() body: EnforcementActionDto,
  ): Promise<CaseResponse> {
    return presentCase(
      await this.cases.decide(
        principal.id,
        params.caseId,
        toRequest(body),
        resolveTrustConfigContext(request),
      ),
    );
  }

  @Post(':caseId/reopening')
  @RequiresPermission('permission.case.work')
  @ApiOperation({
    summary: 'Reopen a decided case.',
    description:
      'New evidence, or an appeal that was overturned. `reopened` rather than `open`, because "this was decided once already" is what the next moderator most needs to know.',
  })
  @ApiOkResponse({ type: CaseResponse })
  @ApiConflictResponse({ description: 'This case is not closed.' })
  async reopen(
    @CurrentUser() principal: Principal,
    @Param() params: CaseIdParamDto,
    @Body() body: ReopenCaseDto,
  ): Promise<CaseResponse> {
    return presentCase(await this.cases.reopen(principal.id, params.caseId, body.reason));
  }
}

function toRequest(body: EnforcementActionDto) {
  return {
    action: body.action,
    reason: body.reason,
    ...(body.targetType === undefined ? {} : { targetType: body.targetType }),
    ...(body.targetId === undefined ? {} : { targetId: body.targetId }),
    ...(body.durationDays === undefined ? {} : { durationDays: body.durationDays }),
  };
}
