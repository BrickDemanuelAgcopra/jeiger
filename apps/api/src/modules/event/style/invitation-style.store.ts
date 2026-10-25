/**
 * Every statement that touches the Invitation Style tables (TASK-172 ·
 * `EVT-15`). The `EventCohostStore` arrangement: the repository where the ORM
 * has an expression for it, every value a bind parameter, an optional
 * `EntityManager` so a save joins the caller's transaction.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { InvitationMood, InvitationOccasion } from '@jeiger/contracts';
import { DataSource, type EntityManager } from 'typeorm';

import { EventInvitationStyleRow, InvitationStyleTemplateRow } from './invitation-style.entity.js';

export interface TemplateFilter {
  readonly occasion?: InvitationOccasion | undefined;
  readonly mood?: InvitationMood | undefined;
  readonly limit: number;
}

@Injectable()
export class InvitationStyleStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  /** Active templates, by occasion then position; narrowed by occasion and by mood. */
  async templates(filter: TemplateFilter): Promise<InvitationStyleTemplateRow[]> {
    const query = this.dataSource
      .getRepository(InvitationStyleTemplateRow)
      .createQueryBuilder('t')
      .where(`t.status = 'active'`)
      .orderBy('t.occasion', 'ASC')
      .addOrderBy('t.position', 'ASC')
      .addOrderBy('t.id', 'ASC')
      .limit(filter.limit);
    if (filter.occasion !== undefined) query.andWhere('t.occasion = :occasion', filter);
    if (filter.mood !== undefined) query.andWhere(':mood = ANY(t.moods)', { mood: filter.mood });
    return query.getMany();
  }

  async activeTemplate(
    id: string,
    manager?: EntityManager,
  ): Promise<InvitationStyleTemplateRow | undefined> {
    return (
      (await this.manager(manager)
        .getRepository(InvitationStyleTemplateRow)
        .findOne({ where: { id, status: 'active' } })) ?? undefined
    );
  }

  async template(id: string): Promise<InvitationStyleTemplateRow | undefined> {
    return (
      (await this.dataSource
        .getRepository(InvitationStyleTemplateRow)
        .findOne({ where: { id } })) ?? undefined
    );
  }

  async styleOf(
    eventId: string,
    manager?: EntityManager,
  ): Promise<EventInvitationStyleRow | undefined> {
    return (
      (await this.manager(manager)
        .getRepository(EventInvitationStyleRow)
        .findOne({ where: { eventId } })) ?? undefined
    );
  }

  /** Insert or replace the event's one row. */
  async save(
    row: Omit<EventInvitationStyleRow, 'updatedAt'>,
    manager: EntityManager,
  ): Promise<EventInvitationStyleRow> {
    const repository = manager.getRepository(EventInvitationStyleRow);
    await repository.upsert({ ...row, updatedAt: new Date() }, ['eventId']);
    const saved = await repository.findOne({ where: { eventId: row.eventId } });
    if (saved === null) throw new Error(`invitation style ${row.eventId} vanished`);
    return saved;
  }

  /** Erasure: the rows this account last saved stop naming it. */
  async forgetEditor(userId: string, manager?: EntityManager): Promise<number> {
    const result = await this.manager(manager)
      .getRepository(EventInvitationStyleRow)
      .update({ updatedBy: userId }, { updatedBy: null });
    return result.affected ?? 0;
  }
}
