/**
 * The category hierarchy (`TAX-1`) — the rules, the audit and the event.
 *
 * The one exported entry point other modules use. P19 asks it whether a
 * category exists and what kind it is before filing a business under it; P21
 * reads the tree and the synonyms to build its index; P32's console does the
 * CRUD. None of them reaches `CategoryStore`.
 *
 * Two rules the service holds that the database cannot:
 *
 * - **A child takes its parent's kind, and the payload may not restate it.**
 *   The trigger would refuse a mismatch anyway; resolving the kind here means
 *   the console never has to send it and can never send the wrong one.
 * - **A category with children cannot be deleted.** `ON DELETE RESTRICT` says
 *   the same thing in SQL, and would say it as a 500. Asking first turns it
 *   into a sentence.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  buildCategoryTree,
  type AttributeCategoryScope,
  type Category,
  type CategoryCreate,
  type CategoryKind,
  type CategoryNode,
  type CategoryUpdate,
  type TaxonomyStatus,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { CategoryRow } from '../entities/category.entity.js';
import { TAXONOMY_AUDIT_ACTIONS, TAXONOMY_ENTITY_TYPES } from '../taxonomy.constants.js';
import { TaxonomyEvents } from '../taxonomy.events.js';
import { CategoryStore, type CategoryListFilter, type CategoryPathNode } from './category.store.js';

export class CategoryNotFoundError extends Error {
  constructor(id: string) {
    super(`No category ${id}.`);
    this.name = 'CategoryNotFoundError';
  }
}

export class CategoryParentNotFoundError extends Error {
  constructor(id: string) {
    super(`No parent category ${id}.`);
    this.name = 'CategoryParentNotFoundError';
  }
}

export class CategorySlugTakenError extends Error {
  constructor(slug: string) {
    super(`A sibling category already uses the slug "${slug}".`);
    this.name = 'CategorySlugTakenError';
  }
}

export class CategoryHasChildrenError extends Error {
  constructor(id: string) {
    super(`Category ${id} has children; disable it or delete them first.`);
    this.name = 'CategoryHasChildrenError';
  }
}

@Injectable()
export class CategoryService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: CategoryStore,
    private readonly audit: AuditService,
    private readonly events: TaxonomyEvents,
  ) {}

  /** Flat, filtered, parents before children. */
  async list(filter: CategoryListFilter): Promise<Category[]> {
    return (await this.store.list(filter)).map((row) => toCategory(row));
  }

  /** The same rows, nested — `buildCategoryTree` is shared with the console. */
  async tree(filter: CategoryListFilter): Promise<CategoryNode[]> {
    return buildCategoryTree(await this.list(filter));
  }

  async get(id: string): Promise<Category> {
    const row = await this.store.findById(id);
    if (row === undefined) throw new CategoryNotFoundError(id);
    return toCategory(row);
  }

  /**
   * The category and every ancestor, broadest first.
   *
   * Exported because P19 needs it to file a business, and because it is what
   * the eligibility hook resolves a path with.
   */
  async ancestors(id: string): Promise<CategoryPathNode[]> {
    return this.store.ancestors(id);
  }

  async attributeGroupIds(categoryId: string): Promise<string[]> {
    return this.store.groupIdsFor(categoryId);
  }

  /**
   * Which families and attributes this category is asked about, over the
   * category and its ancestors — the input of `scopeAttributeTree` (TASK-291).
   * `attributeGroupIds` stays the exact-category edge the console edits.
   */
  async attributeScope(categoryId: string): Promise<AttributeCategoryScope> {
    return this.store.attributeScope(categoryId);
  }

  async create(input: CategoryCreate, actorId: string | null): Promise<Category> {
    // Resolving the kind here is what lets the payload state one *or* a parent
    // and never both — see the header.
    const kind = await this.resolveKind(input);
    const parentId = input.parentId ?? null;

    const clash = await this.store.findBySlug(kind, parentId, input.slug);
    if (clash !== undefined) throw new CategorySlugTakenError(input.slug);

    const saved = await this.dataSource.transaction(async (manager) => {
      const row = await this.store.insert(
        {
          kind,
          parentId,
          name: input.name,
          slug: input.slug,
          icon: input.icon ?? null,
          imageUrl: input.imageUrl ?? null,
          synonyms: input.synonyms ?? [],
          seo: input.seo ?? {},
          status: input.status ?? 'active',
          position: input.position ?? 0,
        },
        manager,
      );

      await this.audit.record(
        {
          actorId,
          action: TAXONOMY_AUDIT_ACTIONS.categoryCreate,
          entityType: TAXONOMY_ENTITY_TYPES.category,
          entityId: row.id,
          before: null,
          after: toCategory(row),
        },
        manager,
      );

      return row;
    });

    await this.events.publish({
      entityType: TAXONOMY_ENTITY_TYPES.category,
      entityId: saved.id,
      action: TAXONOMY_AUDIT_ACTIONS.categoryCreate,
      actorId,
      detail: { kind: saved.kind },
    });

    return toCategory(saved);
  }

  async update(id: string, input: CategoryUpdate, actorId: string | null): Promise<Category> {
    const existing = await this.store.findById(id);
    if (existing === undefined) throw new CategoryNotFoundError(id);

    if (input.slug !== undefined && input.slug !== existing.slug) {
      const clash = await this.store.findBySlug(existing.kind, existing.parentId, input.slug);
      if (clash !== undefined) throw new CategorySlugTakenError(input.slug);
    }

    const saved = await this.dataSource.transaction(async (manager) => {
      const row = await this.store.update(id, changesOf(input), manager);

      await this.audit.record(
        {
          actorId,
          action: TAXONOMY_AUDIT_ACTIONS.categoryUpdate,
          entityType: TAXONOMY_ENTITY_TYPES.category,
          entityId: id,
          before: toCategory(existing),
          after: toCategory(row),
        },
        manager,
      );

      return row;
    });

    await this.events.publish({
      entityType: TAXONOMY_ENTITY_TYPES.category,
      entityId: id,
      action: TAXONOMY_AUDIT_ACTIONS.categoryUpdate,
      actorId,
    });

    return toCategory(saved);
  }

  /**
   * Remove a leaf.
   *
   * Deleting cascades `category_attribute_groups` and
   * `category_feature_eligibility` — both are statements *about* the category
   * and mean nothing without it — and is refused outright when the category has
   * children or anything else references it. Disabling is the reversible
   * operation and is what a console should offer first.
   */
  async remove(id: string, actorId: string | null): Promise<void> {
    const existing = await this.store.findById(id);
    if (existing === undefined) throw new CategoryNotFoundError(id);
    if (await this.store.hasChildren(id)) throw new CategoryHasChildrenError(id);

    await this.dataSource.transaction(async (manager) => {
      await this.store.delete(id, manager);
      await this.audit.record(
        {
          actorId,
          action: TAXONOMY_AUDIT_ACTIONS.categoryDelete,
          entityType: TAXONOMY_ENTITY_TYPES.category,
          entityId: id,
          before: toCategory(existing),
          after: null,
        },
        manager,
      );
    });

    await this.events.publish({
      entityType: TAXONOMY_ENTITY_TYPES.category,
      entityId: id,
      action: TAXONOMY_AUDIT_ACTIONS.categoryDelete,
      actorId,
    });
  }

  /** Replace which attribute families apply to this category (`TAX-3`). */
  async setAttributeGroups(
    id: string,
    groupIds: readonly string[],
    actorId: string | null,
  ): Promise<string[]> {
    const existing = await this.store.findById(id);
    if (existing === undefined) throw new CategoryNotFoundError(id);

    const before = await this.store.groupIdsFor(id);

    await this.dataSource.transaction(async (manager) => {
      await this.store.setGroups(id, groupIds, manager);
      await this.audit.record(
        {
          actorId,
          action: TAXONOMY_AUDIT_ACTIONS.categoryGroupsSet,
          entityType: TAXONOMY_ENTITY_TYPES.category,
          entityId: id,
          before: { groupIds: before },
          after: { groupIds: [...groupIds] },
        },
        manager,
      );
    });

    await this.events.publish({
      entityType: TAXONOMY_ENTITY_TYPES.category,
      entityId: id,
      action: TAXONOMY_AUDIT_ACTIONS.categoryGroupsSet,
      actorId,
    });

    return [...groupIds];
  }

  /* ---------------------------------------------------------------- private */

  private async resolveKind(input: CategoryCreate): Promise<CategoryKind> {
    if (input.parentId == null) {
      // `CategoryCreateSchema` refuses a payload with neither, so this is a
      // narrowing rather than a check.
      if (input.kind === undefined) throw new CategoryParentNotFoundError('(none)');
      return input.kind;
    }

    const parent = await this.store.findById(input.parentId);
    if (parent === undefined) throw new CategoryParentNotFoundError(input.parentId);
    return parent.kind;
  }
}

/** Only the fields an update may carry, and only those it actually sent. */
function changesOf(input: CategoryUpdate): Partial<CategoryRow> {
  const changes: Partial<CategoryRow> = {};
  if (input.name !== undefined) changes.name = input.name;
  if (input.slug !== undefined) changes.slug = input.slug;
  if (input.icon !== undefined) changes.icon = input.icon ?? null;
  if (input.imageUrl !== undefined) changes.imageUrl = input.imageUrl ?? null;
  if (input.synonyms !== undefined) changes.synonyms = [...input.synonyms];
  if (input.seo !== undefined) changes.seo = input.seo;
  if (input.status !== undefined) changes.status = input.status as TaxonomyStatus;
  if (input.position !== undefined) changes.position = input.position;
  return changes;
}

export function toCategory(row: CategoryRow): Category {
  return {
    id: row.id,
    kind: row.kind,
    parentId: row.parentId,
    name: row.name,
    slug: row.slug,
    icon: row.icon,
    imageUrl: row.imageUrl,
    synonyms: row.synonyms,
    seo: row.seo,
    status: row.status,
    position: row.position,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
