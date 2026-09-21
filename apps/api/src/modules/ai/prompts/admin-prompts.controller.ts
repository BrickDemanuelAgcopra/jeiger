/**
 * `/api/v1/admin/ai/prompts` — the prompt manager (feature map §33; `AI-1`).
 *
 * The console over `ai_prompts`: list what is live, read a key's whole history,
 * write a new version, make one live, turn a key off, and preview what would
 * actually be sent.
 *
 * **No update and no delete, and that is the design.** A version is immutable
 * once written, because a summary produced last March was produced by a
 * specific template against a specific model and rewriting the row erases the
 * only record of what produced it — the argument `fee_schedule` and the
 * `transactions` trigger make about their own rows. An edit is `POST` of a new
 * version; "stop using this" is `DELETE /:key/active`, which deactivates rather
 * than destroys.
 *
 * **No `@Requires()`**, for the reason `AdminAiController`'s header gives: an
 * internal operator writing a prompt has no plan to check one against.
 *
 * Every route is `@AdminOnly()` plus `@RequiresPermission('permission.ai.manage')`,
 * and every mutation writes `admin_audit` in the same transaction as the change
 * (`PromptService` → `AuditService.record`). A prompt decides what a model is
 * asked on behalf of the platform, so "who changed this, and when" is the first
 * question after one starts saying something it should not.
 */

import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { AiPrompt } from '@jeiger/contracts';

import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  AiPromptResponse,
  AiPromptWithMetaResponse,
  CreatePromptVersionDto,
  PromptIdParamDto,
  PromptKeyParamDto,
  PromptPreviewDto,
  PromptPreviewResponse,
} from '../dto/admin-ai.dto.js';
import { PromptRejectedError, PromptService, type PromptWithMeta } from './prompt.service.js';

@ApiTags('admin/ai')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/ai/prompts', version: '1' })
export class AdminPromptsController {
  constructor(private readonly prompts: PromptService) {}

  @Get()
  @RequiresPermission('permission.ai.manage')
  @ApiOperation({
    summary: 'Every active prompt — what would run right now.',
    description:
      'Empty on a fresh deployment. `ai_prompts` ships with no rows, so every `AiService.run` ' +
      'refuses with `unknown_prompt` until a version is written here and activated.',
  })
  @ApiOkResponse({ type: [AiPromptWithMetaResponse] })
  async listActive(): Promise<AiPromptWithMetaResponse[]> {
    return (await this.prompts.active()).map((entry) => toMetaResponse(entry));
  }

  @Get('keys')
  @RequiresPermission('permission.ai.manage')
  @ApiOperation({ summary: 'Every key that has any version, active or not.' })
  @ApiOkResponse({ type: [String] })
  keys(): Promise<string[]> {
    return this.prompts.keys();
  }

  @Get(':key/history')
  @RequiresPermission('permission.ai.manage')
  @ApiOperation({
    summary: "One key's versions, newest first.",
    description: 'Nothing is ever removed from this list — see the controller header.',
  })
  @ApiOkResponse({ type: [AiPromptWithMetaResponse] })
  async history(@Param() params: PromptKeyParamDto): Promise<AiPromptWithMetaResponse[]> {
    const versions = await this.prompts.history(params.key);
    if (versions.length === 0) throw new NotFoundException('No prompt has that key.');
    return versions.map((entry) => toMetaResponse(entry));
  }

  @Post(':key/versions')
  @RequiresPermission('permission.ai.manage')
  @ApiOperation({
    summary: 'Write a new version of a key.',
    description:
      'It is **not** activated. An administrator writes a draft, reads it back, and then ' +
      'decides to make it live — a create that activated would make every typo a production ' +
      'change.',
  })
  @ApiCreatedResponse({ type: AiPromptResponse })
  async createVersion(
    @Param() params: PromptKeyParamDto,
    @Body() body: CreatePromptVersionDto,
    @CurrentUser() actor: Principal,
  ): Promise<AiPromptResponse> {
    return translate(() => this.prompts.createVersion(params.key, body, actor.id)).then(
      toPromptResponse,
    );
  }

  @Post('versions/:id/activate')
  @RequiresPermission('permission.ai.manage')
  @ApiOperation({
    summary: 'Make one version live, deactivating whatever was.',
    description:
      'Both halves happen in one transaction with the audit row, because ' +
      '`ai_prompts_one_active_per_key` is a unique index and the two updates must not be ' +
      'separable.',
  })
  @ApiOkResponse({ type: AiPromptResponse })
  @HttpCode(HttpStatus.OK)
  async activate(
    @Param() params: PromptIdParamDto,
    @CurrentUser() actor: Principal,
  ): Promise<AiPromptResponse> {
    return translate(() => this.prompts.activate(params.id, actor.id)).then(toPromptResponse);
  }

  @Delete(':key/active')
  @RequiresPermission('permission.ai.manage')
  @ApiOperation({
    summary: 'Turn a key off: no version active, so every call for it refuses.',
    description:
      'The per-prompt kill switch. An operator does not have to choose between turning off all ' +
      'AI and living with one misbehaving prompt.',
  })
  @ApiNoContentResponse()
  @HttpCode(HttpStatus.NO_CONTENT)
  async deactivate(
    @Param() params: PromptKeyParamDto,
    @CurrentUser() actor: Principal,
  ): Promise<void> {
    await translate(() => this.prompts.deactivate(params.key, actor.id));
  }

  @Post(':key/preview')
  @RequiresPermission('permission.ai.manage')
  @ApiOperation({
    summary: 'Render the active version without running it.',
    description:
      'Applies the same PII scrubber and the same token estimator the run path uses, so a ' +
      'preview that looks acceptable and a call that refuses cannot disagree. No provider is ' +
      'contacted and nothing is charged.',
  })
  @ApiOkResponse({ type: PromptPreviewResponse })
  @HttpCode(HttpStatus.OK)
  async preview(
    @Param() params: PromptKeyParamDto,
    @Body() body: PromptPreviewDto,
  ): Promise<PromptPreviewResponse> {
    const preview = await translate(() => this.prompts.preview(params.key, body.variables));
    return { ...preview, redactions: { ...preview.redactions } };
  }
}

/**
 * `PromptRejectedError` → the HTTP status its reason deserves.
 *
 * In one place rather than a try/catch per route: five routes throw the same
 * error type, and the mapping from "why" to "which status" is a property of the
 * error, not of the endpoint.
 */
async function translate<T>(action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    if (error instanceof PromptRejectedError) {
      if (error.reason === 'not_found') throw new NotFoundException(error.message);
      throw new BadRequestException({
        message: error.message,
        reason: error.reason,
        ...(error.issues.length === 0 ? {} : { issues: error.issues }),
      });
    }
    throw error;
  }
}

/**
 * A prompt as the wire shape.
 *
 * Every nullable field is `?? null` rather than spread: the zod schema types
 * them `nullish`, and a field that arrived `undefined` would be *absent* from
 * the JSON rather than null — which is a different answer to "does this prompt
 * pin a model".
 */
function toPromptResponse(prompt: AiPrompt): AiPromptResponse {
  return {
    id: prompt.id,
    key: prompt.key,
    version: prompt.version,
    description: prompt.description ?? null,
    capability: prompt.capability,
    template: prompt.template,
    model: prompt.model ?? null,
    params: { ...prompt.params },
    guardrails: { ...prompt.guardrails },
    featureKey: prompt.featureKey ?? null,
    planRequired: prompt.planRequired ?? null,
    dailyLimit: prompt.dailyLimit ?? null,
    tokenLimit: prompt.tokenLimit ?? null,
    active: prompt.active,
    updatedBy: prompt.updatedBy ?? null,
    createdAt: prompt.createdAt,
  };
}

function toMetaResponse(entry: PromptWithMeta): AiPromptWithMetaResponse {
  return {
    ...toPromptResponse(entry.prompt),
    variables: [...entry.variables],
    estimatedTokens: entry.estimatedTokens,
  };
}
