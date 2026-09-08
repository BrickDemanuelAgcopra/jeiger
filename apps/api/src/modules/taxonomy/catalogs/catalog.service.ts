/**
 * The nine content catalogs (feature map §35, PDD §4 `taxonomy`).
 *
 * One service over one table, because the nine lists are one shape: an ordered
 * set of localised labels an administrator curates and a client renders.
 *
 * **They ship empty and that is the product decision, not an omission.** No
 * design document enumerates a prompt, an interest, a quality or a report
 * reason. Seeding "What's your ideal Sunday?" would be writing product copy and
 * shipping it as behaviour — the posture `notification_templates` takes, where
 * the keys are catalogued and the copy is written through the admin console.
 *
 * **A locale falls back once.** `items(catalog, locale)` returns the requested
 * locale's rows, and the platform default's rows for any key the requested
 * locale has no row for. One level, not a BCP-47 walk: `pt-BR → pt → default`
 * is a lookup nobody asked for, and the fallback that matters is "this
 * catalogue has not been translated yet".
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In } from 'typeorm';
import type {
  CatalogItem,
  CatalogItemCreate,
  CatalogItemUpdate,
  ContentCatalog,
  TaxonomyStatus,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { AuditService } from '../../config/audit.service.js';
import { CatalogItemRow } from '../entities/catalog-item.entity.js';
import { TAXONOMY_AUDIT_ACTIONS, TAXONOMY_ENTITY_TYPES } from '../taxonomy.constants.js';
import { TaxonomyEvents } from '../taxonomy.events.js';

export class CatalogItemNotFoundError extends Error {
  constructor(id: string) {
    super(`No catalog item ${id}.`);
    this.name = 'CatalogItemNotFoundError';
  }
}

export class CatalogItemKeyTakenError extends Error {
  constructor(catalog: string, key: string, locale: string) {
    super(`${catalog} already has "${key}" in ${locale}.`);
    this.name = 'CatalogItemKeyTakenError';
  }
}

@Injectable()
export class CatalogService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly config: ConfigStore,
    private readonly audit: AuditService,
    private readonly events: TaxonomyEvents,
  ) {}

  /**
   * One catalogue in one locale, active items only, in order.
   *
   * What P18's profile form and P71's snooze picker read. `locale` defaults to
   * `notification.default_locale`, which is already the platform's answer to
   * "what language do we write in by default" — a second key for the same
   * question is a second answer waiting to disagree.
   */
  async items(catalog: ContentCatalog, locale?: string): Promise<CatalogItem[]> {
    const fallback = await this.config.get('notification.default_locale');
    const wanted = locale ?? fallback;

    const rows = await this.dataSource.getRepository(CatalogItemRow).find({
      where: { catalog, locale: In([...new Set([wanted, fallback])]), status: 'active' },
      order: { position: 'ASC', label: 'ASC' },
    });

    // One level of fallback: a key the requested locale has no row for takes
    // the default locale's row, and a key it does have wins.
    const byKey = new Map<string, CatalogItemRow>();
    for (const row of rows) {
      const existing = byKey.get(row.key);
      if (existing === undefined || (existing.locale !== wanted && row.locale === wanted)) {
        byKey.set(row.key, row);
      }
    }

    return [...byKey.values()]
      .toSorted(
        (left, right) => left.position - right.position || left.label.localeCompare(right.label),
      )
      .map((row) => toItem(row));
  }

  /** Every row of a catalogue in every locale and every state — the console's list. */
  async list(catalog?: ContentCatalog, status?: TaxonomyStatus): Promise<CatalogItem[]> {
    const rows = await this.dataSource.getRepository(CatalogItemRow).find({
      where: {
        ...(catalog === undefined ? {} : { catalog }),
        ...(status === undefined ? {} : { status }),
      },
      order: { catalog: 'ASC', position: 'ASC', key: 'ASC', locale: 'ASC' },
    });
    return rows.map((row) => toItem(row));
  }

  async create(input: CatalogItemCreate, actorId: string | null): Promise<CatalogItem> {
    const clash = await this.dataSource.getRepository(CatalogItemRow).findOne({
      where: { catalog: input.catalog, key: input.key, locale: input.locale },
    });
    if (clash !== null) throw new CatalogItemKeyTakenError(input.catalog, input.key, input.locale);

    const saved = await this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(CatalogItemRow);
      const row = await repository.save(
        repository.create({
          catalog: input.catalog,
          key: input.key,
          locale: input.locale,
          label: input.label,
          description: input.description ?? null,
          position: input.position ?? 0,
          status: input.status ?? 'active',
          metadata: input.metadata ?? {},
          updatedBy: actorId,
        }),
      );

      await this.audit.record(
        {
          actorId,
          action: TAXONOMY_AUDIT_ACTIONS.catalogItemCreate,
          entityType: TAXONOMY_ENTITY_TYPES.catalogItem,
          entityId: row.id,
          before: null,
          after: toItem(row),
        },
        manager,
      );

      return row;
    });

    await this.announce(saved, TAXONOMY_AUDIT_ACTIONS.catalogItemCreate, actorId);
    return toItem(saved);
  }

  async update(id: string, input: CatalogItemUpdate, actorId: string | null): Promise<CatalogItem> {
    const existing = await this.require(id);

    const saved = await this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(CatalogItemRow);

      // `save` on the loaded entity rather than `update` with a change set:
      // `metadata` is a `Record<string, unknown>` and TypeORM's
      // `QueryDeepPartialEntity` cannot express one — the same reason
      // `AuditService.record` saves an entity instead of inserting a partial.
      const row = await repository.findOne({ where: { id } });
      if (row === null) throw new CatalogItemNotFoundError(id);

      row.updatedBy = actorId;
      if (input.label !== undefined) row.label = input.label;
      if (input.description !== undefined) row.description = input.description ?? null;
      if (input.position !== undefined) row.position = input.position;
      if (input.status !== undefined) row.status = input.status;
      if (input.metadata !== undefined) row.metadata = input.metadata;

      await repository.save(row);

      await this.audit.record(
        {
          actorId,
          action: TAXONOMY_AUDIT_ACTIONS.catalogItemUpdate,
          entityType: TAXONOMY_ENTITY_TYPES.catalogItem,
          entityId: id,
          before: toItem(existing),
          after: toItem(row),
        },
        manager,
      );

      return row;
    });

    await this.announce(saved, TAXONOMY_AUDIT_ACTIONS.catalogItemUpdate, actorId);
    return toItem(saved);
  }

  /**
   * Remove an item outright.
   *
   * `disabled` is the operation a console should offer first and this is the
   * one it should not: a profile that stored `interests: ['hiking']` renders
   * nothing once the row is gone, whereas a disabled row still explains itself.
   * Kept because a catalogue full of typos from a first import needs a way out.
   */
  async remove(id: string, actorId: string | null): Promise<void> {
    const existing = await this.require(id);

    await this.dataSource.transaction(async (manager) => {
      await manager.getRepository(CatalogItemRow).delete({ id });
      await this.audit.record(
        {
          actorId,
          action: TAXONOMY_AUDIT_ACTIONS.catalogItemDelete,
          entityType: TAXONOMY_ENTITY_TYPES.catalogItem,
          entityId: id,
          before: toItem(existing),
          after: null,
        },
        manager,
      );
    });

    await this.announce(existing, TAXONOMY_AUDIT_ACTIONS.catalogItemDelete, actorId);
  }

  /* ---------------------------------------------------------------- private */

  private async require(id: string): Promise<CatalogItemRow> {
    const row = await this.dataSource.getRepository(CatalogItemRow).findOne({ where: { id } });
    if (row === null) throw new CatalogItemNotFoundError(id);
    return row;
  }

  private async announce(
    row: CatalogItemRow,
    action: string,
    actorId: string | null,
  ): Promise<void> {
    await this.events.publish({
      entityType: TAXONOMY_ENTITY_TYPES.catalogItem,
      entityId: row.id,
      action,
      actorId,
      detail: { catalog: row.catalog, key: row.key, locale: row.locale },
    });
  }
}

function toItem(row: CatalogItemRow): CatalogItem {
  return {
    id: row.id,
    catalog: row.catalog,
    key: row.key,
    locale: row.locale,
    label: row.label,
    description: row.description,
    position: row.position,
    status: row.status,
    metadata: row.metadata,
    updatedBy: row.updatedBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
