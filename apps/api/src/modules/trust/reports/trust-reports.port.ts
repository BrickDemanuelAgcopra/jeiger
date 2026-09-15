/**
 * `TRUST_REPORTS` — filing a report on somebody's behalf, from the module that
 * owns what was reported (`TS-1`; P50 · TASK-050; ADR-058).
 *
 * `POST /reports` stays the intake for every client. This port exists for the
 * two surfaces where a report has a *second* reader: an event comment and a
 * group discussion are reported to Trust & Safety **and** land in the
 * organizer's own moderation queue (feature map §10 "moderation queue", §19
 * "Moderate"). The owning module keeps that queue — trust's cases are internal
 * — and files the case through here first, so both records exist and the case
 * id is on the organizer's row.
 *
 * It is the same `ReportService.file` the HTTP route calls: the reason
 * catalogue, the self-report refusal and `trust.report_rate_per_day` all apply.
 * A refusal arrives as {@link TrustReportRefusedError}, never as trust's own
 * error class, so the caller imports nothing from `trust` but this file.
 */

import type { ConfigContext, ReportInput } from '@jeiger/contracts';

export interface FiledTrustReport {
  readonly reportId: string;
  readonly caseId: string;
}

export interface TrustReportsPort {
  file(
    reporterId: string,
    input: Pick<ReportInput, 'entityType' | 'entityId' | 'reason' | 'note'>,
    context: ConfigContext,
  ): Promise<FiledTrustReport>;
}

/** Trust refused the report. `reason` is `ReportRejection`'s code. */
export class TrustReportRefusedError extends Error {
  constructor(
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = 'TrustReportRefusedError';
  }
}

export const TRUST_REPORTS = Symbol.for('jeiger:trust:reports');
