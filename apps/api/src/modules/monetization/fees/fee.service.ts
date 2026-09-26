/**
 * The fee-schedule console's write path (`MON-1`, feature map §39).
 *
 * Two operations and no third: **write a row** and **deactivate a row**. There
 * is deliberately no update — the entity header gives the reason, and it is the
 * whole argument for `effective_date` existing: a price that changed is a new
 * row, because editing the old one erases the evidence for every invoice raised
 * under it.
 *
 * **Both audit inside their own transaction.** CLAUDE.md: "Every admin mutation
 * calls `AuditService.record({...}, manager)` *inside* its own transaction".
 * `admin_audit` is append-only by trigger, so the audit row and the fee row
 * commit together or neither does — a fee change with no audit trail is exactly
 * what an auditor would go looking for.
 *
 * **The zod schema is the validator, not the DTO.** `class-validator` has
 * checked the field types by the time this is called; the four cross-field
 * rules (`tiered` pairs with `tiers`, `min <= max`, …) are stated once, in
 * `@jeiger/contracts`, so a web client validating before it sends and this
 * service validating on receipt agree by construction.
 */

import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  FeeScheduleInputSchema,
  revenueStreamsOf,
  type FeeScheduleRow,
  type FeeStream,
  type RevenueStreamsResponse,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { FeeStore } from './fee.store.js';

/** The `admin_audit.entity_type` for a fee row, and its two actions. */
export const FEE_AUDIT_ENTITY_TYPE = 'fee_schedule';
export const FEE_AUDIT_ACTIONS = {
  create: 'fee_schedule.create',
  /** TASK-092d · a staging fixture row, written by `db:seed:staging` with no actor. */
  seed: 'fee_schedule.seed',
  deactivate: 'fee_schedule.deactivate',
} as const;

/** A write the console must render as a 400 rather than a 500. */
export class FeeRejectedError extends Error {
  constructor(
    readonly reason: 'invalid' | 'not_found',
    message: string,
    readonly issues: readonly { path: string; message: string }[] = [],
  ) {
    super(message);
    this.name = 'FeeRejectedError';
  }
}

@Injectable()
export class FeeService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: FeeStore,
    private readonly audit: AuditService,
  ) {}

  list(stream?: FeeStream): Promise<FeeScheduleRow[]> {
    return this.store.list(stream);
  }

  /**
   * TASK-092d · every fee stream with its rows and whether it is priced at
   * `at` (`revenueStreamsOf`). The whole table is read: the console's list
   * already does, and the schedule is one row per key per price change.
   */
  async streams(at: Date): Promise<RevenueStreamsResponse> {
    return revenueStreamsOf(await this.store.list(), at);
  }

  async create(input: unknown, actorId: string | null): Promise<FeeScheduleRow> {
    const parsed = FeeScheduleInputSchema.safeParse(input);
    if (!parsed.success) {
      throw new FeeRejectedError(
        'invalid',
        'That is not a fee this platform can charge.',
        parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      );
    }

    return this.dataSource.transaction(async (manager) => {
      const created = await this.store.create(manager, parsed.data, actorId);

      await this.audit.record(
        {
          actorId,
          action: FEE_AUDIT_ACTIONS.create,
          entityType: FEE_AUDIT_ENTITY_TYPE,
          entityId: created.id,
          // No `before`: a fee row is never edited, so there is nothing it
          // replaced. The row it supersedes is found by `effective_date`, which
          // is the column that makes the history readable at all.
          before: null,
          after: {
            stream: created.stream,
            feeType: created.feeType,
            value: created.value,
            currency: created.currency,
            region: created.region,
            planId: created.planId,
            partnerId: created.partnerId,
            effectiveDate: created.effectiveDate,
          },
        },
        manager,
      );

      return created;
    });
  }

  /**
   * TASK-092d · write staging fixtures, each once, in one transaction with an
   * audit row per row written. Every input is parsed by the same schema the
   * console's write is, so a fixture cannot be a fee the console would refuse.
   *
   * @returns how many rows this call wrote (zero on a rerun).
   */
  async seedFixtures(fixtures: readonly { id: string; input: unknown }[]): Promise<number> {
    const parsed = fixtures.map((fixture) => ({
      id: fixture.id,
      input: FeeScheduleInputSchema.parse(fixture.input),
    }));

    return this.dataSource.transaction(async (manager) => {
      let written = 0;
      for (const { id, input } of parsed) {
        // oxlint-disable-next-line no-await-in-loop -- one transaction, in order.
        if (!(await this.store.insertFixture(manager, id, input, null))) continue;
        written += 1;
        // oxlint-disable-next-line no-await-in-loop -- the audit row commits with its fee row.
        await this.audit.record(
          {
            actorId: null,
            action: FEE_AUDIT_ACTIONS.seed,
            entityType: FEE_AUDIT_ENTITY_TYPE,
            entityId: id,
            before: null,
            after: {
              stream: input.stream,
              feeType: input.feeType,
              value: input.value ?? null,
              currency: input.currency,
              region: input.region ?? null,
              planId: input.planId ?? null,
              effectiveDate: input.effectiveDate,
            },
          },
          manager,
        );
      }
      return written;
    });
  }

  async deactivate(id: string, actorId: string | null): Promise<void> {
    const before = await this.store.findById(id);
    if (before === null) {
      throw new FeeRejectedError('not_found', 'There is no fee schedule row with that id.');
    }

    await this.dataSource.transaction(async (manager) => {
      await this.store.deactivate(manager, id, actorId);
      await this.audit.record(
        {
          actorId,
          action: FEE_AUDIT_ACTIONS.deactivate,
          entityType: FEE_AUDIT_ENTITY_TYPE,
          entityId: id,
          before: { active: before.active },
          after: { active: false },
        },
        manager,
      );
    });
  }
}
