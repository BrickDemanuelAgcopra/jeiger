/**
 * `/businesses/submissions` and `/businesses/:businessId/reports` — the two
 * consumer-facing halves of feature map §8 (`BIZ-2`, `BIZ-7`).
 *
 * **There is no `POST /businesses`.** Every new listing arrives as an `add`
 * submission and is decided by somebody, because §8 puts a submission queue with
 * duplicate detection and coordinate validation in front of one. A second door
 * would be a way past all three.
 *
 * **`@RequiresIdempotencyKey()` on the submit route.** A retried request on a
 * flaky connection must not queue two claims on one listing, and CLAUDE.md
 * already requires the header on invitation endpoints for the same reason: the
 * request has an effect somebody has to arbitrate.
 *
 * **The verify route is `@Public()`.** The link is opened from an email, in
 * whatever browser was to hand, by somebody who may not be signed in — which is
 * the entire point of proving control of an address. The token is the
 * authentication.
 *
 * **No `@Requires()` here, deliberately.** Adding a business, claiming one or
 * reporting one is not a capability anybody sells; PDD §6 gates *capabilities*,
 * and a `@Requires` with no entitlement behind it would read as enforcement
 * while enforcing nothing. The controls that do apply are the throttler, the
 * idempotency key and `REPORTS_PER_USER_PER_HOUR`.
 */

import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  GoneException,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';

import { Public } from '../../common/decorators/public.decorator.js';
import { RequiresIdempotencyKey } from '../../infra/idempotency/idempotency.decorator.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import { BusinessParamDto, BusinessListQueryDto } from './dto/business.dto.js';
import {
  CreateReportDto,
  ReportResponse,
  SubmissionParamDto,
  SubmissionPageResponse,
  SubmissionResponse,
  SubmitBusinessDto,
  SubmitVerificationDto,
  VerificationResponse,
  VerifySubmissionEmailDto,
} from './dto/submission.dto.js';
import { BusinessReportService, ReportRejectedError } from './reports/business-report.service.js';
import { SubmissionRejectedError, SubmissionService } from './submissions/submission.service.js';
import {
  VerificationRejectedError,
  VerificationService,
} from './verification/verification.service.js';
import { BusinessRejectedError } from './listing/business.service.js';
import { RequiresPermission } from '../config/rbac/roles.guard.js';

@ApiTags('businesses')
@Controller({ path: 'businesses/submissions', version: '1' })
export class BusinessSubmissionsController {
  constructor(private readonly submissions: SubmissionService) {}

  @Post()
  @ApiBearerAuth()
  @RequiresIdempotencyKey()
  @ApiOperation({
    summary: 'Add a business, claim one, transfer it, rename it, rebrand or relocate it.',
    description:
      'One queue for all seven of feature map §8’s flows. An `add` runs through the ' +
      'duplicate-detection engine first and is refused outright on a `duplicate` verdict.',
  })
  @ApiCreatedResponse({ type: SubmissionResponse })
  async submit(
    @CurrentUser() principal: Principal,
    @Body() body: SubmitBusinessDto,
  ): Promise<SubmissionResponse> {
    return translate(async () => {
      const result = await this.submissions.submit(
        { kind: body.kind, ...body.payload },
        principal.id,
      );
      // The plaintext token is deliberately dropped: it exists in the email and
      // nowhere else, which is what makes proving control of the address mean
      // something.
      return project(result.submission);
    });
  }

  @Get('mine')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'The submissions this account has made.' })
  @ApiOkResponse({ type: SubmissionPageResponse })
  async mine(
    @CurrentUser() principal: Principal,
    @Query() query: BusinessListQueryDto,
  ): Promise<SubmissionPageResponse> {
    const page = await this.submissions.listForUser(
      principal.id,
      query.limit ?? 20,
      query.offset ?? 0,
    );
    return { items: page.items.map((row) => project(row)), total: page.total };
  }

  /**
   * Feature map §8's "email verify".
   *
   * `@Public()` because the link is opened from an email in whatever browser
   * was to hand. The token is the authentication, it is single-use, and it is
   * stored only as a SHA-256.
   */
  @Post('verify')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Redeem the verification link on a submission.' })
  @ApiOkResponse({ type: SubmissionResponse })
  async verify(@Body() body: VerifySubmissionEmailDto): Promise<SubmissionResponse> {
    return translate(async () => project(await this.submissions.verifyEmail(body.token)));
  }

  @Post(':submissionId/resend')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Send the verification link again.' })
  async resend(
    @CurrentUser() principal: Principal,
    @Param() params: SubmissionParamDto,
  ): Promise<void> {
    await translate(async () =>
      this.submissions.resendVerification(params.submissionId, principal.id),
    );
  }

  @Delete(':submissionId')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Withdraw a submission that has not been decided.' })
  @ApiOkResponse({ type: SubmissionResponse })
  async withdraw(
    @CurrentUser() principal: Principal,
    @Param() params: SubmissionParamDto,
  ): Promise<SubmissionResponse> {
    return translate(async () =>
      project(await this.submissions.withdraw(params.submissionId, principal.id)),
    );
  }
}

/**
 * `/businesses/:businessId/reports` and `/verifications` — the other two things
 * a person does *to* a listing rather than *on* one.
 *
 * Reports are open to anybody authenticated (`BIZ-7`: "Report/suggest" is the
 * Consumer column); verification submission is the owner's, so it carries the
 * scoped permission.
 */
@ApiTags('businesses')
@ApiBearerAuth()
@Controller({ path: 'businesses/:businessId', version: '1' })
export class BusinessReportsController {
  constructor(
    private readonly reports: BusinessReportService,
    private readonly verifications: VerificationService,
  ) {}

  @Post('reports')
  @ApiOperation({
    summary: 'Report a duplicate, report fraud, or suggest an edit (`BIZ-7`).',
    description:
      'Which queue it lands in is derived from the kind, never chosen — otherwise a spammer ' +
      'would choose the shorter one.',
  })
  @ApiCreatedResponse({ type: ReportResponse })
  async report(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessParamDto,
    @Body() body: CreateReportDto,
  ): Promise<Partial<ReportResponse>> {
    return translate(async () => {
      const row = await this.reports.create(
        params.businessId,
        { kind: body.kind, ...body.payload },
        principal.id,
      );
      return {
        id: row.id,
        businessId: row.businessId,
        kind: row.kind,
        status: row.status,
        createdAt: row.createdAt.toISOString(),
      };
    });
  }

  /** `VER-2` — the owner submitting evidence for a business or licence badge. */
  @Post('verifications')
  @RequiresPermission('permission.business.edit', { scopeParam: 'businessId' })
  @ApiOperation({ summary: 'Submit business or licence verification documents.' })
  @ApiCreatedResponse({ type: VerificationResponse })
  async submitVerification(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessParamDto,
    @Body() body: SubmitVerificationDto,
  ): Promise<Partial<VerificationResponse>> {
    return translate(async () => {
      const row = await this.verifications.submit(
        'business',
        params.businessId,
        body as never,
        principal.id,
      );
      return {
        id: row.id,
        kind: row.kind,
        status: row.status,
        documentMediaIds: row.documentMediaIds,
        createdAt: row.createdAt.toISOString(),
      };
    });
  }

  @Get('verifications')
  @RequiresPermission('permission.business.edit', { scopeParam: 'businessId' })
  @ApiOperation({ summary: 'This listing’s verification requests and their decisions.' })
  @ApiOkResponse({ type: [VerificationResponse] })
  async listVerifications(@Param() params: BusinessParamDto): Promise<unknown[]> {
    return translate(async () => this.verifications.forBusiness(params.businessId));
  }
}

function project(row: {
  id: string;
  kind: string;
  businessId: string | null;
  status: string;
  payload: unknown;
  duplicateOfId: string | null;
  duplicateScore: number | null;
  outcome: string | null;
  decisionNote: string | null;
  decidedBy: string | null;
  decidedAt: Date | null;
  emailVerifiedAt: Date | null;
  approvalHeldAt: Date | null;
  createdAt: Date;
}): SubmissionResponse {
  return {
    id: row.id,
    kind: row.kind,
    businessId: row.businessId,
    status: row.status,
    payload: row.payload,
    duplicateOfId: row.duplicateOfId,
    duplicateScore: row.duplicateScore,
    outcome: row.outcome,
    decisionNote: row.decisionNote,
    decidedBy: row.decidedBy,
    decidedAt: row.decidedAt?.toISOString() ?? null,
    emailVerifiedAt: row.emailVerifiedAt?.toISOString() ?? null,
    approvalHeldAt: row.approvalHeldAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

/** Domain refusals to HTTP, mapped by reason. See `business-listing.controller.ts`. */
async function translate<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (
      error instanceof SubmissionRejectedError ||
      error instanceof ReportRejectedError ||
      error instanceof VerificationRejectedError ||
      error instanceof BusinessRejectedError
    ) {
      switch (error.reason) {
        case 'not_found':
          throw new NotFoundException(error.message);
        case 'token_invalid':
          // 410 rather than 404: the link *was* real, and telling somebody it
          // has expired is what lets them ask for another one.
          throw new GoneException(error.message);
        case 'duplicate':
        case 'already_claimed':
        case 'already_pending':
        case 'decided':
          // `AllExceptionsFilter` lifts everything beyond Nest's own keys into
          // `details`, so a duplicate refusal can name the listing it clashed
          // with — which is what turns "add" into "claim that instead".
          throw new ConflictException({
            message: error.message,
            ...(error instanceof SubmissionRejectedError ? (error.details ?? {}) : {}),
          });
        // TASK-327 · the listing's plan does not include a Verified License.
        case 'plan_required':
          throw new ForbiddenException({ message: error.message, reason: 'plan' });
        // TASK-327 · what a licence request is missing, field by field.
        case 'incomplete_licence':
          throw new BadRequestException({
            message: error.message,
            fieldErrors: error instanceof VerificationRejectedError ? error.fieldErrors : [],
          });
        default:
          throw new BadRequestException(error.message);
      }
    }
    throw error;
  }
}
