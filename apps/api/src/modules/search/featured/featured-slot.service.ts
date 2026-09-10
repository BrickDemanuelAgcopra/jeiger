/**
 * `SRCH-5`'s editorial sponsored slots — the write side and the query-time read.
 *
 * Feature map §5 splits the sponsored row three ways: the consumer *sees* one,
 * the business *buys* one, and the Super Admin runs "ad-ranking engine,
 * **editorial featured results**". This is the third. P79's `ads` module is the
 * second, and it will produce slots of the same shape from an auction rather
 * than from a person — which is why `SearchResultCard.sponsored` is a plain
 * boolean. `SRCH-5` requires "clear labeling", and a label distinguishing
 * "bought" from "chosen by us" would be an admission the reader does not need.
 *
 * ## The matching rule is not here
 *
 * `featuredSlotMatches` and `rankFeaturedSlots` live in `@jeiger/contracts`,
 * because the admin console has to preview which slots a query would pin and
 * the API has to actually pin them — and a rule implemented in one of them
 * drifts from the other. This service reads rows and hands them over.
 *
 * ## Every mutation is audited inside its own transaction
 *
 * CLAUDE.md's rule, and it binds here for the reason it binds on config: a
 * pinned result is a commercial-looking decision, and "who pinned this, when,
 * and what did it say before" has to be answerable from `admin_audit` alone.
 *
 * ## Reads are not cached, and that is deliberate
 *
 * A search reads every live slot for its entity type — a handful of rows behind
 * a covering index — and then filters them in code. Caching them in Redis would
 * add an invalidation path for a table that changes a few times a month, and
 * the failure mode of a stale cache here is a paid-looking placement that keeps
 * appearing after somebody removed it. `search.featured_slots_max` bounds how
 * many can reach a page in any case.
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, IsNull, LessThanOrEqual, MoreThan, Or } from 'typeorm';
import {
  normaliseSearchText,
  type SearchEntityType,
  type SearchFeaturedSlot,
  type SearchFeaturedSlotWrite,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { SEARCH_AUDIT_ACTIONS, SEARCH_ENTITY_TYPES_AUDIT } from '../search.constants.js';
import { SearchFeaturedSlotRow } from '../entities/search-featured-slot.entity.js';

/** A refusal the caller can fix — a 404 or a 400 by the time it reaches HTTP. */
export class FeaturedSlotRejectedError extends Error {
  constructor(
    readonly reason: 'not_found',
    message: string,
  ) {
    super(message);
    this.name = 'FeaturedSlotRejectedError';
  }
}

@Injectable()
export class FeaturedSlotService {
  private readonly logger = new Logger(FeaturedSlotService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly audit: AuditService,
  ) {}

  /**
   * Every slot for one entity type whose window covers `at`.
   *
   * The window is filtered in SQL and the three *scope* dimensions are not,
   * because the scope rule is `featuredSlotMatches`' asymmetry — null matches
   * anything, set must match — and expressing that as three OR-ed nullable
   * comparisons in SQL would be the rule written a second time, in a second
   * language, where nothing checks it against the first.
   */
  async liveSlots(entityType: SearchEntityType, at: Date): Promise<SearchFeaturedSlot[]> {
    const rows = await this.dataSource.getRepository(SearchFeaturedSlotRow).find({
      where: {
        entityType,
        startsAt: Or(IsNull(), LessThanOrEqual(at)),
        endsAt: Or(IsNull(), MoreThan(at)),
      },
      order: { position: 'ASC', id: 'ASC' },
    });
    return rows.map((row) => toSlot(row));
  }

  /** Every slot, for the §40 console. Newest first. */
  async list(entityType?: SearchEntityType): Promise<SearchFeaturedSlot[]> {
    const rows = await this.dataSource.getRepository(SearchFeaturedSlotRow).find({
      ...(entityType === undefined ? {} : { where: { entityType } }),
      order: { createdAt: 'DESC' },
    });
    return rows.map((row) => toSlot(row));
  }

  async create(
    input: SearchFeaturedSlotWrite,
    actorId: string | null,
  ): Promise<SearchFeaturedSlot> {
    const saved = await this.dataSource.transaction(async (manager) => {
      const row = manager.create(SearchFeaturedSlotRow, {
        entityType: input.entityType,
        entityId: input.entityId,
        // Normalised on write, so the query-time comparison is equality — and
        // so the database CHECK that asserts it cannot be tripped by a caller.
        query: input.query == null ? null : normaliseSearchText(input.query),
        categoryId: input.categoryId ?? null,
        locationId: input.locationId ?? null,
        position: input.position ?? 0,
        startsAt: input.startsAt == null ? null : new Date(input.startsAt),
        endsAt: input.endsAt == null ? null : new Date(input.endsAt),
        note: input.note,
      });
      const stored = await manager.save(SearchFeaturedSlotRow, row);

      await this.audit.record(
        {
          actorId,
          action: SEARCH_AUDIT_ACTIONS.slotCreate,
          entityType: SEARCH_ENTITY_TYPES_AUDIT.slot,
          entityId: stored.id,
          before: null,
          after: toSlot(stored),
        },
        manager,
      );
      return stored;
    });

    this.logger.log(`Pinned ${saved.entityType} ${saved.entityId} as slot ${saved.id}`);
    return toSlot(saved);
  }

  async update(
    id: string,
    input: SearchFeaturedSlotWrite,
    actorId: string | null,
  ): Promise<SearchFeaturedSlot> {
    return this.dataSource.transaction(async (manager) => {
      const row = await manager.findOne(SearchFeaturedSlotRow, { where: { id } });
      if (row === null) throw new FeaturedSlotRejectedError('not_found', `No slot ${id}.`);

      const before = toSlot(row);

      row.entityType = input.entityType;
      row.entityId = input.entityId;
      row.query = input.query == null ? null : normaliseSearchText(input.query);
      row.categoryId = input.categoryId ?? null;
      row.locationId = input.locationId ?? null;
      row.position = input.position ?? 0;
      row.startsAt = input.startsAt == null ? null : new Date(input.startsAt);
      row.endsAt = input.endsAt == null ? null : new Date(input.endsAt);
      row.note = input.note;

      const saved = await manager.save(SearchFeaturedSlotRow, row);

      await this.audit.record(
        {
          actorId,
          action: SEARCH_AUDIT_ACTIONS.slotUpdate,
          entityType: SEARCH_ENTITY_TYPES_AUDIT.slot,
          entityId: id,
          before,
          after: toSlot(saved),
        },
        manager,
      );
      return toSlot(saved);
    });
  }

  async remove(id: string, actorId: string | null): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const row = await manager.findOne(SearchFeaturedSlotRow, { where: { id } });
      if (row === null) throw new FeaturedSlotRejectedError('not_found', `No slot ${id}.`);

      await manager.delete(SearchFeaturedSlotRow, { id });
      await this.audit.record(
        {
          actorId,
          action: SEARCH_AUDIT_ACTIONS.slotDelete,
          entityType: SEARCH_ENTITY_TYPES_AUDIT.slot,
          entityId: id,
          before: toSlot(row),
          after: null,
        },
        manager,
      );
    });
  }
}

/** The row as the wire and the matching rule both see it. */
export function toSlot(row: SearchFeaturedSlotRow): SearchFeaturedSlot {
  return {
    id: row.id,
    entityType: row.entityType,
    entityId: row.entityId,
    query: row.query,
    categoryId: row.categoryId,
    locationId: row.locationId,
    position: row.position,
    startsAt: row.startsAt === null ? null : row.startsAt.toISOString(),
    endsAt: row.endsAt === null ? null : row.endsAt.toISOString(),
    note: row.note,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
