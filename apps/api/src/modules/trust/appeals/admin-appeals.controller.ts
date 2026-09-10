/**
 * `/api/v1/admin/appeals` — the reviewer's half of the appeal loop (`TS-1`).
 *
 * **Behind `permission.case.manage`, not `permission.case.work`**, and that is
 * the whole reason this is a separate controller from `AdminCasesController`.
 * An appeal reviewed by the same desk that took the decision is not an appeal;
 * `permission.case.manage` is Trust & Safety's own permission, and a Content
 * Moderator who removed a photo therefore cannot be the one who decides the
 * appeal against it.
 *
 * It deliberately does **not** ask `CASE_QUEUE_PERMISSION`. An appeal against a
 * case in the `content` queue is reviewed by Trust & Safety precisely *because*
 * it is not the content desk's to reconsider.
 */

import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';

import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { AppealDecisionDto, CaseListResponse, CaseResponse } from '../dto/admin-trust.dto.js';
import { CaseIdParamDto, TrustPageQueryDto } from '../dto/trust.dto.js';
import { presentCase } from '../cases/case.presenter.js';
import { AppealService } from './appeal.service.js';

@ApiTags('admin/appeals')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/appeals', version: '1' })
export class AdminAppealsController {
  constructor(private readonly appeals: AppealService) {}

  @Get()
  @RequiresPermission('permission.case.read')
  @ApiOperation({
    summary: 'Appeals waiting for a decision, oldest first.',
    description:
      'Oldest first rather than worst first: an appeal has no priority of its own, and the thing that makes one urgent is how long somebody has been waiting on it.',
  })
  @ApiOkResponse({ type: CaseListResponse })
  async list(@Query() query: TrustPageQueryDto): Promise<CaseListResponse> {
    const [rows, total] = await this.appeals.list(query.limit ?? 25, query.offset ?? 0);
    return { items: rows.map(presentCase), total, queues: [] };
  }

  @Post(':caseId/review')
  @RequiresPermission('permission.case.manage')
  @ApiOperation({ summary: 'Pick an appeal up for review.' })
  @ApiOkResponse({ type: CaseResponse })
  @ApiNotFoundResponse({ description: 'No such case.' })
  @ApiConflictResponse({ description: 'Nobody has appealed this, or it is already decided.' })
  async review(
    @CurrentUser() principal: Principal,
    @Param() params: CaseIdParamDto,
  ): Promise<CaseResponse> {
    return presentCase(await this.appeals.review(principal.id, params.caseId));
  }

  @Post(':caseId/decision')
  @RequiresPermission('permission.case.manage')
  @ApiOperation({
    summary: 'Uphold the original decision, or overturn it.',
    description:
      '`upheld` means the *case’s* decision stands. `overturned` lifts every restriction the case imposed and reopens it — what to do instead is a moderator’s call, not a state machine’s, so an account is never automatically un-banned.',
  })
  @ApiOkResponse({ type: CaseResponse })
  @ApiConflictResponse({ description: 'This appeal is not under review.' })
  async decide(
    @CurrentUser() principal: Principal,
    @Param() params: CaseIdParamDto,
    @Body() body: AppealDecisionDto,
  ): Promise<CaseResponse> {
    return presentCase(
      await this.appeals.decide(principal.id, params.caseId, body.outcome, body.reason),
    );
  }
}
