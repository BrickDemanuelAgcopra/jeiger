/**
 * `reports` — the only code that reads or writes the table.
 *
 * Two properties it is responsible for:
 *
 * **Filing the same report twice is one row.** `ON CONFLICT (reporter_id,
 * entity_type, entity_id) DO UPDATE` bumps `updated_at` and takes the newer
 * reason and note. It answers whether the row was *new*, because that is what
 * decides whether the case's `report_count` moves — and `report_count` has to
 * measure agreement rather than persistence.
 *
 * **A report is never told which case it joined.** There is no method here that
 * returns a case id to a reporter. `state` is the reporter's own view of their
 * own row and `caseId` exists only for the console and the resolution sweep.
 */

import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import type { CaseEntityType, ReportState } from '@jeiger/contracts';

import { ReportRow } from '../entities/report.entity.js';

export interface FileReportInput {
  readonly caseId: string;
  readonly reporterId: string;
  readonly entityType: CaseEntityType;
  readonly entityId: string;
  readonly reason: string;
  readonly note: string | null;
}

export interface FiledReport {
  readonly row: ReportRow;
  /** False when this person had already reported this entity. */
  readonly isNew: boolean;
}

@Injectable()
export class ReportStore {
  constructor(@InjectRepository(ReportRow) private readonly reports: Repository<ReportRow>) {}

  private repo(manager?: EntityManager): Repository<ReportRow> {
    return manager?.getRepository(ReportRow) ?? this.reports;
  }

  /**
   * Insert, or update the row this person already filed about this entity.
   *
   * `xmax = 0` is PostgreSQL's way of saying "this tuple was inserted by the
   * current transaction and never updated", which is the only reliable way to
   * tell an `ON CONFLICT` insert from an update in one round trip. The
   * alternative — a `SELECT` first — is the check-then-act race
   * `CaseStore.openOrAttach` avoids for the same reason.
   */
  async file(input: FileReportInput, manager?: EntityManager): Promise<FiledReport> {
    const rows: Record<string, unknown>[] = await this.repo(manager).query(
      `INSERT INTO reports (case_id, reporter_id, entity_type, entity_id, reason, note)
         VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (reporter_id, entity_type, entity_id) DO UPDATE
         SET reason = EXCLUDED.reason,
             note = EXCLUDED.note,
             -- A new report about an entity whose previous case was closed
             -- belongs to the new case, and reopens this person's own row.
             case_id = EXCLUDED.case_id,
             state = 'open',
             updated_at = now()
       RETURNING *, xmax::text AS xmax`,
      [input.caseId, input.reporterId, input.entityType, input.entityId, input.reason, input.note],
    );

    const row = rows[0];
    if (row === undefined) throw new Error('reports upsert returned no row');
    return { row: toRow(row), isNew: row.xmax === '0' };
  }

  /** How many reports this person filed since a moment — `trust.report_rate_per_day`. */
  async countBy(reporterId: string, since: Date): Promise<number> {
    return this.reports
      .createQueryBuilder('r')
      .where('r.reporter_id = :reporterId AND r.created_at >= :since', { reporterId, since })
      .getCount();
  }

  /** This person's own reports, newest first. */
  listBy(reporterId: string, limit: number, offset: number): Promise<[ReportRow[], number]> {
    return this.reports
      .createQueryBuilder('r')
      .where('r.reporter_id = :reporterId', { reporterId })
      .orderBy('r.created_at', 'DESC')
      .take(limit)
      .skip(offset)
      .getManyAndCount();
  }

  /** Who reported this case, in order — the console's detail panel. */
  listForCase(caseId: string): Promise<ReportRow[]> {
    return this.reports.find({ where: { caseId }, order: { createdAt: 'ASC' } });
  }

  /** Every report *about* one entity, for §38's moderation history. */
  listAbout(entityType: CaseEntityType, entityId: string, limit: number): Promise<ReportRow[]> {
    return this.reports.find({
      where: { entityType, entityId },
      order: { createdAt: 'DESC' },
      take: limit,
    });
  }

  /**
   * How many reports were filed **about** one entity since a moment (P85b).
   *
   * The Deception Detector's `reports_received` signal. Reports rather than
   * cases because several reports collapse onto one case
   * (`cases_open_entity_unique`), and "five people complained" is a different
   * fact from "there is one open case".
   */
  async countAbout(entityType: CaseEntityType, entityId: string, since: Date): Promise<number> {
    return this.reports
      .createQueryBuilder('r')
      .where('r.entity_type = :entityType AND r.entity_id = :entityId AND r.created_at >= :since', {
        entityType,
        entityId,
        since,
      })
      .getCount();
  }

  /**
   * Accounts somebody reported since a moment — the nightly deception scan's
   * candidate list (P85b).
   *
   * There is no "every account" query here and there should not be: `users` is
   * `modules/identity`'s and scoring the whole platform nightly is a table scan
   * that grows for ever. An account this module has heard nothing about has no
   * behaviour to score.
   */
  async reportedUsersSince(since: Date, limit: number): Promise<string[]> {
    const rows: { entity_id: string }[] = await this.reports.query(
      `SELECT DISTINCT r.entity_id
         FROM reports r
        WHERE r.entity_type = 'user' AND r.created_at >= $1
        LIMIT $2`,
      [since, limit],
    );
    return rows.map((row) => row.entity_id);
  }

  /**
   * Close every reporter's own row when the case is decided.
   *
   * They learn the outcome as `actioned` or `dismissed` and nothing finer: the
   * action taken is somebody else's account state and none of a reporter's
   * business.
   */
  async closeForCase(caseId: string, state: ReportState, manager?: EntityManager): Promise<void> {
    await this.repo(manager).update({ caseId }, { state, updatedAt: new Date() });
  }

  /** `AUTH-6`: what this person said, deleted. What was said about them, kept. */
  async deleteBy(reporterId: string, manager?: EntityManager): Promise<number> {
    const result = await this.repo(manager).delete({ reporterId });
    return result.affected ?? 0;
  }
}

/**
 * The raw row `RETURNING *` produces, with its snake_case columns mapped.
 *
 * TypeORM's `query()` returns driver rows rather than entities, so this is the
 * one place the mapping is written by hand. It is here rather than at the call
 * site so nothing outside this file ever sees a `case_id`.
 */
function toRow(raw: Record<string, unknown>): ReportRow {
  const row = new ReportRow();
  row.id = raw.id as string;
  row.caseId = raw.case_id as string;
  row.reporterId = raw.reporter_id as string;
  row.entityType = raw.entity_type as CaseEntityType;
  row.entityId = raw.entity_id as string;
  row.reason = raw.reason as string;
  row.note = (raw.note as string | null) ?? null;
  row.state = raw.state as ReportState;
  row.createdAt = raw.created_at as Date;
  row.updatedAt = raw.updated_at as Date;
  return row;
}
