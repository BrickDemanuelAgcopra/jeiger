/**
 * `attribute_groups → attributes → attribute_options` (`TAX-3`).
 *
 * Three levels, one service, because they are one thing: nobody edits an option
 * without an attribute or an attribute without a group, and three services
 * would repeat the same audit-inside-the-transaction shape three times.
 *
 * **The tree is served whole.** `GET /taxonomy/attributes` returns every group
 * with its attributes and their options in three queries, not `1 + n + n·m`.
 * There are a few hundred rows in total — eleven families of a handful of
 * attributes each — and P21's indexer and the filter panel both want all of
 * them, so paging would be a cost with no payer.
 *
 * **Deletes cascade and are meant to.** An option without its attribute and an
 * attribute without its group are not things; `ON DELETE CASCADE` says so, and
 * the console should offer `disabled` first, which leaves every stored answer
 * intact.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In } from 'typeorm';
import {
  filterKindSuits,
  scopeAttributeTree,
  type Attribute,
  type AttributeCategoryScope,
  type AttributeGroup,
  type AttributeGroupWithAttributes,
  type AttributeGroupWrite,
  type AttributeOption,
  type AttributeOptionWrite,
  type AttributeUpdate,
  type AttributeWithOptions,
  type AttributeWrite,
  type TaxonomyStatus,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { AttributeGroupRow } from '../entities/attribute-group.entity.js';
import { AttributeOptionRow } from '../entities/attribute-option.entity.js';
import { AttributeRow } from '../entities/attribute.entity.js';
import { TAXONOMY_AUDIT_ACTIONS, TAXONOMY_ENTITY_TYPES } from '../taxonomy.constants.js';
import { TaxonomyEvents } from '../taxonomy.events.js';

export class AttributeGroupNotFoundError extends Error {
  constructor(id: string) {
    super(`No attribute group ${id}.`);
    this.name = 'AttributeGroupNotFoundError';
  }
}

export class AttributeNotFoundError extends Error {
  constructor(id: string) {
    super(`No attribute ${id}.`);
    this.name = 'AttributeNotFoundError';
  }
}

export class AttributeOptionNotFoundError extends Error {
  constructor(id: string) {
    super(`No attribute option ${id}.`);
    this.name = 'AttributeOptionNotFoundError';
  }
}

export class AttributeKeyTakenError extends Error {
  constructor(key: string) {
    super(`The key "${key}" is already in use.`);
    this.name = 'AttributeKeyTakenError';
  }
}

/**
 * A patch that leaves the attribute with a filter it cannot execute.
 *
 * `AttributeUpdateSchema` catches the case where the payload states both halves;
 * this catches the one where it states a mapping and relies on the stored type,
 * which is the only place both are known.
 */
export class AttributeFilterMismatchError extends Error {
  constructor(type: string, kind: string) {
    super(`A ${kind} filter does not suit a ${type} attribute.`);
    this.name = 'AttributeFilterMismatchError';
  }
}

@Injectable()
export class AttributeService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly audit: AuditService,
    private readonly events: TaxonomyEvents,
  ) {}

  /**
   * Every group with its attributes and options.
   *
   * `groupIds` narrows to those families. `scope` narrows to one category —
   * what P19's listing form and P21's filter panel both ask for: its families,
   * and inside them only the attributes `scopeAttributeTree` says the category
   * is asked about (TASK-291). With a `scope`, its `groupIds` are the families.
   */
  async tree(
    options: {
      groupIds?: readonly string[];
      scope?: AttributeCategoryScope;
      status?: TaxonomyStatus;
    } = {},
  ): Promise<AttributeGroupWithAttributes[]> {
    const groupIds = options.scope?.groupIds ?? options.groupIds;
    const tree = await this.wholeTree(groupIds, options.status);
    return options.scope === undefined ? tree : scopeAttributeTree(tree, options.scope);
  }

  private async wholeTree(
    groupIds: readonly string[] | undefined,
    status: TaxonomyStatus | undefined,
  ): Promise<AttributeGroupWithAttributes[]> {
    const options = { groupIds, status };
    const groups = await this.dataSource.getRepository(AttributeGroupRow).find({
      where: {
        ...(options.groupIds === undefined ? {} : { id: In([...options.groupIds]) }),
        ...(options.status === undefined ? {} : { status: options.status }),
      },
      order: { position: 'ASC', label: 'ASC' },
    });
    if (groups.length === 0) return [];

    const attributes = await this.dataSource.getRepository(AttributeRow).find({
      where: {
        groupId: In(groups.map((group) => group.id)),
        ...(options.status === undefined ? {} : { status: options.status }),
      },
      order: { position: 'ASC', label: 'ASC' },
    });

    const optionRows =
      attributes.length === 0
        ? []
        : await this.dataSource.getRepository(AttributeOptionRow).find({
            where: {
              attributeId: In(attributes.map((attribute) => attribute.id)),
              ...(options.status === undefined ? {} : { status: options.status }),
            },
            order: { position: 'ASC', label: 'ASC' },
          });

    const optionsOf = (attributeId: string): AttributeOption[] =>
      optionRows.filter((option) => option.attributeId === attributeId).map((row) => toOption(row));

    const withOptions = (row: AttributeRow): AttributeWithOptions =>
      Object.assign(toAttribute(row), { options: optionsOf(row.id) });

    return groups.map((group) =>
      Object.assign(toGroup(group), {
        attributes: attributes
          .filter((attribute) => attribute.groupId === group.id)
          .map((attribute) => withOptions(attribute)),
      }),
    );
  }

  /* --------------------------------------------------------------- groups */

  async createGroup(input: AttributeGroupWrite, actorId: string | null): Promise<AttributeGroup> {
    await this.refuseDuplicateGroupKey(input.key);

    const saved = await this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(AttributeGroupRow);
      const row = await repository.save(
        repository.create({
          key: input.key,
          label: input.label,
          description: input.description ?? null,
          position: input.position ?? 0,
          status: input.status ?? 'active',
        }),
      );

      await this.audit.record(
        {
          actorId,
          action: TAXONOMY_AUDIT_ACTIONS.attributeGroupCreate,
          entityType: TAXONOMY_ENTITY_TYPES.attributeGroup,
          entityId: row.id,
          before: null,
          after: toGroup(row),
        },
        manager,
      );

      return row;
    });

    await this.events.publish({
      entityType: TAXONOMY_ENTITY_TYPES.attributeGroup,
      entityId: saved.id,
      action: TAXONOMY_AUDIT_ACTIONS.attributeGroupCreate,
      actorId,
    });

    return toGroup(saved);
  }

  async updateGroup(
    id: string,
    input: Partial<AttributeGroupWrite>,
    actorId: string | null,
  ): Promise<AttributeGroup> {
    const existing = await this.requireGroup(id);
    if (input.key !== undefined && input.key !== existing.key) {
      await this.refuseDuplicateGroupKey(input.key);
    }

    const saved = await this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(AttributeGroupRow);
      const changes: Partial<AttributeGroupRow> = {};
      if (input.key !== undefined) changes.key = input.key;
      if (input.label !== undefined) changes.label = input.label;
      if (input.description !== undefined) changes.description = input.description ?? null;
      if (input.position !== undefined) changes.position = input.position;
      if (input.status !== undefined) changes.status = input.status;

      await repository.update({ id }, changes);
      const row = await repository.findOne({ where: { id } });
      if (row === null) throw new AttributeGroupNotFoundError(id);

      await this.audit.record(
        {
          actorId,
          action: TAXONOMY_AUDIT_ACTIONS.attributeGroupUpdate,
          entityType: TAXONOMY_ENTITY_TYPES.attributeGroup,
          entityId: id,
          before: toGroup(existing),
          after: toGroup(row),
        },
        manager,
      );

      return row;
    });

    await this.events.publish({
      entityType: TAXONOMY_ENTITY_TYPES.attributeGroup,
      entityId: id,
      action: TAXONOMY_AUDIT_ACTIONS.attributeGroupUpdate,
      actorId,
    });

    return toGroup(saved);
  }

  async removeGroup(id: string, actorId: string | null): Promise<void> {
    const existing = await this.requireGroup(id);

    await this.dataSource.transaction(async (manager) => {
      // Cascades to its attributes and their options — see the file header.
      await manager.getRepository(AttributeGroupRow).delete({ id });
      await this.audit.record(
        {
          actorId,
          action: TAXONOMY_AUDIT_ACTIONS.attributeGroupDelete,
          entityType: TAXONOMY_ENTITY_TYPES.attributeGroup,
          entityId: id,
          before: toGroup(existing),
          after: null,
        },
        manager,
      );
    });

    await this.events.publish({
      entityType: TAXONOMY_ENTITY_TYPES.attributeGroup,
      entityId: id,
      action: TAXONOMY_AUDIT_ACTIONS.attributeGroupDelete,
      actorId,
    });
  }

  /* ----------------------------------------------------------- attributes */

  async createAttribute(input: AttributeWrite, actorId: string | null): Promise<Attribute> {
    await this.requireGroup(input.groupId);
    await this.refuseDuplicateAttributeKey(input.key);

    const saved = await this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(AttributeRow);
      const row = await repository.save(
        repository.create({
          groupId: input.groupId,
          key: input.key,
          label: input.label,
          type: input.type,
          filterMapping: input.filterMapping ?? null,
          position: input.position ?? 0,
          status: input.status ?? 'active',
        }),
      );

      await this.audit.record(
        {
          actorId,
          action: TAXONOMY_AUDIT_ACTIONS.attributeCreate,
          entityType: TAXONOMY_ENTITY_TYPES.attribute,
          entityId: row.id,
          before: null,
          after: toAttribute(row),
        },
        manager,
      );

      return row;
    });

    await this.events.publish({
      entityType: TAXONOMY_ENTITY_TYPES.attribute,
      entityId: saved.id,
      action: TAXONOMY_AUDIT_ACTIONS.attributeCreate,
      actorId,
    });

    return toAttribute(saved);
  }

  async updateAttribute(
    id: string,
    input: AttributeUpdate,
    actorId: string | null,
  ): Promise<Attribute> {
    const existing = await this.requireAttribute(id);
    if (input.key !== undefined && input.key !== existing.key) {
      await this.refuseDuplicateAttributeKey(input.key);
    }
    if (input.groupId !== undefined) await this.requireGroup(input.groupId);

    // The half of the cross-field rule the schema cannot see: a patch that
    // changes only the mapping is checked against the *stored* type.
    const mergedType = input.type ?? existing.type;
    const mergedMapping =
      input.filterMapping === undefined ? existing.filterMapping : input.filterMapping;
    if (mergedMapping != null && !filterKindSuits(mergedType, mergedMapping.kind)) {
      throw new AttributeFilterMismatchError(mergedType, mergedMapping.kind);
    }

    const saved = await this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(AttributeRow);
      const changes: Partial<AttributeRow> = {};
      if (input.groupId !== undefined) changes.groupId = input.groupId;
      if (input.key !== undefined) changes.key = input.key;
      if (input.label !== undefined) changes.label = input.label;
      if (input.type !== undefined) changes.type = input.type;
      if (input.filterMapping !== undefined) changes.filterMapping = input.filterMapping ?? null;
      if (input.position !== undefined) changes.position = input.position;
      if (input.status !== undefined) changes.status = input.status;

      await repository.update({ id }, changes);
      const row = await repository.findOne({ where: { id } });
      if (row === null) throw new AttributeNotFoundError(id);

      await this.audit.record(
        {
          actorId,
          action: TAXONOMY_AUDIT_ACTIONS.attributeUpdate,
          entityType: TAXONOMY_ENTITY_TYPES.attribute,
          entityId: id,
          before: toAttribute(existing),
          after: toAttribute(row),
        },
        manager,
      );

      return row;
    });

    await this.events.publish({
      entityType: TAXONOMY_ENTITY_TYPES.attribute,
      entityId: id,
      action: TAXONOMY_AUDIT_ACTIONS.attributeUpdate,
      actorId,
    });

    return toAttribute(saved);
  }

  async removeAttribute(id: string, actorId: string | null): Promise<void> {
    const existing = await this.requireAttribute(id);

    await this.dataSource.transaction(async (manager) => {
      await manager.getRepository(AttributeRow).delete({ id });
      await this.audit.record(
        {
          actorId,
          action: TAXONOMY_AUDIT_ACTIONS.attributeDelete,
          entityType: TAXONOMY_ENTITY_TYPES.attribute,
          entityId: id,
          before: toAttribute(existing),
          after: null,
        },
        manager,
      );
    });

    await this.events.publish({
      entityType: TAXONOMY_ENTITY_TYPES.attribute,
      entityId: id,
      action: TAXONOMY_AUDIT_ACTIONS.attributeDelete,
      actorId,
    });
  }

  /* -------------------------------------------------------------- options */

  async createOption(
    attributeId: string,
    input: AttributeOptionWrite,
    actorId: string | null,
  ): Promise<AttributeOption> {
    await this.requireAttribute(attributeId);

    const clash = await this.dataSource
      .getRepository(AttributeOptionRow)
      .findOne({ where: { attributeId, key: input.key } });
    if (clash !== null) throw new AttributeKeyTakenError(input.key);

    const saved = await this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(AttributeOptionRow);
      const row = await repository.save(
        repository.create({
          attributeId,
          key: input.key,
          label: input.label,
          position: input.position ?? 0,
          status: input.status ?? 'active',
        }),
      );

      await this.audit.record(
        {
          actorId,
          action: TAXONOMY_AUDIT_ACTIONS.attributeOptionCreate,
          entityType: TAXONOMY_ENTITY_TYPES.attributeOption,
          entityId: row.id,
          before: null,
          after: toOption(row),
        },
        manager,
      );

      return row;
    });

    await this.events.publish({
      entityType: TAXONOMY_ENTITY_TYPES.attributeOption,
      entityId: saved.id,
      action: TAXONOMY_AUDIT_ACTIONS.attributeOptionCreate,
      actorId,
    });

    return toOption(saved);
  }

  async updateOption(
    id: string,
    input: Partial<AttributeOptionWrite>,
    actorId: string | null,
  ): Promise<AttributeOption> {
    const existing = await this.requireOption(id);

    if (input.key !== undefined && input.key !== existing.key) {
      const clash = await this.dataSource
        .getRepository(AttributeOptionRow)
        .findOne({ where: { attributeId: existing.attributeId, key: input.key } });
      if (clash !== null) throw new AttributeKeyTakenError(input.key);
    }

    const saved = await this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(AttributeOptionRow);
      const changes: Partial<AttributeOptionRow> = {};
      if (input.key !== undefined) changes.key = input.key;
      if (input.label !== undefined) changes.label = input.label;
      if (input.position !== undefined) changes.position = input.position;
      if (input.status !== undefined) changes.status = input.status;

      await repository.update({ id }, changes);
      const row = await repository.findOne({ where: { id } });
      if (row === null) throw new AttributeOptionNotFoundError(id);

      await this.audit.record(
        {
          actorId,
          action: TAXONOMY_AUDIT_ACTIONS.attributeOptionUpdate,
          entityType: TAXONOMY_ENTITY_TYPES.attributeOption,
          entityId: id,
          before: toOption(existing),
          after: toOption(row),
        },
        manager,
      );

      return row;
    });

    await this.events.publish({
      entityType: TAXONOMY_ENTITY_TYPES.attributeOption,
      entityId: id,
      action: TAXONOMY_AUDIT_ACTIONS.attributeOptionUpdate,
      actorId,
    });

    return toOption(saved);
  }

  async removeOption(id: string, actorId: string | null): Promise<void> {
    const existing = await this.requireOption(id);

    await this.dataSource.transaction(async (manager) => {
      await manager.getRepository(AttributeOptionRow).delete({ id });
      await this.audit.record(
        {
          actorId,
          action: TAXONOMY_AUDIT_ACTIONS.attributeOptionDelete,
          entityType: TAXONOMY_ENTITY_TYPES.attributeOption,
          entityId: id,
          before: toOption(existing),
          after: null,
        },
        manager,
      );
    });

    await this.events.publish({
      entityType: TAXONOMY_ENTITY_TYPES.attributeOption,
      entityId: id,
      action: TAXONOMY_AUDIT_ACTIONS.attributeOptionDelete,
      actorId,
    });
  }

  /* ---------------------------------------------------------------- private */

  private async requireGroup(id: string): Promise<AttributeGroupRow> {
    const row = await this.dataSource.getRepository(AttributeGroupRow).findOne({ where: { id } });
    if (row === null) throw new AttributeGroupNotFoundError(id);
    return row;
  }

  private async requireAttribute(id: string): Promise<AttributeRow> {
    const row = await this.dataSource.getRepository(AttributeRow).findOne({ where: { id } });
    if (row === null) throw new AttributeNotFoundError(id);
    return row;
  }

  private async requireOption(id: string): Promise<AttributeOptionRow> {
    const row = await this.dataSource.getRepository(AttributeOptionRow).findOne({ where: { id } });
    if (row === null) throw new AttributeOptionNotFoundError(id);
    return row;
  }

  private async refuseDuplicateGroupKey(key: string): Promise<void> {
    const clash = await this.dataSource
      .getRepository(AttributeGroupRow)
      .findOne({ where: { key } });
    if (clash !== null) throw new AttributeKeyTakenError(key);
  }

  private async refuseDuplicateAttributeKey(key: string): Promise<void> {
    const clash = await this.dataSource.getRepository(AttributeRow).findOne({ where: { key } });
    if (clash !== null) throw new AttributeKeyTakenError(key);
  }
}

function toGroup(row: AttributeGroupRow): AttributeGroup {
  return {
    id: row.id,
    key: row.key,
    label: row.label,
    description: row.description,
    position: row.position,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toAttribute(row: AttributeRow): Attribute {
  return {
    id: row.id,
    groupId: row.groupId,
    key: row.key,
    label: row.label,
    type: row.type,
    filterMapping: row.filterMapping,
    position: row.position,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toOption(row: AttributeOptionRow): AttributeOption {
  return {
    id: row.id,
    attributeId: row.attributeId,
    key: row.key,
    label: row.label,
    position: row.position,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
