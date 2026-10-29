/**
 * `/api/v1/businesses/:businessId/certifications` and `…/referral-jobs` — a
 * service business in the Certified Partner Program (TASK-106a · `MON-3`;
 * feature map §39 "Apply for certification, pay monthly membership, accept
 * referred jobs, report job value"; the dashboard is TASK-106g).
 *
 * **Every route names `permission.billing.manage` at the business** (PRD §12
 * q1100): applying commits the business to a membership fee and a commission,
 * and a reported value is what that commission is charged on — the people who
 * may commit the business's money.
 *
 * **Applying carries `@Requires('raq')`**: a certified member is paid in
 * referred Request-a-Quote jobs, so a business that cannot receive a lead has
 * nothing to be certified for. The program's own switch (`certified_partners`,
 * a flag §29 sells no tier of — q543) is asked in the service, at the act.
 * Withdrawing, reporting and disputing are never gated: a switch turned off
 * must not trap a member in a program or stop it saying a job was worth less.
 */

import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  CertificationApplySchema,
  ReferralDisputeSchema,
  ReferralValueReportSchema,
  type Certification,
  type CertificationList,
  type CertifiedProgramList,
  type ReferralJob,
  type ReferralJobList,
} from '@jeiger/contracts';

import { RequiresPermission } from '../../config/rbac/roles.guard.js';
import { Requires } from '../../entitlement/can/requires.decorator.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { CertifiedProgramsService } from './certified-programs.service.js';
import { PARTNERS_DEFAULT_PAGE } from './partners.constants.js';
import {
  BusinessCertificationParamDto,
  BusinessIdParamDto,
  BusinessJobParamDto,
  BusinessPageQueryDto,
  CertificationApplyDto,
  ReferralDisputeDto,
  ReferralValueReportDto,
} from './partners.dto.js';
import { parse, run } from './partners.http.js';
import { ReferralJobsService } from './referral-jobs.service.js';
import { WithBusinessCategoryContext } from '../../business/category-context.guard.js';

const PERMISSION = 'permission.billing.manage' as const;
const SCOPE = { scopeParam: 'businessId' } as const;

@ApiTags('businesses/certifications')
@ApiBearerAuth()
@WithBusinessCategoryContext()
@Controller({ path: 'businesses/:businessId', version: '1' })
export class BusinessCertificationsController {
  constructor(
    private readonly programs: CertifiedProgramsService,
    private readonly jobs: ReferralJobsService,
  ) {}

  @Get('certified-programs')
  @RequiresPermission(PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'The open programs this business could apply to (its categories and their parents).',
  })
  @ApiOkResponse({ description: 'A `CertifiedProgramList`.' })
  @ApiNotFoundResponse({ description: 'No such business.' })
  async available(@Param() params: BusinessIdParamDto): Promise<CertifiedProgramList> {
    return run(async () => ({ items: await this.programs.programsFor(params.businessId) }));
  }

  @Get('certifications')
  @RequiresPermission(PERMISSION, SCOPE)
  @ApiOperation({ summary: 'This business’s applications and memberships, newest first.' })
  @ApiOkResponse({ description: 'A `CertificationList`.' })
  async certifications(@Param() params: BusinessIdParamDto): Promise<CertificationList> {
    return { items: await this.programs.certificationsOfBusiness(params.businessId) };
  }

  @Post('certifications')
  @RequiresPermission(PERMISSION, SCOPE)
  @Requires('raq')
  @ApiOperation({ summary: 'Apply to an open program in one of this business’s categories.' })
  @ApiCreatedResponse({ description: 'The `Certification`, `applied`.' })
  @ApiBadRequestResponse({ description: 'Not an application.' })
  @ApiForbiddenResponse({
    description: 'The program is switched off here (`reason: flag`), or `raq` is not held.',
  })
  @ApiNotFoundResponse({ description: 'No such business or program.' })
  @ApiConflictResponse({ description: '`not_open`, `not_eligible`, or a place already held.' })
  async apply(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessIdParamDto,
    @Body() body: CertificationApplyDto,
  ): Promise<Certification> {
    const input = parse(CertificationApplySchema, body);
    return run(() => this.programs.apply(params.businessId, input.programId, principal.id));
  }

  @Post('certifications/:certificationId/withdraw')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(PERMISSION, SCOPE)
  @ApiOperation({ summary: 'Withdraw an application, or leave a program.' })
  @ApiOkResponse({ description: 'The `Certification`, `withdrawn`.' })
  @ApiNotFoundResponse({ description: 'No such application for this business.' })
  @ApiConflictResponse({ description: 'Already ended.' })
  async withdraw(@Param() params: BusinessCertificationParamDto): Promise<Certification> {
    return run(() => this.programs.withdraw(params.businessId, params.certificationId));
  }

  @Get('referral-jobs')
  @RequiresPermission(PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'The jobs JEIGER referred to this business, newest first, with their commission.',
  })
  @ApiOkResponse({ description: 'A `ReferralJobList`.' })
  async referralJobs(
    @Param() params: BusinessIdParamDto,
    @Query() query: BusinessPageQueryDto,
  ): Promise<ReferralJobList> {
    return this.jobs.jobsOfBusiness(params.businessId, {
      after: query.after ?? null,
      limit: query.limit ?? PARTNERS_DEFAULT_PAGE,
    });
  }

  @Get('referral-jobs/:jobId')
  @RequiresPermission(PERMISSION, SCOPE)
  @ApiOperation({ summary: 'One referred job, with every commission entry.' })
  @ApiOkResponse({ description: 'The `ReferralJob`.' })
  @ApiNotFoundResponse({ description: 'No such job for this business.' })
  async referralJob(@Param() params: BusinessJobParamDto): Promise<ReferralJob> {
    return run(() => this.jobs.jobOfBusiness(params.businessId, params.jobId));
  }

  @Put('referral-jobs/:jobId/value')
  @RequiresPermission(PERMISSION, SCOPE)
  @ApiOperation({
    summary: 'Report (or revise) what a referred job was worth.',
    description:
      'The first report fixes the commission terms; a revision recomputes under them and the difference is charged or clawed back.',
  })
  @ApiOkResponse({ description: 'The `ReferralJob`.' })
  @ApiBadRequestResponse({ description: 'Not a value, or a revision in another currency.' })
  @ApiNotFoundResponse({ description: 'No such job for this business.' })
  @ApiConflictResponse({ description: 'The job is disputed.' })
  async report(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessJobParamDto,
    @Body() body: ReferralValueReportDto,
  ): Promise<ReferralJob> {
    const input = parse(ReferralValueReportSchema, body);
    return run(() => this.jobs.report(params.businessId, params.jobId, input, principal.id));
  }

  @Post('referral-jobs/:jobId/dispute')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(PERMISSION, SCOPE)
  @ApiOperation({ summary: 'Contest a reported job’s commission; an administrator answers.' })
  @ApiOkResponse({ description: 'The `ReferralJob`, `disputed`.' })
  @ApiBadRequestResponse({ description: 'No reason.' })
  @ApiNotFoundResponse({ description: 'No such job for this business.' })
  @ApiConflictResponse({ description: 'Not reported, or already disputed.' })
  async dispute(
    @Param() params: BusinessJobParamDto,
    @Body() body: ReferralDisputeDto,
  ): Promise<ReferralJob> {
    const input = parse(ReferralDisputeSchema, body);
    return run(() => this.jobs.dispute(params.businessId, params.jobId, input.reason));
  }
}
