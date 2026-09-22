/**
 * `cases` — the only code that reads or writes the table.
 *
 * Four things it does that a bare repository call would not, and each is the
 * reason the class exists:
 *
 * **1. Opening a case is a race, and it is resolved by the database.** Two
 * people reporting the same photo in the same second both find no open case and
 * both insert. `openOrAttach` inserts with `ON CONFLICT ... DO NOTHING` against
 * the *partial* unique index, so the loser's insert is a no-op that waits for
 * the winner and then reads it — both reporters land on one case and neither
 * errors. See that method for why catching the violation instead does not work
 * inside a transaction.
 *
 * **2. The three JSONB columns are only ever appended to.** Every write is
 * `column || :entry::jsonb`, never a read-modify-write of the array in
 * JavaScript. Two moderators adding a note at the same time both keep theirs;
 * with read-modify-write one of them would silently lose. It is also what makes
 * "append-only" a property of the SQL rather than of everyone remembering. The
 * one exception is `markActionsDelivered`, which flips a single boolean on
 * entries that reached the event bus — see its own note for why that is worth
 * an exception and why the immutable record is `admin_audit` regardless.
 *
 * **3. Closing a case sets `resolved_at` in the same statement.** The table has
 * `CHECK ((status IN ('actioned','dismissed')) = (resolved_at IS NOT NULL))`,
 * so a status change that forgot the timestamp would be a constraint violation
 * rather than a case that silently drops out of §34's time-to-resolution
 * average. The store is what makes the two move together.
 *
 * **4. Every write takes an optional `EntityManager`.** An enforcement action
 * is a case update *and* an `admin_audit` row *and* — for a restriction — a
 * `user_restrictions` row, and all three commit together or not at all. That is
 * `AuditService.record`'s whole contract, and it only holds if the store joins
 * the caller's transaction.
 */

import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import {
  CASE_PRIORITY_RANK,
  isClosedCaseStatus,
  type CaseActionRecord,
  type CaseEntityType,
  type CaseEvidence,
  type CaseNote,
  type CasePriority,
  type CaseQueue,
  type CaseStatus,
} from '@jeiger/contracts';

import { CaseRow } from '../entities/case.entity.js';

export interface OpenCaseInput {
  readonly entityType: CaseEntityType;
  readonly entityId: string;
  readonly reporterId: string | null;
  readonly reasonId: string | null;
  readonly priority: CasePriority;
  readonly queue: CaseQueue;
  readonly tier: number;
}

export interface CaseQuery {
  readonly queues: readonly CaseQueue[];
  readonly status?: CaseStatus | undefined;
  readonly entityType?: CaseEntityType | undefined;
  readonly assigneeId?: string | undefined;
  readonly includeClosed: boolean;
  readonly limit: number;
  readonly offset: number;
}

@Injectable()
export class CaseStore {
  constructor(@InjectRepository(CaseRow) private readonly cases: Repository<CaseRow>) {}

  private repo(manager?: EntityManager): Repository<CaseRow> {
    return manager?.getRepository(CaseRow) ?? this.cases;
  }

  findById(id: string, manager?: EntityManager): Promise<CaseRow | null> {
    return this.repo(manager).findOne({ where: { id } });
  }

  /** The open case for one entity, if there is one. */
  async findOpenFor(
    entityType: CaseEntityType,
    entityId: string,
    manager?: EntityManager,
  ): Promise<CaseRow | null> {
    return this.repo(manager)
      .createQueryBuilder('c')
      .where('c.entity_type = :entityType AND c.entity_id = :entityId', { entityType, entityId })
      .andWhere(`c.status NOT IN ('actioned', 'dismissed')`)
      .getOne();
  }

  /**
   * Open a case for this entity, or return the one that already exists.
   *
   * `ON CONFLICT ... DO NOTHING` against the **partial** index, inferred by
   * repeating its predicate, and then a read when nothing came back. Three
   * things make that the right shape and each of the obvious alternatives
   * wrong:
   *
   * - **Read-then-insert** is check-then-act: two people reporting the same
   *   photo in the same second both find no open case and both insert, and one
   *   of them errors. Moderation is precisely where a duplicate queue item is
   *   expensive — two moderators work the same photo and reach two decisions.
   *
   * - **Insert-then-catch-the-violation** looks like it handles the race and
   *   does not: in PostgreSQL a constraint violation *aborts the enclosing
   *   transaction*, so the recovery read fails with "current transaction is
   *   aborted" and takes the report down with it. This intake runs inside a
   *   transaction (a case, a report and its evidence commit together), so that
   *   is not a hypothetical. Recovering would need a `SAVEPOINT` around every
   *   attempt, which is a round trip on the common path to serve the rare one.
   *   The integration suite is what found this.
   *
   * - **`ON CONFLICT DO UPDATE`** would work and would be wrong: the row that
   *   conflicts is somebody else's open case, and quietly overwriting its
   *   reason, priority or queue with this reporter's is how a case a moderator
   *   escalated gets un-escalated by the next report.
   *
   * `DO NOTHING` makes the loser's insert a no-op that *waits* for the winner
   * to commit and then reads it — the winner's row is visible under READ
   * COMMITTED by then — so both reporters land on one case and neither errors.
   */
  async openOrAttach(input: OpenCaseInput, manager?: EntityManager): Promise<CaseRow> {
    const rows: { id: string }[] = await this.repo(manager).query(
      `INSERT INTO cases (entity_type, entity_id, reporter_id, reason_id, priority, queue, tier,
                          status, report_count)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'open', 0)
       ON CONFLICT (entity_type, entity_id) WHERE status NOT IN ('actioned', 'dismissed')
         DO NOTHING
       RETURNING id`,
      [
        input.entityType,
        input.entityId,
        input.reporterId,
        input.reasonId,
        input.priority,
        input.queue,
        input.tier,
      ],
    );

    const inserted = rows[0]?.id;
    if (inserted !== undefined) {
      const row = await this.findById(inserted, manager);
      if (row !== null) return row;
    }

    const existing = await this.findOpenFor(input.entityType, input.entityId, manager);
    /*
     * It cannot normally be null — the conflict means a row was there — but a
     * case closed between the insert and this read would make it so, and
     * throwing is better than looping: the caller retries the whole intake,
     * which then opens a fresh case for the closed one.
     */
    if (existing === null) {
      throw new Error(
        `Could not open or attach a case for ${input.entityType} ${input.entityId}: the open case ` +
          'was closed between the insert and the read. Retry the report.',
      );
    }
    return existing;
  }

  /**
   * A report arrived on an existing case.
   *
   * `GREATEST` on the priority rank rather than a comparison in JavaScript, so
   * two simultaneous reports cannot each read `normal` and each write their own
   * answer. Priority never goes down: see `worstPriority`.
   */
  async recordReport(
    id: string,
    priority: CasePriority,
    manager?: EntityManager,
  ): Promise<CaseRow | null> {
    const ranks = Object.entries(CASE_PRIORITY_RANK)
      .map(([name, rank]) => `WHEN '${name}' THEN ${rank}`)
      .join(' ');

    await this.repo(manager)
      .createQueryBuilder()
      .update(CaseRow)
      .set({
        reportCount: () => 'report_count + 1',
        priority: () => `
          CASE WHEN (CASE priority ${ranks} ELSE 0 END) >= ${CASE_PRIORITY_RANK[priority]}
               THEN priority ELSE :priority END`,
        updatedAt: () => 'now()',
      })
      .where('id = :id', { id })
      .setParameter('priority', priority)
      .execute();

    return this.findById(id, manager);
  }

  /** Re-route an existing case when a rule now matches that did not before. */
  async route(
    id: string,
    routing: { queue: CaseQueue; priority: CasePriority; tier: number },
    manager?: EntityManager,
  ): Promise<void> {
    await this.repo(manager).update({ id }, { ...routing, updatedAt: new Date() });
  }

  /**
   * Move the case to a new status.
   *
   * `resolvedAt` moves with it in the same statement — set on a close, cleared
   * on a reopen — because the table's `CHECK` ties them and because a case that
   * reopened with a stale resolution time would be counted as resolved by every
   * report that reads the column.
   */
  async setStatus(
    id: string,
    status: CaseStatus,
    manager?: EntityManager,
    assigneeId?: string | null,
  ): Promise<void> {
    await this.repo(manager).update(
      { id },
      {
        status,
        resolvedAt: isClosedCaseStatus(status) ? new Date() : null,
        ...(assigneeId === undefined ? {} : { assigneeId }),
        updatedAt: new Date(),
      },
    );
  }

  /** Escalation: one tier up, and the assignee is cleared so it returns to a queue. */
  async escalate(id: string, tier: number, manager?: EntityManager): Promise<void> {
    await this.repo(manager).update(
      { id },
      { tier, status: 'escalated', assigneeId: null, updatedAt: new Date() },
    );
  }

  async assign(id: string, assigneeId: string | null, manager?: EntityManager): Promise<void> {
    await this.repo(manager).update(
      { id },
      { assigneeId, status: assigneeId === null ? 'open' : 'in_review', updatedAt: new Date() },
    );
  }

  /** Append one action. See rule 2 in the header — `||`, never a rewrite. */
  appendAction(id: string, action: CaseActionRecord, manager?: EntityManager): Promise<void> {
    return this.append(id, 'actions_json', action, manager);
  }

  appendNote(id: string, note: CaseNote, manager?: EntityManager): Promise<void> {
    return this.append(id, 'notes', note, manager);
  }

  appendEvidence(
    id: string,
    evidence: readonly CaseEvidence[],
    manager?: EntityManager,
  ): Promise<void> {
    return this.append(id, 'evidence_json', evidence, manager);
  }

  /** How many evidence entries a case already holds — `trust.evidence_max_items`. */
  async evidenceCount(id: string, manager?: EntityManager): Promise<number> {
    const row = await this.repo(manager)
      .createQueryBuilder('c')
      .select('jsonb_array_length(c.evidence_json)', 'count')
      .where('c.id = :id', { id })
      .getRawOne<{ count: string }>();
    return row === undefined ? 0 : Number(row.count);
  }

  /**
   * How many cases about one entity a moderator **actioned** since a moment
   * (P85b).
   *
   * The Deception Detector's `prior_cases` signal, and `actioned` specifically:
   * a case that was opened is somebody's complaint, and a case that was
   * dismissed is a complaint a person looked at and rejected. Counting either
   * would make the detector score somebody for having been reported, which is
   * the thing an automated detector must never learn to do.
   */
  async countActionedAbout(
    entityType: CaseEntityType,
    entityId: string,
    since: Date,
  ): Promise<number> {
    return this.repo()
      .createQueryBuilder('c')
      .where(
        `c.entity_type = :entityType AND c.entity_id = :entityId
           AND c.status = 'actioned' AND c.resolved_at >= :since`,
        { entityType, entityId, since },
      )
      .getCount();
  }

  /**
   * Accounts with a case opened or decided since a moment (P85b).
   *
   * The second of the nightly deception scan's three candidate sources. A case
   * rather than a report because a *detector* opens cases with no report at all
   * — P70's spoof check does exactly that — so an account this module has
   * plainly heard about could otherwise never be scored.
   */
  async caseSubjectsSince(
    entityType: CaseEntityType,
    since: Date,
    limit: number,
  ): Promise<string[]> {
    const rows: { entity_id: string }[] = await this.repo().query(
      `SELECT DISTINCT c.entity_id
         FROM cases c
        WHERE c.entity_type = $1
          AND (c.created_at >= $2 OR c.resolved_at >= $2)
        LIMIT $3`,
      [entityType, since, limit],
    );
    return rows.map((row) => row.entity_id);
  }

  async setAppeal(
    id: string,
    fields: {
      appealStatus: CaseRow['appealStatus'];
      appealReason?: string | null;
      appealedAt?: Date | null;
      bumpCount?: boolean;
    },
    manager?: EntityManager,
  ): Promise<void> {
    await this.repo(manager)
      .createQueryBuilder()
      .update(CaseRow)
      .set({
        appealStatus: fields.appealStatus,
        ...(fields.appealReason === undefined ? {} : { appealReason: fields.appealReason }),
        ...(fields.appealedAt === undefined ? {} : { appealedAt: fields.appealedAt }),
        ...(fields.bumpCount === true ? { appealCount: () => 'appeal_count + 1' } : {}),
        updatedAt: () => 'now()',
      })
      .where('id = :id', { id })
      .execute();
  }

  /**
   * The queue read.
   *
   * `queues` is the list the *caller* may work, computed from their permissions
   * — never a filter the client sends. A caller who may work nothing gets an
   * empty page rather than a 403, because "there is nothing on your desk" is
   * the honest answer to a console asking what is on their desk.
   */
  async list(query: CaseQuery): Promise<{ items: CaseRow[]; total: number }> {
    if (query.queues.length === 0) return { items: [], total: 0 };

    const ranks = Object.entries(CASE_PRIORITY_RANK)
      .map(([name, rank]) => `WHEN '${name}' THEN ${rank}`)
      .join(' ');

    const builder = this.cases
      .createQueryBuilder('c')
      .where('c.queue IN (:...queues)', { queues: [...query.queues] });

    if (!query.includeClosed) builder.andWhere(`c.status NOT IN ('actioned', 'dismissed')`);
    if (query.status !== undefined)
      builder.andWhere('c.status = :status', { status: query.status });
    if (query.entityType !== undefined) {
      builder.andWhere('c.entity_type = :entityType', { entityType: query.entityType });
    }
    if (query.assigneeId !== undefined) {
      builder.andWhere('c.assignee_id = :assigneeId', { assigneeId: query.assigneeId });
    }

    const [items, total] = await builder
      // Worst first, then oldest first within a priority: a case that has been
      // waiting is worse than one that arrived a minute ago at the same level.
      .orderBy(`CASE c.priority ${ranks} ELSE 0 END`, 'DESC')
      .addOrderBy('c.created_at', 'ASC')
      .take(query.limit)
      .skip(query.offset)
      .getManyAndCount();

    return { items, total };
  }

  /** Every case about one entity, newest first — §38's moderation history. */
  historyFor(entityType: CaseEntityType, entityId: string, limit: number): Promise<CaseRow[]> {
    return this.cases.find({
      where: { entityType, entityId },
      order: { createdAt: 'DESC' },
      take: limit,
    });
  }

  /** The appeals desk: what has been asked for and not yet answered. */
  listAppeals(limit: number, offset: number): Promise<[CaseRow[], number]> {
    return this.cases
      .createQueryBuilder('c')
      .where(`c.appeal_status IN ('requested', 'under_review')`)
      .orderBy('c.appealed_at', 'ASC')
      .take(limit)
      .skip(offset)
      .getManyAndCount();
  }

  /**
   * Flip `delivered` from false to true on the actions that reached the bus.
   *
   * **The only write to `actions_json` that is not an append**, and it is
   * deliberately the narrowest one possible: it sets one boolean on the entries
   * whose `at` is named, leaves every other field and the array's order alone,
   * and can only ever move the flag in one direction because the caller only
   * calls it with actions it just published successfully.
   *
   * `WITH ORDINALITY` and the `ORDER BY` are what preserve the order —
   * `jsonb_agg` over `jsonb_array_elements` is otherwise unordered, and a case
   * whose actions rearranged themselves would be a case nobody could read.
   */
  async markActionsDelivered(id: string, ats: readonly string[]): Promise<void> {
    if (ats.length === 0) return;

    await this.cases.query(
      `UPDATE cases
          SET actions_json = COALESCE((
                SELECT jsonb_agg(
                         CASE WHEN elem->>'at' = ANY($2)
                              THEN jsonb_set(elem, '{delivered}', 'true'::jsonb)
                              ELSE elem END
                         ORDER BY ord)
                  FROM jsonb_array_elements(actions_json) WITH ORDINALITY AS t(elem, ord)
              ), actions_json),
              updated_at = now()
        WHERE id = $1`,
      [id, [...ats]],
    );
  }

  /**
   * Append to one JSONB array column.
   *
   * The column name is not a parameter a caller supplies — the three public
   * methods above pass literals — so there is no injection surface, and the
   * value is always parameterised.
   */
  private async append(
    id: string,
    column: 'actions_json' | 'notes' | 'evidence_json',
    entry: unknown,
    manager?: EntityManager,
  ): Promise<void> {
    // `jsonb || jsonb` concatenates two arrays; a single object has to be
    // wrapped, so an array is always passed and a lone entry is boxed here.
    const payload = Array.isArray(entry) ? entry : [entry];
    if (payload.length === 0) return;

    await this.repo(manager).query(
      `UPDATE cases SET ${column} = ${column} || $2::jsonb, updated_at = now() WHERE id = $1`,
      [id, JSON.stringify(payload)],
    );
  }
}
