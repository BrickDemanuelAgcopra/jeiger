/**
 * `/api/v1/admin/ai` — the Super Admin AI console (feature map §33; `AI-1`).
 *
 * Five read-only views: status (the kill switch and what each capability can
 * actually do), usage, cost, errors, and the call log.
 *
 * **There is no write here, including no kill-switch toggle.** `ai.enabled` is
 * a `config` row, so it is turned off through `/admin/config` — which already
 * writes `admin_audit` in the same transaction as the change. A second endpoint
 * that set the same key would be a second write path to audit, and the one
 * thing a kill switch must have is an unambiguous record of who pulled it.
 * `GET /admin/ai/status` shows its state so the console does not have to send
 * an operator to another screen to read it.
 *
 * **No `@Requires()`.** PDD §6's `can()` gates *user* capabilities against a
 * plan; an internal operator reading a cost dashboard has no plan, and a
 * feature key here would be the wrong question asked of the wrong subject. The
 * position every admin console has taken since P08.
 *
 * Every route carries `@AdminOnly()` **and** `@RequiresPermission`, which
 * `test/admin-routes.e2e.test.ts` sweeps the shipped router for. They name
 * `permission.ai.manage`, the catalogue's single AI permission — its own
 * description is "Models, prompts, guardrails, the kill switch and usage or
 * cost review", so read and write are one grant by design, and the Read-only
 * Auditor (derived as every non-mutating internal permission) does not hold it.
 */

import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AiUsageBucket, AiUsageRow } from '@jeiger/contracts';

import { ConfigStore } from '../config/config-store.service.js';
import { ConfigValueUnavailableError } from '../config/config-store.types.js';
import { AdminOnly, RequiresPermission } from '../config/rbac/roles.guard.js';
import { AiService } from './ai.service.js';
import {
  AiCapabilityStatusResponse,
  AiErrorBucketResponse,
  AiLogQueryDto,
  AiLogRowResponse,
  AiModelPriceResponse,
  AiModelsResponse,
  AiStatusResponse,
  AiUsageBucketResponse,
  AiUsageReportResponse,
  AiUsageWindowQueryDto,
} from './dto/admin-ai.dto.js';
import { ProviderRegistry, type ProviderStatus } from './providers/provider-registry.service.js';
import {
  UsageReportService,
  type ErrorBucket,
  type UsageReport,
} from './usage/usage-report.service.js';

/** How many log rows a caller gets when they do not say. */
const DEFAULT_LOG_LIMIT = 500;

@ApiTags('admin/ai')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/ai', version: '1' })
export class AdminAiController {
  constructor(
    private readonly ai: AiService,
    private readonly providers: ProviderRegistry,
    private readonly usage: UsageReportService,
    private readonly config: ConfigStore,
  ) {}

  @Get('status')
  @RequiresPermission('permission.ai.manage')
  @ApiOperation({
    summary: 'The kill switch, and what each capability can actually do.',
    description:
      'A fresh deployment answers `enabled: true` with every capability unavailable, because ' +
      '`ai.providers`, `ai.models` and `ai.model_pricing` ship with no default. That is the ' +
      'intended state: the switch is testable, and nothing runs until someone chooses a vendor.',
  })
  @ApiOkResponse({ type: AiStatusResponse })
  async status(): Promise<AiStatusResponse> {
    const [enabled, capabilities] = await Promise.all([
      this.ai.isEnabled(),
      this.providers.statuses(),
    ]);

    return { enabled, capabilities: capabilities.map(toCapabilityResponse) };
  }

  @Get('models')
  @RequiresPermission('permission.ai.manage')
  @ApiOperation({
    summary: 'Which model answers each capability, and what a token of it costs.',
    description:
      'Pricing is empty until `ai.model_pricing` is set. An unpriced model still runs and ' +
      'records a cost of zero — a wrong number would be worse than a missing one, because ' +
      'somebody would budget against it.',
  })
  @ApiOkResponse({ type: AiModelsResponse })
  async models(): Promise<AiModelsResponse> {
    const capabilities = await this.providers.statuses();

    let pricing: AiModelPriceResponse[] = [];
    try {
      const configured = await this.config.get('ai.model_pricing');
      pricing = Object.entries(configured).map(([model, price]) => ({
        model,
        inputPerMillion: price.inputPerMillion,
        outputPerMillion: price.outputPerMillion,
        currency: price.currency,
      }));
    } catch (error) {
      // No row and no catalogued default is the ordinary state of a deployment
      // that has not priced its models — not an error worth a 500.
      if (!(error instanceof ConfigValueUnavailableError)) throw error;
    }

    return {
      capabilities: capabilities.map(toCapabilityResponse),
      pricing: pricing.toSorted((left, right) => left.model.localeCompare(right.model)),
    };
  }

  @Get('usage')
  @RequiresPermission('permission.ai.manage')
  @ApiOperation({
    summary: 'Calls, tokens and cost over a window, by day, prompt and model.',
    description:
      'Cost is in micro-units of the currency each model is priced in. When `currencies` holds ' +
      'more than one entry the totals are indicative: this module holds no FX rate.',
  })
  @ApiOkResponse({ type: AiUsageReportResponse })
  async usageReport(@Query() query: AiUsageWindowQueryDto): Promise<AiUsageReportResponse> {
    return toReportResponse(await this.usage.report(query.from, query.to));
  }

  /**
   * Cost is the same query as usage, narrowed.
   *
   * It exists as its own route because the P27 prompt and feature map §33 name
   * "usage" and "cost" separately, and a finance reader wants the money without
   * the token counts in front of it — not because a different aggregate is
   * computed.
   */
  @Get('cost')
  @RequiresPermission('permission.ai.manage')
  @ApiOperation({ summary: 'What the window cost, by day, prompt and model.' })
  @ApiOkResponse({ type: AiUsageReportResponse })
  async cost(@Query() query: AiUsageWindowQueryDto): Promise<AiUsageReportResponse> {
    return toReportResponse(await this.usage.report(query.from, query.to));
  }

  @Get('errors')
  @RequiresPermission('permission.ai.manage')
  @ApiOperation({
    summary: 'Prompts whose calls failed, worst rate first.',
    description:
      'A failed call still counts as a call and still costs money — a provider that answered ' +
      'with an error after reading the prompt was paid for reading it.',
  })
  @ApiOkResponse({ type: [AiErrorBucketResponse] })
  async errors(@Query() query: AiUsageWindowQueryDto): Promise<AiErrorBucketResponse[]> {
    const buckets = await this.usage.errors(query.from, query.to);
    return buckets.map(toErrorBucketResponse);
  }

  @Get('logs')
  @RequiresPermission('permission.ai.manage')
  @ApiOperation({
    summary: 'The call log: metadata per day, account, prompt and model.',
    description:
      'Metadata only. The prompt text, the rendered variables and the model answer are never ' +
      'stored, so this view cannot show them and no future query can recover them.',
  })
  @ApiOkResponse({ type: [AiLogRowResponse] })
  async logs(@Query() query: AiLogQueryDto): Promise<AiLogRowResponse[]> {
    const rows = await this.usage.log(query.from, query.to, query.limit ?? DEFAULT_LOG_LIMIT);
    return rows.map(toLogRowResponse);
  }
}

/**
 * The report's readonly arrays as the response class's mutable ones.
 *
 * A copy rather than a cast: the service's result is shared and `class-transformer`
 * walks what it is handed.
 */
function toReportResponse(report: UsageReport): AiUsageReportResponse {
  return {
    from: report.from,
    to: report.to,
    totals: {
      calls: report.totals.calls,
      errors: report.totals.errors,
      inputTokens: report.totals.inputTokens,
      outputTokens: report.totals.outputTokens,
      costMicros: report.totals.costMicros,
      currency: report.totals.currency,
    },
    currencies: [...report.currencies],
    byDay: report.byDay.map(toBucketResponse),
    byPrompt: report.byPrompt.map(toBucketResponse),
    byModel: report.byModel.map(toBucketResponse),
    byUser: report.byUser.map(toBucketResponse),
  };
}

function toBucketResponse(bucket: AiUsageBucket): AiUsageBucketResponse {
  return {
    key: bucket.key,
    calls: bucket.calls,
    errors: bucket.errors,
    inputTokens: bucket.inputTokens,
    outputTokens: bucket.outputTokens,
    costMicros: bucket.costMicros,
    currency: bucket.currency,
  };
}

function toErrorBucketResponse(bucket: ErrorBucket): AiErrorBucketResponse {
  return {
    key: bucket.key,
    calls: bucket.calls,
    errors: bucket.errors,
    inputTokens: bucket.inputTokens,
    outputTokens: bucket.outputTokens,
    costMicros: bucket.costMicros,
    currency: bucket.currency,
    errorRate: bucket.errorRate,
  };
}

function toLogRowResponse(row: AiUsageRow): AiLogRowResponse {
  return {
    day: row.day,
    userId: row.userId,
    promptKey: row.promptKey,
    model: row.model,
    calls: row.calls,
    errors: row.errors,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    costMicros: row.costMicros,
    currency: row.currency,
  };
}

function toCapabilityResponse(status: ProviderStatus): AiCapabilityStatusResponse {
  return {
    capability: status.capability,
    provider: status.provider,
    model: status.model,
    available: status.available,
    reason: status.reason,
  };
}
