/**
 * `/api/v1/admin/trust/detections` — feature map §40's T&S ▸
 * Spam/Fraud/Deception, and §31 row 4's "Model config, thresholds, feedback
 * dashboards, ML admin" (`TS-3`, P85b · TASK-085b).
 *
 * ## It reads, it measures, and it versions a model. It cannot act.
 *
 * There is no route here that warns, removes, restricts, suspends or bans. A
 * detection is a **case** in a queue, and deciding a case is
 * `AdminCasesController`'s behind that desk's own permission
 * (`CASE_QUEUE_PERMISSION`). A decision route here would be a second door into
 * enforcement with a different guard, which is exactly what P55 says not to
 * build and what `TS-2`'s "actions are a moderator's" means in code.
 *
 * ## Two permissions, split the way this catalogue splits every read from its
 * decision
 *
 * The reads are `permission.case.read` — non-mutating, so the **Read-only
 * Auditor** holds it by derivation, and a console showing what a machine
 * concluded about people is close to the top of the list of things an auditor
 * should be able to see. The two writes are `permission.case.manage`: saying a
 * detector was wrong and changing the weights that score everybody are Trust &
 * Safety's own, not a Content Moderator's.
 *
 * ## The thresholds are shown and not edited
 *
 * `trust.detector_thresholds` is a `config` row and Settings is its editor. The
 * dashboard resolves it so the counts are read beside the numbers that produced
 * them; a second editor here would be a second place for one decision.
 */

import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';

import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  DetectionFeedbackDto,
  DetectionIdParamDto,
  DetectionListQueryDto,
  DetectionModelHistoryResponse,
  DetectionModelResponse,
  DetectionModelVersionDto,
  DetectionModelVersionIdParamDto,
  DetectionPageResponse,
  DetectionTallyQueryDto,
  DetectorDashboardResponse,
} from '../dto/detection.dto.js';
import { DetectionConsoleService } from './detection-console.service.js';

@ApiTags('admin/trust')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/trust/detections', version: '1' })
export class AdminDetectionsController {
  constructor(private readonly console: DetectionConsoleService) {}

  /*
   * `dashboard` and `models` are declared **before** the parameterised routes
   * below them. Nest matches in declaration order and does not fall through, so
   * a literal beside a `:id` that came first would be swallowed by it — P54's
   * rule, and `test/route-shadowing.e2e.test.ts` is what holds every pair in
   * the shipped router to a reason.
   */

  @Get('dashboard')
  @RequiresPermission('permission.case.read')
  @ApiOperation({
    summary: 'Per detector: findings, cases opened, and the rate a person disagreed.',
    description:
      'The measurement that makes a threshold tunable. `falsePositiveRate` is null where nobody has judged a finding — a detector that has never been checked must not report a reassuring zero.',
  })
  @ApiOkResponse({ type: DetectorDashboardResponse })
  async dashboard(@Query() query: DetectionTallyQueryDto): Promise<DetectorDashboardResponse> {
    return this.console.dashboard(query.days ?? 30);
  }

  @Get('models/:key')
  @RequiresPermission('permission.case.read')
  @ApiOperation({
    summary: 'Every version of a detector’s parameters, newest first.',
    description:
      'The Deception Detector’s weights today. `catalogued` is what scores accounts while no version is active, so a console starts from real numbers rather than an empty form.',
  })
  @ApiOkResponse({ type: DetectionModelHistoryResponse })
  async modelHistory(@Param('key') key: string): Promise<DetectionModelHistoryResponse> {
    return this.console.modelHistory(key);
  }

  @Post('models/:key/versions')
  @RequiresPermission('permission.case.manage')
  @ApiOperation({
    summary: 'Write the next version of a detector’s parameters. Inactive until activated.',
    description:
      'Two steps on purpose: a version somebody is drafting and a version scoring everybody are different decisions. Audited; a version is never rewritten.',
  })
  @ApiCreatedResponse({ type: DetectionModelResponse })
  async createModelVersion(
    @Param('key') key: string,
    @Body() body: DetectionModelVersionDto,
    @CurrentUser() principal: Principal,
  ): Promise<DetectionModelResponse> {
    return this.console.createModelVersion(key, body.params, body.notes ?? null, principal.id);
  }

  @Post('models/versions/:id/activate')
  @RequiresPermission('permission.case.manage')
  @ApiOperation({ summary: 'Make one version live. The previous one is deactivated with it.' })
  @ApiOkResponse({ type: DetectionModelResponse })
  async activateModel(
    @Param() params: DetectionModelVersionIdParamDto,
    @CurrentUser() principal: Principal,
  ): Promise<DetectionModelResponse> {
    return this.console.activateModel(params.id, principal.id);
  }

  @Get()
  @RequiresPermission('permission.case.read')
  @ApiOperation({
    summary: 'What the detectors found, newest first.',
    description:
      'A row carries the score, the threshold in force when it was made, and the model version — never the text that was scored. `caseId: null` means recorded and not filed.',
  })
  @ApiOkResponse({ type: DetectionPageResponse })
  async list(@Query() query: DetectionListQueryDto): Promise<DetectionPageResponse> {
    return this.console.list(query);
  }

  @Post(':detectionId/feedback')
  @RequiresPermission('permission.case.manage')
  @ApiOperation({
    summary: 'Say whether the detector was right.',
    description:
      'Replaces a verdict derived from a case decision; a case decision never replaces this one. Audited.',
  })
  @ApiNoContentResponse()
  async feedback(
    @Param() params: DetectionIdParamDto,
    @Body() body: DetectionFeedbackDto,
    @CurrentUser() principal: Principal,
  ): Promise<void> {
    await this.console.recordFeedback(
      params.detectionId,
      body.verdict,
      principal.id,
      body.note ?? null,
    );
  }
}
