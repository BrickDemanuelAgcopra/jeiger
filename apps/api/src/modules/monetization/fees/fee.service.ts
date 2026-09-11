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
  type FeeScheduleRow,
  type FeeStream,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { FeeStore } from './fee.store.js';

/** The `admin_audit.entity_type` for a fee row, and its two actions. */
export const FEE_AUDIT_ENTITY_TYPE = 'fee_schedule';
export const FEE_AUDIT_ACTIONS = {
  create: 'fee_schedule.create',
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
