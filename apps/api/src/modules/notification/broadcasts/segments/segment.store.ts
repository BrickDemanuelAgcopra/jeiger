/**
 * `broadcast_segments` — the only code that reads or writes it (P100e; the
 * migration `BroadcastSegments1789009800000` carries the argument).
 *
 * Parameterized SQL through `manager.query`, every `UPDATE`/`DELETE …
 * RETURNING` wrapped in a CTE (P50). The rules column is written from a value
 * `SegmentRulesSchema` already accepted and read back through it, so a row
 * edited by hand into something the vocabulary cannot say is refused at read
 * rather than resolved as a guess.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { SegmentRulesSchema, type SegmentRule, type SegmentSubjectType } from '@jeiger/contracts';
import { DataSource, QueryFailedError, type EntityManager } from 'typeorm';

export interface SegmentRecord {
  readonly id: string;
  readonly subjectType: SegmentSubjectType;
  readonly subjectId: string;
  readonly name: string;
  readonly rules: readonly SegmentRule[];
  readonly createdBy: string | null;
  readonly updatedBy: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

interface SegmentSqlRow {
  id: string;
  subject_type: SegmentSubjectType;
  subject_id: string;
  name: string;
  rules_json: unknown;
  created_by: string | null;
  updated_by: string | null;
  created_at: Date;
  updated_at: Date;
}

const COLUMNS = `id, subject_type, subject_id, name, rules_json, created_by, updated_by,
  created_at, updated_at`;

/** The unique index a second segment of the same name meets. */
export const SEGMENT_NAME_KEY = 'broadcast_segments_name_key';

/** Thrown for a name the subject already uses; the service names the field. */
export class SegmentNameTakenError extends Error {
  constructor() {
    super('A segment of this subject already has this name.');
    this.name = 'SegmentNameTakenError';
  }
}

function toRecord(row: SegmentSqlRow): SegmentRecord {
  return {
    id: row.id,
    subjectType: row.subject_type,
    subjectId: row.subject_id,
    name: row.name,
    rules: SegmentRulesSchema.parse(row.rules_json),
    createdBy: row.created_by,
    updatedBy: row.updated_by,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

function nameTaken(error: unknown): boolean {
  return (
    error instanceof QueryFailedError &&
    (error.driverError as { constraint?: string }).constraint === SEGMENT_NAME_KEY
  );
}

@Injectable()
export class SegmentStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  async findById(id: string): Promise<SegmentRecord | undefined> {
    const rows = (await this.dataSource.query(
      `SELECT ${COLUMNS} FROM broadcast_segments WHERE id = $1`,
      [id],
    )) as SegmentSqlRow[];
    return rows[0] === undefined ? undefined : toRecord(rows[0]);
  }

  /** A subject's segments, by name. */
  async listForSubject(
    subjectType: SegmentSubjectType,
    subjectId: string,
  ): Promise<SegmentRecord[]> {
    const rows = (await this.dataSource.query(
      `SELECT ${COLUMNS} FROM broadcast_segments
        WHERE subject_type = $1 AND subject_id = $2
        ORDER BY lower(name), id`,
      [subjectType, subjectId],
    )) as SegmentSqlRow[];
    return rows.map(toRecord);
  }

  /**
   * Every segment, newest first, optionally one subject type or one subject —
   * the Super Admin's list (P100g). A keyset page over `(created_at, id)`; one
   * more row than asked says whether there is another page. The cursor is a
   * JavaScript instant (milliseconds), which is exact because {@link insert}
   * writes `created_at` from one rather than from `now()`.
   */
  async listAll(filter: {
    readonly subjectType: SegmentSubjectType | undefined;
    readonly subjectId: string | undefined;
    readonly after: { readonly createdAt: Date; readonly id: string } | null;
    readonly limit: number;
  }): Promise<{ readonly rows: SegmentRecord[]; readonly more: boolean }> {
    const rows = (await this.dataSource.query(
      `SELECT ${COLUMNS} FROM broadcast_segments
        WHERE ($1::text IS NULL OR subject_type = $1)
          AND ($2::uuid IS NULL OR subject_id = $2)
          AND ($3::timestamptz IS NULL OR (created_at, id) < ($3::timestamptz, $4::uuid))
        ORDER BY created_at DESC, id DESC
        LIMIT $5`,
      [
        filter.subjectType ?? null,
        filter.subjectId ?? null,
        filter.after?.createdAt.toISOString() ?? null,
        filter.after?.id ?? null,
        filter.limit + 1,
      ],
    )) as SegmentSqlRow[];
    return { rows: rows.slice(0, filter.limit).map(toRecord), more: rows.length > filter.limit };
  }

  /**
   * Serialise creations for one subject, so the per-subject cap is counted
   * and kept under one lock (the broadcast throttle's arrangement).
   */
  async lockSubject(
    subjectType: SegmentSubjectType,
    subjectId: string,
    manager: EntityManager,
  ): Promise<void> {
    await manager.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
      `broadcast-segments:${subjectType}:${subjectId}`,
    ]);
  }

  async countForSubject(
    subjectType: SegmentSubjectType,
    subjectId: string,
    manager: EntityManager,
  ): Promise<number> {
    const rows = (await manager.query(
      `SELECT count(*)::int AS n FROM broadcast_segments WHERE subject_type = $1 AND subject_id = $2`,
      [subjectType, subjectId],
    )) as { n: number }[];
    return Number(rows[0]?.n ?? 0);
  }

  /** @throws SegmentNameTakenError */
  async insert(
    row: {
      subjectType: SegmentSubjectType;
      subjectId: string;
      name: string;
      rules: readonly SegmentRule[];
      createdBy: string;
    },
    at: Date,
    manager: EntityManager,
  ): Promise<SegmentRecord> {
    try {
      const rows = (await manager.query(
        `INSERT INTO broadcast_segments
           (subject_type, subject_id, name, rules_json, created_by, updated_by, created_at, updated_at)
         VALUES ($1, $2, $3, $4::jsonb, $5, $5, $6, $6)
         RETURNING ${COLUMNS}`,
        [row.subjectType, row.subjectId, row.name, JSON.stringify(row.rules), row.createdBy, at],
      )) as SegmentSqlRow[];
      return toRecord(rows[0] as SegmentSqlRow);
    } catch (error) {
      if (nameTaken(error)) throw new SegmentNameTakenError();
      throw error;
    }
  }

  /** @throws SegmentNameTakenError */
  async update(
    id: string,
    change: { name?: string; rules?: readonly SegmentRule[]; updatedBy: string },
    at: Date,
  ): Promise<SegmentRecord | undefined> {
    try {
      const rows = (await this.dataSource.query(
        `WITH changed AS (
           UPDATE broadcast_segments
              SET name = COALESCE($2, name),
                  rules_json = COALESCE($3::jsonb, rules_json),
                  updated_by = $4,
                  updated_at = $5
            WHERE id = $1
            RETURNING ${COLUMNS}
         )
         SELECT * FROM changed`,
        [
          id,
          change.name ?? null,
          change.rules === undefined ? null : JSON.stringify(change.rules),
          change.updatedBy,
          at,
        ],
      )) as SegmentSqlRow[];
      return rows[0] === undefined ? undefined : toRecord(rows[0]);
    } catch (error) {
      if (nameTaken(error)) throw new SegmentNameTakenError();
      throw error;
    }
  }

  async delete(id: string): Promise<boolean> {
    const rows = (await this.dataSource.query(
      `WITH gone AS (DELETE FROM broadcast_segments WHERE id = $1 RETURNING id)
       SELECT id FROM gone`,
      [id],
    )) as { id: string }[];
    return rows.length === 1;
  }

  /*
   * ------------------------------------------------------------ data rights
   */

  /**
   * Erase an account's mark on segments: the segment is its group's or
   * network's, so it stays, and who saved or last changed it is forgotten.
   */
  async forget(userId: string, manager?: EntityManager): Promise<number> {
    const rows = (await this.manager(manager).query(
      `WITH changed AS (
         UPDATE broadcast_segments
            SET created_by = CASE WHEN created_by = $1 THEN NULL ELSE created_by END,
                updated_by = CASE WHEN updated_by = $1 THEN NULL ELSE updated_by END
          WHERE created_by = $1 OR updated_by = $1
          RETURNING id
       )
       SELECT count(*)::int AS n FROM changed`,
      [userId],
    )) as { n: number }[];
    return Number(rows[0]?.n ?? 0);
  }

  /** The segments an account saved, for its data export. */
  async createdBy(userId: string): Promise<SegmentRecord[]> {
    const rows = (await this.dataSource.query(
      `SELECT ${COLUMNS} FROM broadcast_segments WHERE created_by = $1 ORDER BY created_at`,
      [userId],
    )) as SegmentSqlRow[];
    return rows.map(toRecord);
  }
}
