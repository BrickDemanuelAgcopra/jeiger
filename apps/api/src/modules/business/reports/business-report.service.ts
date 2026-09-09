/**
 * `BIZ-7` — "suggested edits, duplicate/fraud reports" (feature map §8, row 3).
 *
 * Three kinds, two queues, and which queue is **derived** from the kind rather
 * than chosen by the reporter: `reportQueueOf` sends a suggested edit to §8's
 * "edit-review queue" and a duplicate or fraud report to its "investigation
 * queue". Letting a submitter pick would let a spammer pick the shorter one.
 *
 * **A suggested edit carries the fields it proposes**, in the same shape a
 * `PATCH` takes, so an administrator working the edit-review queue can apply it
 * with one call rather than retyping it — `applyEdit` below.
 *
 * **`case_id` is where P25 takes over.** A duplicate or fraud report is a Trust
 * & Safety matter and this module deliberately does not decide it: the column
 * exists, `attachCase` writes it, and nothing here opens a case. Until P25, an
 * administrator resolves the report directly, which is why `resolve` takes a
 * free-text resolution.
 *
 * **The rate limit is a reviewed constant, not a `config` row.** Anybody
 * authenticated can reach `POST /businesses/:id/reports`, and an operator able
 * to raise the ceiling to a thousand is an operator able to turn the anti-spam
 * control off — the argument `THROTTLE_BUCKETS` already records.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  BusinessReportPayloadSchema,
  reportQueueOf,
  type BusinessReportKind,
  type BusinessReportPayload,
  type BusinessReportStatus,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import {
  BUSINESS_AUDIT_ACTIONS,
  BUSINESS_ENTITY_TYPES,
  REPORTS_PER_USER_PER_HOUR,
} from '../business.constants.js';
import { BusinessStore } from '../business.store.js';
import type { BusinessReportRow } from '../entities/business-report.entity.js';
import { BusinessService } from '../listing/business.service.js';

export class ReportRejectedError extends Error {
  constructor(
    readonly reason: 'not_found' | 'invalid' | 'rate_limited' | 'decided' | 'wrong_kind',
    message: string,
  ) {
    super(message);
    this.name = 'ReportRejectedError';
  }
}

@Injectable()
export class BusinessReportService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: BusinessStore,
    private readonly businesses: BusinessService,
    private readonly audit: AuditService,
  ) {}

  async get(id: string): Promise<BusinessReportRow> {
    const row = await this.store.findReport(id);
    if (row === undefined) throw new ReportRejectedError('not_found', 'No such report.');
    return row;
  }

  /** One of §8's two queues, as a filter. */
  async list(filter: {
    status?: BusinessReportStatus;
    kind?: BusinessReportKind;
    businessId?: string;
    limit: number;
    offset: number;
  }): Promise<{ items: BusinessReportRow[]; total: number }> {
    return this.store.listReports(filter);
  }

  async create(
    businessId: string,
    input: unknown,
    reporterUserId: string,
  ): Promise<BusinessReportRow> {
    const parsed = BusinessReportPayloadSchema.safeParse(input);
    if (!parsed.success) {
      throw new ReportRejectedError('invalid', 'That report is not well formed.');
    }
    const payload = parsed.data;

    await this.businesses.get(businessId);

    if (payload.kind === 'duplicate') {
      if (payload.duplicateOfId === businessId) {
        throw new ReportRejectedError('invalid', 'A listing cannot be a duplicate of itself.');
      }
      await this.businesses.get(payload.duplicateOfId);
    }

    const since = new Date(Date.now() - 60 * 60 * 1000);
    const filed = await this.store.countReportsBy(reporterUserId, since);
    if (filed >= REPORTS_PER_USER_PER_HOUR) {
      throw new ReportRejectedError(
        'rate_limited',
        'You have filed too many reports in the last hour.',
      );
    }

    return this.store.insertReport({
      businessId,
      kind: payload.kind,
      reporterUserId,
      status: 'open',
      payload,
    });
  }

  /**
   * Apply a suggested edit.
   *
   * Only on a `suggested_edit`, and only through `BusinessService.update`, so
   * an operator applying a stranger's proposal is held to the same lengths,
   * limits and coordinate checks as the owner typing it themselves. Marks the
   * report `actioned` in the same transaction as the audit row.
   */
  async applyEdit(id: string, actorId: string): Promise<BusinessReportRow> {
    const report = await this.get(id);
    if (report.kind !== 'suggested_edit') {
      throw new ReportRejectedError('wrong_kind', 'Only a suggested edit can be applied.');
    }
    if (report.decidedAt !== null) {
      throw new ReportRejectedError('decided', 'That report has already been resolved.');
    }

    const payload = report.payload as Extract<BusinessReportPayload, { kind: 'suggested_edit' }>;
    const { name: _ignored, ...changes } = payload.changes;
    await this.businesses.updateAsAdmin(report.businessId, changes, actorId);

    return this.resolve(id, 'actioned', 'Suggested edit applied.', actorId);
  }

  /** An administrator closing a report, with the reason recorded. */
  async resolve(
    id: string,
    status: Extract<BusinessReportStatus, 'actioned' | 'dismissed'> | 'investigating',
    resolution: string | null,
    actorId: string,
  ): Promise<BusinessReportRow> {
    const existing = await this.get(id);
    if (existing.decidedAt !== null) {
      throw new ReportRejectedError('decided', 'That report has already been resolved.');
    }

    const updated = await this.dataSource.transaction(async (manager) => {
      const row = await this.store.updateReport(
        id,
        {
          status,
          resolution,
          // The CHECK pairs `decided_at` with the two terminal statuses only,
          // so moving a report to `investigating` deliberately leaves it null:
          // an operator has picked it up, not finished with it.
          ...(status === 'investigating' ? {} : { decidedBy: actorId, decidedAt: new Date() }),
        },
        manager,
      );

      await this.audit.record(
        {
          actorId,
          action: BUSINESS_AUDIT_ACTIONS.reportDecide,
          entityType: BUSINESS_ENTITY_TYPES.report,
          entityId: id,
          before: { status: existing.status },
          after: {
            status,
            kind: existing.kind,
            queue: reportQueueOf(existing.kind),
            businessId: existing.businessId,
            ...(resolution === null ? {} : { resolution }),
          },
        },
        manager,
      );

      return row;
    });

    if (updated === undefined) throw new ReportRejectedError('not_found', 'No such report.');
    return updated;
  }

  /**
   * Bind a report to the Trust & Safety case P25 opened from it.
   *
   * Exposed as a method rather than a route because the caller is P25's own
   * intake, not a human: a report reaching the investigation queue becomes a
   * case, and this is the back-reference that makes "which report started this
   * case" answerable from either side.
   */
  async attachCase(id: string, caseId: string): Promise<BusinessReportRow> {
    const updated = await this.store.updateReport(id, { caseId, status: 'investigating' });
    if (updated === undefined) throw new ReportRejectedError('not_found', 'No such report.');
    return updated;
  }
}
