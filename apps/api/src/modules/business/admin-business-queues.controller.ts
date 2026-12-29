/**
 * `/admin/business-submissions`, `/admin/verifications` and
 * `/admin/holiday-templates` — the three queues feature map §40 puts under
 * *Businesses* beside the listings themselves (`BIZ-2`, `BIZ-7`, `VER-2`,
 * feature map §7, §8, §30).
 *
 * Three controllers in one file because they are one console section and one
 * role's day: the Business Verification role holds
 * `permission.business.read` + `permission.business.verify`, and everything
 * here is on one of those two.
 *
 * **Reads are non-mutating and writes are not**, which is the whole of how the
 * Read-only Auditor is stopped — its grant is *derived* from the catalogue's
 * `mutating` flag, so a permission added later is already outside it, and
 * `admin-routes.e2e.test.ts` sweeps the shipped router to prove both halves.
 */

import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';

import type { LicenceDetailsRead } from '@jeiger/contracts';

import { AdminOnly, RequiresPermission } from '../config/rbac/roles.guard.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import {
  HolidayTemplateParamDto,
  HolidayTemplateResponse,
  WriteHolidayTemplateDto,
} from './dto/hours.dto.js';
import {
  DecideSubmissionDto,
  DecideVerificationDto,
  SubmissionPageResponse,
  SubmissionParamDto,
  SubmissionQueryDto,
  DuplicateSuggestionsResponse,
  SubmissionResponse,
  VerificationPageResponse,
  VerificationParamDto,
  VerificationQueryDto,
  VerificationResponse,
} from './dto/submission.dto.js';
import {
  HolidayTemplateRejectedError,
  HolidayTemplateService,
} from './hours/holiday-template.service.js';
import { SubmissionRejectedError, SubmissionService } from './submissions/submission.service.js';
import {
  VerificationRejectedError,
  VerificationService,
} from './verification/verification.service.js';

@ApiTags('admin')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/business-submissions', version: '1' })
export class AdminBusinessSubmissionsController {
  constructor(private readonly submissions: SubmissionService) {}

  @Get()
  @RequiresPermission('permission.business.read')
  @ApiOperation({
    summary: 'Feature map §8’s queue — add, claim, transfer, rename, rebrand, relocate.',
    description:
      '`duplicateOfId` and `duplicateScore` are what the duplicate-detection engine found: a ' +
      '`review` verdict reaches this queue, a `duplicate` verdict never got this far.',
  })
  @ApiOkResponse({ type: SubmissionPageResponse })
  async list(@Query() query: SubmissionQueryDto): Promise<SubmissionPageResponse> {
    const page = await this.submissions.list({
      ...(query.status === undefined ? {} : { status: query.status }),
      ...(query.kind === undefined ? {} : { kind: query.kind }),
      ...(query.businessId === undefined ? {} : { businessId: query.businessId }),
      limit: query.limit ?? 20,
      offset: query.offset ?? 0,
    });
    return { items: page.items.map((row) => projectSubmission(row)), total: page.total };
  }

  @Get(':submissionId')
  @RequiresPermission('permission.business.read')
  @ApiOperation({ summary: 'One submission, with its payload and duplicate finding.' })
  @ApiOkResponse({ type: SubmissionResponse })
  async get(@Param() params: SubmissionParamDto): Promise<SubmissionResponse> {
    return translate(async () =>
      projectSubmission(await this.submissions.get(params.submissionId)),
    );
  }

  /**
   * Feature map §8's "duplicate suggestions", for one submission (`BIZ-2`).
   *
   * A read, at `permission.business.read`, so the Read-only Auditor can see
   * what a queue was deciding from. It is deliberately **not** folded into
   * `GET :submissionId`: scoring runs a trigram-and-PostGIS candidate query per
   * call, and a queue that paid for it on every row render would be doing that
   * work twenty times for a page nobody has drilled into yet.
   *
   * The list is recomputed at the thresholds in force now, and the two
   * `recorded*` fields are what the row remembers from intake — so an operator
   * who has since tightened `business.duplicate_thresholds` sees both, and can
   * tell a rule change from a data change.
   */
  @Get(':submissionId/duplicates')
  @RequiresPermission('permission.business.read')
  @ApiOperation({
    summary: 'Listings this submission may duplicate, scored at the current thresholds.',
    description:
      'Only an `add` has candidates: every other kind names an existing listing, so the question ' +
      'has no content and the list is empty. `distinct` candidates are included — "we looked at ' +
      'these eleven and none matched" is what lets somebody approve with confidence.',
  })
  @ApiOkResponse({ type: DuplicateSuggestionsResponse })
  async duplicates(@Param() params: SubmissionParamDto): Promise<DuplicateSuggestionsResponse> {
    return translate(async () => this.submissions.suggestionsFor(params.submissionId));
  }

  /**
   * The decision, and its effect.
   *
   * An approved `claim` writes `claimed_at`, grants `business.owner` at this
   * listing's scope and publishes `business.claimed` — which is what the
   * `business` module README has said since P13 would happen here: "the first
   * grant comes from a Super Admin or, at P19, from the claim flow".
   *
   * `outcome` is feature map §8's "new-listing vs existing decision" and
   * **overrides** what the business asked for, which is why the two are
   * separate fields.
   */
  @Post(':submissionId/decision')
  @RequiresPermission('permission.business.verify')
  @ApiOperation({ summary: 'Approve, reject, or ask the submitter for more.' })
  @ApiOkResponse({ type: SubmissionResponse })
  async decide(
    @CurrentUser() principal: Principal,
    @Param() params: SubmissionParamDto,
    @Body() body: DecideSubmissionDto,
  ): Promise<SubmissionResponse> {
    return translate(async () =>
      projectSubmission(
        await this.submissions.decide(
          params.submissionId,
          {
            status: body.status,
            ...(body.note === undefined ? {} : { note: body.note }),
            ...(body.outcome === undefined ? {} : { outcome: body.outcome }),
            ...(body.duplicateOfId === undefined ? {} : { duplicateOfId: body.duplicateOfId }),
          },
          principal.id,
        ),
      ),
    );
  }
}

@ApiTags('admin')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/verifications', version: '1' })
export class AdminVerificationsController {
  constructor(private readonly verifications: VerificationService) {}

  @Get()
  @RequiresPermission('permission.business.read')
  @ApiOperation({ summary: '`VER-2`’s review queue: business, licence and organizer.' })
  @ApiOkResponse({ type: VerificationPageResponse })
  async list(@Query() query: VerificationQueryDto): Promise<VerificationPageResponse> {
    const page = await this.verifications.list({
      ...(query.status === undefined ? {} : { status: query.status }),
      ...(query.kind === undefined ? {} : { kind: query.kind }),
      limit: query.limit ?? 20,
      offset: query.offset ?? 0,
    });
    return { items: page.items.map((row) => projectVerification(row)), total: page.total };
  }

  @Get(':verificationId/licence')
  @RequiresPermission('permission.business.read')
  @ApiOperation({
    summary: 'What a licence request is a licence for: trade, issuing authority and region.',
    description:
      'TASK-327. The number and the expiry are the request’s own `reference` and `expiresAt`. `licence` is null for another kind, and for a request made before licences had fields.',
  })
  @ApiOkResponse({ description: 'The fields a reviewer checks the document against.' })
  async licence(@Param() params: VerificationParamDto): Promise<LicenceDetailsRead> {
    const details = await this.verifications.licenceDetailsOf([params.verificationId]);
    return { licence: details.get(params.verificationId) ?? null };
  }

  @Post(':verificationId/decision')
  @RequiresPermission('permission.business.verify')
  @ApiOperation({
    summary: 'Approve or reject a verification, and set the badge.',
    description:
      'An approval writes `verified_at` or `license_verified_at` on the listing in the same ' +
      'transaction, so the badge and the evidence cannot disagree.',
  })
  @ApiOkResponse({ type: VerificationResponse })
  async decide(
    @CurrentUser() principal: Principal,
    @Param() params: VerificationParamDto,
    @Body() body: DecideVerificationDto,
  ): Promise<VerificationResponse> {
    return translate(async () =>
      projectVerification(
        await this.verifications.decide(
          params.verificationId,
          {
            status: body.status,
            ...(body.note === undefined ? {} : { note: body.note }),
            ...(body.expiresAt === undefined ? {} : { expiresAt: body.expiresAt }),
          },
          principal.id,
        ),
      ),
    );
  }

  /**
   * Run the expiry sweep now.
   *
   * A route as well as a scheduled job, because "the licence lapsed last night
   * and the badge is still showing" is a thing somebody notices before the
   * next run — and because it makes the behaviour testable over HTTP.
   */
  @Post('expire')
  @RequiresPermission('permission.business.verify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Expire every approved verification past its document’s date.' })
  @ApiOkResponse({ description: 'How many verifications the sweep expired.' })
  async expire(): Promise<{ expired: number }> {
    return { expired: await this.verifications.expireLapsed() };
  }
}

@ApiTags('admin')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/holiday-templates', version: '1' })
export class AdminHolidayTemplatesController {
  constructor(private readonly templates: HolidayTemplateService) {}

  @Get()
  @RequiresPermission('permission.business.read')
  @ApiOperation({ summary: 'Feature map §7’s holiday templates.' })
  @ApiOkResponse({ type: [HolidayTemplateResponse] })
  async list(): Promise<unknown[]> {
    return this.templates.list();
  }

  @Get(':templateId')
  @RequiresPermission('permission.business.read')
  @ApiOperation({ summary: 'One template and its whole calendar.' })
  @ApiOkResponse({ type: HolidayTemplateResponse })
  async get(@Param() params: HolidayTemplateParamDto): Promise<unknown> {
    return translate(async () => this.templates.get(params.templateId));
  }

  @Post()
  @RequiresPermission('permission.business.verify')
  @ApiOperation({ summary: 'Create a holiday template.' })
  @ApiCreatedResponse({ type: HolidayTemplateResponse })
  async create(
    @CurrentUser() principal: Principal,
    @Body() body: WriteHolidayTemplateDto,
  ): Promise<unknown> {
    return translate(async () =>
      this.templates.create(
        {
          key: body.key,
          name: body.name,
          country: body.country ?? null,
          ...(body.status === undefined ? {} : { status: body.status }),
          dates: body.dates as never,
        },
        principal.id,
      ),
    );
  }

  /**
   * A whole-row replace, like `/admin/locations`' PUT.
   *
   * A template *is* its calendar, and a per-date PATCH would mean an
   * administrator fixing one bank holiday and leaving another they meant to
   * remove, with no diff anywhere saying so.
   */
  @Put(':templateId')
  @RequiresPermission('permission.business.verify')
  @ApiOperation({ summary: 'Replace a template and its calendar.' })
  @ApiOkResponse({ type: HolidayTemplateResponse })
  async update(
    @CurrentUser() principal: Principal,
    @Param() params: HolidayTemplateParamDto,
    @Body() body: WriteHolidayTemplateDto,
  ): Promise<unknown> {
    return translate(async () =>
      this.templates.update(
        params.templateId,
        {
          key: body.key,
          name: body.name,
          country: body.country ?? null,
          ...(body.status === undefined ? {} : { status: body.status }),
          dates: body.dates as never,
        },
        principal.id,
      ),
    );
  }

  @Delete(':templateId')
  @RequiresPermission('permission.business.verify')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete a template.',
    description:
      'The listings that adopted it fall back to their own hours — the foreign key is ON DELETE ' +
      'SET NULL. `status: "disabled"` is the gentler option.',
  })
  @ApiNoContentResponse()
  async remove(
    @CurrentUser() principal: Principal,
    @Param() params: HolidayTemplateParamDto,
  ): Promise<void> {
    await translate(async () => this.templates.remove(params.templateId, principal.id));
  }
}

function projectSubmission(row: {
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

function projectVerification(row: {
  id: string;
  subjectType: string;
  subjectId: string;
  kind: string;
  status: string;
  documentMediaIds: string[];
  reference: string | null;
  note: string | null;
  decidedAt: Date | null;
  expiresAt: Date | null;
  createdAt: Date;
}): VerificationResponse {
  return {
    id: row.id,
    subjectType: row.subjectType,
    subjectId: row.subjectId,
    kind: row.kind,
    status: row.status,
    documentMediaIds: row.documentMediaIds,
    reference: row.reference,
    note: row.note,
    decidedAt: row.decidedAt?.toISOString() ?? null,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

/** Domain refusals to HTTP, mapped by reason. */
async function translate<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (
      error instanceof SubmissionRejectedError ||
      error instanceof VerificationRejectedError ||
      error instanceof HolidayTemplateRejectedError
    ) {
      switch (error.reason) {
        case 'not_found':
          throw new NotFoundException(error.message);
        case 'decided':
        case 'already_claimed':
        case 'already_pending':
        case 'duplicate':
        case 'duplicate_key':
          throw new ConflictException(error.message);
        default:
          throw new BadRequestException(error.message);
      }
    }
    throw error;
  }
}
