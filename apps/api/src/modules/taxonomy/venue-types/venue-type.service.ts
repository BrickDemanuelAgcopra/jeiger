/**
 * The venue-type registry — TASK-240 (`TAX-5`, PRD §12 q1347, ADR-179).
 *
 * The administrator writes types; every other module only reads them, through
 * the three questions below, and never learns what a volleyball court is:
 *
 * - `listActive()` / `get(id)`: the types and their field lists;
 * - `openTo(categoryIds)`: which active types a business filed under these
 *   categories may offer — a type names categories, and a business under one of
 *   them or beneath one may offer it (`venueTypeOpenTo`); a type with none is
 *   open to every venue. The paths are walked here, so the business module
 *   never reads `categories`.
 *
 * A type is never deleted: venues and events hold its id, so an administrator
 * retires one by disabling it. A disabled type is offered to nobody new, and
 * what was saved against it is kept and still shown.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  venueTypeOpenTo,
  type VenueType,
  type VenueTypePatch,
  type VenueTypeWrite,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { CategoryStore } from '../categories/category.store.js';
import { TAXONOMY_AUDIT_ACTIONS, TAXONOMY_ENTITY_TYPES } from '../taxonomy.constants.js';
import { TaxonomyEvents } from '../taxonomy.events.js';
import { VenueTypeRow } from './venue-type.entity.js';

export class VenueTypeNotFoundError extends Error {
  constructor(id: string) {
    super(`No venue type ${id}.`);
    this.name = 'VenueTypeNotFoundError';
  }
}

export class VenueTypeConflictError extends Error {
  constructor(
    readonly field: 'key' | 'categoryIds',
    message: string,
  ) {
    super(message);
    this.name = 'VenueTypeConflictError';
  }
}

export function toVenueType(row: VenueTypeRow): VenueType {
  return {
    id: row.id,
    key: row.key,
    kind: row.kind,
    name: row.name,
    description: row.description,
    unitNoun: row.unitNoun,
    bookingModel: row.bookingModel,
    status: row.status,
    position: row.position,
    categoryIds: [...row.categoryIds],
    facilityFields: row.facilityFields,
    eventFields: row.eventFields,
    updatedAt: row.updatedAt.toISOString(),
  };
}

@Injectable()
export class VenueTypeService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly categories: CategoryStore,
    private readonly audit: AuditService,
    private readonly events: TaxonomyEvents,
  ) {}

  /** Every type, disabled ones too, in console order. */
  async listAll(): Promise<VenueType[]> {
    const rows = await this.dataSource
      .getRepository(VenueTypeRow)
      .find({ order: { position: 'ASC', name: 'ASC' } });
    return rows.map(toVenueType);
  }

  async listActive(): Promise<VenueType[]> {
    return (await this.listAll()).filter((type) => type.status === 'active');
  }

  /** Any type by id, disabled included (a saved answer still reads against it). */
  async get(id: string): Promise<VenueType | undefined> {
    const row = await this.dataSource.getRepository(VenueTypeRow).findOne({ where: { id } });
    return row === null ? undefined : toVenueType(row);
  }

  async getMany(ids: readonly string[]): Promise<Map<string, VenueType>> {
    if (ids.length === 0) return new Map();
    const rows = await this.dataSource
      .getRepository(VenueTypeRow)
      .createQueryBuilder('t')
      .where('t.id = ANY(:ids)', { ids: [...new Set(ids)] })
      .getMany();
    return new Map(rows.map((row) => [row.id, toVenueType(row)]));
  }

  /** The active types a business under `categoryIds` may offer. */
  async openTo(categoryIds: readonly string[]): Promise<VenueType[]> {
    const path = new Set<string>();
    for (const id of categoryIds) {
      // A listing has a handful of categories; each walk is one recursive query.
      // oxlint-disable-next-line no-await-in-loop
      for (const node of await this.categories.ancestors(id)) path.add(node.id);
    }
    const pathIds = [...path];
    return (await this.listActive()).filter((type) => venueTypeOpenTo(type, pathIds));
  }

  async create(input: VenueTypeWrite, actorId: string | null): Promise<VenueType> {
    await this.assertCategories(input.categoryIds ?? []);
    const saved = await this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(VenueTypeRow);
      if ((await repository.count({ where: { key: input.key } })) > 0) {
        throw new VenueTypeConflictError('key', `A venue type with the key ${input.key} exists.`);
      }
      const row = await repository.save(
        repository.create({
          key: input.key,
          kind: input.kind,
          name: input.name,
          description: input.description ?? null,
          unitNoun: input.unitNoun,
          bookingModel: input.bookingModel ?? 'exclusive',
          status: input.status ?? 'active',
          position: input.position ?? 0,
          categoryIds: [...(input.categoryIds ?? [])],
          facilityFields: input.facilityFields ?? [],
          eventFields: input.eventFields ?? [],
          updatedBy: actorId,
        }),
      );
      await this.audit.record(
        {
          actorId,
          action: TAXONOMY_AUDIT_ACTIONS.venueTypeCreate,
          entityType: TAXONOMY_ENTITY_TYPES.venueType,
          entityId: row.id,
          before: null,
          after: toVenueType(row),
        },
        manager,
      );
      return row;
    });
    await this.announce(saved.id, TAXONOMY_AUDIT_ACTIONS.venueTypeCreate, actorId);
    return toVenueType(saved);
  }

  async update(id: string, patch: VenueTypePatch, actorId: string | null): Promise<VenueType> {
    if (patch.categoryIds !== undefined) await this.assertCategories(patch.categoryIds);
    const saved = await this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(VenueTypeRow);
      const existing = await repository.findOne({
        where: { id },
        lock: { mode: 'pessimistic_write' },
      });
      if (existing === null) throw new VenueTypeNotFoundError(id);
      if (patch.key !== undefined && patch.key !== existing.key) {
        if ((await repository.count({ where: { key: patch.key } })) > 0) {
          throw new VenueTypeConflictError('key', `A venue type with the key ${patch.key} exists.`);
        }
      }
      const before = toVenueType(existing);
      const row = await repository.save({
        ...existing,
        ...(patch.key === undefined ? {} : { key: patch.key }),
        ...(patch.kind === undefined ? {} : { kind: patch.kind }),
        ...(patch.name === undefined ? {} : { name: patch.name }),
        ...(patch.description === undefined ? {} : { description: patch.description }),
        ...(patch.unitNoun === undefined ? {} : { unitNoun: patch.unitNoun }),
        ...(patch.bookingModel === undefined ? {} : { bookingModel: patch.bookingModel }),
        ...(patch.status === undefined ? {} : { status: patch.status }),
        ...(patch.position === undefined ? {} : { position: patch.position }),
        ...(patch.categoryIds === undefined ? {} : { categoryIds: [...patch.categoryIds] }),
        ...(patch.facilityFields === undefined ? {} : { facilityFields: patch.facilityFields }),
        ...(patch.eventFields === undefined ? {} : { eventFields: patch.eventFields }),
        updatedBy: actorId,
      });
      await this.audit.record(
        {
          actorId,
          action: TAXONOMY_AUDIT_ACTIONS.venueTypeUpdate,
          entityType: TAXONOMY_ENTITY_TYPES.venueType,
          entityId: id,
          before,
          after: toVenueType(row),
        },
        manager,
      );
      return row;
    });
    await this.announce(id, TAXONOMY_AUDIT_ACTIONS.venueTypeUpdate, actorId);
    return toVenueType(saved);
  }

  /** Only business categories can make a business a venue of a type. */
  private async assertCategories(ids: readonly string[]): Promise<void> {
    for (const id of new Set(ids)) {
      // oxlint-disable-next-line no-await-in-loop -- a short, administrator-written list
      const category = await this.categories.findById(id);
      if (category?.kind !== 'business') {
        throw new VenueTypeConflictError('categoryIds', `${id} is not a business category.`);
      }
    }
  }

  private async announce(id: string, action: string, actorId: string | null): Promise<void> {
    await this.events.publish({
      entityType: TAXONOMY_ENTITY_TYPES.venueType,
      entityId: id,
      action,
      actorId,
      detail: {},
    });
  }
}
