/**
 * `/me/appeals` — the subject's half of the appeal loop (`TS-1`).
 *
 * Deliberately **outside** `@AdminOnly()`, and for the reason
 * `me-impersonation.controller.ts` gives about its own route: the caller is the
 * person the decision was about, who holds no internal role at all. An appeal
 * route inside the admin surface would be refused by the very guard that makes
 * the admin surface safe.
 *
 * Three routes and no more. The subject asks, withdraws, and reads their own
 * status. Everything else — picking an appeal up, upholding it, overturning it
 * — is `AdminAppealsController`, behind `permission.case.manage`, because an
 * appeal decided by the person who took the decision is not an appeal.
 *
 * **A case that is not about this account is a 404.** Not a 403: the id is the
 * only thing a caller would learn from the difference, and confirming that a
 * case exists is confirming that somebody was reported.
 *
 * **No `@Requires()` on either mutation**, and the reason is the sharpest in
 * the codebase after `ReportsController`'s: a plan that could withhold the
 * right to contest an enforcement decision would be selling due process. P35's
 * sweep records the waiver as `self-service`.
 */

import { Body, Controller, Delete, Get, Param, Post } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Req } from '@nestjs/common';

import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { AppealRequestDto, AppealStatusResponse, CaseIdParamDto } from '../dto/trust.dto.js';
import { CaseRow } from '../entities/case.entity.js';
import { resolveTrustConfigContext, type TrustRequestContext } from '../trust-context.js';
import { AppealService } from './appeal.service.js';

@ApiTags('appeals')
@ApiBearerAuth()
@Controller({ path: 'me/appeals', version: '1' })
export class MeAppealsController {
  constructor(private readonly appeals: AppealService) {}

  /** `POST /me/appeals/:caseId` — ask for a second look. */
  @Post(':caseId')
  @ApiOperation({
    summary: 'Appeal a decision taken about this account.',
    description:
      'Only the account a case is about may appeal it, only once a decision has been taken, only inside `trust.appeal_window_days`, and only `trust.appeal_max_per_case` times.',
  })
  @ApiCreatedResponse({ type: AppealStatusResponse })
  @ApiNotFoundResponse({ description: 'No such case, or it is not about this account.' })
  @ApiConflictResponse({
    description: 'Undecided, out of time, already appealed, or already under review.',
  })
  async request(
    @CurrentUser() principal: Principal,
    @Req() request: TrustRequestContext,
    @Param() params: CaseIdParamDto,
    @Body() body: AppealRequestDto,
  ): Promise<AppealStatusResponse> {
    const row = await this.appeals.request(
      principal.id,
      params.caseId,
      body.reason,
      resolveTrustConfigContext(request),
    );
    return toResponse(row);
  }

  /** `DELETE /me/appeals/:caseId` — think better of it. */
  @Delete(':caseId')
  @ApiOperation({
    summary: 'Withdraw an appeal.',
    description:
      'It still counts towards `trust.appeal_max_per_case`: withdrawing is declining to use an appeal now, not getting another one.',
  })
  @ApiOkResponse({ type: AppealStatusResponse })
  @ApiNotFoundResponse({ description: 'No such case, or it is not about this account.' })
  async withdraw(
    @CurrentUser() principal: Principal,
    @Param() params: CaseIdParamDto,
  ): Promise<AppealStatusResponse> {
    return toResponse(await this.appeals.withdraw(principal.id, params.caseId));
  }

  /**
   * `GET /me/appeals/:caseId` — where the appeal stands.
   *
   * It answers with the *appeal*, not the case: the subject sees whether
   * somebody is looking and what they concluded, and never the queue, the
   * assignee, the reporters or the moderators' notes.
   */
  @Get(':caseId')
  @ApiOperation({ summary: 'The status of this account’s appeal against one case.' })
  @ApiOkResponse({ type: AppealStatusResponse })
  @ApiNotFoundResponse({ description: 'No such case, or it is not about this account.' })
  async status(
    @CurrentUser() principal: Principal,
    @Param() params: CaseIdParamDto,
  ): Promise<AppealStatusResponse> {
    /*
     * `withdraw`'s subject check with no write. Expressed as a service call
     * rather than a store read so the 404-not-403 rule lives in exactly one
     * place — see `AppealService.mustBeSubject`.
     */
    return toResponse(await this.appeals.statusFor(principal.id, params.caseId));
  }
}

function toResponse(row: CaseRow): AppealStatusResponse {
  return {
    caseId: row.id,
    appealStatus: row.appealStatus,
    appealReason: row.appealReason,
    appealedAt: row.appealedAt?.toISOString() ?? null,
    caseReopened: row.status === 'reopened',
  };
}
