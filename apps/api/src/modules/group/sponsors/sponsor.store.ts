/**
 * `sponsors` — the only code that reads or writes the table (P82 · `PAGE-1`).
 *
 * `scope_id` is nullable and `IS NOT DISTINCT FROM` is how it is matched: a
 * platform sponsor has none, and `scope_id = NULL` is null rather than true.
 * Every query here goes through {@link scopeWhere} so that one fact is written
 * once.
 */

import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, IsNull, Repository } from 'typeorm';
import type { SponsorScope, SponsorStatus } from '@jeiger/contracts';

import { SponsorRow } from './sponsor.entity.js';

@Injectable()
export class SponsorStore {
  constructor(
    @InjectRepository(SponsorRow) private readonly sponsors: Repository<SponsorRow>,
    private readonly dataSource: DataSource,
  ) {}

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  /** `scope_id IS NULL` for a platform sponsor, `= $1` otherwise. */
  private scopeWhere(scope: SponsorScope, scopeId: string | null) {
    return { scope, scopeId: scopeId === null ? IsNull() : scopeId };
  }

  async insert(row: Partial<SponsorRow>, manager?: EntityManager): Promise<SponsorRow> {
    const repository = this.manager(manager).getRepository(SponsorRow);
    return repository.save(repository.create(row));
  }

  find(id: string, manager?: EntityManager): Promise<SponsorRow | null> {
    return this.manager(manager).getRepository(SponsorRow).findOne({ where: { id } });
  }

  lock(id: string, manager: EntityManager): Promise<SponsorRow | null> {
    return manager
      .getRepository(SponsorRow)
      .findOne({ where: { id }, lock: { mode: 'pessimistic_write' } });
  }

  async update(id: string, patch: Partial<SponsorRow>, manager?: EntityManager): Promise<void> {
    await this.manager(manager).getRepository(SponsorRow).update({ id }, patch);
  }

  listForScope(
    scope: SponsorScope,
    scopeId: string | null,
    statuses: readonly SponsorStatus[],
  ): Promise<SponsorRow[]> {
    return this.sponsors.find({
      where: { ...this.scopeWhere(scope, scopeId), status: In([...statuses]) },
      order: { position: 'ASC', createdAt: 'ASC' },
    });
  }

  /** How many count against `sponsor.max_per_scope`. A tombstone does not. */
  countLive(scope: SponsorScope, scopeId: string | null, manager?: EntityManager): Promise<number> {
    return this.manager(manager)
      .getRepository(SponsorRow)
      .countBy({
        ...this.scopeWhere(scope, scopeId),
        status: In(['pending', 'approved', 'rejected'] satisfies SponsorStatus[]),
      });
  }

  /** The Super Admin's approval queue, oldest first. */
  async listForReview(
    status: SponsorStatus,
    page: { limit: number; offset: number },
  ): Promise<{ items: SponsorRow[]; total: number }> {
    const [items, total] = await this.sponsors.findAndCount({
      where: { status },
      order: { createdAt: 'ASC' },
      take: page.limit,
      skip: page.offset,
    });
    return { items, total };
  }

  /** A group that goes away takes its sponsors with it. */
  async deleteForScope(
    scope: SponsorScope,
    scopeId: string,
    manager: EntityManager,
  ): Promise<number> {
    const result = await manager.getRepository(SponsorRow).delete({ scope, scopeId });
    return result.affected ?? 0;
  }
}
