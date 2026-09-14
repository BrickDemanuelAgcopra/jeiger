/**
 * Every read and write of `event_series`, and the occurrence queries over
 * `events` a series needs (`EVT-8`). The store/service split every module makes;
 * every write takes an `EntityManager`, because a series never changes alone.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';

import { EventSeriesRow } from '../entities/event-calendar.entity.js';
import { EventRow } from '../entities/event.entity.js';

@Injectable()
export class EventSeriesStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  async findById(id: string, manager?: EntityManager): Promise<EventSeriesRow | undefined> {
    return (
      (await this.manager(manager).getRepository(EventSeriesRow).findOne({ where: { id } })) ??
      undefined
    );
  }

  /**
   * The series under `FOR UPDATE`. What serialises two materialiser runs, a
   * publish and a cancellation of one series: each takes this lock before it
   * reads which occurrences exist.
   */
  async findForUpdate(id: string, manager: EntityManager): Promise<EventSeriesRow | undefined> {
    return (
      (await manager
        .getRepository(EventSeriesRow)
        .findOne({ where: { id }, lock: { mode: 'pessimistic_write' } })) ?? undefined
    );
  }

  async insert(
    row: Pick<
      EventSeriesRow,
      'organizerUserId' | 'rrule' | 'timezone' | 'firstStartsAt' | 'maxOccurrences' | 'createdBy'
    >,
    manager: EntityManager,
  ): Promise<EventSeriesRow> {
    const repository = manager.getRepository(EventSeriesRow);
    return repository.save(repository.create({ ...row, status: 'draft' }));
  }

  async update(id: string, patch: Partial<EventSeriesRow>, manager: EntityManager): Promise<void> {
    await manager.getRepository(EventSeriesRow).update({ id }, patch);
  }

  /** A draft series follows its first occurrence's start and zone. */
  async reanchor(
    id: string,
    firstStartsAt: Date,
    timezone: string,
    manager: EntityManager,
  ): Promise<void> {
    await manager
      .getRepository(EventSeriesRow)
      .update({ id, status: 'draft' }, { firstStartsAt, timezone });
  }

  /** Only a draft series is ever deleted; a published one is cancelled. */
  async delete(id: string, manager: EntityManager): Promise<void> {
    await manager.getRepository(EventSeriesRow).delete({ id, status: 'draft' });
  }

  /** Every occurrence of a series, in rule order. */
  async occurrencesOf(seriesId: string, manager?: EntityManager): Promise<EventRow[]> {
    return this.manager(manager)
      .getRepository(EventRow)
      .find({ where: { seriesId }, order: { occurrenceStartsAt: 'ASC' } });
  }

  /** Active series whose materialised window ends before `before`, oldest window first. */
  async dueForMaterialisation(before: Date, limit: number): Promise<string[]> {
    const rows = await this.dataSource.manager.query<{ id: string }[]>(
      `SELECT id FROM event_series
        WHERE status = 'active' AND (materialised_through IS NULL OR materialised_through < $1)
        ORDER BY materialised_through ASC NULLS FIRST, id ASC
        LIMIT $2`,
      [before, limit],
    );
    return rows.map((row) => row.id);
  }

  /** Erasure: an organizer's series survive their account, anonymised. */
  async anonymiseOrganizer(userId: string, manager: EntityManager): Promise<number> {
    const result = await manager
      .getRepository(EventSeriesRow)
      .update({ organizerUserId: userId }, { organizerUserId: null });
    const created = await manager
      .getRepository(EventSeriesRow)
      .update({ createdBy: userId }, { createdBy: null });
    await manager
      .getRepository(EventSeriesRow)
      .update({ cancelledBy: userId }, { cancelledBy: null });
    return (result.affected ?? 0) + (created.affected ?? 0);
  }

  async organizedBy(userId: string, manager?: EntityManager): Promise<EventSeriesRow[]> {
    return this.manager(manager)
      .getRepository(EventSeriesRow)
      .find({ where: { organizerUserId: userId }, order: { createdAt: 'ASC' } });
  }
}
