/**
 * `POST /reports` — report anything, from any client (`TS-1`).
 *
 * Feature map §31 row 1 lists seventeen things that can be reported and puts
 * "Report" in both the Consumer and the Business/Organizer column. One route
 * takes all of them, which is what makes the case model unified rather than a
 * name for seventeen tables.
 *
 * ## No `@Requires()`, and this is the sharpest case for it in the codebase
 *
 * `blocks.controller.ts` says it about blocking — "a safety control that a plan
 * could withhold is not one" — and reporting is the same argument with somebody
 * else on the receiving end: the person a report protects is usually not the
 * person filing it. It is also not behind a feature flag, for the same reason
 * blocking is not behind `friends_enabled`: an operator turning off a flag must
 * not turn off the reporting of harm.
 *
 * The only limit is `trust.report_rate_per_day`, which is set where a person
 * acting in good faith will not meet it.
 *
 * ## The receipt names no case
 *
 * See `ReportReceiptResponse`. A reporter learning their report joined an
 * existing case would learn how many other people complained.
 *
 * ## The four older report routes still exist
 *
 * `POST /blocks/reports` (P24), `POST /media/:id/reports` (P17), and the review
 * and collection ones (P22) are the affordances those modules shipped, each
 * with its own table. This route does not replace them on this commit — that
 * would be a data migration across four modules — and it is the intake every
 * new surface uses. PRD §12 records the convergence.
 */

import { BadRequestException, Body, Controller, Get, Post, Query, Req } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';

import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  FileReportDto,
  ReportListResponse,
  ReportReasonListResponse,
  ReportReasonQueryDto,
  ReportReceiptResponse,
  TrustPageQueryDto,
} from '../dto/trust.dto.js';
import { ReportReasonService } from '../reasons/report-reason.service.js';
import { resolveTrustConfigContext, type TrustRequestContext } from '../trust-context.js';
import { ReportRejectedError, ReportService } from './report.service.js';

@ApiTags('reports')
@ApiBearerAuth()
@Controller({ path: '', version: '1' })
export class ReportsController {
  constructor(
    private readonly reports: ReportService,
    private readonly reasons: ReportReasonService,
  ) {}

  /**
   * `GET /report-reasons?entityType=media` — what this deployment publishes.
   *
   * The "report_reasons CMS (per entity type)" of the P25 prompt, from the
   * consumer side: a client renders exactly these and nothing else. The list is
   * **empty until an administrator writes one**, and an empty list does not stop
   * anybody reporting — see `ReportReasonService`.
   */
  @Get('report-reasons')
  @ApiOperation({
    summary: 'The report reasons published for one entity type.',
    description:
      'Content from the `report_reasons` catalogue, filtered by the entity types each reason’s metadata names. An empty list means the deployment has not curated one; reporting still works.',
  })
  @ApiOkResponse({ type: ReportReasonListResponse })
  async listReasons(@Query() query: ReportReasonQueryDto): Promise<ReportReasonListResponse> {
    return { items: await this.reasons.forEntityType(query.entityType, query.locale) };
  }

  /**
   * `POST /reports` — the unified intake.
   *
   * **No throttle decorator, and no new `THROTTLE_BUCKETS` entry.** CLAUDE.md
   * names four surfaces that get a stricter bucket — `/auth/*`, OTP,
   * invitations, `/games` — and reporting is not one of them; inventing a fifth
   * would be inventing a security control nothing asked for, in the one file
   * whose header says the named decorators exist so a controller author does
   * not invent a number. The `default` bucket applies as it does everywhere,
   * and the control that actually bounds this route is
   * `trust.report_rate_per_day` — an administrator-owned product rule rather
   * than a transport limit.
   */
  @Post('reports')
  @ApiOperation({
    summary: 'Report any entity to Trust & Safety.',
    description:
      'One route for every entity type feature map §31 lists. Reporting the same thing twice updates the same row rather than filing again. The receipt deliberately does not name the case the report joined.',
  })
  @ApiCreatedResponse({ type: ReportReceiptResponse })
  @ApiBadRequestResponse({
    description:
      'Reporting yourself, a reason that does not apply to the entity type, a missing note, or past `trust.report_rate_per_day`. The body carries `reason` as a machine-readable code.',
  })
  async file(
    @CurrentUser() principal: Principal,
    @Req() request: TrustRequestContext,
    @Body() body: FileReportDto,
  ): Promise<ReportReceiptResponse> {
    try {
      const row = await this.reports.file(
        principal.id,
        {
          entityType: body.entityType,
          entityId: body.entityId,
          reason: body.reason,
          ...(body.note === undefined ? {} : { note: body.note }),
          ...(body.evidence === undefined
            ? {}
            : {
                evidence: body.evidence.map((entry) => ({
                  kind: entry.kind,
                  refId: entry.refId ?? null,
                  value: entry.value,
                })),
              }),
        },
        resolveTrustConfigContext(request),
      );

      return {
        id: row.id,
        entityType: row.entityType,
        entityId: row.entityId,
        reason: row.reason,
        state: row.state,
        createdAt: row.createdAt.toISOString(),
      };
    } catch (error) {
      if (!(error instanceof ReportRejectedError)) throw error;
      /*
       * Every rejection is a 400 carrying a machine-readable `reason`. The
       * daily ceiling is deliberately not a 429: a 429 says "try again shortly"
       * and invites a retry, and `trust.report_rate_per_day` is a product rule
       * whose message tells a person to come back tomorrow. The throttler still
       * answers 429 for the transport limit, which is a different fact.
       */
      throw new BadRequestException({ message: error.message, reason: error.reason });
    }
  }

  /** `GET /reports/mine` — what this account has reported, and what came of it. */
  @Get('reports/mine')
  @ApiOperation({
    summary: 'This account’s own reports.',
    description:
      '`state` is the reporter’s view: `open` until the case is decided, then `actioned` or `dismissed`. It never says what was done — that is somebody else’s account state.',
  })
  @ApiOkResponse({ type: ReportListResponse })
  async listMine(
    @CurrentUser() principal: Principal,
    @Query() query: TrustPageQueryDto,
  ): Promise<ReportListResponse> {
    const [rows, total] = await this.reports.listMine(
      principal.id,
      query.limit ?? 25,
      query.offset ?? 0,
    );

    return {
      items: rows.map((row) => ({
        id: row.id,
        entityType: row.entityType,
        entityId: row.entityId,
        reason: row.reason,
        state: row.state,
        createdAt: row.createdAt.toISOString(),
      })),
      total,
    };
  }
}
