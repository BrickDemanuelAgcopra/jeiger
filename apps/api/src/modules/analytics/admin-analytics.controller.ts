/**
 * §40's Analytics section over HTTP (P89 · `ANA-1`, `HOME-6`, `CS-9`, `MON-5`).
 *
 * | route | reads |
 * |---|---|
 * | `GET /admin/analytics/dashboards/:dashboard` | Platform, Consumer, Business, Organizer, Dating, Events & RPS, Revenue, Geographic, and HOME-6's masonry |
 * | `GET /admin/analytics/dashboards/:dashboard/export` | the same as CSV |
 * | `GET /admin/analytics/top` | the businesses, groups or products that led one metric |
 *
 * Every route is `@AdminOnly()` + `permission.analytics.view` — non-mutating,
 * so the Analytics role and the Read-only Auditor both hold it. Nothing here
 * writes; every figure is a rollup's, recomputed nightly (ADR-115).
 *
 * `?subjectId=` narrows `admin-business` to one business and `admin-organizer`
 * to one group — the support case "why does this business see zero?" — and is
 * ignored by the platform-wide dashboards, which have no subject.
 */

import { Controller, Get, Header, Param, Query, StreamableFile } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import type {
  AnalyticsDashboardName,
  AnalyticsDashboardResponse,
  AnalyticsTopResponse,
} from '@jeiger/contracts';

import { AdminOnly, RequiresPermission } from '../config/rbac/roles.guard.js';
import { rangeOf } from './analytics.controller.js';
import {
  AdminAnalyticsParamDto,
  AdminAnalyticsQueryDto,
  AnalyticsTopQueryDto,
} from './analytics.dto.js';
import { translateAnalyticsError } from './analytics.errors.js';
import { AnalyticsReadService } from './read/analytics-read.service.js';

/** The two §40 dashboards that can be read for one subject. */
const SUBJECT_DASHBOARDS: ReadonlySet<AnalyticsDashboardName> = new Set([
  'admin-business',
  'admin-organizer',
]);

const TOP_DEFAULT_LIMIT = 20;

@ApiTags('admin-analytics')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/analytics', version: '1' })
export class AdminAnalyticsController {
  constructor(private readonly read: AnalyticsReadService) {}

  @Get('dashboards/:dashboard')
  @RequiresPermission('permission.analytics.view')
  @ApiOperation({
    summary: 'One §40 Analytics dashboard (ANA-1, HOME-6, CS-9, MON-5).',
    description:
      'UTC days, ending yesterday by default. `null` is "not measured", never zero; `coverage` ' +
      'lists the days each source has not answered for.',
  })
  @ApiOkResponse({ description: '`AnalyticsDashboardResponse`.' })
  async dashboard(
    @Param() params: AdminAnalyticsParamDto,
    @Query() query: AdminAnalyticsQueryDto,
  ): Promise<AnalyticsDashboardResponse> {
    return translateAnalyticsError(async () =>
      this.read.dashboard(params.dashboard, subjectOf(params.dashboard, query), rangeOf(query)),
    );
  }

  @Get('dashboards/:dashboard/export')
  @RequiresPermission('permission.analytics.view')
  @Header('Cache-Control', 'no-store, private')
  @ApiProduces('text/csv')
  @ApiOperation({ summary: 'One §40 Analytics dashboard as CSV.' })
  @ApiOkResponse({ description: 'A `text/csv` attachment.' })
  async export(
    @Param() params: AdminAnalyticsParamDto,
    @Query() query: AdminAnalyticsQueryDto,
  ): Promise<StreamableFile> {
    return translateAnalyticsError(async () => {
      const csv = await this.read.csv(
        params.dashboard,
        subjectOf(params.dashboard, query),
        rangeOf(query),
      );
      const bytes = Buffer.from(csv, 'utf8');
      return new StreamableFile(bytes, {
        type: 'text/csv; charset=utf-8',
        disposition: `attachment; filename="analytics-${params.dashboard}.csv"`,
        length: bytes.length,
      });
    });
  }

  @Get('top')
  @RequiresPermission('permission.analytics.view')
  @ApiOperation({
    summary: 'The subjects that led one metric (HOME-6 "by product, business").',
    description: 'Summed over the range, largest first. A level (members, MRR) is refused.',
  })
  @ApiOkResponse({ description: '`AnalyticsTopResponse`.' })
  async top(@Query() query: AnalyticsTopQueryDto): Promise<AnalyticsTopResponse> {
    return translateAnalyticsError(async () =>
      this.read.top({
        metric: query.metric,
        subjectType: query.subjectType,
        limit: query.limit ?? TOP_DEFAULT_LIMIT,
        ...rangeOf(query),
      }),
    );
  }
}

function subjectOf(
  dashboard: AnalyticsDashboardName,
  query: AdminAnalyticsQueryDto,
): string | null {
  return SUBJECT_DASHBOARDS.has(dashboard) ? (query.subjectId ?? null) : null;
}
