/**
 * Social ▸ Calls — feature map §19's Super Admin column, "RTC provider,
 * eligibility, geo flags, analytics" (TASK-104a · `SOC-3`; the console is
 * TASK-104c).
 *
 * **Read-only, and never a list of who called whom.** The Social node's rule
 * (P95): a console listing who talks to whom is a surveillance tool. So the
 * figures are counts — by outcome, media and the caller's country — and
 * percentiles of the quality reports, with no person on any row. The one read
 * that names people is a single call **by id**, for the Trust & Safety
 * moderator deciding a `call` case, under `permission.case.read`.
 *
 * Every rule here is edited where it already is: the `calls.*` rows at
 * `/admin/config`, the `calls` flag (its countries targeting is the "geo
 * flags") at `/admin/flags`, and a provider's secret is a deployment value
 * this console only reports as deployed or not.
 *
 * Every route carries `@AdminOnly()` **and** names its permission
 * (`admin-routes.e2e.test.ts`).
 */

import { Controller, Get, NotFoundException, Param, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  AdminCallSchema,
  CallRulesSchema,
  CallStatsSchema,
  type AdminCall,
  type CallRules,
  type CallStats,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { AdminCallStatsQueryDto, CallIdParamDto } from './call.dto.js';
import { CallStore } from './call.store.js';
import { toCall } from './call.service.js';
import { JitsiTokenService } from './jitsi-provider.js';

export const ADMIN_CALL_STATS_DEFAULT_DAYS = 30;

@ApiTags('admin-calls')
@ApiBearerAuth()
@Controller({ path: 'admin/calls', version: '1' })
@AdminOnly()
export class AdminCallsController {
  constructor(
    private readonly store: CallStore,
    private readonly config: ConfigStore,
    private readonly jitsi: JitsiTokenService,
  ) {}

  @Get('rules')
  @RequiresPermission('permission.config.read')
  @ApiOperation({
    summary: 'The calls rules in force, and whether the chosen relay provider is deployed.',
    description:
      'Global values; `calls.limits` may differ per region at `/admin/config`. The `calls` flag ' +
      'and its countries are at `/admin/flags`.',
  })
  @ApiOkResponse({ description: '`CallRules`.' })
  async rules(): Promise<CallRules> {
    const [limits, relayOnly, requireReply, conversationKinds, provider] = await Promise.all([
      this.config.get('calls.limits', {}),
      this.config.get('calls.relay_only', {}),
      this.config.get('calls.require_reply', {}),
      this.config.get('calls.conversation_kinds', {}),
      this.jitsi.status(),
    ]);
    return CallRulesSchema.parse({
      limits,
      relayOnly,
      requireReply,
      conversationKinds,
      provider: {
        name: provider.name,
        configured: provider.configured,
        domain: provider.domain,
        appId: provider.appId,
        audience: provider.audience,
      },
    });
  }

  @Get('stats')
  @RequiresPermission('permission.config.read')
  @ApiOperation({
    summary: 'Calls placed in a window, counted — and the quality reports, as percentiles.',
    description:
      'No person is on any row. `answerRate` leaves out `busy` calls; `null` means nothing was placed.',
  })
  @ApiOkResponse({ description: '`CallStats`.' })
  async stats(@Query() query: AdminCallStatsQueryDto): Promise<CallStats> {
    const days = query.days ?? ADMIN_CALL_STATS_DEFAULT_DAYS;
    const since = new Date(Date.now() - days * 86_400_000);
    const [calls, quality] = await Promise.all([
      this.store.figures(since),
      this.store.qualityFigures(since),
    ]);
    const placed = calls.total - calls.busy;
    return CallStatsSchema.parse({
      days,
      since: since.toISOString(),
      total: calls.total,
      live: calls.live,
      byEndReason: calls.byEndReason,
      byMedia: calls.byMedia,
      byCountry: calls.byCountry,
      answerRate: placed > 0 ? calls.answered / placed : null,
      medianDurationSeconds: calls.medianDurationSeconds,
      quality: {
        reports: quality.reports,
        rttMs: quality.rtt,
        jitterMs: quality.jitter,
        packetLossPct: quality.loss,
        relayedShare: quality.relayedShare,
      },
    });
  }

  @Get(':callId')
  @RequiresPermission('permission.case.read')
  @ApiOperation({
    summary: 'One call, for a Trust & Safety `call` case: its facts and both quality reports.',
    description: 'Never its content — a call carries none to keep.',
  })
  @ApiOkResponse({ description: '`AdminCall`.' })
  @ApiNotFoundResponse({ description: 'No such call.' })
  async get(@Param() params: CallIdParamDto): Promise<AdminCall> {
    const row = await this.store.find(params.callId);
    if (row === null) throw new NotFoundException('There is no such call.');
    const quality = await this.store.qualityOf(row.id);
    return AdminCallSchema.parse({
      ...toCall(row),
      provider: row.provider,
      callerCountry: row.callerCountry === null ? null : row.callerCountry.trim(),
      quality: quality.map((report) => ({
        userId: report.userId,
        rttMs: report.rttMs,
        jitterMs: report.jitterMs,
        packetLossPct: report.packetLossPct === null ? null : Number(report.packetLossPct),
        bitrateKbps: report.bitrateKbps,
        setupMs: report.setupMs,
        relayed: report.relayed,
        reportedAt: report.reportedAt.toISOString(),
      })),
    });
  }
}
