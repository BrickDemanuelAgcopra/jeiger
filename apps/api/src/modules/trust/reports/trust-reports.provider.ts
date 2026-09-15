/** `TRUST_REPORTS`, answered by the intake itself. See the port. */

import { Injectable } from '@nestjs/common';
import type { ConfigContext, ReportInput } from '@jeiger/contracts';

import { ReportRejectedError, ReportService } from './report.service.js';
import {
  TrustReportRefusedError,
  type FiledTrustReport,
  type TrustReportsPort,
} from './trust-reports.port.js';

@Injectable()
export class TrustReportsProvider implements TrustReportsPort {
  constructor(private readonly reports: ReportService) {}

  async file(
    reporterId: string,
    input: Pick<ReportInput, 'entityType' | 'entityId' | 'reason' | 'note'>,
    context: ConfigContext,
  ): Promise<FiledTrustReport> {
    try {
      const row = await this.reports.file(
        reporterId,
        {
          entityType: input.entityType,
          entityId: input.entityId,
          reason: input.reason,
          ...(input.note === undefined ? {} : { note: input.note }),
        },
        context,
      );
      return { reportId: row.id, caseId: row.caseId };
    } catch (error) {
      if (error instanceof ReportRejectedError) {
        throw new TrustReportRefusedError(error.reason, error.message);
      }
      throw error;
    }
  }
}
