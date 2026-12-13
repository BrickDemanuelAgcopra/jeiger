/**
 * Every statement that touches `categories`, `category_attribute_groups` and
 * `category_attributes`.
 *
 * The `LocationStore` arrangement: the SQL lives in one class so the service
 * above it reads as rules and audit, and so the two recursive queries — the
 * ancestor path and the subtree — are written once. Not exported from the
 * module: a module that could reach this would write `categories` from outside
 * this folder.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, IsNull, type EntityManager } from 'typeorm';
import type { AttributeCategoryScope, CategoryKind, TaxonomyStatus } from '@jeiger/contracts';

import { CategoryRow } from '../entities/category.entity.js';
import { CategoryAttributeGroupRow } from '../entities/category-attribute-group.entity.js';
import { MAX_CATEGORY_DEPTH } from '../taxonomy.constants.js';

export interface CategoryListFilter {
  readonly kind?: CategoryKind | undefined;
  readonly status?: TaxonomyStatus | undefined;
  readonly parentId?: string | null | undefined;
}

/** One node of an ancestor path, which is all `evaluateCategoryEligibility` needs. */
export interface CategoryPathNode {
  readonly id: string;
  readonly kind: CategoryKind;
  readonly name: string;
  readonly slug: string;
}

@Injectable()
export class CategoryStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private repository(manager?: EntityManager) {
    return (manager ?? this.dataSource.manager).getRepository(CategoryRow);
  }

  async findById(id: string, manager?: EntityManager): Promise<CategoryRow | undefined> {
    return (await this.repository(manager).findOne({ where: { id } })) ?? undefined;
  }

  /**
   * Every category matching the filter, parents before children.
   *
   * The whole tree in one query rather than a walk per level: a taxonomy is
   * thousands of rows at most, and `buildCategoryTree` in `@jeiger/contracts`
   * nests them — the same function `apps/admin` uses on the same response, so
   * the server and the console cannot disagree about what a child is.
   */
  async list(filter: CategoryListFilter): Promise<CategoryRow[]> {
    const query = this.repository()
      .createQueryBuilder('c')
      .orderBy('c.position', 'ASC')
      .addOrderBy('c.name', 'ASC');

    if (filter.kind !== undefined) query.andWhere('c.kind = :kind', { kind: filter.kind });
    if (filter.status !== undefined)
      query.andWhere('c.status = :status', { status: filter.status });
    if (filter.parentId === null) query.andWhere('c.parent_id IS NULL');
    else if (filter.parentId !== undefined) {
      query.andWhere('c.parent_id = :parentId', { parentId: filter.parentId });
    }

    return query.getMany();
  }

  /**
   * The sibling that already holds this slug, if there is one.
   *
   * `IsNull()` rather than `null` for a root: TypeORM refuses a bare `null` in
   * a `where` — it cannot tell "match SQL NULL" from "this value was undefined
   * by mistake" — and the integration suite is what caught it, because the unit
   * fakes matched on `===` and were happy either way.
   */
  async findBySlug(
    kind: CategoryKind,
    parentId: string | null,
    slug: string,
  ): Promise<CategoryRow | undefined> {
    const where = { kind, slug, parentId: parentId === null ? IsNull() : parentId };
    return (await this.repository().findOne({ where })) ?? undefined;
  }

  /**
   * The category and every ancestor, **broadest first**.
   *
   * The order `evaluateCategoryEligibility` documents, so its "most specific
   * node wins" loop can walk backwards. `WITH RECURSIVE` bounded by
   * `MAX_CATEGORY_DEPTH` — the trigger makes a cycle impossible, and the bound
   * is what stops a chain corrupted by something that bypassed the trigger from
   * spinning here.
   */
  async ancestors(id: string): Promise<CategoryPathNode[]> {
    const rows = await this.dataSource.query<
      { id: string; kind: CategoryKind; name: string; slug: string; depth: number }[]
    >(
      `WITH RECURSIVE chain AS (
         SELECT id, kind, name, slug, parent_id, 0 AS depth
           FROM categories WHERE id = $1
         UNION ALL
         SELECT c.id, c.kind, c.name, c.slug, c.parent_id, chain.depth + 1
           FROM categories c JOIN chain ON c.id = chain.parent_id
          WHERE chain.depth < $2
       )
       SELECT id, kind, name, slug, depth FROM chain ORDER BY depth DESC`,
      [id, MAX_CATEGORY_DEPTH],
    );

    return rows.map((row) => ({ id: row.id, kind: row.kind, name: row.name, slug: row.slug }));
  }

  /**
   * Whether this category has any children at all.
   *
   * Asked before a delete: `ON DELETE RESTRICT` would refuse anyway, but a
   * foreign-key violation reaches the console as a 500 and this reaches it as a
   * sentence naming the problem.
   */
  async hasChildren(id: string, manager?: EntityManager): Promise<boolean> {
    return (await this.repository(manager).count({ where: { parentId: id } })) > 0;
  }

  async insert(row: Partial<CategoryRow>, manager: EntityManager): Promise<CategoryRow> {
    const repository = this.repository(manager);
    return repository.save(repository.create(row));
  }

  async update(
    id: string,
    changes: Partial<CategoryRow>,
    manager: EntityManager,
  ): Promise<CategoryRow> {
    const repository = this.repository(manager);
    await repository.update({ id }, changes);
    const updated = await repository.findOne({ where: { id } });
    if (updated === null) throw new Error(`category ${id} vanished mid-transaction`);
    return updated;
  }

  async delete(id: string, manager: EntityManager): Promise<void> {
    await this.repository(manager).delete({ id });
  }

  /* ------------------------------------------- the attribute-group edge */

  async groupIdsFor(categoryId: string): Promise<string[]> {
    const rows = await this.dataSource.getRepository(CategoryAttributeGroupRow).find({
      where: { categoryId },
      order: { position: 'ASC' },
    });
    return rows.map((row) => row.groupId);
  }

  /**
   * What `scopeAttributeTree` needs to narrow the attribute tree to one
   * category (TASK-291): the category and its ancestors, the families linked
   * to any of them, and every `category_attributes` row of an attribute in
   * those families. Three reads; an unknown category is an empty path, so
   * nothing applies — what `groupIdsFor` answered for one.
   */
  async attributeScope(categoryId: string): Promise<AttributeCategoryScope> {
    const categoryPath = (await this.ancestors(categoryId)).map((node) => node.id);
    if (categoryPath.length === 0) return { categoryPath, groupIds: [], attributeLinks: [] };

    const groups = await this.dataSource.query<{ group_id: string }[]>(
      `SELECT group_id
         FROM category_attribute_groups
        WHERE category_id = ANY($1::uuid[])
        GROUP BY group_id
        ORDER BY min(position), group_id`,
      [categoryPath],
    );
    const groupIds = groups.map((row) => row.group_id);
    if (groupIds.length === 0) return { categoryPath, groupIds, attributeLinks: [] };

    const links = await this.dataSource.query<{ attribute_id: string; category_id: string }[]>(
      `SELECT ca.attribute_id, ca.category_id
         FROM category_attributes ca
         JOIN attributes a ON a.id = ca.attribute_id
        WHERE a.group_id = ANY($1::uuid[])`,
      [groupIds],
    );

    return {
      categoryPath,
      groupIds,
      attributeLinks: links.map((row) => ({
        attributeId: row.attribute_id,
        categoryId: row.category_id,
      })),
    };
  }

  /**
   * Replace a category's attribute groups wholesale.
   *
   * A set rather than an add/remove pair, because the console edits a list of
   * checkboxes and sending the result is one request instead of a diff the
   * client has to compute — and because a diff computed by two clients at once
   * produces a state neither of them chose.
   */
  async setGroups(
    categoryId: string,
    groupIds: readonly string[],
    manager: EntityManager,
  ): Promise<void> {
    const repository = manager.getRepository(CategoryAttributeGroupRow);
    await repository.delete({ categoryId });
    if (groupIds.length === 0) return;

    await repository.insert(
      groupIds.map((groupId, position) => ({ categoryId, groupId, position })),
    );
  }
}
