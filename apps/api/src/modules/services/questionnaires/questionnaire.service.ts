/**
 * Feature map §21's "dynamic form builder" (P80 · `SVC-1`).
 *
 * An administrator writes one questionnaire per category; a project filed
 * under a category is asked **the most specific active questionnaire on its
 * ancestor path** — so "Painters" can have its own form and every other kind
 * of "Home Services" shares the parent's. No questionnaire anywhere on the path
 * asks nothing, and a project is its title, description, timing, budget and
 * location — the fields §21 lists for every request.
 *
 * Every write is audited inside its own transaction (CLAUDE.md), and bumps the
 * row's `version`. A project stores the questions it was asked beside its
 * answers, so an edit here never changes what an old answer meant.
 */

import { Injectable } from '@nestjs/common';
import { ServiceQuestionnaireWriteSchema, type ServiceQuestion } from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { CategoryService } from '../../taxonomy/categories/category.service.js';
import type { ServiceQuestionnaireRow } from '../entities/services.entities.js';
import { SERVICES_AUDIT_ACTIONS, SERVICES_ENTITY_TYPES } from '../services.constants.js';
import { ServicesRejectedError } from '../services.errors.js';
import { ServicesStore } from '../services.store.js';

export interface ResolvedQuestionnaire {
  readonly categoryId: string;
  /** The category whose questionnaire answered — the project's own or an ancestor's. */
  readonly sourceCategoryId: string | null;
  readonly version: number | null;
  readonly questions: readonly ServiceQuestion[];
}

@Injectable()
export class QuestionnaireService {
  constructor(
    private readonly store: ServicesStore,
    private readonly categories: CategoryService,
    private readonly audit: AuditService,
  ) {}

  /** The questions a project in this category is asked. */
  async forCategory(categoryId: string): Promise<ResolvedQuestionnaire> {
    const path = await this.pathOf(categoryId);
    const rows = await this.store.questionnairesFor(path);
    const byCategory = new Map(
      rows.filter((row) => row.active).map((row) => [row.categoryId, row]),
    );
    // Broadest first, so searching from the end finds the most specific.
    const chosen = path
      .toReversed()
      .map((id) => byCategory.get(id))
      .find((row): row is ServiceQuestionnaireRow => row !== undefined);
    return {
      categoryId,
      sourceCategoryId: chosen?.categoryId ?? null,
      version: chosen?.version ?? null,
      questions: chosen?.questions ?? [],
    };
  }

  /**
   * The category and every ancestor, broadest first. A category that is not a
   * business category, or not active, cannot take a project.
   */
  async pathOf(categoryId: string): Promise<string[]> {
    let category;
    try {
      category = await this.categories.get(categoryId);
    } catch {
      throw new ServicesRejectedError('not_found', 'No such category.', { field: 'categoryId' });
    }
    if (category.kind !== 'business' || category.status !== 'active') {
      throw new ServicesRejectedError(
        'invalid',
        'Projects are filed under an active business category.',
        { field: 'categoryId' },
      );
    }
    return (await this.categories.ancestors(categoryId)).map((node) => node.id);
  }

  async list(): Promise<ServiceQuestionnaireRow[]> {
    return this.store.listQuestionnaires();
  }

  async get(categoryId: string): Promise<ServiceQuestionnaireRow | null> {
    return this.store.questionnaireFor(categoryId);
  }

  async put(categoryId: string, body: unknown, actorId: string): Promise<ServiceQuestionnaireRow> {
    const parsed = ServiceQuestionnaireWriteSchema.safeParse(body);
    if (!parsed.success) {
      throw new ServicesRejectedError(
        'invalid',
        parsed.error.issues[0]?.message ?? 'The questionnaire is not valid.',
        {
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        },
      );
    }
    await this.pathOf(categoryId);

    return this.store.transaction(async (manager) => {
      const before = await this.store.questionnaireFor(categoryId, manager);
      const row = await this.store.putQuestionnaire(
        {
          categoryId,
          questions: parsed.data.questions,
          active: parsed.data.active,
          updatedBy: actorId,
        },
        manager,
      );
      await this.audit.record(
        {
          actorId,
          action: SERVICES_AUDIT_ACTIONS.questionnairePut,
          entityType: SERVICES_ENTITY_TYPES.questionnaire,
          entityId: row.id,
          before:
            before === null
              ? null
              : { version: before.version, active: before.active, questions: before.questions },
          after: { version: row.version, active: row.active, questions: row.questions },
        },
        manager,
      );
      return row;
    });
  }
}
