/**
 * Every statement that touches `event_templates`, `event_template_versions` and
 * `event_template_applications` (P87b · `EVT-10`).
 *
 * The `EventDraftStore` arrangement: the repository where the ORM has an
 * expression for it, explicit SQL where it does not, every value a bind
 * parameter, and an optional `EntityManager` so a write can join the
 * transaction that already holds the template's row lock.
 *
 * Three methods are raw SQL and each has to be.
 *
 * `bumpVersion` is an `UPDATE … RETURNING` **wrapped in a CTE**. Through
 * `manager.query`, a bare `UPDATE … RETURNING` hands back `[rows, affected]`
 * rather than the rows, so every caller reading `result[0].version` would get
 * the first row by luck and `undefined` the moment the shape changed — P50's
 * rule, which P86b then broke inside its own ADR. The `WITH … SELECT` form is a
 * `SELECT` as far as the driver is concerned, so the result is the rows.
 *
 * `appliedCounts` is a grouped count over `event_template_applications`. It is
 * recomputed on every read rather than kept as a column, because a counter that
 * is incremented is a counter that disagrees with its rows after the first
 * failure (P64).
 *
 * `currentVersionsOf` joins against `unnest`, because the obvious query builder
 * expression for "these (template, version) pairs" compiles to a row-value
 * `IN`, which node-postgres cannot bind. See its own comment.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In, type EntityManager } from 'typeorm';
import {
  EventTemplateContentSchema,
  type CreatableEventType,
  type EventTemplateContent,
} from '@jeiger/contracts';

import {
  EventTemplateApplicationRow,
  EventTemplateRow,
  EventTemplateVersionRow,
} from '../entities/event-template.entity.js';

/** What a new blueprint is built from. */
export interface NewEventTemplate {
  readonly ownerUserId: string;
  readonly name: string;
  readonly producesType: CreatableEventType;
}

/** A page of templates for a console. */
export interface AdminTemplateQuery {
  readonly ownerUserId?: string;
  readonly producesType?: CreatableEventType;
  readonly limit: number;
  readonly offset: number;
}

@Injectable()
export class EventTemplateStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  /* ------------------------------------------------------------------ reads */

  async findById(id: string, manager?: EntityManager): Promise<EventTemplateRow | undefined> {
    return (
      (await this.manager(manager).getRepository(EventTemplateRow).findOne({ where: { id } })) ??
      undefined
    );
  }

  /** The row, locked. Every write that bumps a version takes this first. */
  async lock(id: string, manager: EntityManager): Promise<EventTemplateRow | undefined> {
    return (
      (await manager.getRepository(EventTemplateRow).findOne({
        where: { id },
        lock: { mode: 'pessimistic_write' },
      })) ?? undefined
    );
  }

  async listFor(
    ownerUserId: string,
    page: { readonly limit: number; readonly offset: number },
  ): Promise<{ rows: EventTemplateRow[]; total: number }> {
    const [rows, total] = await this.dataSource.getRepository(EventTemplateRow).findAndCount({
      where: { ownerUserId },
      order: { createdAt: 'DESC', id: 'DESC' },
      take: page.limit,
      skip: page.offset,
    });
    return { rows, total };
  }

  /** How many this account keeps — the `event.max_templates` count. */
  async countFor(ownerUserId: string, manager?: EntityManager): Promise<number> {
    return this.manager(manager).getRepository(EventTemplateRow).count({ where: { ownerUserId } });
  }

  async listForAdmin(
    query: AdminTemplateQuery,
  ): Promise<{ rows: EventTemplateRow[]; total: number }> {
    const builder = this.dataSource
      .getRepository(EventTemplateRow)
      .createQueryBuilder('template')
      .orderBy('template.created_at', 'DESC')
      .addOrderBy('template.id', 'DESC')
      .take(query.limit)
      .skip(query.offset);

    if (query.ownerUserId !== undefined) {
      builder.andWhere('template.owner_user_id = :owner', { owner: query.ownerUserId });
    }
    if (query.producesType !== undefined) {
      builder.andWhere('template.produces_type = :type', { type: query.producesType });
    }

    const [rows, total] = await builder.getManyAndCount();
    return { rows, total };
  }

  /**
   * Every saved body of one template, newest first.
   *
   * The content is **parsed**, never cast: a row an older build wrote that no
   * longer satisfies `EventTemplateContentSchema` is left out here and reported
   * by the service, rather than applied half-filled.
   */
  async versionsOf(
    templateId: string,
    manager?: EntityManager,
  ): Promise<{ version: number; content: EventTemplateContent; createdAt: Date }[]> {
    const rows = await this.manager(manager)
      .getRepository(EventTemplateVersionRow)
      .find({ where: { templateId }, order: { version: 'DESC' } });

    return rows.flatMap((row) => {
      const parsed = EventTemplateContentSchema.safeParse(row.content);
      return parsed.success
        ? [{ version: row.version, content: parsed.data, createdAt: row.createdAt }]
        : [];
    });
  }

  /**
   * The **current** body of each of several templates, in one query.
   *
   * A list would otherwise read one version per row — 25 lookups for a page
   * nobody paged. Keyed by template id; a template whose current body no longer
   * parses is simply absent, which is what the caller renders as an empty
   * blueprint.
   */
  async currentVersionsOf(
    templates: readonly { readonly id: string; readonly version: number }[],
  ): Promise<Map<string, EventTemplateContent>> {
    if (templates.length === 0) return new Map();

    /*
     * `unnest($1::uuid[], $2::int[])`, the arrangement `upsertEventTypeRules`
     * has — **not** a row-value `IN (:...pairs)`. TypeORM expands an array of
     * arrays into an anonymous composite, which node-postgres refuses with
     * `input of anonymous composite types is not implemented`; nothing but a
     * real PostgreSQL says so, and the full integration suite is what did.
     */
    const rows = (await this.dataSource.query(
      `SELECT v.template_id AS "templateId", v.content AS content
         FROM event_template_versions v
         JOIN unnest($1::uuid[], $2::int[]) AS wanted(template_id, version)
           ON wanted.template_id = v.template_id AND wanted.version = v.version`,
      [templates.map((template) => template.id), templates.map((template) => template.version)],
    )) as { templateId: string; content: unknown }[];

    const byTemplate = new Map<string, EventTemplateContent>();
    for (const row of rows) {
      const parsed = EventTemplateContentSchema.safeParse(row.content);
      if (parsed.success) byTemplate.set(row.templateId, parsed.data);
    }
    return byTemplate;
  }

  /** One version's body, parsed. `undefined` when it is missing or unreadable. */
  async versionOf(
    templateId: string,
    version: number,
    manager?: EntityManager,
  ): Promise<EventTemplateContent | undefined> {
    const row = await this.manager(manager)
      .getRepository(EventTemplateVersionRow)
      .findOne({ where: { templateId, version } });
    if (row === undefined || row === null) return undefined;
    const parsed = EventTemplateContentSchema.safeParse(row.content);
    return parsed.success ? parsed.data : undefined;
  }

  /** Events still standing that came from each template. Recomputed, never incremented. */
  async appliedCounts(templateIds: readonly string[]): Promise<Map<string, number>> {
    if (templateIds.length === 0) return new Map();
    const rows = await this.dataSource
      .getRepository(EventTemplateApplicationRow)
      .createQueryBuilder('application')
      .select('application.template_id', 'templateId')
      .addSelect('COUNT(*)', 'count')
      .where({ templateId: In([...templateIds]) })
      .groupBy('application.template_id')
      .getRawMany<{ templateId: string; count: string }>();

    return new Map(rows.map((row) => [row.templateId, Number(row.count)]));
  }

  /* ----------------------------------------------------------------- writes */

  async insert(
    template: NewEventTemplate,
    content: EventTemplateContent,
    manager: EntityManager,
  ): Promise<EventTemplateRow> {
    const repository = manager.getRepository(EventTemplateRow);
    const row = await repository.save(
      repository.create({
        ownerUserId: template.ownerUserId,
        name: template.name,
        producesType: template.producesType,
        version: 1,
        createdBy: template.ownerUserId,
      }),
    );
    await this.insertVersion(row.id, 1, content, template.ownerUserId, manager);
    return row;
  }

  /**
   * The next version number for a template, allocated under the caller's lock.
   *
   * A CTE, not a bare `UPDATE … RETURNING` — see the header.
   */
  async bumpVersion(templateId: string, manager: EntityManager): Promise<number> {
    const rows = (await manager.query(
      `WITH bumped AS (
         UPDATE event_templates
            SET version = version + 1, updated_at = now()
          WHERE id = $1
      RETURNING version
       )
       SELECT version FROM bumped`,
      [templateId],
    )) as { version: number }[];

    const next = rows[0]?.version;
    /* c8 ignore next -- the caller holds the row lock, so the row is there. */
    if (next === undefined) throw new Error(`No such event template: ${templateId}`);
    return Number(next);
  }

  async insertVersion(
    templateId: string,
    version: number,
    content: EventTemplateContent,
    createdBy: string | null,
    manager: EntityManager,
  ): Promise<void> {
    const repository = manager.getRepository(EventTemplateVersionRow);
    await repository.save(repository.create({ templateId, version, content, createdBy }));
  }

  async rename(templateId: string, name: string, manager: EntityManager): Promise<void> {
    await manager.getRepository(EventTemplateRow).update({ id: templateId }, { name });
  }

  async recordApplication(
    application: {
      readonly templateId: string;
      readonly version: number;
      readonly eventId: string;
      readonly appliedBy: string;
    },
    manager: EntityManager,
  ): Promise<void> {
    const repository = manager.getRepository(EventTemplateApplicationRow);
    await repository.save(repository.create(application));
  }

  async delete(templateId: string, manager?: EntityManager): Promise<void> {
    await this.manager(manager).getRepository(EventTemplateRow).delete({ id: templateId });
  }

  /** `AUTH-6`: every blueprint one account keeps. Returns how many went. */
  async deleteForOwner(ownerUserId: string, manager: EntityManager): Promise<number> {
    const result = await manager.getRepository(EventTemplateRow).delete({ ownerUserId });
    return result.affected ?? 0;
  }
}
