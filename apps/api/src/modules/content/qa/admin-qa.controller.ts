/**
 * Content ▸ Q&A — feature map §40 (P83a · `QA-1`).
 *
 * `permission.content.moderate`, inherited from the Content section, and what
 * `/admin/reviews` and `/admin/business-posts` already ask: a Q&A post is
 * content, and somebody who may take a review down may take a question down.
 * Every route carries `@AdminOnly()` **and** names its permission, which
 * `admin-routes.e2e.test.ts` sweeps.
 *
 * **There is no business-side twin of this console.** A question is about the
 * listing, so handing its owner a removal queue would let the subject of a
 * complaint decide what stays visible (PRD §12 q558). Q&A moderation is
 * Trust & Safety's and the Super Admin's, and nobody else's.
 *
 * The settings route **explains and does not edit**: every rule §20 names is a
 * `qa.*` config row or a flag, and both already have an audited editor. P74's
 * rule.
 */

import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { DEFAULT_PAGE_SIZE } from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  AdminQaDecisionResponse,
  AdminQaListResponse,
  AdminQaQueryDto,
  AdminQaSettingsResponse,
  ModerateQaDto,
} from './dto/admin-qa.dto.js';
import { AnswerIdParamDto, QuestionIdParamDto } from './dto/qa.dto.js';
import { QaService } from './qa.service.js';
import { QaStore } from './qa.store.js';

/** The `admin_audit` actions this console writes. */
export const QA_AUDIT_ACTIONS = {
  removeQuestion: 'qa.question.remove',
  removeAnswer: 'qa.answer.remove',
} as const;

export const QA_AUDIT_ENTITY_TYPES = {
  question: 'business_question',
  answer: 'business_answer',
} as const;

@ApiTags('admin-qa')
@ApiBearerAuth()
@Controller({ path: 'admin/qa', version: '1' })
@AdminOnly()
export class AdminQaController {
  constructor(
    private readonly qa: QaService,
    private readonly store: QaStore,
    private readonly config: ConfigStore,
    private readonly audit: AuditService,
  ) {}

  @Get('questions')
  @RequiresPermission('permission.content.moderate')
  @ApiOperation({
    summary: 'Every question, any listing, any status.',
    description:
      'Unfiltered by status on purpose: `removed` is the appeal list and `deleted` is what a ' +
      'reader withdrew, and both are things a moderator looking at a complaint needs to see.',
  })
  @ApiOkResponse({ type: AdminQaListResponse })
  async questions(@Query() query: AdminQaQueryDto): Promise<AdminQaListResponse> {
    const filter = {
      businessId: query.businessId,
      statuses: query.status,
      limit: query.limit ?? DEFAULT_PAGE_SIZE,
      offset: query.offset ?? 0,
    };
    const [rows, total] = await Promise.all([
      this.store.listForModeration(filter),
      this.store.countForModeration(filter),
    ]);
    return {
      items: rows.map((row) => ({
        id: row.id,
        businessId: row.businessId,
        authorId: row.authorId,
        body: row.body,
        status: row.status,
        answerCount: row.answerCount,
        removalReason: row.removalReason,
        createdAt: row.createdAt.toISOString(),
      })),
      total,
    };
  }

  @Post('questions/:questionId/remove')
  @RequiresPermission('permission.content.moderate')
  @ApiOperation({
    summary: 'Take a question down.',
    description:
      '`removed`, not `deleted`: the reason stays on the row for the author’s appeal and is ' +
      'shown to no other reader. Its answers stand — they are other people’s words.',
  })
  @ApiOkResponse({ type: AdminQaDecisionResponse })
  async removeQuestion(
    @Param() params: QuestionIdParamDto,
    @Body() body: ModerateQaDto,
    @CurrentUser() principal: Principal,
  ): Promise<AdminQaDecisionResponse> {
    return this.remove('question', params.questionId, body.reason, principal);
  }

  @Post('answers/:answerId/remove')
  @RequiresPermission('permission.content.moderate')
  @ApiOperation({
    summary: 'Take an answer down.',
    description: 'Its question’s `answer_count` is recomputed in the same transaction.',
  })
  @ApiOkResponse({ type: AdminQaDecisionResponse })
  async removeAnswer(
    @Param() params: AnswerIdParamDto,
    @Body() body: ModerateQaDto,
    @CurrentUser() principal: Principal,
  ): Promise<AdminQaDecisionResponse> {
    return this.remove('answer', params.answerId, body.reason, principal);
  }

  @Get('settings')
  @RequiresPermission('permission.content.moderate')
  @ApiOperation({
    summary: 'The rules behind Q&A, resolved, and where each one is edited.',
    description:
      'Read-only. Every value here is a `qa.*` config row or a feature flag, and both have an ' +
      'audited editor already; a second editor is a second place the same value is written from.',
  })
  @ApiOkResponse({ type: AdminQaSettingsResponse })
  async settings(): Promise<AdminQaSettingsResponse> {
    const [enabledCategories, limits, ragPromptKey, ragTimeoutMs, ragGrounding] = await Promise.all(
      [
        this.config.get('qa.enabled_categories', {}),
        this.config.get('qa.limits', {}),
        this.config.get('qa.rag_prompt_key', {}),
        this.config.get('qa.rag_timeout_ms', {}),
        this.config.get('qa.rag_grounding', {}),
      ],
    );

    return {
      enabledCategories: [...enabledCategories],
      limits,
      ragPromptKey,
      ragTimeoutMs,
      ragGrounding,
      flagKeys: ['business_qa', 'ai_business_qa'],
      editors: {
        'qa.*': '/admin/config',
        business_qa: '/admin/flags',
        ai_business_qa: '/admin/flags',
        [ragPromptKey]: '/admin/ai/prompts',
      },
    };
  }

  /**
   * One removal, its audit row written **inside the same transaction**.
   *
   * `applied: false` when the post was already removed, so a double-click or a
   * retry writes no second receipt and the append-only `admin_audit` keeps one
   * row per decision rather than one per click.
   */
  private async remove(
    kind: 'question' | 'answer',
    postId: string,
    reason: string,
    principal: Principal,
  ): Promise<AdminQaDecisionResponse> {
    const applied = await this.qa.applyRemoval(
      kind,
      postId,
      principal.id,
      reason,
      async (manager) =>
        this.audit.record(
          {
            actorId: principal.id,
            action:
              kind === 'question' ? QA_AUDIT_ACTIONS.removeQuestion : QA_AUDIT_ACTIONS.removeAnswer,
            entityType:
              kind === 'question' ? QA_AUDIT_ENTITY_TYPES.question : QA_AUDIT_ENTITY_TYPES.answer,
            entityId: postId,
            after: { status: 'removed', reason },
          },
          manager,
        ),
    );
    return { applied };
  }
}
