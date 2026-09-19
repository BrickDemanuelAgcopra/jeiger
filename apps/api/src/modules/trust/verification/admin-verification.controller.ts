/**
 * `/admin/verification` — feature map §30's "Console, geo rules, AI config,
 * review queue, retry/enforcement" (P70 · `VER-1`; §40 Trust & Safety ▸
 * Verification, whose screens are TASK-074).
 *
 * The read/decide split P55 established: the queue, one attempt with its
 * evidence and an account's history are `permission.verification.read`
 * (non-mutating, so the Read-only Auditor holds it by derivation); a decision
 * and a risk-triggered re-verification are `permission.verification.review`,
 * each carrying a reason written to `admin_audit` in the decision's own
 * transaction. The rules — thresholds, retries, documents, providers — are
 * `verification.*` config rows edited at `/admin/config`, and the geo rules
 * are flag targeting at `/admin/flags`; nothing here edits them.
 */

import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  PERSON_VERIFICATION_STATUSES,
  PersonVerificationDecisionSchema,
  ReverificationRequestSchema,
  type AdminPersonVerification,
  type PersonVerificationStatus,
} from '@jeiger/contracts';

import { asSubmitted } from '../../../common/dto/as-submitted.js';
import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  AdminPersonVerificationDetailResponse,
  AdminPersonVerificationResponse,
  AdminReverifyDto,
  AdminUserVerificationsResponse,
  AdminVerificationAttemptParamDto,
  AdminVerificationDecisionDto,
  AdminVerificationPageResponse,
  AdminVerificationQueueQueryDto,
  AdminVerificationUserParamDto,
} from './dto/verification.dto.js';
import type { PersonVerificationRow } from './person-verification.entity.js';
import { PersonVerificationService } from './person-verification.service.js';
import { PersonVerificationStore } from './person-verification.store.js';
import { translateVerificationError } from './verification-errors.js';

const READ = 'permission.verification.read';
const REVIEW = 'permission.verification.review';
const DEFAULT_LIMIT = 25;

@ApiTags('admin')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/verification', version: '1' })
export class AdminVerificationController {
  constructor(
    private readonly verification: PersonVerificationService,
    private readonly store: PersonVerificationStore,
  ) {}

  @Get('attempts')
  @RequiresPermission(READ)
  @ApiOperation({
    summary: 'The verification review queue, oldest first (VER-1).',
    description:
      'Defaults to `status=review`: the attempts waiting for a person. Any status may be listed. ' +
      '`underage=true` is the under-age escalations, in every status unless `status` is given ' +
      '(P74). `open` counts every open attempt per status.',
  })
  @ApiOkResponse({ type: AdminVerificationPageResponse })
  async queue(
    @Query() query: AdminVerificationQueueQueryDto,
  ): Promise<AdminVerificationPageResponse> {
    const [page, open] = await Promise.all([
      this.store.queue({
        statuses: queueStatuses(query),
        kind: query.kind,
        underage: query.underage,
        limit: query.limit ?? DEFAULT_LIMIT,
        offset: query.offset ?? 0,
      }),
      this.store.openCounts(),
    ]);
    return { items: page.items.map(adminView), total: page.total, open };
  }

  @Get('attempts/:attemptId')
  @RequiresPermission(READ)
  @ApiOperation({
    summary: 'One attempt, with the selfie and the profile’s photos behind signed URLs.',
    description:
      'An ID attempt carries no images: the document stays at the provider. The URLs expire ' +
      '(`media.signed_url_ttl_seconds`).',
  })
  @ApiOkResponse({ type: AdminPersonVerificationDetailResponse })
  @ApiNotFoundResponse({ description: 'No such attempt.' })
  async detail(
    @Param() params: AdminVerificationAttemptParamDto,
  ): Promise<AdminPersonVerificationDetailResponse> {
    return translateVerificationError(async () => {
      const detail = await this.verification.detail(params.attemptId);
      return {
        attempt: adminView(detail.row),
        selfie:
          detail.selfieUrl === null || detail.row.selfieMediaId === null
            ? null
            : { mediaId: detail.row.selfieMediaId, url: detail.selfieUrl },
        profilePhotos: detail.profilePhotos,
      };
    });
  }

  @Post('attempts/:attemptId/decision')
  @RequiresPermission(REVIEW)
  @ApiOperation({
    summary: 'Approve or reject an attempt waiting for a person (VER-1).',
    description:
      'Approving sets the badge (`photo_verified` or `id_verified`); rejecting needs a ' +
      '`rejectionCode`, which the person is shown as a sentence. The reason goes to `admin_audit`.',
  })
  @ApiOkResponse({ type: AdminPersonVerificationResponse })
  @ApiNotFoundResponse({ description: 'No such attempt.' })
  @ApiConflictResponse({ description: '`not_in_review`: it is not waiting for a decision.' })
  async decide(
    @CurrentUser() principal: Principal,
    @Param() params: AdminVerificationAttemptParamDto,
    @Body() body: AdminVerificationDecisionDto,
  ): Promise<AdminPersonVerificationResponse> {
    const parsed = PersonVerificationDecisionSchema.safeParse(asSubmitted(body));
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'That decision is not well formed.',
        reason: 'invalid',
        fieldErrors: parsed.error.issues.map((issue) => ({
          field: issue.path.map(String).join('.'),
          code: 'invalid',
          message: issue.message,
        })),
      });
    }
    return translateVerificationError(async () =>
      adminView(await this.verification.decide(principal.id, params.attemptId, parsed.data)),
    );
  }

  @Get('users/:userId')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'Every verification attempt of one account, newest first.' })
  @ApiOkResponse({ type: AdminUserVerificationsResponse })
  async forUser(
    @Param() params: AdminVerificationUserParamDto,
  ): Promise<AdminUserVerificationsResponse> {
    return { items: (await this.store.forUser(params.userId)).map(adminView) };
  }

  @Post('users/:userId/reverify')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequiresPermission(REVIEW)
  @ApiOperation({
    summary: 'Risk-triggered re-verification: take the badge off and ask again (VER-1).',
    description:
      'The approved attempt becomes `revoked`, the badge comes off, the person is told, and a new ' +
      'attempt costs them no retry. The reason goes to `admin_audit`.',
  })
  @ApiNoContentResponse({ description: 'Done.' })
  @ApiConflictResponse({ description: '`not_verified`: nothing to take back.' })
  async reverify(
    @CurrentUser() principal: Principal,
    @Param() params: AdminVerificationUserParamDto,
    @Body() body: AdminReverifyDto,
  ): Promise<void> {
    const parsed = ReverificationRequestSchema.safeParse(asSubmitted(body));
    if (!parsed.success) {
      throw new BadRequestException({
        message: 'That request is not well formed.',
        reason: 'invalid',
      });
    }
    await translateVerificationError(async () =>
      this.verification.reverify(principal.id, params.userId, parsed.data.kind, parsed.data.reason),
    );
  }
}

/**
 * Which statuses a queue read lists: the one asked for, else `review` — except
 * for the under-age escalations, which are every status. An escalation whose
 * attempt a reviewer already rejected is still an open Trust & Safety case, and
 * a list that dropped it at the decision would hide the case's evidence.
 */
export function queueStatuses(query: {
  readonly status?: PersonVerificationStatus | undefined;
  readonly underage?: boolean | undefined;
}): readonly PersonVerificationStatus[] {
  if (query.status !== undefined) return [query.status];
  return query.underage === true ? PERSON_VERIFICATION_STATUSES : ['review'];
}

export function adminView(row: PersonVerificationRow): AdminPersonVerification {
  return {
    id: row.id,
    userId: row.userId,
    kind: row.kind,
    status: row.status,
    provider: row.provider,
    compareScore: row.compareScore,
    underageSuspected: row.underageSuspected,
    signals: [...row.signals],
    documentType: row.documentType,
    documentCountry: row.documentCountry,
    rejectionCode: row.rejectionCode,
    note: row.note,
    decidedBy: row.decidedBy,
    decidedAt: row.decidedAt?.toISOString() ?? null,
    caseId: row.caseId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
