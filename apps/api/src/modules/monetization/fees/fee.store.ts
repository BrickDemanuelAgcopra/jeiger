/**
 * The only code that reads or writes `fee_schedule`.
 *
 * One read on the hot path — every candidate row for one stream — and the
 * console's CRUD. The specificity ladder is *not* in the query: it is
 * `rankFeeCandidates` in `@jeiger/contracts`, applied in memory over the rows
 * this returns, because the ladder's order is a config value
 * (`commerce.fee_schedule_ref.resolution_order`) and SQL that encoded a fixed
 * order would stop being correct the moment an operator changed it. It is also
 * what makes the resolution testable without a database.
 *
 * The candidate set is small by construction: a stream's rows are one per
 * dimension per price change, and a deployment with hundreds of them for a
 * single stream has a data-hygiene problem the console should show rather than
 * a query this store should optimise around.
 */

import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThanOrEqual, Repository, type EntityManager } from 'typeorm';
import type { FeeScheduleInput, FeeScheduleRow, FeeStream } from '@jeiger/contracts';

import { FeeScheduleRowEntity, minorUnits } from '../entities/fee-schedule.entity.js';

@Injectable()
export class FeeStore {
  constructor(
    @InjectRepository(FeeScheduleRowEntity)
    private readonly rows: Repository<FeeScheduleRowEntity>,
  ) {}

  /**
   * Every active row for one stream that is already in effect.
   *
   * The date bound is in SQL rather than in the ranker because a schedule
   * planned months ahead is ordinary — an operator writes the April price in
   * February — and returning rows that cannot possibly win would make the
   * candidate set grow with planning horizon rather than with complexity.
   */
  async candidates(stream: FeeStream, at: Date): Promise<FeeScheduleRow[]> {
    const found = await this.rows.find({
      where: { stream, active: true, effectiveDate: LessThanOrEqual(at) },
      order: { effectiveDate: 'DESC' },
    });
    return found.map(toContract);
  }

  /** The console's list — every row, in effect or not, newest first. */
  async list(stream?: FeeStream): Promise<FeeScheduleRow[]> {
    const found = await this.rows.find({
      ...(stream === undefined ? {} : { where: { stream } }),
      order: { stream: 'ASC', effectiveDate: 'DESC' },
    });
    return found.map(toContract);
  }

  /**
   * TASK-107b · the partner that operates a white-label brand, in any state —
   * whose `fee_schedule` rows price a movement that names the brand (ADR-170
   * §3). Read from `brands`, which is this module's table; `null` for none.
   */
  async brandOperatorOf(brandId: string): Promise<string | null> {
    const found: { operator_partner_id: string }[] = await this.rows.manager.query(
      `SELECT operator_partner_id FROM brands WHERE id = $1`,
      [brandId],
    );
    return found[0]?.operator_partner_id ?? null;
  }

  async findById(id: string): Promise<FeeScheduleRow | null> {
    const found = await this.rows.findOne({ where: { id } });
    return found === null ? null : toContract(found);
  }

  /**
   * @param manager The caller's transaction. Every write here is paired with an
   * `admin_audit` row that has to commit with it, so the manager is not
   * optional — it is how "audited inside its own transaction" is expressed in
   * the type rather than remembered.
   */
  async create(
    manager: EntityManager,
    input: FeeScheduleInput,
    actorId: string | null,
  ): Promise<FeeScheduleRow> {
    const repository = manager.getRepository(FeeScheduleRowEntity);
    const saved = await repository.save(
      repository.create({
        stream: input.stream,
        region: input.region ?? null,
        planId: input.planId ?? null,
        partnerId: input.partnerId ?? null,
        effectiveDate: new Date(input.effectiveDate),
        feeType: input.feeType,
        value: input.value ?? null,
        tiersJson: input.tiers ?? null,
        currency: input.currency,
        min: input.min == null ? null : String(input.min),
        max: input.max == null ? null : String(input.max),
        active: input.active,
        note: input.note ?? null,
        updatedBy: actorId,
      }),
    );
    return toContract(saved);
  }

  /**
   * TASK-092d · write a staging fixture under a derived id, once.
   *
   * `ON CONFLICT (id) DO NOTHING` rather than an upsert: a fee row is never
   * edited (see `deactivate`), so a rerun leaves the row it wrote — even one an
   * operator has since deactivated — and a changed fixture is a new id.
   *
   * @returns whether this call wrote the row.
   */
  async insertFixture(
    manager: EntityManager,
    id: string,
    input: FeeScheduleInput,
    actorId: string | null,
  ): Promise<boolean> {
    const result = await manager
      .createQueryBuilder()
      .insert()
      .into(FeeScheduleRowEntity)
      .values({
        id,
        stream: input.stream,
        region: input.region ?? null,
        planId: input.planId ?? null,
        partnerId: input.partnerId ?? null,
        effectiveDate: new Date(input.effectiveDate),
        feeType: input.feeType,
        value: input.value ?? null,
        tiersJson: input.tiers ?? null,
        currency: input.currency,
        min: input.min == null ? null : String(input.min),
        max: input.max == null ? null : String(input.max),
        active: input.active,
        note: input.note ?? null,
        updatedBy: actorId,
      })
      .orIgnore()
      .returning(['id'])
      .execute();
    return result.raw.length > 0;
  }

  /**
   * Deactivate a row.
   *
   * The only edit the console offers, and the entity header says why: a price
   * that changed is a *new* row, because `effective_date` is what makes "the
   * commission was 5% until March" answerable and an in-place edit erases both
   * the answer and the evidence for every invoice raised under it.
   */
  async deactivate(manager: EntityManager, id: string, actorId: string | null): Promise<boolean> {
    const result = await manager
      .getRepository(FeeScheduleRowEntity)
      .update({ id, active: true }, { active: false, updatedBy: actorId });
    return (result.affected ?? 0) > 0;
  }
}

/** The row as `@jeiger/contracts` states it — `bigint` columns narrowed to numbers. */
export function toContract(row: FeeScheduleRowEntity): FeeScheduleRow {
  return {
    id: row.id,
    stream: row.stream,
    region: row.region,
    planId: row.planId,
    partnerId: row.partnerId,
    effectiveDate: row.effectiveDate.toISOString(),
    feeType: row.feeType,
    value: row.value,
    tiers: row.tiersJson,
    currency: row.currency,
    min: minorUnits(row.min),
    max: minorUnits(row.max),
    active: row.active,
    note: row.note,
    updatedBy: row.updatedBy,
    updatedAt: row.updatedAt.toISOString(),
  };
}
