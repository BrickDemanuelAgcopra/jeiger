/**
 * `/api/v1/admin/certified-programs`, `/admin/certifications` and
 * `/admin/referral-jobs` — the Certified Partner Program's back office
 * (TASK-106a · `MON-3`; feature map §39, §40 Monetization ▸ Certified Partner
 * Program; the console is TASK-106f).
 *
 * Permissions (PRD §12 q1100): programs, applications and audits are the
 * services marketplace's (`permission.services.read` / `.manage` — the people
 * who already curate a category's Request-a-Quote form); answering a dispute
 * moves what a business owes, so it is finance's (`permission.finance.manage`).
 * Every write is audited in its own transaction. No `@Requires()`: these are
 * internal routes (the `/admin/flags` reasoning).
 */

import { Body, Controller, Get, Param, Post, Put, Query } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  CertificationAuditInputSchema,
  CertificationDecisionInputSchema,
  CertifiedProgramInputSchema,
  CertifiedProgramTransitionSchema,
  CertifiedProgramUpdateSchema,
  ReferralDisputeResolutionSchema,
  type Certification,
  type CertifiedProgram,
  type CertifiedProgramList,
  type ReferralJob,
  type ReferralJobList,
} from '@jeiger/contracts';

import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { CertifiedProgramsService } from './certified-programs.service.js';
import { PARTNERS_DEFAULT_PAGE } from './partners.constants.js';
import {
  CertificationAuditDto,
  CertificationDecisionDto,
  CertificationIdParamDto,
  CertificationListQueryDto,
  CertifiedProgramTransitionDto,
  CreateCertifiedProgramDto,
  JobIdParamDto,
  ProgramIdParamDto,
  ReferralDisputeResolutionDto,
  ReferralJobListQueryDto,
  UpdateCertifiedProgramDto,
} from './partners.dto.js';
import { parse, run } from './partners.http.js';
import { ReferralJobsService } from './referral-jobs.service.js';

@ApiTags('admin/certified-programs')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin', version: '1' })
export class AdminCertifiedProgramsController {
  constructor(
    private readonly programs: CertifiedProgramsService,
    private readonly jobs: ReferralJobsService,
  ) {}

  /* ---------------------------------------------------------------- programs */

  @Get('certified-programs')
  @RequiresPermission('permission.services.read')
  @ApiOperation({ summary: 'Every Certified Partner Program, newest first.' })
  @ApiOkResponse({ description: 'A `CertifiedProgramList`.' })
  async list(): Promise<CertifiedProgramList> {
    return { items: await this.programs.listPrograms() };
  }

  @Post('certified-programs')
  @RequiresPermission('permission.services.manage')
  @ApiOperation({
    summary: 'Create a program (a draft) for one service category.',
    description:
      'Criteria (1–20, unique keys), a badge label and fair-price ranges per job and country.',
  })
  @ApiCreatedResponse({ description: 'The `CertifiedProgram`.' })
  @ApiBadRequestResponse({ description: 'Not a program (`fieldErrors`), or no such category.' })
  @ApiConflictResponse({ description: 'The category already has a program.' })
  async create(
    @CurrentUser() principal: Principal,
    @Body() body: CreateCertifiedProgramDto,
  ): Promise<CertifiedProgram> {
    const input = parse(CertifiedProgramInputSchema, body);
    return run(() => this.programs.createProgram(input, principal.id));
  }

  @Get('certified-programs/:programId')
  @RequiresPermission('permission.services.read')
  @ApiOperation({ summary: 'One program.' })
  @ApiOkResponse({ description: 'The `CertifiedProgram`.' })
  @ApiNotFoundResponse({ description: 'No such program.' })
  async get(@Param() params: ProgramIdParamDto): Promise<CertifiedProgram> {
    return run(() => this.programs.getProgram(params.programId));
  }

  @Put('certified-programs/:programId')
  @RequiresPermission('permission.services.manage')
  @ApiOperation({
    summary: 'Replace a program’s editable fields.',
    description:
      'The criteria are frozen once the program has opened; everything else stays editable.',
  })
  @ApiOkResponse({ description: 'The `CertifiedProgram`.' })
  @ApiBadRequestResponse({ description: 'Not a program (`fieldErrors`).' })
  @ApiNotFoundResponse({ description: 'No such program.' })
  @ApiConflictResponse({ description: '`frozen`: the criteria changed after opening.' })
  async update(
    @CurrentUser() principal: Principal,
    @Param() params: ProgramIdParamDto,
    @Body() body: UpdateCertifiedProgramDto,
  ): Promise<CertifiedProgram> {
    const input = parse(CertifiedProgramUpdateSchema, body);
    return run(() => this.programs.updateProgram(params.programId, input, principal.id));
  }

  @Post('certified-programs/:programId/status')
  @RequiresPermission('permission.services.manage')
  @ApiOperation({
    summary: 'Open a program to applications, or close it (members keep their standing).',
  })
  @ApiOkResponse({ description: 'The `CertifiedProgram`.' })
  @ApiBadRequestResponse({ description: 'Not an action.' })
  @ApiNotFoundResponse({ description: 'No such program.' })
  @ApiConflictResponse({ description: '`invalid_transition`.' })
  async transition(
    @CurrentUser() principal: Principal,
    @Param() params: ProgramIdParamDto,
    @Body() body: CertifiedProgramTransitionDto,
  ): Promise<CertifiedProgram> {
    const input = parse(CertifiedProgramTransitionSchema, body);
    return run(() => this.programs.transitionProgram(params.programId, input.action, principal.id));
  }

  /* ---------------------------------------------------------- certifications */

  @Get('certifications')
  @RequiresPermission('permission.services.read')
  @ApiOperation({ summary: 'Applications and members, newest first, by program and state.' })
  @ApiOkResponse({ description: '`{ items: Certification[], nextAfter }`.' })
  async certifications(
    @Query() query: CertificationListQueryDto,
  ): Promise<{ items: Certification[]; nextAfter: string | null }> {
    return this.programs.listCertifications({
      programId: query.programId ?? null,
      state: query.state ?? null,
      after: query.after ?? null,
      limit: query.limit ?? PARTNERS_DEFAULT_PAGE,
    });
  }

  @Get('certifications/:certificationId')
  @RequiresPermission('permission.services.read')
  @ApiOperation({ summary: 'One application, with every audit.' })
  @ApiOkResponse({ description: 'The `Certification`.' })
  @ApiNotFoundResponse({ description: 'No such application.' })
  async certification(@Param() params: CertificationIdParamDto): Promise<Certification> {
    return run(() => this.programs.getCertification(params.certificationId));
  }

  @Post('certifications/:certificationId/audits')
  @RequiresPermission('permission.services.manage')
  @ApiOperation({
    summary: 'Record an audit: one result per criterion of the program. Append-only.',
  })
  @ApiCreatedResponse({ description: 'The `Certification`, with the new audit.' })
  @ApiBadRequestResponse({ description: 'A criterion missing, unknown or repeated.' })
  @ApiNotFoundResponse({ description: 'No such application.' })
  @ApiConflictResponse({ description: 'Not under review, certified or suspended.' })
  async recordAudit(
    @CurrentUser() principal: Principal,
    @Param() params: CertificationIdParamDto,
    @Body() body: CertificationAuditDto,
  ): Promise<Certification> {
    const input = parse(CertificationAuditInputSchema, body);
    return run(() => this.programs.recordAudit(params.certificationId, input, principal.id));
  }

  @Post('certifications/:certificationId/decision')
  @RequiresPermission('permission.services.manage')
  @ApiOperation({
    summary: 'Review, certify, reject, suspend, reinstate or revoke.',
    description:
      'Certify needs the latest audit to have passed every criterion; reject, suspend and revoke need a reason.',
  })
  @ApiOkResponse({ description: 'The `Certification`.' })
  @ApiBadRequestResponse({ description: 'Not a decision, or a missing reason.' })
  @ApiNotFoundResponse({ description: 'No such application.' })
  @ApiConflictResponse({ description: '`invalid_transition` or `audit_required`.' })
  async decide(
    @CurrentUser() principal: Principal,
    @Param() params: CertificationIdParamDto,
    @Body() body: CertificationDecisionDto,
  ): Promise<Certification> {
    const input = parse(CertificationDecisionInputSchema, body);
    return run(() => this.programs.decide(params.certificationId, input, principal.id));
  }

  /* -------------------------------------------------------------------- jobs */

  @Get('referral-jobs')
  @RequiresPermission('permission.services.read')
  @ApiOperation({
    summary: 'Referred jobs and their commission, newest first; `state=disputed` is the queue.',
  })
  @ApiOkResponse({ description: 'A `ReferralJobList`.' })
  async referralJobs(@Query() query: ReferralJobListQueryDto): Promise<ReferralJobList> {
    return this.jobs.list({
      state: query.state ?? null,
      after: query.after ?? null,
      limit: query.limit ?? PARTNERS_DEFAULT_PAGE,
    });
  }

  @Get('referral-jobs/:jobId')
  @RequiresPermission('permission.services.read')
  @ApiOperation({ summary: 'One referred job, with every commission entry.' })
  @ApiOkResponse({ description: 'The `ReferralJob`.' })
  @ApiNotFoundResponse({ description: 'No such job.' })
  async referralJob(@Param() params: JobIdParamDto): Promise<ReferralJob> {
    return run(() => this.jobs.get(params.jobId));
  }

  @Post('referral-jobs/:jobId/resolution')
  @RequiresPermission('permission.finance.manage')
  @ApiOperation({
    summary: 'Answer a disputed commission.',
    description:
      'Upheld names the corrected value (0 waives it) and claws back the difference; rejected keeps the commission.',
  })
  @ApiOkResponse({ description: 'The `ReferralJob`.' })
  @ApiBadRequestResponse({
    description: 'An upheld answer without a value, or a rejected one with one.',
  })
  @ApiNotFoundResponse({ description: 'No such job.' })
  @ApiConflictResponse({ description: 'The job is not disputed.' })
  async resolve(
    @CurrentUser() principal: Principal,
    @Param() params: JobIdParamDto,
    @Body() body: ReferralDisputeResolutionDto,
  ): Promise<ReferralJob> {
    const input = parse(ReferralDisputeResolutionSchema, body);
    return run(() => this.jobs.resolve(params.jobId, input, principal.id));
  }
}
